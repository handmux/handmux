import { nativeTerminalLaunch } from './nativeTerminalLaunch.js';
// The Claude Code agent driver. Everything handmux knows that is SPECIFIC to Claude Code lives here (or, for
// the hook scripts that must run standalone under ~/.claude/hooks, in ../../hooks). A driver is a plain
// descriptor the shared engine consumes; adding another agent (see codex.js) is a second descriptor, not a
// fork of the engine.
//
//   id / label     identity
//   procName       tmux #{pane_current_command} value when this agent is the pane's foreground process
//   procMatch      argv regex for the `ps` orphan scan (anchored so "vim claude.md" won't match)
//   classify       (src, payload) → { kind, msg } | null   — normalize a hook event to an inbox state
//   sessions       cwd → session resolution + the `resume` command, for orphan takeover
import path from 'node:path';
import type { HandoffEvidence, HandoffTarget } from './index.js';
import { readRegistration } from './nativeRegistration.js';
import { sameProcessStart } from './claudeNativeTail.js';
import os from 'node:os';
import { encodeProjectDir, lastUserSnippet, resolveEncodedDirSession, isSessionUuid } from './scanUtils.js';
import { resolveByExecutable, executableBasename } from './processIdentity.js';
import { createTranscriptParser, parseTranscript } from '../transcriptParse.js';
import { hookErrorMessage } from './hookEvents.js';
import type { AgentHookClassification, AgentHookKind } from './hookEvents.js';
import type { RunCommand } from './scanUtils.js';
import type {
  ExecutableVerdict,
  ProcessPane,
  ResolveExecutableOptions,
} from './processIdentity.js';
import type { ForegroundProcessIdentity, LivePane, ProcessContext } from '../agent-runtime/adapter.js';
import { createNativeProjectCliLaunch } from './nativeProjectLaunch.js';

export const createClaudeCliLaunch = () => createNativeProjectCliLaunch('claude');

type IdentityOptions = Partial<Omit<ResolveExecutableOptions, 'candidate' | 'normalized' | 'matches'>>;
type ClaudeBody = Record<string, unknown>;
// The kind language is shared with every other Hook-driven provider (see agents/hookEvents.ts); these
// aliases stay exported because the Claude readers and their callers are written against them.
export type ClaudeEventKind = AgentHookKind;
export type ClaudeClassification = AgentHookClassification;

const record = (value: unknown): ClaudeBody | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as ClaudeBody
    : null
);
const text = (value: unknown): string => typeof value === 'string' ? value : '';

// The NATIVE installer names the real binary by version (~/.local/share/claude/versions/2.1.196 —
// ~/.local/bin/claude is only a symlink to it), and tmux #{pane_current_command} follows that basename
// ("2_1_196", dots sanitized to underscores) instead of "claude". ps can't tie it: ps `comm` shows the
// process's self-set title ("claude"), which does NOT match tmux's report (verified live on a native-
// install machine). Matching any semver-shaped name would misidentify any version-named binary, so we
// corroborate with the process's REAL executable path (`lsof -d txt` on macOS, /proc/<pid>/exe on
// Linux): a pid on the pane's tty whose exe BASENAME equals tmux's version comm, and whose path carries
// "claude" — every official install layout carries it (Caskroom/claude-code@latest, .local/share/
// claude/versions, node_modules/@anthropic-ai/claude-code, …), version- and layout-proof, while a
// foreign version-named binary's path doesn't. Only then is the pane's cmd normalized to 'claude', so
// every downstream match (identity + liveness) stays exact-name. A short executable-verdict cache still
// refreshes the cheap foreground pid signature every poll: PID/TTY reuse invalidates immediately and a
// transient negative probe retries after 3s instead of poisoning the pane until server restart.
const VERSION_COMM_RE = /^\d+[._]\d+[._]\d+$/;
const CLAUDE_PATH_RE = /claude/;

export async function resolveVersionedComms<T extends ProcessPane>(
  panes: T[],
  run: RunCommand,
  verdicts: Map<string, ExecutableVerdict> = new Map(),
  opts: IdentityOptions = {},
): Promise<T[]> {
  return resolveByExecutable(panes, run, verdicts, {
    candidate: (cmd) => VERSION_COMM_RE.test(cmd),
    normalized: 'claude',
    matches: (exe, cmd) => {
      const base = executableBasename(exe);
      return (base === cmd || base === cmd.replace(/_/g, '.')) && CLAUDE_PATH_RE.test(exe);
    },
    ...opts,
  });
}

// Build the 需要你 one-liner for a PermissionRequest, from the tool it's gating on (PermissionRequest
// carries tool_name + tool_input, unlike the later permission_prompt Notification which only has an
// English message).
function permMsg(body: ClaudeBody): string {
  const t = text(body.tool_name);
  if (t === 'AskUserQuestion') {
    const toolInput = record(body.tool_input);
    const questions = toolInput?.questions;
    const question = Array.isArray(questions) ? record(questions[0]) : null;
    const prompt = text(question?.question) || text(question?.header);
    return prompt ? `需要你回答：${prompt}` : '需要你回答';
  }
  if (t === 'ExitPlanMode') return '需要你批准计划';
  return t ? `需要你授权：${t}` : '需要你';
}

// Build the 进行中 one-liner for a resume (PostToolUse after the user answered/approved), surfacing the
// choice they just made — AskUserQuestion stores it in tool_input.answers, keyed by question.
function resumeMsg(body: ClaudeBody): string {
  const toolInput = record(body.tool_input);
  const toolResponse = record(body.tool_response);
  const answers = record(toolInput?.answers) || record(toolResponse?.answers);
  if (answers) {
    const picks = Object.values(answers)
      .flatMap((value) => Array.isArray(value) ? value : [value])
      .filter(Boolean)
      .map(String)
      .join('、');
    if (picks) return `已答：${picks}`;
  }
  if (body.tool_name === 'ExitPlanMode') return '已批准计划';
  return '';
}

// Map a hook event (src + raw Claude payload) to a notification "kind". Pure — no I/O, easy to test.
//   stop                       → done       (turn finished; carries last message)
//   prompt                     → working    (UserPromptSubmit; carries the prompt)
//   end                        → end        (SessionEnd; the pane's claude is gone)
//   start                      → null       (SessionStart startup/clear/resume: (re)binds pane→session to
//                                             the NEW transcript_path — the whole point on /clear, which
//                                             starts a fresh session file. Neutral: a fresh/just-cleared
//                                             session reads as present, not 进行中, until its first prompt)
//   notify + idle_prompt       → idle       (waited ~60s; carries the notification message)
//   notify + permission_prompt → permission (blocked on a permission/选择 gate; carries the message)
//   resume                     → working    (PostToolUse on AskUserQuestion/ExitPlanMode: the user just
//                                             answered/approved → Claude is working again; un-sticks the
//                                             pane from the `permission` state its prompt left behind, and
//                                             carries the choice the user made, e.g. 已答：Red)
//   permreq                    → permission (PermissionRequest: a real prompt just appeared — fires ~6s
//                                             before the permission_prompt Notification and names the tool,
//                                             so 需要你 shows faster and says what's being asked. Verified
//                                             NOT to fire for auto-approved tools → no false 需要你 in auto)
//   compacting                 → compacting (PreCompact: context compaction started — a slow op, shown as
//                                             「压缩中」; version-gated, only paired with the clearing event)
//   compact                    → null       (PostCompact: compaction finished → clear 压缩中/进行中. null
//                                             drops the roster entry; the pane falls back to neutral present)
//   stopfail                   → error      (StopFailure: the turn ended on an API error — no Stop fires, so
//                                             this is the only signal that un-sticks the pane from 进行中)
//   anything else              → null       (ignored: auth_success, elicitation_*, etc.)
export function classifyClaude(src: unknown, rawBody: unknown = {}): ClaudeClassification | null {
  const body = record(rawBody) || {};
  if (src === 'stop') return { kind: 'done', msg: text(body.last_assistant_message) };
  if (src === 'prompt') return { kind: 'working', msg: text(body.prompt) };
  if (src === 'resume') return { kind: 'working', msg: resumeMsg(body) };
  if (src === 'permreq') return { kind: 'permission', msg: permMsg(body) };
  if (src === 'compacting') return { kind: 'compacting', msg: '' };   // PreCompact: 压缩上下文进行中
  if (src === 'compact') return null;                                 // PostCompact: done → clear 压缩中/进行中
  if (src === 'stopfail') return { kind: 'error', msg: hookErrorMessage(body) }; // turn died on an API error
  if (src === 'end') return { kind: 'end' };
  if (src === 'start') return null;                                   // SessionStart: only (re)binds pane→session
  if (src === 'notify') {
    if (body.notification_type === 'idle_prompt') return { kind: 'idle', msg: text(body.message) };
    if (body.notification_type === 'permission_prompt') return { kind: 'permission', msg: text(body.message) };
  }
  return null;
}

export const projectsDir = (home = os.homedir()): string => path.join(home, '.claude', 'projects');

async function registeredSession({ dir, process, cwd }: HandoffEvidence) {
  const row = await readRegistration(path.join(dir, '..', 'sessions', process.pid + '.json'));
  if (row?.pid !== process.pid || row.kind !== 'interactive' || row.cwd !== cwd
    || !isSessionUuid(row.sessionId) || !sameProcessStart(row.procStart, process.startedAt)) return null;
  return { interactiveRegistration: true as const, sessionId: row.sessionId, file: path.join(dir, encodeProjectDir(cwd), row.sessionId + '.jsonl') };
}

export const claude = {
  adapterApiVersion: 1 as const,
  id: 'claude',
  label: 'Claude Code',
  presentation: { iconId: 'claude' },
  process: {
    commands: ['claude', 'claude.exe'],
    ambiguousCommand: (command: string) => VERSION_COMM_RE.test(command),
    verify: async (pane: LivePane, context: ProcessContext) => {
      const executable = (await context.inspectForeground(pane))?.executable;
      // A version-shaped command is ambiguous by definition. Missing lsof/proc evidence is a transient
      // unknown result, not affirmative proof that the previously identified Claude process exited.
      if (!executable) throw new Error('Claude foreground executable is unavailable');
      const base = executableBasename(executable);
      return (base === pane.currentCommand || base === pane.currentCommand.replace(/_/g, '.'))
        && CLAUDE_PATH_RE.test(executable);
    },
  },
  capabilities: {
    terminalLaunch: nativeTerminalLaunch({ command: 'claude', legacyCommand: 'claude --continue' }, '--resume', ['CLAUDE_CONFIG_DIR']),
    cliLaunch: { apiVersion: 1 as const },
    inbox: { apiVersion: 1 as const },
    conversation: { apiVersion: 1 as const, experimental: true },
    interaction: { apiVersion: 1 as const },
    subscriptionUsage: { apiVersion: 1 as const },
  },
  procName: 'claude',
  // Which tmux #{pane_current_command} values mean "this agent is still the pane's foreground app" (inbox
  // liveness). Claude sets its process title to "claude", and npm installs run the native binary as
  // "claude.exe", so an exact name match is right — for native-install machines (whose comm is the VERSION
  // string) resolveVersionedComms below normalizes the cmd back to 'claude' at ingest, keeping every match
  // here exact-name.
  procNames: ['claude', 'claude.exe'],
  // The `claude` CLI sets its process title to "claude" (verified via ps): match the program token at the
  // start of argv — bare "claude", "claude --continue", or an absolute path ending in /claude. Anchored so
  // "vim claude.js" / "node build/claude.js" don't match.
  procMatch: /^(\S*\/)?claude(\s|$)/,
  takeoverPrefix: 'cc', // tmux session name prefix for a takeover (cc-<label>-<n>)
  classify: classifyClaude,
  transcript: { createParser: createTranscriptParser, parse: parseTranscript },
  sessions: {
    isId: isSessionUuid,
    dirOptKey: 'projectsDir', // scanOrphans option that overrides `dir` (back-compat + tests)
    dir: projectsDir,
    // Resolve a cwd to its Claude session within `dir`: newest jsonl in the encoded project dir whose
    // recorded cwd matches. Layout: ~/.claude/projects/<enc-cwd>/<uuid>.jsonl.
    resolve: (dir: string, cwd: string, opts = {}) => resolveEncodedDirSession(dir, cwd, opts),
    async sourceSession(evidence: HandoffEvidence) {
      try { return await registeredSession(evidence); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'manual' as const;
        throw error;
      }
    },
    interactiveSource({ executable, commandLine }: ForegroundProcessIdentity) {
      if (!executable || !commandLine) return false;
      const base = executableBasename(executable);
      return (base === 'claude' || (VERSION_COMM_RE.test(base) && CLAUDE_PATH_RE.test(executable)))
        && /^(?:\S*\/)?claude(?:\s+(?:--dangerously-skip-permissions|--continue|-c|--resume|-r|[\da-f-]{36}))*$/i.test(commandLine);
    },
    snippet: lastUserSnippet,
    async verifyHandoff(evidence: HandoffTarget) {
      return (await registeredSession(evidence))?.sessionId === evidence.sessionId;
    },
    // `claude --resume <uuid>` appends to the SAME jsonl with no OS lock, so the takeover kills the original
    // to guarantee a single writer (see orphans.js).
    resumeArgs: (id: string): string[] => ['claude', '--resume', id],
    resumeCmd: (id: string): string => `claude --resume ${id}`,
  },
};
