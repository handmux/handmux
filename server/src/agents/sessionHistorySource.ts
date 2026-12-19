import { constants, lstat, open, opendir, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, sep } from 'node:path';
import { readCodexHistoryThreads } from './codexCliLaunch.js';
import { rootSessionMeta } from './codexOpenSession.js';
import { isCodexRootThread } from './codexEmptyRoot.js';
import { processStartedAt } from '../agent-runtime/tmuxRuntime.js';
import { sameProcessStart as sameClaudeProcess } from './claudeNativeTail.js';
import { defaultRun, encodeProjectDir, isSessionUuid } from './scanUtils.js';

export interface HistoryEntry {
  sessionId: string;
  title: string;
  updatedAt: number;
  running?: boolean;
  cwd: string;
}
interface Query {
  agentId: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  sessionId?: string;
}
type Row = Record<string, unknown>;
const row = (input: unknown): Row | undefined =>
  input && typeof input === 'object' && !Array.isArray(input) ? input as Row : undefined;
const text = (input: unknown): string => typeof input === 'string'
  ? Array.from(input.replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim()).slice(0, 120).join('') : '';
const newest = (a: HistoryEntry, b: HistoryEntry) => b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId);

// Codex 0.178 may omit threadSource on thread/list even though thread/read
// supplies it. Verify only these rows against the native rollout header. Never
// infer a user root from a preview, a null parent, or a filename alone.
async function codexHeaderMatches(root: string, file: string, id: string, cwd: string): Promise<boolean> {
  if (!isAbsolute(file) || !basename(file).startsWith('rollout-') || !file.endsWith('-' + id + '.jsonl')) return false;
  const canonical = await realpath(file);
  if (!canonical.startsWith(root + sep) || basename(canonical) !== basename(file)) return false;
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await fd.stat()).isFile()) return false;
    const block = Buffer.alloc(32 * 1024);
    const pieces: Buffer[] = [];
    for (let offset = 0; offset < 1024 * 1024;) {
      const { bytesRead } = await fd.read(block, 0, block.length, offset);
      if (!bytesRead) break;
      const chunk = block.subarray(0, bytesRead);
      const end = chunk.indexOf(10);
      pieces.push(Buffer.from(end < 0 ? chunk : chunk.subarray(0, end)));
      if (end >= 0) {
        const meta = rootSessionMeta(Buffer.concat(pieces).toString('utf8'), id);
        return !!meta && meta !== 'non-root' && meta.cwd === cwd;
      }
      offset += bytesRead;
    }
    return false;
  } finally { await fd.close(); }
}

async function codexHistory({ cwd, env, signal, sessionId }: Query): Promise<HistoryEntry[]> {
  const threads = await readCodexHistoryThreads(cwd, signal, { env, ...(sessionId ? { sessionId } : {}) });
  const entries: HistoryEntry[] = [];
  let root: string | undefined;
  for (const item of threads) {
    signal.throwIfAborted();
    const thread = row(item);
    if (!thread || !isSessionUuid(thread.id)) continue;
    const id = thread.id;
    if (!sessionId && thread.threadSource == null && thread.historyMode === 'paginated' && typeof thread.path === 'string') {
      root ??= await realpath(join(env.CODEX_HOME || join(env.HOME!, '.codex'), 'sessions'));
      const valid = await codexHeaderMatches(root, thread.path, id, cwd).catch(error => { if (!missing(error)) throw error; });
      if (valid) thread.threadSource = 'user';
    }
    if (!isCodexRootThread(thread, id, cwd)) continue;
    const updated = thread.updatedAt;
    if (typeof updated !== 'number' || !Number.isSafeInteger(updated * 1000) || updated <= 0) continue;
    entries.push({ sessionId: id, cwd, title: text(thread.name) || text(thread.preview), updatedAt: updated * 1000 });
  }
  return entries.sort(newest);
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return text(content);
  for (const part of content) {
    const block = row(part);
    if (block?.type === 'text' || block?.type === 'input_text') return text(block.text);
  }
  return '';
}

// Never use the (lossy) encoded project directory or the filename as proof of identity.
function transcriptTitle(agent: string, rows: Row[], id: string, cwd: string): string | null {
  if (agent === 'pi') {
    const header = rows[0];
    if (header?.type !== 'session' || header.id !== id || header.cwd !== cwd) return null;
    const prompt = rows.find(item => item.type === 'message' && row(item.message)?.role === 'user');
    if (!prompt) return null;
    return text(rows.reverse().find(item => item.type === 'session_info')?.name) || contentText(row(prompt.message)?.content);
  }
  const prompt = agent === 'claude'
    ? rows.find(item => item.type === 'user' && !item.isMeta)
    : rows.find(item => item.type === 'message' && item.role === 'user');
  if (!prompt || prompt.cwd !== cwd || prompt.sessionId !== id || prompt.isSidechain
      || prompt.parentSessionId || prompt.isSubagent || prompt.agentId) return null;
  const match = (item: Row) => item.sessionId === id && (!item.cwd || item.cwd === cwd);
  rows.reverse();
  return text(rows.find(item => item.type === 'custom-title' && match(item))?.customTitle)
    || text(rows.find(item => item.type === 'ai-title' && match(item))?.aiTitle)
    || contentText(agent === 'claude' ? row(prompt.message)?.content : prompt.content);
}

const HEAD_BYTES = 128 * 1024;
const TAIL_BYTES = 32 * 1024;
interface Candidate { file: string; sessionId: string; modified: number }
async function summary({ file, sessionId }: Pick<Candidate, 'file' | 'sessionId'>, { agentId, cwd, signal }: Query): Promise<HistoryEntry | null> {
  signal.throwIfAborted();
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await fd.stat();
    if (!before.isFile() || before.size === 0) return null;
    const rows: Row[] = [];
    const read = async (offset: number, length: number) => {
      const bytes = Buffer.alloc(length);
      const { bytesRead } = await fd.read(bytes, 0, length, offset);
      const lines = bytes.toString('utf8', 0, bytesRead).split('\n');
      if (offset > 0) lines.shift();
      if (offset + bytesRead < before.size) lines.pop();
      for (const line of lines) {
        if (!line) continue;
        try {
          const record = row(JSON.parse(line));
          if (record) rows.push(record);
        } catch { /* A partially appended final row need not hide the existing history. */ }
      }
    };
    if (before.size <= HEAD_BYTES + TAIL_BYTES) await read(0, before.size);
    else {
      await read(0, HEAD_BYTES);
      await read(before.size - TAIL_BYTES, TAIL_BYTES);
    }
    const title = transcriptTitle(agentId, rows, sessionId, cwd);
    if (title === null) return null;
    const current = await lstat(file);
    if (!current.isFile() || current.ino !== before.ino || current.dev !== before.dev
        || current.size !== before.size || current.mtimeMs !== before.mtimeMs) return null;
    return { sessionId, cwd, title, updatedAt: Math.trunc(before.mtimeMs) };
  } finally { await fd.close(); }
}

function transcriptDirectory({ agentId, cwd, env }: Query): { root: string; directory: string } {
  const home = env.HOME!;
  const project = cwd.slice(1).replaceAll('/', '-');
  switch (agentId) {
    case 'claude':
      return { root: join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects'), directory: encodeProjectDir(cwd) };
    case 'codebuddy':
      return { root: join(env.CODEBUDDY_CONFIG_DIR || join(home, '.codebuddy'), 'projects'), directory: project };
    case 'pi':
      return env.PI_CODING_AGENT_SESSION_DIR
        ? { root: env.PI_CODING_AGENT_SESSION_DIR, directory: '' }
        : { root: join(env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent'), 'sessions'),
            directory: '--' + project.replace(/[\\:]/g, '-') + '--' };
    default: throw new Error('Unsupported Agent history');
  }
}

export const validHistorySessionId = (agent: string, id: string) => agent === 'codebuddy'
  ? /^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$/.test(id) : isSessionUuid(id);
function missing(error: unknown) {
  const code = row(error)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP';
}

async function transcriptHistory(query: Query): Promise<HistoryEntry[]> {
  const { agentId, signal, sessionId } = query;
  const { root, directory } = transcriptDirectory(query);
  if (!isAbsolute(root) || directory === '..' || directory === '.') throw new Error('Invalid Agent history location');
  const folder = join(await realpath(root), directory);
  if (await realpath(folder) !== folder) throw new Error('Unexpected Agent history location');

  // A direct selection must still be verifiable after it drops off the recent page.
  if (sessionId && agentId !== 'pi') {
    const found = await summary({ file: join(folder, sessionId + '.jsonl'), sessionId }, query);
    return found ? [found] : [];
  }

  const candidates: Candidate[] = [];
  const ambiguous = new Set<string>();
  const ids = new Set<string>();
  for await (const entry of await opendir(folder)) {
    signal.throwIfAborted();
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
    const stem = entry.name.slice(0, -6);
    const id = agentId === 'pi' ? stem.slice(stem.lastIndexOf('_') + 1) : stem;
    if (!validHistorySessionId(agentId, id) || (sessionId && id !== sessionId)) continue;
    if (ids.has(id)) { ambiguous.add(id); continue; }
    ids.add(id);
    const file = join(folder, entry.name);
    const info = await lstat(file).catch(error => { if (!missing(error)) throw error; });
    if (info?.isFile()) candidates.push({ file, sessionId: id, modified: info.mtimeMs });
  }
  candidates.sort((a, b) => b.modified - a.modified || a.sessionId.localeCompare(b.sessionId));
  const result: HistoryEntry[] = [];
  for (const candidate of candidates) {
    if (ambiguous.has(candidate.sessionId)) continue;
    const item = await summary(candidate, query).catch(error => { if (!missing(error)) throw error; });
    if (item) result.push(item);
    if (result.length === 100) break;
  }
  return result.sort(newest);
}

function sameCodeBuddyProcess(identity: Row | undefined, startedAt: number): boolean {
  if (process.platform === 'linux') return identity?.procStartTicks === String(startedAt);
  // CodeBuddy derives ISO start time from uptime. Its own comparison allows
  // two seconds for the runtime's start delay and whole-second ps precision.
  return typeof identity?.procStart === 'string' && Math.abs(Date.parse(identity.procStart) - startedAt) <= 2000;
}

async function readRegistration(file: string) {
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    if (!info.isFile() || !info.size || info.size > 65536) return;
    const bytes = Buffer.alloc(info.size);
    if ((await fd.read(bytes)).bytesRead !== info.size) return;
    try { return row(JSON.parse(bytes.toString())); } catch { return; }
  } finally { await fd.close(); }
}

// Native terminals outside Handmux have no runtime lease. Check each registry
// once on demand, and only probe PIDs for matching histories. A heartbeat or
// leftover PID file alone is not proof of a live process generation.
async function markNativeSessions(query: Query, entries: HistoryEntry[]) {
  if (!entries.length || (query.agentId !== 'claude' && query.agentId !== 'codebuddy')) return;
  const folder = join(transcriptDirectory(query).root, '..', 'sessions');
  const dir = await opendir(folder).catch(error => { if (!missing(error)) throw error; });
  if (!dir) return;
  const candidates = new Map(entries.map(entry => [entry.sessionId, entry]));
  for await (const file of dir) {
    query.signal.throwIfAborted();
    if (!file.isFile() || !/^[1-9]\d{0,9}\.json$/.test(file.name)) continue;
    const pid = Number(file.name.slice(0, -5));
    if (pid > 0x7fffffff) continue;
    const record = await readRegistration(join(folder, file.name)).catch(error => { if (!missing(error)) throw error; });
    if (!record || record.pid !== pid || record.cwd !== query.cwd || typeof record.sessionId !== 'string') continue;
    const entry = candidates.get(record.sessionId);
    if (!entry || entry.running) continue;
    const startedAt = await processStartedAt(defaultRun, pid);
    if (startedAt !== undefined && (query.agentId === 'claude'
      ? record.kind === 'interactive' && sameClaudeProcess(record.procStart, startedAt)
      : sameCodeBuddyProcess(row(record.processIdentity), startedAt))) entry.running = true;
  }
}

export async function listAgentHistory(input: Query): Promise<HistoryEntry[]> {
  input.signal.throwIfAborted();
  if (!input.env.HOME || !isAbsolute(input.env.HOME) || !isAbsolute(input.cwd)) throw new Error('Invalid history environment');
  if (input.sessionId !== undefined && !validHistorySessionId(input.agentId, input.sessionId)) return [];
  const cwd = await realpath(input.cwd);
  if (!(await stat(cwd)).isDirectory()) throw new Error('Invalid history directory');
  const query = { ...input, cwd };
  const entries = input.agentId === 'codex' ? await codexHistory(query)
    : await transcriptHistory(query).catch(error => { if (missing(error)) return []; throw error; });
  await markNativeSessions(query, entries);
  input.signal.throwIfAborted();
  return entries;
}
