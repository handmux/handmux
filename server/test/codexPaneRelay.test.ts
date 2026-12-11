import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { startCodexPaneRelay, probeSharedCodexRoot } from '../src/cli/codexPaneRelay.js';

const ROOT = '12345678-1234-1234-1234-123456789abc';
const OTHER = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CHILD = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
function connect(socket: string) {
  return new WebSocket('ws://localhost/rpc', { createConnection: () => net.createConnection(socket) });
}
async function client(socket: string, name = 'handmux') {
  const ws = connect(socket);
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  cleanups.push(async () => { ws.terminate(); });
  let seq = 0;
  const rpc = (method: string, params: unknown = {}) => new Promise<any>((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { ws.off('message', onMessage); reject(new Error(`timeout:${method}`)); }, 1500);
    const onMessage = (raw: WebSocket.RawData) => {
      const response = JSON.parse(raw.toString());
      if (response.id !== id) return;
      clearTimeout(timer); ws.off('message', onMessage);
      response.error ? reject(new Error(response.error.message)) : resolve(response.result);
    };
    ws.on('message', onMessage); ws.send(JSON.stringify({ id, method, params }));
  });
  const initialized = await rpc('initialize', { clientInfo: { name, version: 'test' } });
  ws.send(JSON.stringify({ method: 'initialized', params: {} }));
  return { ws, rpc, initialized };
}
async function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-relay-'));
  const upstreamPath = path.join(dir, 'up.sock');
  const socketPath = path.join(dir, 'pane.sock');
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: '/rpc' });
  const calls: any[] = [];
  const behavior = { readOnly: false, failResume: false, unknownInput: false, deferResume: false, deferRevert: false,
    legacy: false, pathSuffix: '', latestTurnId: 'turn-a',
    nativePid: process.pid, revertingPeer: null as WebSocket | null };
  const deferred: Array<() => void> = [];
  const thread = (id: string) => behavior.legacy ? { id, status: { type: 'idle' } } : ({ id, sessionId: id, parentThreadId: id === CHILD ? ROOT : null,
    threadSource: id === CHILD ? 'subagent' : 'user', ephemeral: false, path: `/tmp/${id}${behavior.pathSuffix}.jsonl`, status: { type: 'idle' },
    canAcceptDirectInput: behavior.unknownInput ? null : !behavior.readOnly });
  wss.on('connection', (ws) => ws.on('message', (raw) => {
    const request = JSON.parse(raw.toString()); calls.push(request);
    if (request.id === undefined) return;
    const id = request.params?.threadId ?? ROOT;
    const result = request.method === 'initialize' ? { userAgent: 'fixture/0.162.1' }
      : request.method === 'server/diagnostics' ? { process: { id: behavior.nativePid } }
      : request.method === 'thread/turns/list' ? { data: [{ id: behavior.latestTurnId }], nextCursor: null }
      : request.method === 'thread/loaded/list' ? { data: [ROOT, OTHER, CHILD] }
        : ['thread/read', 'thread/resume', 'thread/start', 'thread/fork'].includes(request.method)
          ? { thread: thread(id) } : { ok: true };
    if (request.method === 'thread/revert' && behavior.deferRevert) {
      behavior.revertingPeer = ws;
      deferred.push(() => ws.send(JSON.stringify({ id: request.id, error: { code: -32603, message: 'native refusal' } })));
    } else if (request.method === 'thread/resume' && behavior.deferResume) {
      behavior.deferResume = false;
      deferred.push(() => ws.send(JSON.stringify({ id: request.id, result })));
    } else if (request.method === 'thread/resume' && behavior.failResume) {
      ws.send(JSON.stringify({ id: request.id, error: { code: -32603, message: 'native history unavailable' } }));
    } else ws.send(JSON.stringify({ id: request.id, result }));
  }));
  await new Promise<void>((resolve) => server.listen(upstreamPath, resolve));
  cleanups.push(async () => { for (const ws of wss.clients) ws.terminate(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  return { upstreamPath, socketPath, wss, calls, behavior, deferred };
}
describe('pane-owned shared Codex relay', () => {
  it.each([false, true])('binds a fresh owned pane only when its TUI selects a root (legacy %s)', async (legacy) => {
    const f = await fixture();
    f.behavior.legacy = legacy;
    const relay = await startCodexPaneRelay({ ...f, threadId: null, owned: true }); cleanups.push(relay.close);
    const observer = await client(f.socketPath);
    await expect(observer.rpc('thread/loaded/list')).resolves.toMatchObject({ data: [] });
    await expect(observer.rpc('turn/start', { threadId: ROOT })).rejects.toThrow(/bound/);
    const tui = await client(f.socketPath, 'codex-tui');
    await tui.rpc('thread/start', { threadId: ROOT });
    const boundObserver = await client(f.socketPath);
    await expect(boundObserver.rpc('thread/loaded/list')).resolves.toMatchObject({ data: [ROOT] });
    await expect(boundObserver.rpc('thread/resume', { threadId: ROOT })).resolves.toMatchObject({ thread: { id: ROOT } });
    await expect(boundObserver.rpc('turn/start', { threadId: ROOT })).resolves.toEqual({ ok: true });
    if (!legacy) {
      f.behavior.readOnly = true;
      await tui.rpc('thread/resume', { threadId: OTHER });
      const downgraded = await client(f.socketPath);
      await expect(downgraded.rpc('thread/loaded/list')).resolves.toMatchObject({ data: [] });
    }
  });
  it('verifies an exact loaded root and rejects subagent ownership without resuming anything', async () => {
    const f = await fixture();
    await expect(probeSharedCodexRoot(f.upstreamPath, ROOT)).resolves.toBe('loaded');
    await expect(probeSharedCodexRoot(f.upstreamPath, 'cccccccc-cccc-cccc-cccc-cccccccccccc')).resolves.toBe('absent');
    await expect(probeSharedCodexRoot(f.upstreamPath, CHILD)).rejects.toThrow(/root/);
    f.behavior.unknownInput = true;
    await expect(probeSharedCodexRoot(f.upstreamPath, ROOT)).rejects.toThrow(/writable root/);
    expect(f.calls.some((call) => call.method === 'thread/resume')).toBe(false);
  });
  it('publishes only its bound root and rejects writes to another pane root', async () => {
    const f = await fixture();
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const observer = await client(f.socketPath);
    await expect(observer.rpc('thread/loaded/list')).resolves.toEqual({ data: [], nextCursor: null });
    const tui = await client(f.socketPath, 'codex-tui');
    await tui.rpc('thread/resume', { threadId: ROOT });
    await expect(observer.rpc('thread/loaded/list')).resolves.toEqual({ data: [ROOT], nextCursor: null });
    await expect(observer.rpc('turn/start', { threadId: OTHER })).rejects.toThrow(/bound/);
    await expect(observer.rpc('turn/start', { threadId: ROOT })).resolves.toEqual({ ok: true });
    await expect(observer.rpc('thread/items/list', { threadId: ROOT })).resolves.toEqual({ ok: true });
    await expect(observer.rpc('thread/items/list', { threadId: OTHER })).rejects.toThrow(/bound/);
    await expect(observer.rpc('thread/revert', { threadId: OTHER, beforeTurnId: 'turn-1' })).rejects.toThrow(/bound/);
    await observer.rpc('server/diagnostics');
    await expect(observer.rpc('handmux/thread/revert/claim', { threadId: ROOT })).resolves.toEqual({ claimed: true });
    await expect(tui.rpc('turn/start', { threadId: ROOT })).rejects.toThrow(/busy/);
    await expect(observer.rpc('thread/revert', { threadId: ROOT, beforeTurnId: 'turn-1' })).resolves.toEqual({ ok: true });
    await expect(tui.rpc('turn/start', { threadId: ROOT })).rejects.toThrow(/busy/);
    await observer.rpc('handmux/thread/revert/release', { threadId: ROOT });
    await expect(observer.rpc('thread/list', { threadId: ROOT })).rejects.toThrow(/bound/);
    expect(f.calls.some((call) => call.method === 'turn/start' && call.params.threadId === OTHER)).toBe(false);
  });
  it('changes the binding only after its TUI successfully selects a root, never from unrelated notifications or subagents', async () => {
    const f = await fixture();
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const tui = await client(f.socketPath, 'codex-tui');
    await tui.rpc('thread/resume', { threadId: ROOT });
    const observer = await client(f.socketPath);
    await observer.rpc('server/diagnostics');
    const notifications: any[] = [];
    observer.ws.on('message', (raw) => { const v = JSON.parse(raw.toString()); if (v.method) notifications.push(v); });
    for (const upstream of f.wss.clients) upstream.send(JSON.stringify({ method: 'thread/started', params: {
      thread: { id: OTHER, parentThreadId: null, threadSource: 'user' },
    } }));
    for (const upstream of f.wss.clients) upstream.send(JSON.stringify({ method: 'turn/started', params: { unclassified: OTHER } }));
    await observer.rpc('config/read');
    expect(notifications).toEqual([]);
    await tui.rpc('thread/resume', { threadId: CHILD });
    expect(relay.currentThread()).toBe(ROOT);
    await tui.rpc('thread/resume', { threadId: OTHER });
    expect(relay.currentThread()).toBe(OTHER);
    const nextObserver = await client(f.socketPath);
    await expect(nextObserver.rpc('thread/loaded/list')).resolves.toEqual({ data: [OTHER], nextCursor: null });
    await expect(nextObserver.rpc('turn/interrupt', { threadId: ROOT })).rejects.toThrow(/bound/);
    await relay.close();
    expect(fs.existsSync(f.upstreamPath)).toBe(true);
  });
  it('does not start an observer revert while its TUI is selecting another root', async () => {
    const f = await fixture();
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const tui = await client(f.socketPath, 'codex-tui');
    await tui.rpc('thread/resume', { threadId: ROOT });
    const observer = await client(f.socketPath);
    f.behavior.deferResume = true;
    const switching = tui.rpc('thread/resume', { threadId: OTHER });
    await vi.waitFor(() => expect(f.deferred).toHaveLength(1));
    await expect(observer.rpc('handmux/thread/revert/claim', { threadId: ROOT })).resolves.toEqual({ claimed: false });
    await expect(observer.rpc('thread/revert', { threadId: ROOT, beforeTurnId: 'turn-1' })).rejects.toThrow(/busy/);
    expect(f.calls.filter(({ method }) => method === 'thread/revert')).toEqual([]);
    f.deferred[0]!();
    await switching;
    expect(relay.currentThread()).toBe(OTHER);
  });
  it('fences an in-flight revert after its observer disconnects and releases after the upstream reply', async () => {
    const f = await fixture();
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const tui = await client(f.socketPath, 'codex-tui');
    await tui.rpc('thread/resume', { threadId: ROOT });
    const observer = await client(f.socketPath);
    f.behavior.deferRevert = true;
    await observer.rpc('server/diagnostics');
    await expect(observer.rpc('handmux/thread/revert/claim', { threadId: ROOT })).resolves.toEqual({ claimed: true });
    const reverted = observer.rpc('thread/revert', { threadId: ROOT, beforeTurnId: 'turn-1' }).catch(() => {});
    await vi.waitFor(() => expect(f.deferred).toHaveLength(1));
    observer.ws.terminate();
    const replacement = await client(f.socketPath);
    const scope = { threadId: ROOT, ...observer.initialized.handmuxPaneRelay };
    await expect(replacement.rpc('handmux/thread/revert/settled', scope)).resolves.toEqual({ settled: false });
    await expect(tui.rpc('turn/start', { threadId: ROOT })).rejects.toThrow(/busy/);
    f.deferred[0]!();
    await vi.waitFor(async () => expect(await replacement.rpc('handmux/thread/revert/settled', scope))
      .toEqual({ settled: true }));
    await expect(tui.rpc('turn/start', { threadId: ROOT })).resolves.toEqual({ ok: true });
    expect(f.calls.filter(({ method }) => method === 'thread/revert')).toHaveLength(1);
    void reverted;
  });
  it('recovers an unchanged root after true upstream loss only when the former daemon has exited', async () => {
    const f = await fixture();
    f.behavior.nativePid = 2_147_483_647;
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const tui = await client(f.socketPath, 'codex-tui');
    await tui.rpc('thread/resume', { threadId: ROOT });
    const observer = await client(f.socketPath);
    await observer.rpc('server/diagnostics');
    expect(await observer.rpc('handmux/thread/revert/claim', { threadId: ROOT })).toEqual({ claimed: true });
    f.behavior.deferRevert = true;
    void observer.rpc('thread/revert', { threadId: ROOT, beforeTurnId: 'turn-1' }).catch(() => {});
    await vi.waitFor(() => expect(f.behavior.revertingPeer).toBeTruthy());
    const lost = new Promise<void>((resolve) => observer.ws.once('close', () => resolve()));
    f.behavior.revertingPeer!.terminate();
    await lost;
    const replacement = await client(f.socketPath);
    const scope = { threadId: ROOT, ...observer.initialized.handmuxPaneRelay };
    await replacement.rpc('server/diagnostics');
    await replacement.rpc('thread/read', { threadId: ROOT, includeTurns: false });
    await expect(replacement.rpc('handmux/thread/revert/settled', scope)).resolves.toEqual({ settled: false });
    await expect(tui.rpc('turn/start', { threadId: ROOT })).rejects.toThrow(/busy/);
    f.behavior.nativePid = process.pid;
    await replacement.rpc('server/diagnostics');
    await replacement.rpc('thread/read', { threadId: ROOT, includeTurns: false });
    await expect(replacement.rpc('handmux/thread/revert/settled', scope)).resolves.toEqual({ settled: true });
    await expect(tui.rpc('turn/start', { threadId: ROOT })).resolves.toEqual({ ok: true });
    expect(f.calls.filter(({ method }) => method === 'thread/revert')).toHaveLength(1);
  });
  it('requires the same-root native broadcast and retained frontier when an origin upstream was lost', async () => {
    const f = await fixture();
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const tui = await client(f.socketPath, 'codex-tui');
    await tui.rpc('thread/resume', { threadId: ROOT });
    const observer = await client(f.socketPath);
    await observer.rpc('server/diagnostics');
    await observer.rpc('thread/read', { threadId: ROOT, includeTurns: false });
    expect(await observer.rpc('handmux/thread/revert/claim', { threadId: ROOT, retainedTurnId: 'turn-a' }))
      .toEqual({ claimed: true });
    f.behavior.deferRevert = true;
    void observer.rpc('thread/revert', { threadId: ROOT, beforeTurnId: 'turn-1' }).catch(() => {});
    await vi.waitFor(() => expect(f.behavior.revertingPeer).toBeTruthy());
    const lost = new Promise<void>((resolve) => observer.ws.once('close', () => resolve()));
    f.behavior.revertingPeer!.terminate();
    await lost;
    const replacement = await client(f.socketPath);
    const scope = { threadId: ROOT, ...observer.initialized.handmuxPaneRelay };
    const frontier = { threadId: ROOT, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' };
    f.behavior.pathSuffix = '_replacement';
    await replacement.rpc('thread/read', { threadId: ROOT, includeTurns: false });
    await replacement.rpc('thread/turns/list', frontier);
    await expect(replacement.rpc('handmux/thread/revert/settled', scope)).resolves.toEqual({ settled: false });
    for (const ws of f.wss.clients) {
      ws.send(JSON.stringify({ method: 'thread/reverted', params: { threadId: ROOT } }));
    }
    await vi.waitFor(async () => expect(await replacement.rpc('handmux/thread/revert/settled', scope))
      .toEqual({ settled: false, needsReadback: true }));
    await expect(tui.rpc('turn/start', { threadId: ROOT })).rejects.toThrow(/busy/);
    f.behavior.latestTurnId = 'wrong-frontier';
    await replacement.rpc('thread/turns/list', frontier);
    await expect(tui.rpc('turn/start', { threadId: ROOT })).rejects.toThrow(/busy/);
    f.behavior.latestTurnId = 'turn-a';
    await replacement.rpc('thread/read', { threadId: ROOT, includeTurns: false });
    await replacement.rpc('thread/turns/list', frontier);
    await expect(replacement.rpc('handmux/thread/revert/settled', scope)).resolves.toEqual({ settled: true });
    await expect(tui.rpc('turn/start', { threadId: ROOT })).resolves.toEqual({ ok: true });
    expect(f.calls.filter(({ method }) => method === 'thread/revert')).toHaveLength(1);
  });

  it('suspends the pane on TUI disconnect and keeps exact-origin settlement readable while unbound', async () => {
    const f = await fixture();
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const tui = await client(f.socketPath, 'codex-tui');
    await tui.rpc('thread/resume', { threadId: ROOT });
    const old = await client(f.socketPath);
    const changed = new Promise<void>((resolve) => old.ws.once('close', () => resolve()));
    tui.ws.terminate();
    await changed;
    const newTui = await client(f.socketPath, 'codex-tui');
    const observer = await client(f.socketPath);
    await expect(observer.rpc('thread/loaded/list')).resolves.toMatchObject({ data: [] });
    await expect(observer.rpc('turn/start', { threadId: ROOT })).rejects.toThrow(/bound/);
    await expect(observer.rpc('handmux/thread/revert/settled', { threadId: ROOT, ...old.initialized.handmuxPaneRelay }))
      .resolves.toEqual({ settled: true });
    await newTui.rpc('thread/resume', { threadId: ROOT });
    await expect(observer.rpc('thread/loaded/list')).resolves.toMatchObject({ data: [ROOT] });
  });
  it('keeps native TUI revert separate from Handmux recovery tickets', async () => {
    const f = await fixture();
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const tui = await client(f.socketPath, 'codex-tui');
    await tui.rpc('thread/resume', { threadId: ROOT });
    f.behavior.deferRevert = true;
    void tui.rpc('thread/revert', { threadId: ROOT, beforeTurnId: 'turn-1' }).catch(() => {});
    await vi.waitFor(() => expect(f.behavior.revertingPeer).toBeTruthy());
    const observer = await client(f.socketPath);
    await observer.rpc('server/diagnostics');
    await expect(observer.rpc('handmux/thread/revert/claim', { threadId: ROOT })).resolves.toEqual({ claimed: false });
    const lost = new Promise<void>((resolve) => tui.ws.once('close', () => resolve()));
    f.behavior.revertingPeer!.terminate();
    await lost;
    const nextTui = await client(f.socketPath, 'codex-tui');
    await nextTui.rpc('thread/resume', { threadId: ROOT });
    await expect(nextTui.rpc('turn/start', { threadId: ROOT })).resolves.toEqual({ ok: true });
    const replacement = await client(f.socketPath);
    await expect(replacement.rpc('handmux/thread/revert/settled', { threadId: ROOT })).resolves.toEqual({ pending: false });
  });
  it('does not publish or write a read-only or failed TUI recovery as an active binding', async () => {
    const f = await fixture();
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const tui = await client(f.socketPath, 'codex-tui');
    f.behavior.failResume = true;
    await expect(tui.rpc('thread/resume', { threadId: ROOT })).rejects.toThrow(/native history/);
    let observer = await client(f.socketPath);
    await expect(observer.rpc('thread/loaded/list')).resolves.toMatchObject({ data: [] });
    f.behavior.failResume = false;
    await tui.rpc('thread/resume', { threadId: ROOT });
    await expect(observer.rpc('thread/loaded/list')).resolves.toMatchObject({ data: [ROOT] });
    f.behavior.readOnly = true;
    await tui.rpc('thread/resume', { threadId: OTHER });
    observer = await client(f.socketPath);
    await expect(observer.rpc('thread/loaded/list')).resolves.toMatchObject({ data: [] });
    await expect(observer.rpc('turn/start', { threadId: ROOT })).rejects.toThrow(/bound/);
  });
  it('closes malformed non-object JSON without forwarding it upstream', async () => {
    const f = await fixture();
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const observer = await client(f.socketPath);
    const closed = new Promise<number>((resolve) => observer.ws.once('close', resolve));
    observer.ws.send('null');
    await expect(closed).resolves.toBe(1003);
  });
  it('ignores a late observer resume response before it can suspend the replacement root', async () => {
    const f = await fixture();
    const relay = await startCodexPaneRelay({ ...f, threadId: ROOT }); cleanups.push(relay.close);
    const tui = await client(f.socketPath, 'codex-tui');
    await tui.rpc('thread/resume', { threadId: ROOT });
    const observer = await client(f.socketPath);
    // A peer can take time to acknowledge close; its outstanding upstream reply can arrive in that gap.
    observer.ws.close = () => {};
    f.behavior.deferResume = true;
    const oldRequest = observer.rpc('thread/resume', { threadId: ROOT }).catch(() => {});
    while (!f.deferred.length) await new Promise((resolve) => setTimeout(resolve, 1));
    await tui.rpc('thread/resume', { threadId: OTHER });
    f.deferred[0]!();
    const replacement = await client(f.socketPath);
    await expect(replacement.rpc('thread/loaded/list')).resolves.toMatchObject({ data: [OTHER] });
    observer.ws.terminate();
    void oldRequest;
  });
});
