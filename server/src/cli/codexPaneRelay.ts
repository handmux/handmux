import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { isSessionUuid } from '../agents/scanUtils.js';
import { inspectEmptyCodexRoot } from '../agents/codexEmptyRoot.js';
import type { CodexEmptyRoot } from '../agents/codexEmptyRoot.js';

type Json = Record<string, any>;
const OBSERVER_THREAD_METHODS = new Set([
  'thread/read', 'thread/resume', 'thread/turns/list', 'thread/items/list', 'thread/compact/start',
  'thread/revert',
  'thread/goal/get', 'thread/goal/set', 'thread/goal/clear', 'thread/settings/update',
  'turn/start', 'turn/steer', 'turn/interrupt',
]);
const record = (value: unknown): Json | null => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Json : null;
const connect = (socketPath: string): WebSocket => new WebSocket('ws://localhost/rpc', {
  createConnection: () => net.createConnection(socketPath), perMessageDeflate: false,
});
function rootThread(value: unknown, expected?: string, requireWritable = true): boolean {
  const thread = record(value);
  return !!thread && isSessionUuid(thread.id) && (!expected || thread.id === expected)
    && (thread.sessionId === undefined || thread.sessionId === thread.id)
    && thread.parentThreadId == null && thread.threadSource === 'user'
    && thread.ephemeral !== true && (!requireWritable || (thread.readOnly !== true && thread.canAcceptDirectInput === true));
}
function threadId(message: Json): string | null {
  const params = record(message.params);
  const thread = record(params?.thread);
  return typeof params?.threadId === 'string' ? params.threadId
    : typeof thread?.id === 'string' ? thread.id : null;
}
async function opened(ws: WebSocket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('Shared Codex connection timed out')); }, 5000);
    ws.once('open', () => { clearTimeout(timer); resolve(); });
    ws.once('error', (error) => { clearTimeout(timer); reject(error); });
    ws.once('close', () => { clearTimeout(timer); reject(new Error('Shared Codex connection closed')); });
  });
}

// A read-only probe of the exact live root. Unknown transport/storage errors never mean "use a new writer".
async function withSharedCodex<T>(socketPath: string, inspect: (
  rpc: (method: string, params: Json) => Promise<Json>, initialized: Json,
) => Promise<T>): Promise<T> {
  const ws = connect(socketPath);
  ws.on('error', () => {});
  let seq = 0;
  const rpc = (method: string, params: Json): Promise<Json> => new Promise((resolve, reject) => {
    const requestId = ++seq;
    const timer = setTimeout(() => { ws.off('message', listener); reject(new Error('Shared Codex query timed out')); }, 5000);
    const listener = (raw: WebSocket.RawData): void => {
      let value: Json | null; try { value = record(JSON.parse(raw.toString())); } catch { return; }
      if (!value || value.id !== requestId) return;
      clearTimeout(timer); ws.off('message', listener);
      value.error ? reject(new Error(String(value.error.message))) : resolve(value.result);
    };
    ws.on('message', listener); ws.send(JSON.stringify({ id: requestId, method, params }));
  });
  try {
    await opened(ws);
    const initialized = await rpc('initialize', { clientInfo: { name: 'handmux-root-probe', version: '1' }, capabilities: { experimentalApi: true } });
    ws.send(JSON.stringify({ method: 'initialized', params: {} }));
    return await inspect(rpc, initialized);
  } finally { ws.terminate(); }
}

export async function inspectSharedCodexEmptyRoot(socketPath: string, id: string, sessionsRoot: string): Promise<CodexEmptyRoot | null> {
  try {
    return await withSharedCodex(socketPath, (rpc, initialized) => inspectEmptyCodexRoot({
      rpc, sessionId: id, sessionsRoot, userAgent: String(initialized.userAgent ?? ''),
    }));
  } catch { return null; }
}

export async function probeSharedCodexRoot(socketPath: string, id: string, paneCwd?: string): Promise<'loaded' | 'absent'> {
  if (!isSessionUuid(id)) throw new Error('Invalid Codex root identity');
  return await withSharedCodex(socketPath, async (rpc) => {
    let cursor: string | null = null;
    const seen = new Set<string>();
    for (let page = 0; page < 100; page += 1) {
      const result = await rpc('thread/loaded/list', { limit: 100, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(result.data) || !result.data.every((entry: unknown) => typeof entry === 'string')) {
        throw new Error('Shared Codex returned invalid loaded roots');
      }
      // A shared daemon may own several roots, but a new handoff pane must
      // independently prove which one it selected before the source can exit.
      if (paneCwd !== undefined && (result.nextCursor || result.data.length !== 1)) return 'absent';
      if (result.data.includes(id)) {
        const result = await rpc('thread/read', { threadId: id, includeTurns: false });
        if (paneCwd !== undefined && result.thread?.cwd !== paneCwd) return 'absent';
        if (!rootThread(result.thread, id)) throw new Error('Shared Codex session is not a writable root');
        return 'loaded';
      }
      if (!result.nextCursor) return 'absent';
      if (typeof result.nextCursor !== 'string' || seen.has(result.nextCursor)) break;
      cursor = result.nextCursor; seen.add(cursor);
    }
    throw new Error('Shared Codex root lookup was incomplete');
  });
}

export interface CodexPaneRelayOptions { socketPath: string; upstreamPath: string; threadId: string }
export interface CodexPaneRelay {
  currentThread(): string;
  close(): Promise<void>;
}
// Each downstream has its own upstream connection: JSON-RPC ids and approval replies cannot cross clients.
// Only the single pane TUI can change root selection; observers are fenced to the current generation.
export async function startCodexPaneRelay({ socketPath, upstreamPath, threadId: initial }: CodexPaneRelayOptions): Promise<CodexPaneRelay> {
  if (!isSessionUuid(initial) || socketPath === upstreamPath) throw new Error('Invalid pane relay target');
  let current = initial;
  let selected = false;
  let generation = 0;
  let tui: WebSocket | null = null;
  let selection = 0;
  let closed = false;
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: '/rpc', maxPayload: 32 * 1024 * 1024 });
  const upstreams = new Set<WebSocket>();
  const select = (id: string): void => {
    selected = true;
    if (current === id) return;
    current = id; generation += 1;
    // Old observers carry stale requests/approvals. Reconnect through the existing discovery path.
    for (const observer of wss.clients) if (observer !== tui) observer.close(1012, 'Pane root changed');
  };
  const suspend = (): void => {
    selected = false; generation += 1;
    for (const observer of wss.clients) if (observer !== tui) observer.close(1012, 'Pane root is not writable');
  };
  wss.on('connection', (downstream) => {
    const upstream = connect(upstreamPath);
    upstreams.add(upstream);
    let ready = false;
    let role: 'unknown' | 'tui' | 'observer' = 'unknown';
    const queue: string[] = [];
    const requests = new Map<string, { method: string; generation: number; selection?: number }>();
    const approvals = new Map<string, number>();
    const key = (id: unknown): string => JSON.stringify(id);
    const sendError = (id: unknown, message: string): void => {
      if (id !== undefined && downstream.readyState === WebSocket.OPEN) downstream.send(JSON.stringify({ id, error: { code: -32600, message } }));
    };
    const send = (raw: string): void => { if (ready) upstream.send(raw); else queue.push(raw); };
    downstream.on('message', (raw) => {
      let message: Json | null; try { message = record(JSON.parse(raw.toString())); } catch { downstream.close(1003); return; }
      if (!message) { downstream.close(1003); return; }
      const method = message.method;
      if (method === 'initialize') {
        if (role !== 'unknown') { sendError(message.id, 'Client is already initialized'); return; }
        const name = message.params?.clientInfo?.name;
        if (name === 'codex-tui') {
          if (tui && tui !== downstream) { sendError(message.id, 'Pane already has a TUI'); return; }
          tui = downstream; role = 'tui';
        } else role = 'observer';
      } else if (role === 'unknown') { sendError(message.id, 'Initialize this connection first'); return; }
      if (role === 'observer') {
        if (!method) {
          if (approvals.get(key(message.id)) !== generation) { sendError(message.id, 'Approval no longer belongs to the bound root'); return; }
          approvals.delete(key(message.id));
        } else if (method === 'thread/loaded/list') {
          downstream.send(JSON.stringify({ id: message.id, result: { data: selected ? [current] : [], nextCursor: null } })); return;
        } else if (!['initialize', 'initialized', 'config/read', 'configRequirements/read', 'model/list', 'account/read', 'account/rateLimits/read'].includes(method)) {
          if (!selected || !OBSERVER_THREAD_METHODS.has(method) || threadId(message) !== current) {
            sendError(message.id, 'Request does not target this pane\'s bound root'); return;
          }
        }
      }
      if (message.id !== undefined && method) {
        const choosesRoot = role === 'tui' && ['thread/start', 'thread/resume', 'thread/fork'].includes(method);
        requests.set(key(message.id), { method, generation, ...(choosesRoot ? { selection: ++selection } : {}) });
      }
      send(raw.toString());
    });
    upstream.on('open', () => { ready = true; for (const raw of queue.splice(0)) upstream.send(raw); });
    upstream.on('message', (raw) => {
      let message: Json | null; try { message = record(JSON.parse(raw.toString())); } catch { downstream.close(1003); return; }
      if (!message) { downstream.close(1003); return; }
      if (!message.method && message.id !== undefined) {
        const request = requests.get(key(message.id)); requests.delete(key(message.id));
        if (!request) return;
        if (role === 'observer' && request.generation !== generation) return;
        if (role === 'tui' && request.selection === selection && !message.error
          && rootThread(message.result?.thread, undefined, false)) {
          if (rootThread(message.result.thread)) select(message.result.thread.id);
          else suspend();
        }
        if (role === 'observer' && request.method === 'thread/resume' && !message.error
          && !rootThread(message.result?.thread, current)) {
          sendError(message.id, 'Shared Codex did not resume the bound writable root');
          suspend(); return;
        }
      } else if (role === 'observer') {
        const target = threadId(message);
        if (target ? (!selected || target !== current)
          : !['account/rateLimits/updated', 'account/updated'].includes(String(message.method))) return;
        if (message.id !== undefined) {
          if (target !== current) return;
          approvals.set(key(message.id), generation);
        }
      }
      if (downstream.readyState === WebSocket.OPEN) downstream.send(raw.toString());
    });
    const clean = (): void => { upstreams.delete(upstream); upstream.terminate(); if (tui === downstream) tui = null; };
    downstream.on('close', clean);
    downstream.on('error', clean);
    upstream.on('close', () => downstream.close(1011, 'Shared Codex connection closed'));
    upstream.on('error', () => downstream.close(1011, 'Shared Codex connection unavailable'));
  });
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
    fs.chmodSync(socketPath, 0o600);
  } catch (error) { wss.close(); server.close(); throw error; }
  return {
    currentThread: () => current,
    close: async () => {
      if (closed) return; closed = true;
      for (const client of wss.clients) client.terminate();
      for (const upstream of upstreams) upstream.terminate();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
