import fs from 'node:fs';
import path from 'node:path';
import { isSessionUuid } from './scanUtils.js';

type Json = Record<string, any>;
export type CodexEmptyRootRpc = (method: string, params: Json) => Promise<Json>;
export interface CodexEmptyRoot {
  cwd: string;
}
const record = (value: unknown): Json | null => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Json : null;
const MAX_EMPTY_ROLLOUT_BYTES = 512 * 1024;
function onlyInitialMetadata(file: string, root: string, id: string, cwd: string): boolean {
  let fd: number | undefined;
  try {
    const canonicalRoot = fs.realpathSync(root);
    const canonical = fs.realpathSync(file);
    if (!canonical.startsWith(`${canonicalRoot}${path.sep}`)
      || !path.basename(canonical).startsWith('rollout-')
      || !canonical.endsWith(`-${id}.jsonl`)) return false;
    fd = fs.openSync(canonical, 'r');
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.size <= 0 || before.size > MAX_EMPTY_ROLLOUT_BYTES) return false;
    const bytes = Buffer.alloc(before.size);
    if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length || bytes.at(-1) !== 10) return false;
    const after = fs.fstatSync(fd);
    const current = fs.statSync(canonical);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs
      || before.dev !== current.dev || before.ino !== current.ino || before.size !== current.size
      || before.mtimeMs !== current.mtimeMs) return false;
    const lines = bytes.toString('utf8').trimEnd().split('\n');
    if (lines.length !== 1) return false;
    const line = record(JSON.parse(lines[0]!));
    const meta = record(line?.payload);
    return line?.type === 'session_meta' && !!meta && meta.id === id && meta.session_id === id
      && meta.thread_source === 'user' && meta.cwd === cwd && meta.history_mode === 'paginated'
      && meta.parent_thread_id == null && meta.forked_from_id == null && meta.history_base == null
      && meta.forked_from_ordinal_exclusive == null && meta.subagent_history_start_ordinal == null;
  } catch { return false; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
export function isCodexRootThread(value: unknown, id: string, cwd?: string): value is Json {
  const thread = record(value);
  return !!thread && thread.id === id && thread.sessionId === id && thread.parentThreadId == null
    && thread.threadSource === 'user' && thread.ephemeral === false
    && typeof thread.cwd === 'string' && path.isAbsolute(thread.cwd) && !/[\x00-\x1f]/.test(thread.cwd)
    && (cwd === undefined || path.resolve(thread.cwd) === path.resolve(cwd));
}
function idleRoot(value: unknown, id: string): value is Json {
  return isCodexRootThread(value, id) && value.forkedFromId == null && value.canAcceptDirectInput === true && value.status?.type === 'idle'
    && value.historyMode === 'paginated' && typeof value.path === 'string';
}

// 0.164 loaded paginated read(true) persists the recorder before querying turns. Its
// known missing-index error occurs after that barrier; it is NOT evidence of emptiness.
// Only a complete canonical file containing its sole initial SessionMeta proves that.
export async function inspectEmptyCodexRoot({ rpc, sessionId, sessionsRoot, userAgent }: {
  rpc: CodexEmptyRootRpc; sessionId: string; sessionsRoot: string; userAgent: string;
}): Promise<CodexEmptyRoot | null> {
  if (!isSessionUuid(sessionId)) return null;
  try {
    const before = (await rpc('thread/read', { threadId: sessionId, includeTurns: false })).thread;
    if (!idleRoot(before, sessionId)) return null;
    try {
      const full = await rpc('thread/read', { threadId: sessionId, includeTurns: true });
      if (!idleRoot(full.thread, sessionId) || !Array.isArray(full.thread.turns) || full.thread.turns.length) return null;
    } catch (error) {
      if (!/^[a-z0-9._-]+\/v?0\.164\.0(?=$|[\s;(])/i.test(userAgent)
        || !(error instanceof Error) || error.message !== 'list_turns is not supported yet') return null;
    }
    const goal = await rpc('thread/goal/get', { threadId: sessionId });
    const queue = await rpc('thread/queue/list', { threadId: sessionId, limit: 1 });
    if (!Object.hasOwn(goal, 'goal') || goal.goal !== null
      || !Array.isArray(queue.data) || queue.data.length || queue.nextCursor !== null) return null;
    const after = (await rpc('thread/read', { threadId: sessionId, includeTurns: false })).thread;
    if (!idleRoot(after, sessionId) || after.path !== before.path || after.cwd !== before.cwd
      || !onlyInitialMetadata(after.path, sessionsRoot, sessionId, after.cwd)) return null;
    return { cwd: after.cwd };
  } catch { return null; }
}
