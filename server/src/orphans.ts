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
import os from 'node:os';
import path from 'node:path';
import { AGENTS, getAgent } from './agents/index.js';
import { isSessionId, runTmux } from './tmux/commands.js';
import { isTmuxServerAbsent, tmuxFormat } from './tmux/format.js';
import {
  defaultRun, parseAgentProcs, parsePaneMembership, findOrphans,
  takeoverSessionName, sanitizeSessionName, freeSessionName, isShell, lsofCwd, isSessionUuid, normTty,
} from './agents/scanUtils.js';
import type { AgentDriver } from './agents/index.js';
import type { AgentProcess, RunCommand } from './agents/scanUtils.js';
import type { TmuxPane, TmuxSession, TmuxWindow } from './tmux/commands.js';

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
}
interface OrphanCommands {
  listSessions(): Promise<TmuxSession[]>;
  newSession(name: string, cwd?: string | null, command?: string | null): Promise<string>;
  listWindows(sessionId: string): Promise<TmuxWindow[]>;
  newWindow(sessionId: string, cwd?: string | null, name?: string | null, command?: string | null): Promise<string>;
  listPanes(windowId: string): Promise<TmuxPane[]>;
}
interface ScanOptions {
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
  scanFn?: ScanFunction;
  scanOpts?: ScanOptions;
  killProc?: (pid: number, signal: NodeJS.Signals) => unknown;
  delay?: (milliseconds: number) => Promise<unknown>;
  pollTries?: number;
  pollMs?: number;
}
interface TakeoverInput {
  pid?: unknown;
  sessionId?: unknown;
  target?: unknown;
  kill?: boolean;
  name?: unknown;
}
export interface TakeoverResult {
  error?: string;
  status?: number;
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

// Take over an orphan: spawn the agent's `resume <sessionId>` in a fresh tmux session (target.mode 'new')
// or a new window of an existing session ('window'), so handmux can steer the continued conversation.
// Everything is re-verified server-side — the client's pid/sessionId are inputs to a fresh scan, never
// trusted directly. The original process is SIGTERM'd only AFTER the resumed agent is confirmed up
// (foreground command is no longer the shell) AND re-confirmed still the same orphan (guards pid reuse):
// `<agent> resume` appends to the SAME session file with no OS lock (verified for Claude), so two live
// writers corrupt history — killing guarantees a single writer. Injectable deps make it unit-testable.
export async function takeoverOrphan(
  {
    commands, scanFn = scanOrphans, scanOpts = {},
    killProc = (pid, sig) => process.kill(pid, sig),
    delay = (ms) => new Promise((r) => setTimeout(r, ms)),
    pollTries = 16, pollMs = 400,
  }: TakeoverDependencies,
  { pid, sessionId, target = { mode: 'new' }, kill = true, name: wantName }: TakeoverInput = {},
): Promise<TakeoverResult> {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return { error: 'bad pid', status: 400 };
  // Both agents use UUID session ids; validate up front (takeover types the id into a shell via send-keys).
  if (!isSessionUuid(sessionId)) return { error: 'bad session id', status: 400 };

  const { tmuxMembership: _displayOnly, ...fresh } = scanOpts;
  const scan = async () => {
    try { return await scanFn(fresh); }
    catch { return null; }
  };
  const before = await scan();
  if (!before) return { error: 'Cannot verify terminal membership. Try again.', status: 503 };
  const o = before.find((x) => x.pid === pid);
  if (!o) return { error: 'gone', status: 409 };            // no longer a live orphan
  if (o.sessionId !== sessionId) return { error: 'session changed', status: 409 };
  if (!o.cwd) return { error: 'no cwd', status: 409 };
  const agent = orphanAgent(o.agent);
  if (!agent) return { error: 'unknown agent', status: 409 };
  const cmd = agent.sessions.managedResumeCmd
    ? agent.sessions.managedResumeCmd(sessionId)
    : agent.sessions.resumeArgs(sessionId).join(' ');

  let sid: string;
  let wid: string | undefined;
  let name: string | null = null; // the target session NAME — returned so the client can bind it into its session list
  const targetRecord = record(target) || { mode: 'new' };
  if (targetRecord.mode === 'window') {
    if (!isSessionId(targetRecord.session)) return { error: 'bad target session', status: 400 };
    sid = targetRecord.session;
    name = (await commands.listSessions()).find((s) => s.id === sid)?.name || null;
    wid = await commands.newWindow(sid, o.cwd, agent.procName, cmd);
  } else {
    const existing = new Set((await commands.listSessions()).map((s) => s.name));
    // Honour a user-typed name (sanitized to tmux rules, deduped with a numeric suffix); fall back to the
    // generated `<prefix>-<dir>-<n>` when the client sent nothing.
    const wanted = sanitizeSessionName(wantName);
    if (wanted) {
      name = freeSessionName(wanted, existing);
    } else {
      for (let i = 1; i < 1000 && !name; i++) {
        const cand = takeoverSessionName(o.cwdLabel, i, agent.takeoverPrefix);
        if (!existing.has(cand)) name = cand;
      }
    }
    if (!name) return { error: 'no free session name', status: 409 };
    sid = await commands.newSession(name, o.cwd, cmd);
    wid = (await commands.listWindows(sid))[0]?.id;
  }

  if (!wid) return {
    error: 'created window unavailable', status: 500, session: sid, name,
  };
  let up = false;
  let pane = null;
  for (let i = 0; i < pollTries && !up; i++) {
    await delay(pollMs);
    try {
      const p = (await commands.listPanes(wid))[0];
      if (p) { pane = p.id; if (!isShell(p.command)) up = true; }
    } catch { /* window/pane not ready yet */ }
  }

  let killed = false;
  if (kill && up) {
    const still = (await scan())?.find((x) => x.pid === pid && x.sessionId === sessionId);
    if (still) { try { killProc(pid, 'SIGTERM'); killed = true; } catch { /* already exited */ } }
  }
  // claudeUp kept in the response for back-compat with the existing web client; agentUp is the neutral name.
  return { session: sid, name, window: wid, pane, agentUp: up, claudeUp: up, killed, agent: agent.id };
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
  tmuxSockets = [], listManagedPanes, tmuxMembership, ...dirOverrides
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
    const agent = orphanAgent(o.agent);
    if (!agent) continue;
    const cwd = await lsofCwd(run, o.pid);
    const override = dirOverrides[agent.sessions.dirOptKey];
    const dir = typeof override === 'string' && override ? override : agent.sessions.dir(home);
    const meta = cwd ? await agent.sessions.resolve(dir, cwd, { busyMs, now }) : {};
    const cwdLabel = cwd ? path.basename(cwd) : '';
    results.push({
      pid: o.pid,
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
