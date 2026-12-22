import { lstat } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { executablePath, stripDeletedMarker } from '../agents/processIdentity.js';
import { defaultRun, isForegroundProcess, normTty, parseTtyProcessRows, TTY_PROCESS_FORMAT } from '../agents/scanUtils.js';
import type { RunCommand, TtyProcessRow } from '../agents/scanUtils.js';
import { configPath } from '../cli/state.js';
import { PrivateStateStore } from '../privateStateStore.js';
import { createRexTerminal, isRexBlock, rexRecord, RexTerminalError } from '../rexTerminal.js';
import type { RexPaneTarget, RexRequestLifetime } from '../rexTerminal.js';
import { configuredTerminalBackends, parseTerminalBackends, resolveRexSocket } from '../terminalBackendConfig.js';
import { parseRexPaneAddress, rexPaneId, rexSessionId, rexWindowId } from '../terminalBackends.js';
import { isTmuxServerAbsent } from '../tmux/format.js';
import { isPaneId } from '../tmux/commands.js';
import type { ForegroundProcessIdentity, LivePane, PaneBackend, ReadonlyPaneSource } from './adapter.js';
import { processStartedAt } from './tmuxRuntime.js';

type RexTerminal = ReturnType<typeof createRexTerminal>;
type TerminalProcess = Awaited<ReturnType<RexTerminal['process']>>;
type PaneLocation = { target: RexPaneTarget; sessionLabel?: string; windowName?: string; windowAutoName?: string };
type LocalIdentity = Required<Pick<ForegroundProcessIdentity, 'pid' | 'startedAt' | 'tty' | 'executable'>>
  & ForegroundProcessIdentity;
type LocalProcessRow = TtyProcessRow & { uid: number };

const DISCOVERY_TIME_MS = 1_000;
const LOCAL_PROCESS_FORMAT = `uid=,${TTY_PROCESS_FORMAT}`;
const MACOS_LOGIN = '/usr/bin/login';

const runBounded = (command: string, args: string[], env = process.env): Promise<string> =>
  defaultRun(command, args, env, DISCOVERY_TIME_MS);

function processTable(output: string): ReadonlyMap<number, LocalProcessRow> {
  const rows = new Map<number, LocalProcessRow>();
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const row = parseTtyProcessRows(match[2])[0];
    if (row) rows.set(row.pid, { ...row, uid: Number(match[1]) });
  }
  return rows;
}

async function localTerminalProcesses(pids: number[], run: RunCommand): Promise<ReadonlyMap<number, LocalProcessRow>> {
  // On macOS a multi-PID ps query scans the whole process table. Single-PID queries are targeted.
  const candidates = await Promise.all([...new Set(pids)].map(async pid =>
    normTty(await run('ps', ['-p', String(pid), '-o', 'tty=']))));
  const ttys = [...new Set(candidates.filter(Boolean))];
  return processTable(ttys.length ? await run('ps', ['-t', ttys.join(','), '-o', LOCAL_PROCESS_FORMAT]) : '');
}

const nativeChildPids = ({ child, foreground }: TerminalProcess): number[] =>
  child && foreground ? [child.pid] : [];

function descendant(rows: ReadonlyMap<number, TtyProcessRow>, row: TtyProcessRow, child: TtyProcessRow): boolean {
  const visited = new Set<number>();
  let ancestor: TtyProcessRow | undefined = row;
  while (ancestor?.tty === child.tty && !visited.has(ancestor.pid)) {
    if (ancestor.pid === child.pid) return true;
    visited.add(ancestor.pid);
    ancestor = rows.get(ancestor.ppid);
  }
  return false;
}

async function localIdentity(row: LocalProcessRow, run: RunCommand, expectedPath?: string,
  macOSLogin = false): Promise<LocalIdentity | null> {
  const startedAt = await processStartedAt(run, row.pid);
  if (startedAt === undefined) return null;
  // The system login process is elevated. lsof cannot inspect it as the Rex account, but macOS
  // ps reports its kernel executable path. The caller has already checked its uid and Rex's path.
  const executable = macOSLogin ? (await run('ps', ['-p', String(row.pid), '-o', 'comm='])).trim()
    : await executablePath(run, row.pid);
  if (!isAbsolute(executable) || (expectedPath && stripDeletedMarker(expectedPath) !== executable)
    || await processStartedAt(run, row.pid) !== startedAt) return null;
  return { pid: row.pid, ppid: row.ppid, tty: `/dev/${row.tty}`, startedAt, executable, commandLine: row.command };
}

function unverifiedPane({ target, sessionLabel, windowName, windowAutoName }: PaneLocation): LivePane {
  return {
    paneId: rexPaneId(target), sessionId: rexSessionId(target), sessionName: `rex:${target.session}`,
    ...(sessionLabel === undefined ? {} : { sessionLabel }), windowId: rexWindowId(target), windowName: windowName ?? '',
    ...(windowAutoName ? { windowAutoName } : {}),
    currentCommand: '', availability: 'unknown',
  };
}

async function verifyProcess(
  location: PaneLocation, native: TerminalProcess, rows: ReadonlyMap<number, LocalProcessRow>, run: RunCommand,
) {
  const { child, foreground } = native;
  const uid = process.getuid?.();
  if (!child || !foreground || uid === undefined || foreground.uid !== uid) return null;
  const macOSLogin = process.platform === 'darwin' && child.uid === 0 && child.executable === MACOS_LOGIN;
  if (child.uid !== uid && !macOSLogin) return null;
  const childRow = rows.get(child.pid);
  const foregroundRow = rows.get(foreground.pid);
  if (!childRow || childRow.uid !== child.uid || !foregroundRow || foregroundRow.uid !== uid || !isForegroundProcess(foregroundRow)
    || !descendant(rows, foregroundRow, childRow)) return null;
  const sameProcess = child.pid === foreground.pid && child.executable === foreground.executable;
  const [verifiedChild, verifiedForeground] = await Promise.all([
    localIdentity(childRow, run, child.executable, macOSLogin),
    sameProcess ? null : localIdentity(foregroundRow, run, foreground.executable),
  ]);
  const foregroundIdentity = sameProcess ? verifiedChild : verifiedForeground;
  if (!verifiedChild || !foregroundIdentity) return null;
  const { availability: _availability, ...pane } = unverifiedPane(location);
  return {
    pane: { ...pane, tty: foregroundIdentity.tty, foregroundPid: foregroundIdentity.pid,
      currentCommand: basename(foregroundIdentity.executable) },
    child: verifiedChild, foreground: foregroundIdentity,
    async inspectProcess(pid: number): Promise<LocalIdentity | null> {
      const row = rows.get(pid);
      if (!row || row.uid !== uid || !descendant(rows, row, childRow)) return null;
      const current = processTable(await run('ps', ['-p', String(pid), '-o', LOCAL_PROCESS_FORMAT])).get(pid);
      if (!current || current.uid !== uid || current.tty !== row.tty || current.ppid !== row.ppid) return null;
      return localIdentity(current, run);
    },
  };
}

function paneMissing(error: unknown): boolean {
  return error instanceof RexTerminalError && ['REX_PANE_MISSING', 'REX_RESTARTED'].includes(error.code);
}

export async function verifyRexAgentPane(
  socket: string, paneId: string, lifetime?: RexRequestLifetime, run: RunCommand = runBounded,
) {
  const target = parseRexPaneAddress(paneId);
  if (!target) return null;
  try {
    const native = await createRexTerminal(socket).process(target, lifetime);
    const rows = await localTerminalProcesses(nativeChildPids(native), run);
    lifetime?.assertActive();
    const evidence = await verifyProcess({ target }, native, rows, run);
    lifetime?.assertActive();
    return evidence;
  } catch (error) {
    if (paneMissing(error)) return null;
    throw error;
  }
}

interface LaunchContext { env: NodeJS.ProcessEnv; pid: number; home: string }

export async function resolveTmuxLaunchPane({ env, pid }: Pick<LaunchContext, 'env' | 'pid'>,
  run: RunCommand = (command, args) => runBounded(command, args, { ...env, TMUX: undefined, TMUX_PANE: undefined })): Promise<string | null> {
  const pane = env.TMUX_PANE;
  const socket = /^(.*),\d+,\d+$/.exec(env.TMUX ?? '')?.[1];
  if (!isPaneId(pane) || !socket || !isAbsolute(socket) || socket.includes('\0') || !Number.isSafeInteger(pid) || pid < 1) return null;
  const [processOutput, tmuxOutput] = await Promise.all([
    run('ps', ['-p', String(pid), '-o', LOCAL_PROCESS_FORMAT]),
    // Pane numbers are scoped to the tmux server. Resolve on Handmux's default socket only.
    run('tmux', ['display-message', '-p', '-t', pane, '#{socket_path}\t#{pane_id}\t#{pane_tty}']),
  ]);
  const caller = processTable(processOutput).get(pid);
  const [resolvedSocket, resolvedPane, tty] = tmuxOutput.trim().split('\t');
  return caller && resolvedSocket === socket && resolvedPane === pane && normTty(tty) === caller.tty ? pane : null;
}

function resolveLaunchSocket({ env, home }: LaunchContext): string | undefined {
  const value = new PrivateStateStore<unknown>(configPath(home)).readStrict();
  const fileConfig = rexRecord(value) ?? {};
  const fileBackends = configuredTerminalBackends(fileConfig);
  const backends = Object.hasOwn(fileConfig, 'terminalBackends') || env.HANDMUX_TERMINAL_BACKENDS === undefined
    ? fileBackends : parseTerminalBackends(JSON.parse(env.HANDMUX_TERMINAL_BACKENDS));
  return resolveRexSocket(backends, { env, home });
}

function discoveryLifetime() {
  const deadline = performance.now() + DISCOVERY_TIME_MS;
  const signal = AbortSignal.timeout(DISCOVERY_TIME_MS);
  return { deadline, signal, assertActive: () => signal.throwIfAborted() };
}

async function locatePanes(terminal: RexTerminal, instance: string, session: string, sessionLabel: string,
  lifetime: RexRequestLifetime): Promise<PaneLocation[]> {
  const { windows } = await terminal.windows({ instance, session }, lifetime);
  return windows.flatMap(window => window.panes.filter(pane => pane.renderable).map(pane => ({
    target: { instance, session, window: window.id, block: pane.id }, sessionLabel, windowName: window.name,
  })));
}

export async function resolveRexLaunchPane(context: LaunchContext, run?: RunCommand): Promise<string | null> {
  const { env, pid } = context;
  const block = env.REX_BLOCK;
  if (!isRexBlock(block) || !Number.isSafeInteger(pid) || pid < 1) return null;
  // A tmux client may inherit REX_BLOCK from its outer shell. The inner PTY owns the launch.
  if (await resolveTmuxLaunchPane(context, run)) return null;
  const inspect = run ?? runBounded;
  try {
    const socket = resolveLaunchSocket(context);
    if (!socket) return null;
    const terminal = createRexTerminal(socket);
    const roster = await terminal.sessions();
    const lifetime = discoveryLifetime();
    const windows = await Promise.all(roster.sessions.map(session =>
      locatePanes(terminal, roster.instance, session.id, session.name, lifetime)));
    const candidates = windows.flat().filter(pane => pane.target.block === block);
    if (candidates.length !== 1) return null;
    const matches = await terminal.process(candidates[0]!.target, lifetime);
    const rows = await localTerminalProcesses(nativeChildPids(matches), inspect);
    const caller = rows.get(pid);
    const child = matches.child && rows.get(matches.child.pid);
    if (!caller || !child || !isForegroundProcess(caller) || !descendant(rows, caller, child)) return null;
    const evidence = await verifyProcess(candidates[0]!, matches, rows, inspect);
    lifetime.assertActive();
    return evidence?.pane.paneId ?? null;
  } catch { return null; }
}

function unavailable(pane: LivePane): LivePane {
  return { ...pane, availability: 'unknown' };
}

async function rexSnapshot(terminal: RexTerminal, previous: readonly LivePane[], run: RunCommand) {
  const roster = await terminal.sessions();
  const lifetime = discoveryLifetime();
  const previousById = new Map(previous.map(pane => [pane.paneId, pane]));
  const sessions = await Promise.all(roster.sessions.map(async session => {
    try {
      const reports = await terminal.sessionProcesses({ instance: roster.instance, session: session.id }, lifetime);
      return { locations: reports.map(entry => ({ ...entry, sessionLabel: session.name })) };
    } catch {
      const id = rexSessionId({ instance: roster.instance, session: session.id });
      return { preserved: previous.filter(pane => pane.sessionId === id).map(unavailable) };
    }
  }));
  const locations = sessions.flatMap(session => session.locations ?? []);
  const rows = await localTerminalProcesses(locations.flatMap(({ report }) => report ? nativeChildPids(report) : []), run);
  const verified: LivePane[] = await Promise.all(locations.map(async location => {
    const { report } = location;
    const prior = previousById.get(rexPaneId(location.target));
    const unknown = () => prior ? unavailable(prior) : unverifiedPane(location);
    if (!report) return unknown();
    try { return (await verifyProcess(location, report, rows, run))?.pane ?? unknown(); }
    catch { return unknown(); }
  }));
  // A failed first read of a session has no previous panes to mark unknown.
  const complete = sessions.every(session => session.locations !== undefined)
    && verified.every(pane => pane.availability !== 'unknown');
  return { complete, panes: [...verified, ...sessions.flatMap(session => session.preserved ?? [])] };
}

export function createRexAgentPaneSource({ tmux, socket, agentIds, run = runBounded, pollMs = 1_000 }: {
  tmux: ReadonlyPaneSource; socket: (() => string | undefined) | undefined; agentIds?: readonly string[]; run?: RunCommand; pollMs?: number;
}): ReadonlyPaneSource & {
  listRexPanes(): Promise<readonly LivePane[]>;
  requireRexMembership(mode: 'roster' | 'fresh'): Promise<readonly LivePane[]>;
} {
  let complete = !socket;
  const listeners = new Set<Parameters<ReadonlyPaneSource['subscribe']>[0]>();
  let tmuxSnapshot: readonly LivePane[] = [];
  let rexPanes: readonly LivePane[] = [];
  let rexDirty = false;
  let rexPending: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let unsubscribeTmux: (() => void) | undefined;
  const snapshot = () => [...tmuxSnapshot, ...rexPanes];
  const publish = (backend: PaneBackend) => {
    const state = snapshot();
    for (const listener of listeners) {
      try { listener(structuredClone(state), backend); } catch { /* another subscriber can still receive the snapshot */ }
    }
  };
  const refreshRex = (): Promise<void> => {
    rexPending ??= (async () => {
      if (!socket) return;
      const previous = rexPanes;
      let path: string | undefined;
      try {
        path = socket();
        if (!path) throw new Error('Rex endpoint unavailable');
        const result = await rexSnapshot(createRexTerminal(path), rexPanes, run);
        complete = result.complete;
        rexPanes = agentIds === undefined ? result.panes : result.panes.map(pane => ({ ...pane, agentIds: [...agentIds] }));
      } catch {
        // No socket and no previous members means Rex has not started on this host.
        // A broken connection, unreadable socket or stale membership cannot prove absence.
        complete = !!path && !rexPanes.length && await lstat(path).then(() => false,
          (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
        rexPanes = rexPanes.map(unavailable);
      }
      // A direct read can expose a pane between empty polls. Keep transitions until
      // the next publication, and revalidate active processes even on stable metadata.
      rexDirty ||= rexPanes.some(pane => pane.availability !== 'unknown') || !isDeepStrictEqual(rexPanes, previous);
    })().finally(() => { rexPending = undefined; });
    return rexPending;
  };
  const poll = () => {
    void refreshRex().then(() => {
      if (!rexDirty) return;
      rexDirty = false;
      publish('rex');
    });
  };
  return {
    async listRexPanes() {
      await refreshRex();
      return structuredClone(rexPanes);
    },
    async requireRexMembership(mode) {
      // An in-flight display read can predate a takeover or the newly launched process.
      if (mode === 'fresh' && rexPending) await rexPending;
      await (mode === 'roster' && timer ? rexPending : refreshRex());
      if (!complete) throw new Error('Incomplete terminal membership');
      return structuredClone(rexPanes);
    },
    async list(mode) {
      if (!socket) return tmux.list(mode);
      const refresh = mode === 'roster' && timer ? rexPending : refreshRex();
      let panes: readonly LivePane[];
      try { panes = await tmux.list(mode); }
      catch (error) {
        if (!(error instanceof Error) || !isTmuxServerAbsent(error.message)) throw error;
        await refresh;
        if (!rexPanes.length) throw error;
        // No tmux server is normal on a Rex-only host, but cannot prove prior panes were deleted.
        panes = tmuxSnapshot.map(unavailable);
      }
      if (!mode) tmuxSnapshot = panes;
      await refresh;
      return structuredClone([...panes, ...rexPanes]);
    },
    async isPaneMissing(paneId: string): Promise<boolean> {
      const target = parseRexPaneAddress(paneId);
      if (!target) {
        try { return !(await tmux.list()).some(pane => pane.paneId === paneId); }
        catch { return false; }
      }
      try {
        const path = socket?.();
        if (!path) return false;
        // Revision 31 reads block placement per session. A concurrent transfer can evade all
        // those reads, so only an independently verified instance change authorizes cleanup.
        return (await createRexTerminal(path).sessions()).instance !== target.instance;
      } catch { return false; }
    },
    subscribe(listener) {
      if (!socket) return tmux.subscribe(listener);
      listeners.add(listener);
      if (listeners.size === 1 && !timer) {
        unsubscribeTmux = tmux.subscribe(value => { tmuxSnapshot = value; publish('tmux'); });
        poll();
        timer = setInterval(poll, pollMs);
        timer.unref();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        unsubscribeTmux?.();
        unsubscribeTmux = undefined;
        clearInterval(timer);
        timer = undefined;
      };
    },
  };
}
