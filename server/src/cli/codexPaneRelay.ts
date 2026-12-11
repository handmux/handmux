import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { isSessionUuid } from '../agents/scanUtils.js';
import { inspectEmptyCodexRoot } from '../agents/codexEmptyRoot.js';
import type { CodexEmptyRoot } from '../agents/codexEmptyRoot.js';

type Json = Record<string, any>;
export const CODEX_REVERT_SETTLEMENT_METHOD = 'handmux/thread/revert/settled';
export const CODEX_REVERT_CLAIM_METHOD = 'handmux/thread/revert/claim';
export const CODEX_REVERT_RELEASE_METHOD = 'handmux/thread/revert/release';
export const CODEX_DIAGNOSTICS_METHOD = 'server/diagnostics';
export interface CodexRelayObserver { relayId: string; observerId: string }

export function codexDiagnosticPid(result: unknown): number | undefined {
  const id = record(record(result)?.process)?.id;
  return Number.isSafeInteger(id) && id > 1 && id <= 2_147_483_647 ? id : undefined;
}

export function codexProcessExited(pid: number): boolean {
  try { process.kill(pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
  return false;
}
const OBSERVER_THREAD_METHODS = new Set([
  'thread/read', 'thread/resume', 'thread/turns/list', 'thread/items/list', 'thread/compact/start',
  'thread/revert', 'thread/queue/list',
  'thread/goal/get', 'thread/goal/set', 'thread/goal/clear', 'thread/settings/update',
  'turn/start', 'turn/steer', 'turn/interrupt',
]);
const ROOT_SELECTION_METHODS = new Set(['thread/start', 'thread/resume', 'thread/fork']);
const HISTORY_WRITE_METHODS = new Set([
  ...ROOT_SELECTION_METHODS, 'thread/revert', 'thread/rollback', 'thread/compact/start', 'thread/inject_items',
  'turn/start', 'turn/steer', 'turn/interrupt', 'review/start', 'thread/shellCommand',
  'thread/goal/set', 'thread/goal/clear',
  'thread/queue/add', 'thread/queue/start', 'thread/queue/update', 'thread/queue/delete', 'thread/queue/reorder',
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

export async function probeSharedCodexRoot(socketPath: string, id: string): Promise<'loaded' | 'absent'> {
  if (!isSessionUuid(id)) throw new Error('Invalid Codex root identity');
  return await withSharedCodex(socketPath, async (rpc) => {
    let cursor: string | null = null;
    const seen = new Set<string>();
    for (let page = 0; page < 100; page += 1) {
      const result = await rpc('thread/loaded/list', { limit: 100, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(result.data) || !result.data.every((entry: unknown) => typeof entry === 'string')) {
        throw new Error('Shared Codex returned invalid loaded roots');
      }
      if (result.data.includes(id)) {
        const result = await rpc('thread/read', { threadId: id, includeTurns: false });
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

export interface CodexPaneRelayOptions { socketPath: string; upstreamPath: string; threadId: string | null; owned?: true }
export interface CodexPaneRelay {
  currentThread(): string | null;
  close(): Promise<void>;
}
// Each downstream has its own upstream connection: JSON-RPC ids and approval replies cannot cross clients.
// Only the single pane TUI can change root selection; observers are fenced to the current generation.
export async function startCodexPaneRelay({ socketPath, upstreamPath, threadId: initial, owned }: CodexPaneRelayOptions): Promise<CodexPaneRelay> {
  if ((initial === null ? !owned : !isSessionUuid(initial)) || socketPath === upstreamPath) throw new Error('Invalid pane relay target');
  const paneRoot = (value: unknown, expected?: string, writable = true): boolean => {
    if (!owned) return rootThread(value, expected, writable);
    // Older isolated App Servers omitted source and writability fields. Only the pane's TUI may bind.
    const thread = record(value);
    return !!thread && isSessionUuid(thread.id) && (!expected || thread.id === expected)
      && (thread.sessionId === undefined || thread.sessionId === thread.id) && thread.parentThreadId == null
      && (thread.threadSource == null || thread.threadSource === 'user')
      && (!writable || (thread.ephemeral !== true && thread.readOnly !== true && thread.canAcceptDirectInput !== false));
  };
  let current = initial;
  let selected = false;
  let generation = 0;
  let tui: WebSocket | null = null;
  let selection = 0;
  let closed = false;
  const writes = new Set<symbol>();
  const relayId = randomUUID();
  const observers = new Set<string>();
  let boundPath: string | undefined;
  let revertWrite: { write?: symbol; observerId: string; threadId: string; path?: string; pid?: number;
    retainedTurnId?: string | null; replied?: true; notified?: true; upstreamLost: boolean } | undefined;
  const finishWrite = (write: symbol | undefined): void => {
    if (!write) return;
    writes.delete(write);
    if (revertWrite?.write === write) revertWrite = undefined;
  };
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: '/rpc', maxPayload: 32 * 1024 * 1024 });
  const upstreams = new Set<WebSocket>();
  const select = (id: string): void => {
    selected = true;
    if (current === id) return;
    current = id; generation += 1;
    boundPath = undefined;
    // Old observers carry stale requests/approvals. Reconnect through the existing discovery path.
    for (const observer of wss.clients) if (observer !== tui) observer.close(1012, 'Pane root changed');
  };
  const suspend = (): void => {
    selected = false; generation += 1;
    for (const observer of wss.clients) if (observer !== tui) observer.close(1012, 'Pane root is not writable');
  };
  wss.on('connection', (downstream) => {
    const observerId = randomUUID();
    const upstream = connect(upstreamPath);
    upstreams.add(upstream);
    let ready = false;
    let detached = false;
    let nativePid: number | undefined;
    let verifiedRoot: string | undefined;
    let verifiedPath: string | undefined;
    let role: 'unknown' | 'tui' | 'observer' = 'unknown';
    const queue: string[] = [];
    const requests = new Map<string, { method: string; generation: number; selection?: number; write?: symbol;
      frontier?: true }>();
    const approvals = new Map<string, number>();
    const key = (id: unknown): string => JSON.stringify(id);
    const sendError = (id: unknown, message: string): void => {
      if (id !== undefined && downstream.readyState === WebSocket.OPEN) downstream.send(JSON.stringify({ id, error: { code: -32600, message } }));
    };
    const send = (raw: string): void => { if (ready) upstream.send(raw); else queue.push(raw); };
    const recoverExitedDaemon = (): void => {
      if (revertWrite?.upstreamLost && verifiedRoot === current && revertWrite.threadId === current
        && nativePid && revertWrite.pid && nativePid !== revertWrite.pid && codexProcessExited(revertWrite.pid)) {
        finishWrite(revertWrite.write);
      }
    };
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
        } else {
          role = 'observer';
          observers.add(observerId);
        }
      } else if (role === 'unknown') { sendError(message.id, 'Initialize this connection first'); return; }
      if (role === 'observer') {
        if (!method) {
          if (approvals.get(key(message.id)) !== generation) { sendError(message.id, 'Approval no longer belongs to the bound root'); return; }
          approvals.delete(key(message.id));
        } else if (method === 'thread/loaded/list') {
          downstream.send(JSON.stringify({ id: message.id, result: { data: selected ? [current] : [], nextCursor: null } })); return;
        } else if (method === CODEX_DIAGNOSTICS_METHOD && selected) {
          // The observer needs the daemon PID to recover an unresolved write after upstream exits.
        } else if (method === CODEX_REVERT_SETTLEMENT_METHOD) {
          const params = record(message.params);
          if (!current || params?.threadId !== current) {
            sendError(message.id, 'Revert settlement does not target this pane generation'); return;
          }
          if (params.relayId === undefined && params.observerId === undefined && selected) {
            downstream.send(JSON.stringify({ id: message.id, result: { pending: revertWrite?.threadId === current } })); return;
          }
          if (params.relayId !== relayId || typeof params.observerId !== 'string') {
            sendError(message.id, 'Revert settlement does not target this pane generation'); return;
          }
          const settled = !observers.has(params.observerId) && revertWrite?.observerId !== params.observerId;
          const needsReadback = revertWrite?.observerId === params.observerId && revertWrite.notified === true;
          downstream.send(JSON.stringify({ id: message.id, result: { settled, ...(needsReadback ? { needsReadback: true } : {}) } })); return;
        } else if (method === CODEX_REVERT_CLAIM_METHOD || method === CODEX_REVERT_RELEASE_METHOD) {
          if (!current || message.params?.threadId !== current || !ready
            || (method === CODEX_REVERT_CLAIM_METHOD && (!selected || !tui))) {
            sendError(message.id, 'Revert does not target this pane\'s bound root'); return;
          }
          if (method === CODEX_REVERT_CLAIM_METHOD) {
            const claimed = !revertWrite && !writes.size && nativePid !== undefined;
            if (claimed) revertWrite = { observerId, threadId: current, upstreamLost: false,
              ...(message.params.retainedTurnId === null || typeof message.params.retainedTurnId === 'string'
                ? { retainedTurnId: message.params.retainedTurnId } : {}),
              ...(nativePid === undefined ? {} : { pid: nativePid }), ...(boundPath ? { path: boundPath } : {}) };
            downstream.send(JSON.stringify({ id: message.id, result: { claimed } }));
          } else {
            if (revertWrite?.observerId === observerId && !revertWrite.write) {
              revertWrite = undefined;
            }
            downstream.send(JSON.stringify({ id: message.id, result: {} }));
          }
          return;
        } else if (!['initialize', 'initialized', 'config/read', 'configRequirements/read', 'model/list', 'account/read', 'account/rateLimits/read'].includes(method)) {
          if (!selected || !OBSERVER_THREAD_METHODS.has(method) || threadId(message) !== current) {
            sendError(message.id, 'Request does not target this pane\'s bound root'); return;
          }
        }
        if (method === 'thread/revert' && (!tui || message.params?.threadId !== current
          || typeof message.params.beforeTurnId !== 'string' || !message.params.beforeTurnId)) {
          sendError(message.id, 'Revert requires this pane\'s bound root and a turn'); return;
        }
        if (method === 'thread/revert' && (revertWrite?.observerId !== observerId || revertWrite.write || revertWrite.replied)) {
          sendError(message.id, 'This pane history is busy'); return;
        }
      }
      if (HISTORY_WRITE_METHODS.has(method)) {
        if (message.id == null || requests.has(key(message.id))) {
          sendError(message.id, 'History mutation requires a unique request id'); return;
        }
        const claimedRevert = method === 'thread/revert' && revertWrite?.observerId === observerId && !revertWrite.write && !revertWrite.replied;
        const recoverySelection = role === 'tui' && ROOT_SELECTION_METHODS.has(method);
        const blocksWrite = revertWrite && (!revertWrite.upstreamLost
          || (!recoverySelection && (threadId(message) ?? current) === revertWrite.threadId));
        if ((blocksWrite && !claimedRevert) || (role === 'observer' && method === 'thread/revert' && writes.size)) {
          sendError(message.id, 'This pane history is busy'); return;
        }
      }
      if (message.id !== undefined && method) {
        const choosesRoot = role === 'tui' && ROOT_SELECTION_METHODS.has(method);
        const write = HISTORY_WRITE_METHODS.has(method) ? Symbol() : undefined;
        if (write) writes.add(write);
        if (method === 'thread/revert' && role === 'observer' && write && revertWrite?.observerId === observerId) {
          revertWrite.write = write;
        }
        const frontier = method === 'thread/turns/list' && threadId(message) === current
          && message.params?.limit === 1 && message.params.sortDirection === 'desc' && message.params.cursor == null;
        requests.set(key(message.id), { method, generation, ...(write ? { write } : {}),
          ...(frontier ? { frontier: true } : {}),
          ...(choosesRoot ? { selection: ++selection } : {}) });
      }
      send(raw.toString());
    });
    upstream.on('open', () => { ready = true; for (const raw of queue.splice(0)) upstream.send(raw); });
    upstream.on('message', (raw) => {
      let message: Json | null; try { message = record(JSON.parse(raw.toString())); } catch { downstream.close(1003); return; }
      if (!message) { downstream.close(1003); return; }
      if (message.method === 'thread/reverted' && revertWrite?.write && threadId(message) === revertWrite.threadId) {
        revertWrite.notified = true;
      }
      if (!message.method && message.id !== undefined) {
        const request = requests.get(key(message.id)); requests.delete(key(message.id));
        if (!request) return;
        if (request.write && request.write === revertWrite?.write && !detached && role === 'observer') {
          writes.delete(request.write);
          delete revertWrite.write;
          revertWrite.replied = true;
        } else finishWrite(request.write);
        if (detached) {
          upstreams.delete(upstream);
          upstream.terminate();
          return;
        }
        if (role === 'observer' && request.generation !== generation) return;
        if (role === 'tui' && request.selection === selection && !message.error
          && paneRoot(message.result?.thread, undefined, false)) {
          if (paneRoot(message.result.thread)) select(message.result.thread.id);
          else suspend();
        }
        if (role === 'observer' && request.method === 'thread/resume' && !message.error
          && !paneRoot(message.result?.thread, current ?? undefined)) {
          sendError(message.id, 'Shared Codex did not resume the bound writable root');
          suspend(); return;
        }
        if (request.method === CODEX_DIAGNOSTICS_METHOD) {
          nativePid = codexDiagnosticPid(message.result);
          recoverExitedDaemon();
        }
        if (request.method === 'thread/read' && current && rootThread(message.result?.thread, current)
          && typeof message.result.thread.path === 'string') {
          boundPath = message.result.thread.path;
          verifiedRoot = current;
          verifiedPath = boundPath;
          recoverExitedDaemon();
        }
        if (request.frontier && request.generation === generation && revertWrite?.notified && revertWrite.path
          && revertWrite.threadId === verifiedRoot && verifiedRoot === current && verifiedPath && verifiedPath !== revertWrite.path) {
          const frontier = message.result?.data;
          const retained = revertWrite.retainedTurnId;
          if (Array.isArray(frontier) && (retained === null ? frontier.length === 0 && message.result.nextCursor === null
            : typeof retained === 'string' && frontier.length === 1 && record(frontier[0])?.id === retained)) {
            finishWrite(revertWrite.write);
          }
        }
        if (role === 'observer' && request.method === 'initialize' && record(message.result)) {
          message.result.handmuxPaneRelay = { relayId, observerId };
          if (downstream.readyState === WebSocket.OPEN) downstream.send(JSON.stringify(message));
          return;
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
    const clean = (): void => {
      observers.delete(observerId);
      detached = true;
      for (const [id, request] of requests) {
        if (request.write && request.write === revertWrite?.write && ready) continue;
        requests.delete(id);
        finishWrite(request.write);
      }
      if (revertWrite?.observerId === observerId && !revertWrite.write) revertWrite = undefined;
      // A revert can be committed after its observer goes away. Keep this upstream solely to drain the reply.
      if (!requests.size) {
        upstreams.delete(upstream);
        upstream.terminate();
      }
      if (tui === downstream) { tui = null; suspend(); }
    };
    downstream.on('close', clean);
    downstream.on('error', clean);
    upstream.on('close', () => {
      for (const request of requests.values()) {
        if (request.write && request.write === revertWrite?.write && ready) {
          revertWrite.upstreamLost = true;
          writes.delete(request.write);
        }
        else finishWrite(request.write);
      }
      requests.clear();
      upstreams.delete(upstream);
      downstream.close(1011, 'Shared Codex connection closed');
    });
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
