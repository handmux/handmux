import { nativeTerminalLaunch } from './nativeTerminalLaunch.js';
// Codex process/session discovery. App Server owns chat, approvals, stopping, inbox state and exact thread
// identity; plain Codex is identified only as a live process until the user opts into managed mode.
import path from 'node:path';
import type { HandoffEvidence, HandoffTarget } from './index.js';
import { sameIdentity, verifyManagedCodexProcessFamily } from './codexProcessFamily.js';
import { codexAppSocketPath } from '../cli/codexManaged.js';
import { probeSharedCodexRoot } from '../cli/codexPaneRelay.js';
import os from 'node:os';
import { promises as fsp } from 'node:fs';
import { readHead, readTail, firstCwd, isSessionUuid } from './scanUtils.js';
import { resolveByExecutable, executableBasename } from './processIdentity.js';
import {
  createCodexTranscriptParser, isCodexSyntheticUserText, parseCodexTranscript,
} from '../codexTranscriptParse.js';
import type { ResolvedAgentSession, RunCommand } from './scanUtils.js';
import type {
  ExecutableVerdict,
  ProcessPane,
  ResolveExecutableOptions,
} from './processIdentity.js';
import type { LivePane, ProcessContext } from '../agent-runtime/adapter.js';

type IdentityOptions = Partial<Omit<ResolveExecutableOptions, 'candidate' | 'normalized' | 'matches'>>;
interface JsonRecord { [key: string]: unknown }
interface RolloutFile { file: string; name: string; mtime: number }
interface ResolveCodexOptions { busyMs?: number; now?: () => number }
export type ResolvedCodexSession = ResolvedAgentSession & { file: string };
const isRecord = (value: unknown): value is JsonRecord => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

export const sessionsDir = (home = os.homedir()): string => path.join(home, '.codex', 'sessions');

// A Codex rollout file is `rollout-<ISO-ish timestamp>-<uuid>.jsonl`; the session id Codex's `resume` wants
// is that trailing uuid. Pull it out of the basename.
export function rolloutSessionId(name: unknown): string | null {
  const m = String(name).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
  return m?.[1] || null;
}

// Last user turn out of a Codex rollout tail, for a recognizable one-line label. Codex records turns as
// response_item messages: {payload:{type:'message',role:'user',content:[{type:'input_text',text}]}} (and a
// flatter {type:'message',role:'user',...} in some versions). Skips the synthetic context turns Codex
// injects (including repository instructions after a resume). Best-effort → '' on miss.
export function codexUserSnippet(tailText: unknown, max = 80): string {
  const rows = String(tailText).split('\n');
  for (let i = rows.length - 1; i >= 0; i--) {
    const line = rows[i]?.trim() ?? '';
    if (!line || line[0] !== '{') continue;
    let data: unknown;
    try { data = JSON.parse(line); } catch { continue; }
    if (!isRecord(data)) continue;
    const payload = isRecord(data.payload) ? data.payload : null;
    const msg = payload?.type === 'message' ? payload
      : data.type === 'message' ? data : null;
    if (!msg || msg.role !== 'user') continue;
    const c = msg.content;
    let text = '';
    if (typeof c === 'string') text = c;
    else if (Array.isArray(c)) text = c
      .filter((block): block is JsonRecord => isRecord(block)
        && (block.type === 'input_text' || block.type === 'text'))
      .map((block) => typeof block.text === 'string' ? block.text : '')
      .join(' ');
    if (!text || isCodexSyntheticUserText(text)) continue;
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    return text.length > max ? `${text.slice(0, max)}…` : text;
  }
  return '';
}

// The npm-installed Codex launcher leaves `node` as tmux's pane_current_command. Never accept that
// ambiguous name by itself: prove a foreground process on the same TTY has a real executable named
// `codex` from a Codex path, then normalize the pane to the canonical agent name.
export async function resolveCodexComms<T extends ProcessPane>(
  panes: T[],
  run: RunCommand,
  verdicts: Map<string, ExecutableVerdict> = new Map(),
  opts: IdentityOptions = {},
): Promise<T[]> {
  return resolveByExecutable(panes, run, verdicts, {
    candidate: (cmd) => cmd === 'node',
    normalized: 'codex',
    matches: (exe) => /^codex(?:\.exe)?$/i.test(executableBasename(exe)) && /codex/i.test(exe),
    ...opts,
  });
}

// Walk the date-nested sessions tree (…/YYYY/MM/DD/rollout-*.jsonl) newest-first and collect up to `limit`
// rollout files with their mtimes. Unlike Claude's flat encoded-cwd dir, Codex partitions by date, so we
// descend year→month→day in descending name order and stop once we have enough — the newest sessions are
// always in the latest date dir, so a live orphan's session is found without reading the whole history.
async function recentRollouts(dir: string, limit = 80): Promise<RolloutFile[]> {
  const out: RolloutFile[] = [];
  async function descend(d: string, depth: number): Promise<void> {
    if (out.length >= limit) return;
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    if (depth < 3) {
      const subdirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse();
      for (const name of subdirs) { if (out.length >= limit) break; await descend(path.join(d, name), depth + 1); }
      return;
    }
    const files = entries.filter((e) => e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl'));
    for (const f of files) {
      try { out.push({ file: path.join(d, f.name), name: f.name, mtime: (await fsp.stat(path.join(d, f.name))).mtimeMs }); } catch { /* gone */ }
    }
  }
  await descend(dir, 0);
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, limit);
}

// Resolve one known App Server thread id to its exact rollout. This never falls back by cwd: several
// Codex panes can share a project, while the UUID suffix is the durable one-to-one session identity.
const ROLLOUT_PATH_CACHE_MAX = 256;
const ROLLOUT_MISS_TTL_MS = 5_000;
const rolloutPathCache = new Map<string, { file: string | null; retryAt: number }>();
export async function resolveCodexRollout(dir: string, sessionId: unknown): Promise<string | null> {
  if (!isSessionUuid(sessionId)) return null;
  const key = `${dir}\0${sessionId}`;
  const cached = rolloutPathCache.get(key);
  if (cached) {
    if (cached.file === null) {
      if (Date.now() < cached.retryAt) return null;
      rolloutPathCache.delete(key);
    } else {
      try {
        await fsp.access(cached.file);
        rolloutPathCache.delete(key);
        rolloutPathCache.set(key, cached);
        return cached.file;
      } catch { rolloutPathCache.delete(key); }
    }
  }
  const suffix = `-${sessionId}.jsonl`;
  let found: string | null = null;
  async function descend(current: string, depth: number): Promise<void> {
    if (found) return;
    let entries;
    try { entries = await fsp.readdir(current, { withFileTypes: true }); } catch { return; }
    if (depth < 3) {
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        await descend(path.join(current, entry.name), depth + 1);
        if (found) return;
      }
      return;
    }
    const match = entries.find((entry) => entry.isFile()
      && entry.name.startsWith('rollout-') && entry.name.endsWith(suffix));
    if (match) found = path.join(current, match.name);
  }
  await descend(dir, 0);
  rolloutPathCache.set(key, {
    file: found,
    retryAt: found ? Number.POSITIVE_INFINITY : Date.now() + ROLLOUT_MISS_TTL_MS,
  });
  while (rolloutPathCache.size > ROLLOUT_PATH_CACHE_MAX) {
    const oldest = rolloutPathCache.keys().next().value;
    if (oldest === undefined) break;
    rolloutPathCache.delete(oldest);
  }
  return found;
}

export async function codexSessionCwd(
  sessionId: unknown,
  dir = sessionsDir(),
): Promise<string | null> {
  const file = await resolveCodexRollout(dir, sessionId);
  if (!file) return null;
  try {
    return firstCwd(await readHead(file)) || null;
  } catch {
    return null;
  }
}

// Resolve a live orphan's cwd to its Codex session: the newest rollout whose recorded cwd matches. Same
// shape as Claude's resolver ({ sessionId, state, snippet, lastActivity }) so the orphan engine is agnostic.
export async function resolveCodexSession(
  dir: string,
  cwd: string,
  { busyMs = 8000, now = Date.now }: ResolveCodexOptions = {},
): Promise<ResolvedCodexSession | Record<string, never>> {
  const files = await recentRollouts(dir);
  for (const { file, name, mtime } of files) {
    let head;
    try { head = await readHead(file); } catch { continue; }
    if (firstCwd(head) !== cwd) continue;
    const sessionId = rolloutSessionId(name);
    if (!sessionId) continue;
    let snippet = '';
    try { snippet = codexUserSnippet(await readTail(file)); } catch { /* best effort */ }
    return { sessionId, state: now() - mtime < busyMs ? 'busy' : 'idle', snippet, lastActivity: Math.round(mtime), file };
  }
  return {};
}

// Foreground servers, batch jobs and remote clients can also own a terminal.
// Match complete tokens anywhere because CLI options may precede a subcommand.
const externalCodex = /^(?:\S*\/)?codex(?=\s|$)(?!.*\s(?:app-server|exec-server|mcp-server|remote-control|exec|e|review|--remote|--listen)(?=[=\s]|$))/;

export const codex = {
  adapterApiVersion: 1 as const,
  id: 'codex',
  label: 'Codex CLI',
  presentation: { iconId: 'codex' },
  process: {
    commands: ['codex'],
    ambiguousCommands: ['node'],
    runtimeAttach: true as const,
    verify: async (pane: LivePane, context: ProcessContext) => {
      const foreground = await context.inspectForeground(pane);
      const executable = foreground?.executable;
      if (!executable) throw new Error('Codex foreground executable is unavailable');
      return /^codex(?:\.exe)?$/i.test(executableBasename(executable)) && /codex/i.test(executable);
    },
  },
  capabilities: {
    terminalLaunch: nativeTerminalLaunch({ command: 'handmux codex', preferred: true }, 'resume', ['CODEX_HOME', 'CODEX_SQLITE_HOME']),
    cliLaunch: { apiVersion: 1 as const },
    inbox: { apiVersion: 1 as const },
    conversation: { apiVersion: 1 as const },
    conversationActivation: { apiVersion: 1 as const },
    conversationRestart: { apiVersion: 1 as const },
    conversationGoal: { apiVersion: 1 as const },
    conversationPlan: { apiVersion: 1 as const },
    conversationContext: { apiVersion: 1 as const },
    conversationPermission: { apiVersion: 1 as const },
    conversationCommands: { apiVersion: 1 as const },
    interaction: { apiVersion: 1 as const },
    sessionControl: { apiVersion: 1 as const },
    subscriptionUsage: { apiVersion: 1 as const },
  },
  procName: 'codex',
  // Ambiguous `node` launchers are normalized by resolveCodexComms only after real-executable proof.
  procNames: ['codex'],
  procMatch: externalCodex,
  takeoverPrefix: 'cx', // tmux session name prefix for a takeover (cx-<label>-<n>)
  transcript: { createParser: createCodexTranscriptParser, parse: parseCodexTranscript },
  sessions: {
    isId: isSessionUuid,
    dirOptKey: 'sessionsDir', // scanOrphans option that overrides `dir`
    dir: sessionsDir,
    resolve: (dir: string, cwd: string, opts = {}) => resolveCodexSession(dir, cwd, opts),
    async sourceSession({ process, cwd, dir, run }: HandoffEvidence) {
      const { inspectCodexRootEvidence } = await import('./codexOpenSession.js');
      const root = await inspectCodexRootEvidence(process.pid, dir, { run });
      if (root === 'unassociated') return 'manual' as const;
      return root?.cwd === cwd ? root : null;
    },
    interactiveSource({ executable, commandLine }: HandoffEvidence['process'], linked = false) {
      if (!executable || executableBasename(executable) !== 'codex' || !commandLine) return false;
      // Without a native association, allow only an unambiguous interactive invocation.
      return linked ? externalCodex.test(commandLine) : /^(?:\S*\/)?codex(?:\s+(?:--dangerously-bypass-approvals-and-sandbox|--yolo|--no-alt-screen|resume|--last|[\da-f-]{36}))*$/i.test(commandLine);
    },
    snippet: codexUserSnippet,
    async verifyHandoff({ process, cwd, sessionId, target, home }: HandoffTarget) {
      const socket = codexAppSocketPath(target.pane, home);
      if (!process.tty || !target.context.inspectForegroundGroupFresh) return false;
      const group = await target.context.inspectForegroundGroupFresh({ tty: process.tty });
      const family = verifyManagedCodexProcessFamily(group, socket);
      if (!family || !sameIdentity(process, family.tui)
        || !family.tui.commandLine?.endsWith(' resume ' + sessionId)) return false;
      return await probeSharedCodexRoot(socket, sessionId, cwd) === 'loaded';
    },
    // `codex resume <uuid>` continues the session from its rollout file.
    resumeArgs: (id: string): string[] => ['codex', 'resume', id],
    resumeCmd: (id: string): string => `codex resume ${id}`,
    managedResumeCmd: (id: string): string => `handmux codex resume ${id}`,
  },
};
