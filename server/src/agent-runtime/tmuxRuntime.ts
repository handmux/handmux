import { promises as fsp } from 'node:fs';
import { executablePath } from '../agents/processIdentity.js';
import { defaultRun, isForegroundProcess, normTty, parseTtyProcessRows, TTY_PROCESS_FORMAT } from '../agents/scanUtils.js';
import type { RunCommand, TtyProcessRow } from '../agents/scanUtils.js';
import type {
  ForegroundProcessIdentity,
  LivePane,
  ProcessContext,
  ProcessGenerationStatus,
  ReadonlyPaneSource,
} from './adapter.js';

interface TmuxLivePane {
  id: string;
  cmd: string;
  tty: string;
  session: string;
  window: string;
  windowName: string;
}

export interface AgentTmuxCommands {
  listLivePanes(mode?: 'roster' | 'refresh'): Promise<TmuxLivePane[]>;
}

export interface TmuxAgentPaneSourceOptions {
  commands: AgentTmuxCommands;
  pollMs?: number;
}

function pane(value: TmuxLivePane): LivePane {
  return {
    paneId: value.id,
    sessionName: value.session,
    windowId: value.window,
    windowName: value.windowName,
    currentCommand: value.cmd,
    ...(value.tty ? { tty: value.tty } : {}),
  };
}

// Tmux has no lifecycle subscription. One shared, non-overlapping poller publishes every successful
// complete snapshot: unchanged pane metadata can still hide a replaced foreground PID. An unavailable
// tmux command preserves the last trusted snapshot instead of fabricating process exits.
export class TmuxAgentPaneSource implements ReadonlyPaneSource {
  readonly #commands: AgentTmuxCommands;
  readonly #pollMs: number;
  readonly #listeners = new Set<(snapshot: readonly LivePane[]) => void>();
  #timer: NodeJS.Timeout | undefined;
  #polling = false;
  #observation: Promise<readonly LivePane[]> | undefined;
  // The last publication is only for reporting loss. A Hook can request a newer
  // read between ticks, including a failed read that never reached subscribers.
  #published: readonly LivePane[] | undefined;

  constructor({ commands, pollMs = 1_000 }: TmuxAgentPaneSourceOptions) {
    if (!commands || typeof commands.listLivePanes !== 'function'
      || !Number.isSafeInteger(pollMs) || pollMs < 100) {
      throw new TypeError('Tmux Agent pane source requires commands and a bounded poll interval');
    }
    this.#commands = commands;
    this.#pollMs = pollMs;
  }

  async list(mode?: 'roster'): Promise<readonly LivePane[]> {
    return (await this.#commands.listLivePanes(mode)).map(pane);
  }

  // Share only the background roster. A failed poll stays failed until the next observation.
  // Direct list() calls (including lease checks and commands) always read tmux themselves.
  inboxPanes(refresh: boolean): Promise<readonly LivePane[]> {
    if (!this.#listeners.size) return this.list();
    if (refresh || !this.#observation) this.#observation = this.#commands.listLivePanes('refresh').then(values => values.map(pane));
    return this.#observation;
  }

  subscribe(listener: (snapshot: readonly LivePane[]) => void): () => void {
    if (typeof listener !== 'function') throw new TypeError('Agent pane listener must be a function');
    this.#listeners.add(listener);
    if (this.#listeners.size === 1) {
      this.#poll();
      this.#timer = setInterval(() => this.#poll(), this.#pollMs);
      this.#timer.unref?.();
    }
    return () => {
      this.#listeners.delete(listener);
      if (!this.#listeners.size && this.#timer) {
        clearInterval(this.#timer);
        this.#timer = undefined;
        this.#observation = undefined;
        this.#published = undefined;
      }
    };
  }

  #poll(): void {
    if (this.#polling) return;
    this.#polling = true;
    void (async () => {
      let snapshot: readonly LivePane[];
      try {
        snapshot = await this.inboxPanes(true);
        if (!this.#listeners.size) return;
        this.#published = snapshot;
      } catch {
        // A second backend can still publish its own updates. Do not let those
        // make the last successful tmux observation look current during an outage.
        const known = this.#published;
        this.#published = undefined;
        if (!known?.length) return;
        snapshot = known.map(value => ({ ...value, availability: 'unknown' }));
      }
      for (const listener of this.#listeners) listener(structuredClone(snapshot));
    })().finally(() => {
      this.#polling = false;
    }).catch(() => {});
  }
}

// Process identity is display/navigation evidence. It does not authorize a send or a destructive
// operation; those paths re-check the live process generation. Keep the evidence briefly so a pane poll,
// the runtime reconciler, and ambiguous-command verifiers do not all pay for the same ps/lsof work.
const PROCESS_EVIDENCE_CACHE_MS = 2_000;
const PROCESS_EVIDENCE_INFLIGHT_MS = 250;
const MAX_PROCESS_EVIDENCE_CACHE = 512;

interface ForegroundRowsCache {
  rows?: TtyProcessRow[];
  expiresAt: number;
  promise?: Promise<TtyProcessRow[]>;
}

interface StartedAtInFlight {
  promise: Promise<number | undefined>;
  expiresAt: number;
}

const AMBIGUOUS_LAUNCHERS = new Set(['node', 'python', 'python3', 'java']);

function commandName(command: string): string {
  const token = command.trim().split(/\s+/, 1)[0]?.replace(/^-/, '') ?? '';
  return token.split('/').at(-1) ?? '';
}

function foregroundLeaf(
  rows: readonly TtyProcessRow[],
  tty: string,
  paneCommand: string,
): TtyProcessRow | null {
  const all = rows.filter((row) => row.tty === tty);
  const exact = AMBIGUOUS_LAUNCHERS.has(paneCommand) ? []
    : all.filter((row) => commandName(row.command) === paneCommand);
  // Exact pane commands identify their stable owner directly (for example Claude), so descendants running
  // tools must not displace them. Ambiguous launchers such as Node need a real child executable instead.
  // Prefer the longest-lived non-launcher in that foreground tree: the Agent process starts before any
  // transient tool/code-mode child, while a shallow-depth tie handles children spawned in the same second.
  // Selecting the deepest leaf here made managed Codex flicker out whenever such a child became foreground.
  const nonLaunchers = all.filter((row) => !AMBIGUOUS_LAUNCHERS.has(commandName(row.command)));
  const candidates = exact.length ? exact : (nonLaunchers.length ? nonLaunchers : all);
  if (!candidates.length) return null;
  const byPid = new Map(candidates.map((row) => [row.pid, row]));
  const parents = new Set(candidates.map((row) => row.ppid));
  const depth = (row: TtyProcessRow): number => {
    let value = 0;
    let current: TtyProcessRow | undefined = row;
    const visited = new Set<number>();
    while (current && !visited.has(current.pid)) {
      visited.add(current.pid);
      current = byPid.get(current.ppid);
      if (current) value += 1;
    }
    return value;
  };
  const leaves = candidates.filter((row) => !parents.has(row.pid));
  if (exact.length) {
    return (leaves.length ? leaves : candidates)
      .sort((first, second) => depth(second) - depth(first) || second.pid - first.pid)[0] ?? null;
  }
  return [...candidates]
    .sort((first, second) => second.elapsedMs - first.elapsedMs
      || depth(first) - depth(second) || second.pid - first.pid)[0] ?? null;
}

// Process start time, in a form that only depends on the process itself.
//
// `ps -o lstart` is a wall-clock derivation (boot time + start ticks). A host that steps the guest clock
// (WSL2 syncs from Hyper-V, moving the guest forward every few tens of seconds) therefore makes the same
// live process report a *different* start time after every step, which every identity comparison reads as
// "the process was replaced". Linux exposes the raw start tick instead, and macOS does not step its clock
// this way, so it keeps lstart. The Hook records the same value per platform — keep the two in step
// (server/hooks/handmux-notify.sh).
// Exported so the platform split can be unit-tested; callers use inspectForeground.
export async function processStartedAt(run: RunCommand, pid: number): Promise<number | undefined> {
  if (process.platform === 'linux') {
    try {
      const stat = await fsp.readFile(`/proc/${pid}/stat`, 'utf8');
      // comm may contain spaces and parentheses: start from the last ')' to reach field 3 (state).
      const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
      const startTicks = Number(fields[19]); // field 22 of /proc/<pid>/stat
      if (Number.isSafeInteger(startTicks) && startTicks >= 0) return startTicks;
    } catch { /* fall back to the portable lstart read */ }
  }
  const parsed = Date.parse(String(await run('ps', ['-p', String(pid), '-o', 'lstart='])).trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

function processPresence(pid: number): 'present' | 'missing' | 'unknown' {
  try {
    process.kill(pid, 0);
    return 'present';
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code) : '';
    if (code === 'ESRCH') return 'missing';
    if (code === 'EPERM' || code === 'EACCES') return 'present';
    return 'unknown';
  }
}

// Losing a pane does not mean its foreground processes finished cleaning up pane-scoped files.
export async function waitForPaneProcessesToExit(pids: ReadonlySet<number>): Promise<boolean> {
  const pending = new Set(pids);
  for (let attempt = 0; attempt <= 40; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 50));
    for (const pid of pending) {
      if (!Number.isSafeInteger(pid) || pid <= 0) return false;
      if (processPresence(pid) === 'missing') pending.delete(pid);
    }
    if (!pending.size) return true;
  }
  return false;
}

// A managed launcher can have several long-lived peers in the foreground group.
// undefined leaves selection to foregroundLeaf, null means wait for verifiable evidence.
export type ForegroundSelector = (
  pane: LivePane, rows: readonly TtyProcessRow[], inspectGroup: () => Promise<readonly ForegroundProcessIdentity[]>,
) => Promise<ForegroundProcessIdentity | null | undefined>;

export function createLocalAgentProcessContext({
  selectForeground,
  run = defaultRun,
  batchTerminals = run === defaultRun && process.platform === 'linux',
}: {
  run?: RunCommand;
  selectForeground?: ForegroundSelector;
  batchTerminals?: boolean;
} = {}): ProcessContext {
  const rowsCache = new Map<string, ForegroundRowsCache>();
  const executableCache = new Map<string, { value: string; expiresAt: number }>();
  const startedAtInFlight = new Map<number, StartedAtInFlight>();
  const prune = <T extends { expiresAt: number }>(cache: Map<string, T>): void => {
    if (cache.size <= MAX_PROCESS_EVIDENCE_CACHE) return;
    const now = Date.now();
    for (const [key, entry] of cache) {
      if (entry.expiresAt <= now || cache.size > MAX_PROCESS_EVIDENCE_CACHE) cache.delete(key);
      if (cache.size <= MAX_PROCESS_EVIDENCE_CACHE) break;
    }
  };
  const startedAt = (pid: number): Promise<number | undefined> => {
    const pending = startedAtInFlight.get(pid);
    const now = Date.now();
    if (pending && pending.expiresAt > now) return pending.promise;
    const promise = processStartedAt(run, pid);
    const entry: StartedAtInFlight = { promise, expiresAt: now + PROCESS_EVIDENCE_INFLIGHT_MS };
    void promise.then(() => {
      if (startedAtInFlight.get(pid) === entry) startedAtInFlight.delete(pid);
    }, () => {
      if (startedAtInFlight.get(pid) === entry) startedAtInFlight.delete(pid);
    });
    startedAtInFlight.set(pid, entry);
    return promise;
  };
  // Linux walks /proc even for a single tty. Share one walk across serial background
  // probes. Fresh operation checks bypass this cache and request only their own tty.
  const foregroundGroup = async (
    pane: Pick<LivePane,'tty'>,
    fresh = false,
  ): Promise<{ tty: string; rows: TtyProcessRow[] }> => {
    const tty = normTty(pane.tty);
    if (!tty) return { tty: '', rows: [] };
    const batch = batchTerminals && !fresh;
    const key = batch ? '' : tty;
    const select = (rows: TtyProcessRow[]) => ({ tty, rows: rows.filter(row => row.tty === tty) });
    const cached = fresh ? undefined : rowsCache.get(key);
    const now = Date.now();
    if (cached?.rows && cached.expiresAt > now) return select(cached.rows);
    if (cached?.promise && cached.expiresAt > now) return select(await cached.promise);
    const promise = (async (): Promise<TtyProcessRow[]> => {
      let output = batch ? '' : await run('ps', ['-t', tty, '-o', TTY_PROCESS_FORMAT]);
      if (!String(output).trim()) output = await run('ps', ['-Ao', TTY_PROCESS_FORMAT]);
      return parseTtyProcessRows(output).filter(isForegroundProcess);
    })();
    if (fresh) return select(await promise);
    const entry: ForegroundRowsCache = {
      expiresAt: Date.now() + PROCESS_EVIDENCE_INFLIGHT_MS,
      promise,
    };
    rowsCache.set(key, entry);
    try {
      const rows = await promise;
      if (rowsCache.get(key) === entry) {
        rowsCache.set(key, { rows, expiresAt: Date.now() + PROCESS_EVIDENCE_CACHE_MS });
      }
      prune(rowsCache);
      return select(rows);
    } catch (error) {
      if (rowsCache.get(key) === entry) rowsCache.delete(key);
      throw error;
    }
  };

  async function resolveGroup(rows: readonly TtyProcessRow[], pane: Pick<LivePane, 'tty'>) {
    const value = await Promise.all(rows.map(async (row): Promise<ForegroundProcessIdentity | null> => {
      const [startedAt, executable] = await Promise.all([
        processStartedAt(run, row.pid), executablePath(run, row.pid),
      ]);
      if (startedAt === undefined || !executable) return null;
      return {
        pid: row.pid,
        ppid: row.ppid,
        tty: pane.tty ?? `/dev/${row.tty}`,
        startedAt,
        executable,
        ...(row.command ? { commandLine: row.command } : {}),
      };
    }));
    return value.filter((entry): entry is ForegroundProcessIdentity => entry !== null)
      .map((entry) => ({ ...entry }));
  }

  return {
    async inspectForeground(pane: LivePane): Promise<ForegroundProcessIdentity | null> {
      const { tty, rows } = await foregroundGroup(pane);
      if (!tty) return null;
      const selected = await selectForeground?.(pane, rows, () => resolveGroup(rows, pane));
      if (selected !== undefined) return selected;
      const row = foregroundLeaf(rows, tty, pane.currentCommand);
      if (!row) return null;
      const processStart = await startedAt(row.pid);
      let executable = '';
      if (processStart !== undefined) {
        const executableKey = `${row.pid}\0${processStart}`;
        const cachedExecutable = executableCache.get(executableKey);
        if (cachedExecutable && cachedExecutable.expiresAt > Date.now()) executable = cachedExecutable.value;
        else {
          executable = await executablePath(run, row.pid);
          executableCache.set(executableKey, {
            value: executable,
            expiresAt: Date.now() + PROCESS_EVIDENCE_CACHE_MS,
          });
          prune(executableCache);
        }
      } else executable = await executablePath(run, row.pid);
      const value: ForegroundProcessIdentity = {
        pid: row.pid,
        ...(processStart === undefined ? {} : { startedAt: processStart }),
        tty: pane.tty ?? `/dev/${tty}`,
        ...(executable ? { executable } : {}),
        ...(row.command ? { commandLine: row.command } : {}),
      };
      return { ...value };
    },
    async inspectForegroundFresh(pane: LivePane): Promise<ForegroundProcessIdentity | null> {
      const { tty, rows } = await foregroundGroup(pane, true);
      if (!tty) return null;
      const selected = await selectForeground?.(pane, rows, () => resolveGroup(rows, pane));
      if (selected !== undefined) return selected;
      const row = foregroundLeaf(rows, tty, pane.currentCommand);
      if (!row) return null;
      const processStart = await processStartedAt(run, row.pid);
      if (processStart === undefined) return null;
      const executable = await executablePath(run, row.pid);
      if (!executable) return null;
      return {
        pid: row.pid,
        ppid: row.ppid,
        startedAt: processStart,
        tty: pane.tty ?? `/dev/${tty}`,
        executable,
        ...(row.command ? { commandLine: row.command } : {}),
      };
    },
    async inspectForegroundGroup(pane: LivePane): Promise<readonly ForegroundProcessIdentity[]> {
      const tty = normTty(pane.tty);
      if (!tty) return [];
      const { rows } = await foregroundGroup(pane);
      // Start time is resolved per row: a returned row can become a lease anchor, and a pid without a
      // process generation is not an identity. Executable is deliberately NOT resolved — one lsof per row
      // is expensive, and the adapters that need the group match on the command line.
      const value = await Promise.all(rows.map(async (row) => {
        const processStart = await startedAt(row.pid);
        return {
          pid: row.pid,
          ppid: row.ppid,
          tty: pane.tty ?? `/dev/${row.tty}`,
          ...(processStart === undefined ? {} : { startedAt: processStart }),
          ...(row.command ? { commandLine: row.command } : {}),
        };
      }));
      return value.map((entry) => ({ ...entry }));
    },
    async inspectForegroundGroupFresh(pane: Pick<LivePane,'tty'>): Promise<readonly ForegroundProcessIdentity[]> {
      const tty = normTty(pane.tty);
      if (!tty) return [];
      const { rows } = await foregroundGroup(pane, true);
      return resolveGroup(rows, pane);
    },
    // One `ps -p`, and deliberately no executable lookup: a lease only needs to know that the pid it was
    // attached to is still the same process generation.
    async inspectProcess(pid: number): Promise<ForegroundProcessIdentity | null> {
      const startedAt = await processStartedAt(run, pid);
      return startedAt === undefined ? null : { pid, startedAt };
    },
    async inspectProcessGenerationFresh(identity): Promise<ProcessGenerationStatus> {
      if (!Number.isSafeInteger(identity.pid) || identity.pid <= 0
        || !Number.isSafeInteger(identity.startedAt) || identity.startedAt! <= 0) return 'unknown';
      const initialPresence = processPresence(identity.pid);
      if (initialPresence === 'missing') return 'exited';
      if (initialPresence === 'unknown') return 'unknown';
      try {
        const currentStartedAt = await processStartedAt(run, identity.pid);
        if (currentStartedAt !== undefined) {
          return currentStartedAt === identity.startedAt ? 'same' : 'replaced';
        }
      } catch { return 'unknown'; }
      return processPresence(identity.pid) === 'missing' ? 'exited' : 'unknown';
    },
  };
}
