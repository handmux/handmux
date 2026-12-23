// Detect "orphan" coding-agent sessions: a `claude`/`codex`/… process running on this host that is NOT
// inside a tmux pane, so handmux can't see or steer it. We can't migrate a live process into tmux (reptyr
// needs Linux ptrace+/proc — out on macOS — and breaks on multithreaded Node + child processes), so instead
// we surface these in the Inbox and offer a "takeover": spawn the agent's `resume` command in a fresh tmux
// pane (the agent's own persistence continues the conversation), then optionally kill the original.
//
// Detection is process-based, NOT a scan of the agents' session history (which is unbounded and can't tell
// a live session from a dead one). Cost scales with the number of LIVE agent processes only.
//
// tmux membership is decided by TTY/PPID match against `tmux list-panes`, NOT by reading the process
// environment: on macOS `ps eww` can't read another process's env (SIP), so `$TMUX` is a false signal.
// A proc whose controlling tty is one of tmux's pane ttys (or whose parent is a pane's shell) is in tmux;
// anything else with a real tty is an orphan.
//
// This module is now the agent-AGNOSTIC engine: which processes count, where a cwd's session lives, and how
// to resume it all come from the driver descriptors in ./agents (parseAgentProcs tags each proc with its
// agent; scan/takeover dispatch through getAgent). The pure parse/file helpers live in ./agents/scanUtils.
import { withHistoryCommand, type HistoryService } from './agent-runtime/agentHistory.js';
import { lstat } from 'node:fs/promises';
import os from 'node:os';
import { readBeforeAbort } from './readBeforeAbort.js';
import { assertRequestAuthority } from './requestAuthority.js';
import path from 'node:path';
import { AGENTS, getAgent } from './agents/index.js';
import { isSessionId, isValidSessionName, runTmux } from './tmux/commands.js';
import { isTmuxServerAbsent, tmuxFormat } from './tmux/format.js';
import {
  defaultRun, firstCwd, readHead, readTail, parseAgentProcs, parsePaneMembership, findOrphans,
  takeoverSessionName, isShell, lsofCwd, isSessionUuid, normTty,
} from './agents/scanUtils.js';
import type { AgentDriver } from './agents/index.js';
import type { AgentProcess, RunCommand } from './agents/scanUtils.js';
import type { TmuxSession, launchAgentPane, readAgentLaunchPane } from './tmux/commands.js';
import { resolveAgentIdentity, type ForegroundProcessIdentity, type ProcessContext } from './agent-runtime/adapter.js';
import { selectManagedCodexForeground } from './agents/codexProcessFamily.js';
import { createLocalAgentProcessContext } from './agent-runtime/tmuxRuntime.js';

interface OrphanCandidate extends Partial<AgentProcess> {
  pid: number;
  sessionId?: string | null;
  cwd?: string;
  cwdLabel?: string;
}
export interface OrphanScanResult {
  pid: number;
  agent: string;
  agentLabel: string;
  cwd: string;
  cwdLabel: string;
  suggestedName: string;
  sessionId: string | null;
  state: 'busy' | 'idle' | 'unknown';
  snippet: string;
  lastActivity: number;
  startedAt: number;
  processStart?: number;
  manual?: true;
  tty?: string;
}
interface OrphanCommands {
  listSessions(): Promise<TmuxSession[]>;
  launchAgentPane: typeof launchAgentPane;
  readAgentLaunchPane: typeof readAgentLaunchPane;
}
interface ScanOptions {
  pid?: number;
  run?: RunCommand;
  home?: string;
  busyMs?: number;
  now?: () => number;
  agents?: readonly AgentDriver[];
  projectsDir?: string;
  sessionsDir?: string;
  /** Additional tmux server sockets whose panes should count as managed too. */
  tmuxSockets?: readonly string[];
  // Display only. Takeover always obtains fresh membership independently.
  tmuxMembership?: () => Promise<readonly [string, string][]>;
  listManagedPanes?: () => Promise<readonly { tty?: string; foregroundPid?: number; availability?: 'unknown' }[]>;
  [key: string]: unknown;
}
type ScanFunction = (options?: ScanOptions) => Promise<OrphanCandidate[]>;
interface TakeoverDependencies {
  commands: OrphanCommands;
  agentHistory?: HistoryService | undefined;
  signal?: AbortSignal;
  sessionForWrite?: (id: string, expected: unknown) => Promise<TmuxSession | null>;
  scanFn?: ScanFunction;
  processContext?: ProcessContext;
  scanOpts?: ScanOptions;
  killProc?: (pid: number, signal: NodeJS.Signals) => unknown;
  delay?: (milliseconds: number) => Promise<unknown>;
  pollTries?: number;
  pollMs?: number;
}
interface TakeoverInput {
  pid?: unknown;
  processStart?: unknown;
  sessionId?: unknown;
  target?: unknown;
  kill?: unknown;
  manual?: unknown;
  agent?: unknown;
  cwd?: unknown;
  name?: unknown;
}
export interface TakeoverResult {
  error?: string;
  status?: number;
  code?: string;
  session?: string;
  name?: string | null;
  window?: string;
  pane?: string | null;
  agentUp?: boolean;
  claudeUp?: boolean;
  killed?: boolean;
  agent?: string;
}
const record = (value: unknown): Record<string, unknown> | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
);

// Orphan candidates created before multi-Agent scanning had no `agent` field and were necessarily Claude.
// Preserve only that absent-field format default; an explicit unknown id must still fail closed.
function orphanAgent(id: unknown): AgentDriver | null {
  return id === undefined ? getAgent('claude') : getAgent(id);
}

// Back-compat re-exports: these were originally defined here and are imported by tests and callers by this
// path. They're all agent-agnostic (or Claude's, kept as the default) and now live in scanUtils / claude.
export {
  parsePaneMembership, findOrphans, encodeProjectDir, isSessionUuid,
  lastUserSnippet, etimeToMs, takeoverSessionName,
  resolveEncodedDirSession as resolveSession,
} from './agents/scanUtils.js';
export { projectsDir as defaultProjectsDir } from './agents/claude.js';

// Parse `ps …` to LIVE Claude CLI procs only — the original Claude-specific helper, kept for the tests.
// The general engine uses parseAgentProcs(psOut, AGENTS) directly.
export function parseClaudeProcs(psOut: unknown): AgentProcess[] {
  const agent = getAgent('claude');
  return agent ? parseAgentProcs(psOut, [agent]) : [];
}

function sourceEvidence(agent: AgentDriver, cwd: string, opts: ScanOptions) {
  const home = opts.home ?? os.homedir();
  const override = opts[agent.sessions.dirOptKey];
  const dir = typeof override === 'string' && override ? override : agent.sessions.dir(home);
  return { cwd, dir, home, run: opts.run ?? defaultRun };
}

async function verifySource(
  agent: AgentDriver, pid: number, evidence: ReturnType<typeof sourceEvidence>,
  context: ProcessContext, process: ForegroundProcessIdentity, tty?: string,
) {
  if (!process.startedAt || process.pid !== pid) return null;
  const session = await agent.sessions.sourceSession({ ...evidence, process });
  if (!session) return null;
  // An open conversation alone does not prove the process is interactive.
  if (session === 'manual' || !session.interactiveRegistration) {
    if (!tty) return null;
    const group = await context.inspectForegroundGroupFresh?.({ tty });
    const current = group?.find(row => row.pid === pid && row.startedAt === process.startedAt);
    if (!current || normTty(current.tty) !== normTty(tty) || !agent.sessions.interactiveSource(current, session !== 'manual')) return null;
  }
  const live = await context.inspectProcess?.(pid);
  return live?.pid === pid && live.startedAt === process.startedAt ? session : null;
}

async function sourceActivity(file: string, { now = Date.now, busyMs = 8000 }: ScanOptions) {
  const info = await lstat(file);
  if (!info.isFile()) return null;
  return { lastActivity: Math.round(info.mtimeMs), state: now() - info.mtimeMs < busyMs ? 'busy' as const : 'idle' as const };
}

// Only an opened sheet needs the exact native conversation. Never display the
// newest file in a directory as evidence about one particular process.
export async function previewOrphan(pid: number, opts: ScanOptions, history?: HistoryService): Promise<OrphanScanResult[]> {
  const { tmuxMembership: _displayOnly, ...fresh } = opts;
  const [row] = await scanOrphans({ ...fresh, pid });
  const agent = row && getAgent(row.agent);
  if (!agent || !row?.cwd) return [];
  const context = createLocalAgentProcessContext({ batchTerminals: false });
  const process = await context.inspectProcess?.(pid);
  if (!process?.startedAt) return [];
  const { tty, ...preview } = row;
  const session = await verifySource(agent, pid, sourceEvidence(agent, row.cwd, opts), context, process, tty);
  if (session === 'manual') {
    return history?.supports(agent.id) ? [{ ...preview, manual: true, processStart: process.startedAt }] : [];
  }
  if (!session) return [];
  const { sessionId, file } = session;
  const activity = await sourceActivity(file, opts);
  if (!activity || firstCwd(await readHead(file)) !== row.cwd) return [];
  return [{
    ...preview, sessionId, processStart: process.startedAt, snippet: agent.sessions.snippet(await readTail(file)),
    ...activity,
  }];
}

// Take over an orphan: spawn the agent's `resume <sessionId>` in a fresh tmux session (target.mode 'new')
// or a new window of an existing session ('window'), so handmux can steer the continued conversation.
// Everything is re-verified server-side — the client's pid/sessionId are inputs to a fresh scan, never
// trusted directly. The original process is SIGTERM'd only AFTER the resumed agent is confirmed up
// (launch pane and exact native conversation verified) AND re-confirmed still the same orphan:
// `<agent> resume` appends to the SAME session file with no OS lock (verified for Claude), so two live
// writers corrupt history — killing guarantees a single writer. Injectable deps make it unit-testable.
export async function takeoverOrphan(
  {
    commands, agentHistory, sessionForWrite, scanFn = scanOrphans, scanOpts = {}, signal,
    processContext = createLocalAgentProcessContext({
      batchTerminals: false,
      selectForeground: selectManagedCodexForeground(scanOpts.home ?? os.homedir()),
      ...(scanOpts.run && { run: scanOpts.run }),
    }),
    killProc = (pid, sig) => process.kill(pid, sig),
    delay = (ms) => new Promise((r) => setTimeout(r, ms)),
    pollTries = 16, pollMs = 400,
  }: TakeoverDependencies,
  { pid, processStart, sessionId, target = { mode: 'new' }, kill, name: wantName, manual = false, agent: expectedAgent, cwd: expectedCwd }: TakeoverInput = {},
): Promise<TakeoverResult> {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return { error: 'bad pid', status: 400 };
  // Both agents use UUID session ids; validate up front (takeover types the id into a shell via send-keys).
  if (!isSessionUuid(sessionId)) return { error: 'bad session id', status: 400 };

  if (typeof manual !== 'boolean' || (manual && (kill !== true || typeof processStart !== 'number'))) {
    return { error: 'Explicit handoff confirmation required', code: 'ORPHAN_SOURCE_UNVERIFIED', status: 400 };
  }

  // Only pre-picker clients may omit the target. Never reinterpret a bad selection as creation.
  const destination = record(target);
  const windowTarget = destination?.mode === 'window' && isSessionId(destination.session)
    ? { session: destination.session, expected: destination.expected } : null;
  const freshTarget = destination?.mode === 'new' && !('session' in destination) && !('expected' in destination);
  if (!freshTarget && !windowTarget) {
    return { error: 'bad takeover target', code: 'ORPHAN_TARGET_INVALID', status: 400 };
  }

  if (freshTarget && wantName !== undefined && wantName !== '' && !isValidSessionName(wantName)) {
    return { error: 'bad session name', code: 'ORPHAN_NAME_INVALID', status: 400 };
  }

  const { tmuxMembership: _displayOnly, ...fresh } = scanOpts;
  // One budget for all checks, shorter than the browser's 15s deadline. Never
  // race a write: if a creation was dispatched we must retain its receipt.
  const timeout = AbortSignal.timeout(10_000);
  const deadline = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const check = <T>(read: () => Promise<T> | undefined, fallback: T) =>
    readBeforeAbort(deadline, () => read() ?? Promise.resolve(fallback)).catch(() => fallback);
  const scan = () => check(() => scanFn({ ...fresh, pid }), null);
  const before = await scan();
  if (!before) return { error: 'Cannot verify terminal membership. Try again.', status: 503 };
  const o = before.find((x) => x.pid === pid);
  if (!o) return { error: 'gone', status: 409 };            // no longer a live orphan
  if (!o.cwd) return { error: 'no cwd', status: 409 };
  const agent = orphanAgent(o.agent);
  if (!agent) return { error: 'unknown agent', status: 409 };
  const evidence = { ...sourceEvidence(agent, o.cwd, scanOpts), sessionId };
  // Manual selection authorizes a replacement only while the source still has no native association.
  // A known conversation must always use the exact, idle automatic handoff.
  const source = await check(() => processContext.inspectProcess?.(pid), null);
  const sourceVerified = (stage: 'launch' | 'terminate') => check(async () => {
    if (!source?.startedAt || (processStart !== undefined && processStart !== source.startedAt)) return false;
    if (manual && stage === 'launch') {
      const current = (await scan())?.find(row => row.pid === pid);
      if (!current || current.agent !== o.agent || current.cwd !== o.cwd || current.tty !== o.tty) return false;
    }
    const session = await verifySource(agent, pid, evidence, processContext, source, o.tty);
    if (session === 'manual') return manual;
    if (manual || session?.sessionId !== sessionId) return false;
    // Both processes write this file after launch. Only before launch can recent
    // activity indicate that the original is no longer idle.
    return stage === 'terminate' || (await sourceActivity(session.file, scanOpts))?.state === 'idle';
  }, false);
  const unverified = { error: 'Cannot verify original conversation', code: 'ORPHAN_SOURCE_UNVERIFIED', status: 409 };
  if (manual && (o.agent !== expectedAgent || expectedAgent !== agent.id || expectedCwd !== o.cwd || !o.tty)) return unverified;
  const cmd = manual ? '' : agent.sessions.managedResumeCmd
    ? agent.sessions.managedResumeCmd(sessionId)
    : agent.sessions.resumeArgs(sessionId).join(' ');

  const stale = { error: 'terminal changed', code: 'ORPHAN_TARGET_INVALID', status: 409 };
  const taken = { error: 'session name already in use', code: 'ORPHAN_NAME_TAKEN', status: 409 };
  let created: Awaited<ReturnType<typeof launchAgentPane>> | undefined;
  const cwd = o.cwd;
  const launch = (destination: TmuxSession | string) => withHistoryCommand(
    agentHistory, manual ? { agentId: agent.id, sessionId } : undefined, cwd, cmd,
    windowTarget ? { tmuxSession: windowTarget.session } : 'tmux',
    async (command, dispatch) => {
      if (!await sourceVerified('launch') || deadline.aborted) return undefined;
      assertRequestAuthority();
      if (!dispatch) return commands.launchAgentPane(destination, cwd, agent.procName, command);
      // A duplicate name never reached command dispatch and can safely release the reservation.
      return commands.launchAgentPane(destination, cwd, agent.procName, command, undefined, () => {
        deadline.throwIfAborted();
        assertRequestAuthority();
        dispatch();
      });
    }, deadline,
  );
  if (windowTarget) {
    const expected = record(windowTarget.expected);
    if (!expected?.epoch || expected.backend !== undefined) return stale;
    const verified = await check(() => sessionForWrite?.(windowTarget.session, windowTarget.expected), null);
    if (!verified || verified.projectOwned || verified.id !== windowTarget.session || !verified.epoch) return stale;
    try {
      created = await launch(verified);
      if (!created) return unverified;
    } catch (error) {
      if (error instanceof Error && /Session target changed|can't find session:/.test(error.message)) return stale;
      throw error;
    }
  } else {
    const sessions = await check(() => commands.listSessions(), null);
    if (!sessions) return { error: 'Cannot verify available terminals. Try again.', status: 503 };
    const existing = new Set(sessions.map((s) => s.name));
    const explicit = typeof wantName === 'string' ? wantName : '';
    for (let i = 1; i < 1000; i++) {
      const candidate = explicit || takeoverSessionName(o.cwdLabel, i, agent.takeoverPrefix);
      if (!existing.has(candidate)) {
        try {
          created = await launch(candidate);
          if (!created) return unverified;
          break;
        } catch (error) {
          // Only a definite new-session collision is safe to retry. A later failure may have launched the agent.
          if (!(error instanceof Error) || error.message.trim() !== `duplicate session: ${candidate}`) throw error;
        }
      }
      if (explicit) return taken;
    }
    if (!created) return taken;
  }
  const { session, name, window, pane } = created;
  let generation: ForegroundProcessIdentity | null = null;
  const isRunning = async (recheck = false) => {
    const live = await commands.readAgentLaunchPane(created);
    if (!live) return null;
    if (isShell(live.command)) return false;
    const details = {
      sessionName: name, sessionId: session, windowId: window, windowName: agent.procName,
      paneId: pane, currentCommand: live.command, tty: live.tty,
    };
    // Resolve launchers and the process generation from the same fresh foreground evidence.
    const foreground = processContext.inspectForegroundFresh?.(details).catch(() => null);
    const identity = await resolveAgentIdentity(details, AGENTS, {
      inspectForeground: async () => foreground ?? null,
      ...(processContext.inspectForegroundGroupFresh ? { inspectForegroundGroup: processContext.inspectForegroundGroupFresh } : {}),
    });
    if (identity.kind !== 'matched' || identity.adapter.id !== agent.id) return false;
    const current = identity.process ?? await foreground;
    if (!current?.startedAt || current.pid === pid || !await agent.sessions.verifyHandoff({
      ...evidence, process: current, target: { pane, context: processContext },
    })) return false;
    if (!recheck) generation = current;
    return generation?.pid === current.pid && generation.startedAt === current.startedAt && generation.tty === current.tty;
  };
  let up = false;
  for (let i = 0; i < pollTries && !up && !deadline.aborted; i++) {
    await delay(pollMs);
    const running = await check(() => isRunning(), false);
    if (running === null) return stale;
    up = running;
  }

  let killed = false;
  if (kill !== false && up) {
    const still = (await scan())?.find(x => x.pid === pid && x.agent === o.agent);
    const running = await check(() => isRunning(true), false);
    if (running === null) return stale;
    if (still?.cwd === o.cwd && still.tty === o.tty && running && await sourceVerified('terminate') && !deadline.aborted) {
      assertRequestAuthority();
      try { killProc(pid, 'SIGTERM'); killed = true; } catch { /* already exited */ }
    }
  }
  return { session, name, window, pane, agentUp: up, claudeUp: up, killed, agent: agent.id };
}

// The general process helper flattens command errors to empty output. For membership,
// only a positive "no server" response is equivalent to an empty tmux inventory.
async function tmuxEvidence<T>(read: () => Promise<T>, absent: T): Promise<T> {
  try { return await read(); }
  catch (error) {
    if (error instanceof Error && isTmuxServerAbsent(error.message)) return absent;
    throw error;
  }
}

const runOrphanCommand: RunCommand = (cmd, args) =>
  cmd === 'tmux' ? runTmux(args) : defaultRun(cmd, args);

// Empty process evidence or partial membership must fail the entire observation.
// `projectsDir`/`sessionsDir` override a
// specific agent's session dir (each driver declares which option key it reads — used by tests and the
// server, which pin the dir off the resolved $HOME).
export async function scanOrphans({
  run = runOrphanCommand, home = os.homedir(), busyMs = 8000, now = Date.now, agents = AGENTS,
  pid, tmuxSockets = [], listManagedPanes, tmuxMembership, ...dirOverrides
}: ScanOptions = {}): Promise<OrphanScanResult[]> {
  if (!agents.length) return [];
  const tmuxArgs = ['list-panes', '-a', '-F', tmuxFormat(['pane_tty', 'pane_pid'])];
  const extraSockets = [...new Set(tmuxSockets.filter((socket): socket is string => (
    typeof socket === 'string' && socket.length > 0
  )))];
  const [managedPanes, psOut, membershipRows, ...tmuxOutputs] = await Promise.all([
    listManagedPanes?.() ?? [],
    run('ps', ['-Ao', 'pid=,ppid=,stat=,etime=,tty=,args=']),
    tmuxMembership ? tmuxEvidence(tmuxMembership, []) : [],
    ...(tmuxMembership ? [] : [tmuxEvidence(() => run('tmux', tmuxArgs), '')]),
    ...extraSockets.map((socket) => tmuxEvidence(() => run('tmux', ['-S', socket, ...tmuxArgs]), '')),
  ]);
  if (!psOut.trim() || managedPanes.some(pane => pane.availability === 'unknown')) {
    throw new Error('Incomplete terminal membership');
  }
  // Each tmux invocation may end with a newline. Parse outputs separately so joining them cannot
  // manufacture an empty row that the q-escaped parser would reject.
  const membership = { ttys: new Set<string>(), pids: new Set<number>() };
  for (const [tty, pid] of membershipRows ?? []) {
    if (tty) membership.ttys.add(normTty(tty));
    if (Number(pid) > 0) membership.pids.add(Number(pid));
  }
  for (const output of tmuxOutputs) {
    const part = parsePaneMembership(output);
    for (const tty of part.ttys) membership.ttys.add(tty);
    for (const pid of part.pids) membership.pids.add(pid);
  }
  for (const pane of managedPanes) {
    const tty = normTty(pane.tty);
    if (tty) membership.ttys.add(tty);
    if (pane.foregroundPid !== undefined) membership.pids.add(pane.foregroundPid);
  }
  const orphans = findOrphans(parseAgentProcs(psOut, agents), membership);
  const results: OrphanScanResult[] = [];
  for (const o of orphans) {
    if (pid !== undefined && pid !== o.pid) continue;
    const agent = orphanAgent(o.agent);
    if (!agent) continue;
    const cwd = await lsofCwd(run, o.pid);
    const override = dirOverrides[agent.sessions.dirOptKey];
    const dir = typeof override === 'string' && override ? override : agent.sessions.dir(home);
    const meta = cwd && pid === undefined ? await agent.sessions.resolve(dir, cwd, { busyMs, now }) : {};
    const cwdLabel = cwd ? path.basename(cwd) : '';
    results.push({
      pid: o.pid,
      ...(pid !== undefined ? { tty: o.tty } : {}),
      agent: agent.id,
      agentLabel: agent.label,
      cwd: cwd || '',
      cwdLabel,
      // Default name the takeover sheet prefills (the same `<prefix>-<dir>-1` the server would auto-pick).
      suggestedName: takeoverSessionName(cwdLabel, 1, agent.takeoverPrefix),
      sessionId: meta.sessionId || null,
      state: meta.state || 'unknown',
      snippet: meta.snippet || '',
      lastActivity: meta.lastActivity || 0,
      startedAt: o.etimeMs ? Math.round(now() - o.etimeMs) : 0,
    });
  }
  return results;
}
