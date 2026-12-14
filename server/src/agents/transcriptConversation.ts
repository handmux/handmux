import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { AgentRunRef, AgentSessionRef } from '../agent-runtime/run.js';
import type {
  AgentConversationAdapterV1,
  ConversationAdapterEventSink,
  ConversationAdapterPage,
  ConversationDispatchReceipt,
  ConversationDispatchGuard,
  ConversationItem,
  ConversationPromptRequest,
  ConversationSteerRequest,
  InterruptReceipt,
  JsonValue,
} from '../agent-runtime/conversationTypes.js';
import type { TranscriptMessage, TranscriptTool } from '../transcriptParse.js';
import { transcriptReader } from '../transcriptReader.js';
import type { TranscriptParserFactory, TranscriptReader } from '../transcriptReader.js';
import { isSessionUuid } from './scanUtils.js';
import {
  clipConversationText as clipped,
  safeProviderDiffPath,
  sanitizeToolInputWithMetadata,
  sanitizeToolResultText,
} from './conversationProjectionSafety.js';

export interface TranscriptConversationSessionBinding {
  sessionId?: string | null;
  cwd?: string | null;
  transcriptPath?: string | null;
  agent?: string | null;
}

export interface TranscriptConversationSessionSource {
  paneSession(paneId: string): TranscriptConversationSessionBinding | null;
}

export interface TranscriptConversationAdapterOptions {
  projectsRoot?: string;
  sessions?: TranscriptConversationSessionSource | null;
  reader?: TranscriptReader;
  findSessionFile?: (root: string, sessionId: string) => Promise<string | null>;
  control?: TranscriptConversationControl;
  livePollMs?: number;
}

export interface TranscriptConversationControl {
  sendPrompt(paneId: string, text: string, guard?: ConversationDispatchGuard): Promise<unknown>;
  interrupt(paneId: string): Promise<unknown>;
}

// The pane write both deliveries share. 「立刻引导」 is not a different operation: the Core has already
// re-checked that the turn it planned against is still the running one, so the only difference from a
// plain send is that the user asked for it explicitly.
async function writePanePrompt(
  control: TranscriptConversationControl,
  paneId: string,
  text: string,
  guard?: ConversationDispatchGuard,
): Promise<ConversationDispatchReceipt> {
  try {
    const result = await (guard ? control.sendPrompt(paneId, text, guard) : control.sendPrompt(paneId, text));
    if (result && typeof result === 'object'
      && (result as { nativeMutation?: unknown }).nativeMutation === false) {
      if ((result as { reason?: unknown }).reason === 'terminal_draft_conflict') {
        return { outcome: 'rejected', nativeMutation: false, reason: 'terminal_draft_conflict' };
      }
      return { outcome: 'busy', nativeMutation: false };
    }
    return { outcome: 'accepted' };
  } catch {
    return { outcome: 'unknown', nativeMutation: 'unknown', reason: 'delivery_unconfirmed' };
  }
}

function isRun(target: AgentSessionRef | AgentRunRef): target is AgentRunRef {
  return 'runId' in target;
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..'
    && !path.isAbsolute(relative));
}

async function safeRoot(root: string): Promise<string | null> {
  try {
    const resolved = await fsp.realpath(root);
    return (await fsp.stat(resolved)).isDirectory() ? resolved : null;
  } catch { return null; }
}

async function safeBoundFile(
  root: string,
  sessionId: string,
  candidate: string,
): Promise<string | null> {
  if (!path.isAbsolute(candidate) || path.basename(candidate) !== `${sessionId}.jsonl`) return null;
  const resolvedRoot = await safeRoot(root);
  if (!resolvedRoot) return null;
  try {
    const parent = await fsp.realpath(path.dirname(candidate));
    if (!inside(resolvedRoot, parent)) return null;
    try {
      const resolvedFile = await fsp.realpath(candidate);
      const stat = await fsp.stat(resolvedFile);
      return stat.isFile() && inside(resolvedRoot, resolvedFile) ? resolvedFile : null;
    } catch {
      // A Hook may bind the session just before the CLI creates its JSONL. The verified parent and exact
      // UUID filename still make this a safe empty history view; a later read will pick up the file.
      return path.join(parent, path.basename(candidate));
    }
  } catch { return null; }
}

// Each CLI stores one session below one encoded-project directory. Session-only discovery deliberately
// scans exact UUID filenames and rejects ambiguity instead of guessing by cwd or mtime.
export async function findTranscriptSessionFile(root: string, sessionId: string): Promise<string | null> {
  if (!isSessionUuid(sessionId)) return null;
  const resolvedRoot = await safeRoot(root);
  if (!resolvedRoot) return null;
  let projects;
  try { projects = await fsp.readdir(resolvedRoot, { withFileTypes: true }); } catch { return null; }
  const matches: string[] = [];
  for (const project of projects) {
    if (!project.isDirectory() || project.isSymbolicLink()) continue;
    const candidate = path.join(resolvedRoot, project.name, `${sessionId}.jsonl`);
    try {
      const resolved = await fsp.realpath(candidate);
      if (inside(resolvedRoot, resolved) && (await fsp.stat(resolved)).isFile()) matches.push(resolved);
    } catch { /* not this project */ }
    if (matches.length > 1) return null;
  }
  return matches[0] ?? null;
}

interface TranscriptConversationProfile {
  agentId: string;
  label: string;
  projectsRoot(): string;
  parser: TranscriptParserFactory<TranscriptMessage>;
  acceptsBinding(agent: string | null | undefined): boolean;
  steer?: true;
  moveBefore?(current: TranscriptMessage, previous: TranscriptMessage): boolean;
  specialItem?(message: TranscriptMessage, base: ReturnType<typeof itemBase>): ConversationItem | undefined;
  toolSummary?(name: string, input: JsonValue | undefined): string | undefined;
  diff(tool: TranscriptTool): { path: unknown; patch: string; added: number; removed: number } | undefined;
}

export function sourceTime(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function itemBase(message: TranscriptMessage, sessionId: string, id: string) {
  const createdAt = sourceTime(message.ts);
  return {
    id,
    sessionId,
    status: 'complete' as const,
    ...(createdAt === undefined ? {} : { sourceCreatedAt: createdAt }),
  };
}

function textItem(
  message: TranscriptMessage,
  sessionId: string,
  id: string,
  role: 'user' | 'assistant',
  value: string,
): ConversationItem {
  const output = clipped(value);
  return {
    ...itemBase(message, sessionId, id),
    kind: 'message',
    role,
    content: [{ type: 'text', text: output.text }],
    ...(output.truncated ? {
      status: 'truncated' as const,
      truncation: { reason: 'size_limit' as const, originalBytes: output.originalBytes },
    } : {}),
  };
}

function toolItems(
  profile: TranscriptConversationProfile,
  message: TranscriptMessage,
  sessionId: string,
  id: string,
  tool: TranscriptTool,
): ConversationItem[] {
  const callId = `${id}:call`;
  const name = clipped(tool.name || 'tool', 512).text || 'tool';
  const inputProjection = sanitizeToolInputWithMetadata(tool.input);
  const input = inputProjection.value;
  const summary = profile.toolSummary?.(name, input);
  const items: ConversationItem[] = [{
    ...itemBase(message, sessionId, callId),
    kind: 'tool_call',
    callId,
    name,
    ...(input === undefined ? {} : { input }),
    ...(summary ? { summary: clipped(summary, 4096).text } : {}),
    ...(inputProjection.truncated ? {
      status: 'truncated' as const,
      truncation: { reason: 'size_limit' as const, originalBytes: inputProjection.originalBytes },
    } : {}),
  }];
  if (tool.result !== null && tool.result.length > 0) {
    const output = sanitizeToolResultText(tool.result);
    items.push({
      ...itemBase(message, sessionId, `${id}:result`),
      kind: 'tool_result',
      callId,
      content: [{ type: 'text', text: output.text }],
      ...(tool.isError ? { isError: true } : {}),
      ...(output.truncated ? {
        status: 'truncated' as const,
        truncation: { reason: 'size_limit' as const, originalBytes: output.originalBytes },
      } : {}),
    });
  }

  const diff = profile.diff(tool);
  if (diff) {
    const providerPath = safeProviderDiffPath(diff.path);
    const patch = sanitizeToolResultText(diff.patch);
    items.push({
      ...itemBase(message, sessionId, `${id}:diff`),
      kind: 'diff',
      ...(providerPath === undefined ? {} : { path: providerPath }),
      ...(patch.text ? { patch: patch.text } : {}),
      summary: `+${diff.added} -${diff.removed}`,
      ...(patch.truncated ? {
        status: 'truncated' as const,
        truncation: { reason: 'size_limit' as const, originalBytes: patch.originalBytes },
      } : {}),
    });
  }
  return items;
}

function projectMessage(
  profile: TranscriptConversationProfile,
  message: TranscriptMessage,
  sessionId: string,
  id: string,
): ConversationItem[] {
  if (message.type === 'thinking') return [];
  const special = profile.specialItem?.(message, itemBase(message, sessionId, id));
  if (special) return [special];
  if (message.type === 'text' && message.role && typeof message.text === 'string' && message.text) {
    return [textItem(message, sessionId, id, message.role, message.text)];
  }
  if (message.type === 'tool' && message.tool) return toolItems(profile, message, sessionId, id, message.tool);
  if (message.type === 'compact') {
    const summary = typeof message.summary === 'string' && message.summary
      ? clipped(message.summary) : null;
    const truncated = message.summaryTruncated === true || summary?.truncated === true;
    const originalBytes = typeof message.summaryOriginalBytes === 'number'
      ? message.summaryOriginalBytes : summary?.originalBytes;
    return [{
      ...itemBase(message, sessionId, id), kind: 'compaction',
      ...(summary ? { summary: summary.text } : {}),
      ...(truncated ? {
        status: 'truncated' as const,
        truncation: { reason: 'size_limit' as const, originalBytes: originalBytes ?? 0 },
      } : {}),
    }];
  }
  if (message.type === 'slash') {
    const command = `${message.name ?? '/command'}${message.args ? ` ${message.args}` : ''}`;
    // /compact starts as the user's submitted message. Keep that role when its canonical scaffold
    // arrives so the canonical user occurrence replaces the local bubble; the result stays separate.
    if (message.name?.toLowerCase() === '/compact') {
      return [textItem(message, sessionId, id, 'user', command)];
    }
    return [{
      ...itemBase(message, sessionId, id), kind: 'notice', level: 'info',
      code: 'slash_command', message: clipped(command, 4096).text,
    }];
  }
  return [];
}

// IDs follow native append order. A profile can normalize a proven adjacent inversion without
// renaming existing items. The changed view epoch invalidates old pagination cursors.
function ordered(profile: TranscriptConversationProfile, sessionId: string, messages: readonly TranscriptMessage[]) {
  const groups = messages.map((message, ordinal) => ({
    message, id: `${profile.agentId}:${message.i}:${ordinal}:${message.type}`,
  }));
  const reordered: string[] = [];
  if (profile.moveBefore) {
    for (let index = 1; index < groups.length; index++) {
      const current = groups[index]!;
      const previous = groups[index - 1]!;
      if (!profile.moveBefore(current.message, previous.message)) continue;
      groups[index - 1] = current;
      groups[index] = previous;
      reordered.push(current.id);
      index++;
    }
  }
  const suffix = reordered.length ? `:${createHash('sha256').update(JSON.stringify(reordered)).digest('hex')}` : '';
  return { groups, sourceViewId: `${profile.agentId}-session:${sessionId}${suffix}` };
}

export function createTranscriptConversationAdapter(
  profile: TranscriptConversationProfile,
  {
    projectsRoot = profile.projectsRoot(),
    sessions = null,
    reader = transcriptReader,
    findSessionFile = findTranscriptSessionFile,
    control,
    livePollMs = 750,
  }: TranscriptConversationAdapterOptions = {},
): AgentConversationAdapterV1 {
  const { agentId, label, parser } = profile;
  if (!path.isAbsolute(projectsRoot)) {
    throw new TypeError(`${label} Conversation adapter requires an absolute projects root`);
  }
  if (!Number.isFinite(livePollMs) || livePollMs <= 0) {
    throw new TypeError(`${label} Conversation adapter requires a positive live poll interval`);
  }
  const boundFiles = new Map<string, string>();

  async function fileForSession(sessionId: string): Promise<string | null> {
    const bound = boundFiles.get(sessionId);
    if (bound) return bound;
    return findSessionFile(projectsRoot, sessionId);
  }

  async function discoverFile(target: AgentSessionRef | AgentRunRef): Promise<string | null> {
    if (!isSessionUuid(target.sessionId)) return null;
    if (!isRun(target)) return fileForSession(target.sessionId);
    const binding = sessions?.paneSession(target.paneId);
    if (!binding || !profile.acceptsBinding(binding.agent)) return null;
    const bindingId = binding.sessionId
      ?? (binding.transcriptPath ? path.basename(binding.transcriptPath, '.jsonl') : null);
    if (bindingId !== target.sessionId) return null;
    if (!binding.transcriptPath) return fileForSession(target.sessionId);
    return safeBoundFile(projectsRoot, target.sessionId, binding.transcriptPath);
  }

  function project(sessionId: string, messages: readonly TranscriptMessage[]) {
    const { groups, sourceViewId } = ordered(profile, sessionId, messages);
    const items = groups.flatMap(({ message, id }) => projectMessage(profile, message, sessionId, id));
    const sourceHistoryToken = createHash('sha256').update(JSON.stringify(items)).digest('hex');
    return { items, sourceViewId, sourceHistoryToken };
  }

  // Only a live observation retains a version, never the transcript or its projection. Readers
  // without snapshots still compare the full projected history token on every poll.
  async function checkpoint(sessionId: string, previousVersion?: string) {
    const file = await fileForSession(sessionId);
    const snapshot = file && reader.readSnapshot ? await reader.readSnapshot(file, parser) : undefined;
    const version = snapshot && JSON.stringify([file, snapshot.generation, snapshot.version]);
    if (version !== undefined && version === previousVersion) return null;
    const messages = snapshot?.messages ?? (file ? await reader.read(file, parser) : []);
    const { sourceViewId, sourceHistoryToken } = project(sessionId, messages);
    return { sourceViewId, sourceHistoryToken, version };
  }

  async function readPage(
    session: AgentSessionRef,
    request: { beforeSourceCursor?: string; limit: number },
  ): Promise<ConversationAdapterPage> {
    const file = await fileForSession(session.sessionId);
    const parsed = file ? await reader.read(file, parser) : [];
    const { items: all, sourceViewId, sourceHistoryToken } = project(session.sessionId, parsed);
    let end = all.length;
    if (request.beforeSourceCursor !== undefined) {
      if (!/^\d+$/.test(request.beforeSourceCursor)) throw new Error(`Invalid ${label} source cursor`);
      const cursor = Number(request.beforeSourceCursor);
      if (!Number.isSafeInteger(cursor)) throw new Error(`Invalid ${label} source cursor`);
      end = Math.min(cursor, all.length);
    }
    const start = Math.max(0, end - request.limit);
    return {
      sessionId: session.sessionId,
      sourceViewId,
      sourceHistoryToken,
      items: all.slice(start, end),
      ...(start > 0 ? { previousSourceCursor: String(start) } : {}),
      hasMore: start > 0,
    };
  }

  return {
    apiVersion: 1,
    async discoverNative(target) {
      if (target.agentId !== agentId || !target.sessionId) return null;
      const file = await discoverFile(target);
      if (!file) return null;
      boundFiles.set(target.sessionId, file);
      // Append-only providers need no history read to establish the view epoch.
      const messages = profile.moveBefore ? await reader.read(file, parser) : [];
      return {
        session: { agentId, sessionId: target.sessionId },
        ...(isRun(target) ? { run: target } : {}),
        sourceViewId: ordered(profile, target.sessionId, messages).sourceViewId,
        capabilities: isRun(target) && control ? {
          history: true, live: 'settled', sendable: true, send: ['prompt'], interrupt: true,
          ...(profile.steer ? { steer: true } : {}),
        } : { history: true, live: 'poll' },
      };
    },
    readNativePage: readPage,
    ...(control ? {
      async observeNative(run, sink: ConversationAdapterEventSink) {
        const sessionId = run.ref.sessionId;
        if (!sessionId) throw new Error(`${label} Conversation run has no session`);
        const baseline = (await checkpoint(sessionId))!;
        let sourceSequence = 0;
        let current = baseline;
        let closed = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const close = (): void => {
          closed = true;
          if (timer) clearTimeout(timer);
          timer = undefined;
          run.signal.removeEventListener('abort', close);
        };
        const gap = async (): Promise<void> => {
          close();
          await sink({ type: 'stream.gap', sourceSequence: ++sourceSequence, afterSourceSequence: sourceSequence - 1 });
        };
        const poll = async (): Promise<void> => {
          if (closed) return;
          const next = await checkpoint(sessionId, current.version);
          if (closed || !next) return;
          if (next.sourceViewId !== baseline.sourceViewId) return gap();
          const changed = next.sourceHistoryToken !== current.sourceHistoryToken;
          current = next;
          if (changed) {
            await sink({
              type: 'history.committed', sourceSequence: ++sourceSequence,
              sourceViewId: next.sourceViewId, sourceHistoryToken: next.sourceHistoryToken,
            });
          }
        };
        const schedule = (): void => {
          if (closed || run.signal.aborted) return;
          timer = setTimeout(() => {
            void poll().catch(async () => {
              if (!closed) await gap().catch(close);
            }).finally(schedule);
          }, livePollMs);
          timer.unref?.();
        };
        run.signal.addEventListener('abort', close, { once: true });
        schedule();
        return { checkpoint: { sourceViewId: baseline.sourceViewId, sourceSequence }, close };
      },
      async dispatchPrompt(
        run,
        request: ConversationPromptRequest,
        guard,
      ): Promise<ConversationDispatchReceipt> {
        return writePanePrompt(control, run.ref.paneId, request.text, guard);
      },

      ...(profile.steer ? {
        async dispatchSteer(run, request: ConversationSteerRequest): Promise<ConversationDispatchReceipt> {
          return writePanePrompt(control, run.ref.paneId, request.text);
        },
      } : {}),
      async dispatchInterrupt(run): Promise<InterruptReceipt> {
        await control.interrupt(run.ref.paneId);
        return { status: 'accepted' };
      },
    } : {}),
  };
}
