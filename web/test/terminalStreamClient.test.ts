import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openTerminalStream } from '../src/terminalStreamClient.js';
import type { TerminalStreamStatus } from '../src/terminalStreamClient.js';
import { terminalStreamEnabled } from '../src/terminalTransport.js';
import { applyAuthStatus } from '../src/authSession.js';

interface SentMessage {
  type: string;
  [key: string]: unknown;
}

function isSentMessage(value: unknown): value is SentMessage {
  return typeof value === 'object' && value !== null && 'type' in value
    && typeof value.type === 'string';
}

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = 0;
  binaryType: BinaryType = 'blob';
  sent: SentMessage[] = [];
  closeReason = '';
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(url: string | URL) {
    this.url = String(url);
    FakeWebSocket.instances.push(this);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  message(data: string | ArrayBuffer): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }

  send(data: string): void {
    const parsed: unknown = JSON.parse(data);
    if (!isSentMessage(parsed)) throw new Error('invalid client message');
    this.sent.push(parsed);
  }

  close(code = 1000, reason = ''): void {
    // Browser-initiated closes are more restricted than incoming CloseEvents.
    if (code !== 1000 && (code < 3000 || code > 4999)) {
      throw new DOMException('Invalid WebSocket close code', 'InvalidAccessError');
    }
    this.receiveClose(code, reason);
  }

  receiveClose(code: number, reason = ''): void {
    this.readyState = 3;
    this.closeReason = reason;
    this.onclose?.(new CloseEvent('close', { code, reason }));
  }
}

const seedFrame = (overrides: Record<string, unknown> = {}): string => JSON.stringify({
  type: 'seed',
  ansi: '',
  width: 80,
  height: 24,
  historyLines: 0,
  alt: false,
  mouseAware: false,
  mouseSgr: false,
  ...overrides,
});
const readyFrame = (overrides: Record<string, unknown> = {}): string => JSON.stringify({
  type: 'ready',
  cur: { row: 0, col: 0, vis: true },
  ...overrides,
});

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function latestSocket(): FakeWebSocket {
  const socket = FakeWebSocket.instances.at(-1);
  if (!socket) throw new Error('expected a fake WebSocket instance');
  return socket;
}

function socketAt(index: number): FakeWebSocket {
  const socket = FakeWebSocket.instances[index];
  if (!socket) throw new Error(`expected fake WebSocket instance ${index}`);
  return socket;
}

describe('terminalStreamEnabled', () => {
  it('is enabled by default and supports an emergency query override', () => {
    expect(terminalStreamEnabled({ search: '?terminalStream=1' })).toBe(true);
    expect(terminalStreamEnabled({ search: '' })).toBe(true);
    expect(terminalStreamEnabled({ search: '?terminalStream=0' })).toBe(false);
    expect(terminalStreamEnabled({ search: '' }, 'snapshot')).toBe(false);
    expect(terminalStreamEnabled({ search: '?terminalStream=1' }, 'snapshot')).toBe(false);
  });
});

describe('openTerminalStream', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    window.history.replaceState({}, '', '/');
  });

  it('restores a Rex snapshot larger than the increment budget before delivering PTY data', async () => {
    const resumed = deferred();
    const snapshots: Uint8Array[] = [];
    const data: Uint8Array[] = [];
    const statuses: TerminalStreamStatus[] = [];
    const stream = openTerminalStream({
      pane: 'rex-pane',
      WebSocketCtor: FakeWebSocket,
      maxPendingDataBytes: 4,
      onRexSeed: (nonce, bytes) => {
        expect(nonce).toBe('18446744073709551615');
        snapshots.push(bytes);
        return resumed.promise;
      },
      onData: (bytes) => { data.push(bytes); },
      onStatus: (status) => { statuses.push(status); },
    });
    const ws = latestSocket();
    try {
      ws.open();
      ws.message(JSON.stringify({ type: 'rex-seed', nonce: '18446744073709551615' }));
      ws.message(new Uint8Array([1, 2, 3, 4, 5]).buffer);
      ws.message(new Uint8Array([6, 7]).buffer);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(snapshots).toEqual([new Uint8Array([1, 2, 3, 4, 5])]);
      expect(data).toEqual([]);
      expect(statuses).not.toContain('live');
      resumed.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(data).toEqual([new Uint8Array([6, 7])]);
      expect(statuses).toContain('live');
    } finally {
      resumed.resolve();
      await stream.close();
    }
  });

  it('resubscribes Rex on a new socket so delayed seeds and output from the old socket are discarded', async () => {
    const restore = deferred();
    const committed: string[] = [];
    const increments: number[] = [];
    const statuses: TerminalStreamStatus[] = [];
    const stream = openTerminalStream({
      pane: 'rex-pane',
      WebSocketCtor: FakeWebSocket,
      onRexSeed: async (nonce, _bytes, isCurrent) => {
        if (nonce === '1') await restore.promise;
        if (isCurrent()) committed.push(nonce);
      },
      onData: (bytes) => { increments.push(...bytes); },
      onStatus: status => { statuses.push(status); },
    });
    const ws = latestSocket();
    try {
      ws.open();
      ws.message(JSON.stringify({ type: 'rex-seed', nonce: '1' }));
      ws.message(new Uint8Array([1]).buffer);
      ws.message(new Uint8Array([2]).buffer);
      await Promise.resolve();
      stream.resync();
      const next = latestSocket();
      expect(next).not.toBe(ws);
      next.open();
      ws.message(JSON.stringify({ type: 'rex-seed', nonce: '3' }));
      ws.message(new Uint8Array([99]).buffer);
      next.message(JSON.stringify({ type: 'rex-seed', nonce: '2' }));
      next.message(new Uint8Array([3]).buffer);
      next.message(new Uint8Array([4]).buffer);
      restore.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(committed).toEqual(['2']);
      expect(increments).toEqual([4]);
      expect(statuses.filter(status => status === 'live')).toEqual(['live']);
    } finally {
      restore.resolve();
      await stream.close();
    }
  });

  it('suspends Rex without waiting for an unfinished decoder and opens a fresh generation independently', async () => {
    const restore = deferred();
    const statuses: TerminalStreamStatus[] = [];
    const onRexSeed = vi.fn((nonce: string) => nonce === '1' ? restore.promise : undefined);
    const stream = openTerminalStream({
      pane: 'rex-pane',
      WebSocketCtor: FakeWebSocket,
      onRexSeed,
      onStatus: status => { statuses.push(status); },
    });
    const ws = latestSocket();
    try {
      ws.open();
      ws.message(JSON.stringify({ type: 'rex-seed', nonce: '1' }));
      ws.message(new Uint8Array([1]).buffer);
      await Promise.resolve();
      expect(onRexSeed).toHaveBeenCalledTimes(1);
      const suspended = await Promise.race([
        stream.suspend().then(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 0)),
      ]);
      expect(suspended).toBe(true);
      stream.resync();
      const next = latestSocket();
      next.open();
      next.message(JSON.stringify({ type: 'rex-seed', nonce: '2' }));
      next.message(new Uint8Array([2]).buffer);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(onRexSeed).toHaveBeenCalledTimes(2);
      expect(statuses.filter(status => status === 'live')).toEqual(['live']);
    } finally {
      restore.resolve();
      await stream.close();
    }
  });

  it('replaces the Rex socket when queued increments exceed the stream budget', async () => {
    const stream = openTerminalStream({
      pane: 'rex-pane',
      WebSocketCtor: FakeWebSocket,
      onRexSeed: vi.fn(),
      maxPendingDataBytes: 1,
    });
    const ws = latestSocket();
    try {
      ws.open();
      ws.message(JSON.stringify({ type: 'rex-seed', nonce: '1' }));
      ws.message(new Uint8Array([1]).buffer);
      ws.message(new Uint8Array([2, 3]).buffer);
      expect(latestSocket()).not.toBe(ws);
      expect(ws.readyState).toBe(3);
      expect(ws.sent).not.toContainEqual({ type: 'resync' });
    } finally {
      await stream.close();
    }
  });

  it('uses the browser cookie and Token in device mode, including reconnect', async () => {
    applyAuthStatus({ mode: 'trusted-device', authenticated: true, currentDeviceId: 'dev_test', serverTime: Date.now() });
    const stream = openTerminalStream({ pane: '%7', token: 'must-not-send', WebSocketCtor: FakeWebSocket });
    try {
      const ws = latestSocket();
      ws.open();
      expect(ws.sent[0]).toEqual({ type: 'subscribe', token: 'must-not-send', pane: '%7' });
      expect(ws.url).toMatch(/\/api\/terminal-stream$/);
      expect(ws.url).not.toContain('must-not-send');
      await stream.suspend();
      stream.resync();
      latestSocket().open();
      expect(latestSocket().sent[0]).toEqual({ type: 'subscribe', token: 'must-not-send', pane: '%7' });
    } finally {
      await stream.close();
      applyAuthStatus({ mode: 'trusted-device', tokenEnabled: true, currentDeviceId: null, authenticated: false, serverTime: Date.now() });
    }
  });

  it('does not throw when reading the saved Token fails', async () => {
    applyAuthStatus({ mode: 'trusted-device', authenticated: true, currentDeviceId: 'dev_test', serverTime: Date.now() });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage denied'); });
    const stream = openTerminalStream({ pane: '%7', WebSocketCtor: FakeWebSocket });
    try {
      const ws = latestSocket();
      ws.open();
      expect(ws.sent).toEqual([{ type: 'subscribe', pane: '%7', token: '' }]);
    } finally {
      await stream.close();
      vi.restoreAllMocks();
      applyAuthStatus({ mode: 'trusted-device', tokenEnabled: true, currentDeviceId: null, authenticated: false, serverTime: Date.now() });
    }
  });

  it('subscribes, serializes seed/output/ready, and resyncs on the same socket', async () => {
    const events: string[] = [];
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      onSeed: async () => { events.push('seed'); },
      onData: async () => { events.push('data'); },
      onReady: async () => { events.push('ready'); },
    });
    const ws = socketAt(0);
    ws.open();
    expect(ws.sent).toEqual([{ type: 'subscribe', token: 'secret', pane: '%7' }]);
    ws.message(seedFrame());
    ws.message(new Uint8Array([1, 2]).buffer);
    ws.message(readyFrame());
    await vi.waitFor(() => expect(events).toEqual(['seed', 'data', 'ready']));

    stream.resync();
    expect(ws.sent.at(-1)).toEqual({ type: 'resync' });
    stream.close();
  });

  it('closes the socket when a protocol frame is structurally incomplete', async () => {
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(JSON.stringify({ type: 'seed' }));

    expect(ws.readyState).toBe(3);
    expect(ws.closeReason).toBe('bad stream frame');
    await stream.close();
  });

  it.each(['malformed JSON', 'unexpected Rex seed', 'mixed seeds', 'oversized Rex seed', 'Rex decoder', 'output handler'])(
    'releases and replaces a broken stream after %s without reporting an auth failure', async failure => {
      vi.useFakeTimers();
      const onStatus = vi.fn();
      const onAuthFail = vi.fn();
      const rex = ['mixed seeds', 'oversized Rex seed', 'Rex decoder'].includes(failure);
      const stream = openTerminalStream({
        pane: rex ? 'rex-pane' : '%7',
        WebSocketCtor: FakeWebSocket,
        reconnectMs: 10,
        onStatus,
        onAuthFail,
        ...(rex ? { onRexSeed: async (nonce: string) => {
          if (nonce === '1') throw new Error('invalid snapshot');
        } } : {}),
        onData: async () => { throw new Error('invalid output'); },
      });
      try {
        const first = latestSocket();
        first.open();
        if (failure === 'malformed JSON' || failure === 'output handler') {
          first.message(seedFrame());
          first.message(readyFrame());
          await vi.advanceTimersByTimeAsync(0);
          expect(onStatus).toHaveBeenLastCalledWith('live');
          first.message(failure === 'malformed JSON' ? '{' : new ArrayBuffer(1));
        } else {
          first.message(JSON.stringify({ type: 'rex-seed', nonce: '1' }));
          if (failure === 'mixed seeds') first.message(seedFrame());
          if (failure === 'oversized Rex seed') first.message(new ArrayBuffer(8 * 1024 * 1024 + 1));
          if (failure === 'Rex decoder') first.message(new ArrayBuffer(1));
        }
        await vi.advanceTimersByTimeAsync(10);
        expect(first.readyState).toBe(3);
        expect(FakeWebSocket.instances).toHaveLength(2);
        const next = latestSocket();
        next.open();
        if (rex) {
          next.message(JSON.stringify({ type: 'rex-seed', nonce: '2' }));
          next.message(new ArrayBuffer(1));
        } else {
          next.message(seedFrame());
          next.message(readyFrame());
        }
        await vi.advanceTimersByTimeAsync(10);
        expect(onStatus).toHaveBeenLastCalledWith('live');
        expect(onAuthFail).not.toHaveBeenCalled();
        expect(FakeWebSocket.instances).toHaveLength(2);
      } finally {
        await stream.close();
        vi.useRealTimers();
      }
    },
  );

  it.each(['tmux', 'Rex'])('discards queued %s output when decoding fails before the close event', async backend => {
    const onReady = vi.fn();
    const onData = vi.fn();
    const onStatus = vi.fn();
    const reject = async () => { throw new Error('invalid seed'); };
    const stream = openTerminalStream({
      pane: '%7', WebSocketCtor: FakeWebSocket, onReady, onData, onStatus,
      ...(backend === 'Rex' ? { onRexSeed: reject } : { onSeed: reject }),
    });
    const ws = latestSocket();
    // A real WebSocket enters CLOSING synchronously, but the close event is a later task.
    vi.spyOn(ws, 'close').mockImplementationOnce(() => { ws.readyState = 2; });
    try {
      ws.open();
      if (backend === 'Rex') {
        ws.message(JSON.stringify({ type: 'rex-seed', nonce: '1' }));
        ws.message(new ArrayBuffer(1));
      } else {
        ws.message(seedFrame());
        ws.message(readyFrame());
      }
      ws.message(new Uint8Array([99]).buffer);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(ws.readyState).toBe(2);
      expect(onStatus).toHaveBeenLastCalledWith('error');
      expect(onReady).not.toHaveBeenCalled();
      expect(onData).not.toHaveBeenCalled();
    } finally {
      await stream.close();
    }
  });

  it('measures application RTT on the live socket', async () => {
    vi.useFakeTimers();
    let now = 1000;
    const onProbe = vi.fn();
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      now: () => now,
      onProbe,
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(seedFrame());
    const ready = readyFrame();
    ws.message(ready);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(ws.sent.at(-1)).toEqual({ type: 'probe', id: 1 });

    now = 1086;
    ws.message(JSON.stringify({ type: 'probe', id: 1 }));
    expect(onProbe).toHaveBeenCalledWith({ ok: true, rttMs: 86 });

    stream.close();
    vi.useRealTimers();
  });

  it('reports a timed-out application probe without closing a healthy stream', async () => {
    vi.useFakeTimers();
    const onProbe = vi.fn();
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      probeTimeoutMs: 20,
      onProbe,
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(seedFrame());
    ws.message(readyFrame());
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    vi.advanceTimersByTime(20);
    expect(onProbe).toHaveBeenCalledWith({ ok: false });
    expect(ws.readyState).toBe(FakeWebSocket.OPEN);
    stream.close();
    vi.useRealTimers();
  });

  it('pauses without reconnecting and reconnects only when resuming', () => {
    vi.useFakeTimers();
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      reconnectMs: 10,
    });
    const ws = socketAt(0);
    ws.open();
    stream.pause();
    expect(ws.sent.at(-1)).toEqual({ type: 'pause' });
    ws.receiveClose(1006);
    vi.advanceTimersByTime(20);
    expect(FakeWebSocket.instances).toHaveLength(1);

    stream.resync();
    expect(FakeWebSocket.instances).toHaveLength(2);
    stream.close();
    vi.useRealTimers();
  });

  it('closes an unsubscribed handshake when the tab pauses, then subscribes on resume', () => {
    vi.useFakeTimers();
    const onAuthFail = vi.fn();
    const stream = openTerminalStream({ pane: '%7', token: 'secret', WebSocketCtor: FakeWebSocket, onAuthFail });
    const first = latestSocket();
    // The network can open before the browser dispatches its queued open event.
    first.readyState = FakeWebSocket.OPEN;
    stream.pause();
    expect(first.sent).toEqual([]);
    expect(first.readyState).toBe(3);
    first.onopen?.(new Event('open'));
    first.onclose?.(new CloseEvent('close', { code: 4001, reason: 'authentication timeout' }));
    vi.advanceTimersByTime(10000);
    expect(onAuthFail).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(1);
    stream.resync();
    latestSocket().open();
    expect(latestSocket().sent).toEqual([{ type: 'subscribe', token: 'secret', pane: '%7' }]);
    stream.close();
    vi.useRealTimers();
  });

  it.each([[4000, 'subscribe timeout'], [1003, 'bad subscribe message'], [1011, 'stream setup failed'], [1006, ''], [1013, 'stream fell behind']] as const)(
    'reconnects after non-authentication close %s without reporting bad credentials', (code, reason) => {
      vi.useFakeTimers();
      const onAuthFail = vi.fn();
      const stream = openTerminalStream({ pane: '%7', token: 'secret', WebSocketCtor: FakeWebSocket, onAuthFail, reconnectMs: 10 });
      latestSocket().open();
      latestSocket().receiveClose(code, reason);
      expect(onAuthFail).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10);
      expect(FakeWebSocket.instances).toHaveLength(2);
      stream.close();
      vi.useRealTimers();
    },
  );

  it.each(['unauthorized', 'authentication timeout', ''])('reports authentication code immediately for reason %j', async (reason) => {
    vi.useFakeTimers();
    const onAuthFail = vi.fn();
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const stream = openTerminalStream({ pane: '%7', token: 'wrong', WebSocketCtor: FakeWebSocket, onAuthFail });
    latestSocket().open();
    latestSocket().receiveClose(4001, reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(onAuthFail).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    stream.close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([false, true])('reports 4001 directly (storage unavailable: %s)', async (storageUnavailable) => {
    vi.useFakeTimers();
    applyAuthStatus({ mode: 'trusted-device', authenticated: true, currentDeviceId: 'dev_test', serverTime: Date.now() });
    const onAuthFail = vi.fn();
    const fetcher = vi.fn(async () => ({
      ok: !storageUnavailable, status: storageUnavailable ? 503 : 200,
      json: async () => storageUnavailable ? { code: 'AUTH_STORAGE_UNAVAILABLE' }
        : { mode: 'trusted-device', authenticated: false, serverTime: Date.now() },
    }));
    vi.stubGlobal('fetch', fetcher);
    const stream = openTerminalStream({ pane: '%7', WebSocketCtor: FakeWebSocket, onAuthFail, reconnectMs: 10 });
    try {
      latestSocket().open();
      latestSocket().receiveClose(4001, 'unauthorized');
      expect(onAuthFail).toHaveBeenCalledOnce();
      expect(fetcher).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10);
      expect(FakeWebSocket.instances).toHaveLength(1);
    } finally {
      await stream.close();
      applyAuthStatus({ mode: 'trusted-device', tokenEnabled: true, currentDeviceId: null, authenticated: false, serverTime: Date.now() });
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('reports authentication failure without checking auth status for a Token stream', async () => {
    vi.useFakeTimers();
    applyAuthStatus({ mode: 'trusted-device', tokenEnabled: true, tokenAuthenticated: true,
      authenticated: true, currentDeviceId: null, serverTime: Date.now() });
    const onAuthFail = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ code: 'AUTH_UNAVAILABLE' }),
    })));
    const stream = openTerminalStream({ pane: '%7', token: 'secret', WebSocketCtor: FakeWebSocket,
      onAuthFail, reconnectMs: 10 });
    try {
      latestSocket().open();
      latestSocket().receiveClose(4001, 'authentication timeout');
      await vi.advanceTimersByTimeAsync(10);
      expect(onAuthFail).toHaveBeenCalledOnce();
      expect(FakeWebSocket.instances).toHaveLength(1);
    } finally {
      await stream.close();
      applyAuthStatus({ mode: 'trusted-device', tokenEnabled: true, currentDeviceId: null, authenticated: false, serverTime: Date.now() });
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('isolates pause and reconnect between four tabs sharing a token with different panes', async () => {
    vi.useFakeTimers();
    const onAuthFail = vi.fn();
    const received = Array.from({ length: 4 }, () => vi.fn());
    const streams = received.map((onData, index) => openTerminalStream({
      pane: `%${index + 1}`, token: 'secret', WebSocketCtor: FakeWebSocket,
      onData, onAuthFail, reconnectMs: 10,
    }));
    const sockets = [...FakeWebSocket.instances];
    for (const [index, ws] of sockets.entries()) {
      ws.open();
      expect(ws.sent[0]).toEqual({ type: 'subscribe', token: 'secret', pane: `%${index + 1}` });
      ws.message(seedFrame());
      ws.message(readyFrame());
    }
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    streams[0]?.pause();
    sockets[0]?.receiveClose(4000, 'subscribe timeout');
    sockets[1]?.receiveClose(1011, 'stream setup failed');
    vi.advanceTimersByTime(10);
    expect(FakeWebSocket.instances).toHaveLength(5);
    latestSocket().open();
    expect(latestSocket().sent[0]).toEqual({ type: 'subscribe', token: 'secret', pane: '%2' });
    for (const index of [2, 3]) sockets[index]?.message(new Uint8Array([index]).buffer);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    for (const index of [2, 3]) {
      expect(sockets[index]?.readyState).toBe(FakeWebSocket.OPEN);
      expect(received[index]).toHaveBeenCalledWith(new Uint8Array([index]));
    }
    streams[0]?.resync();
    latestSocket().open();
    expect(latestSocket().sent[0]).toEqual({ type: 'subscribe', token: 'secret', pane: '%1' });
    expect(onAuthFail).not.toHaveBeenCalled();
    await Promise.all(streams.map((stream) => stream.close()));
    vi.useRealTimers();
  });

  it('suspends the socket and starts from a fresh connection when resumed', () => {
    const statuses: TerminalStreamStatus[] = [];
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      onStatus: (status) => statuses.push(status),
    });
    const first = socketAt(0);
    first.open();

    stream.pause();
    stream.suspend();
    expect(first.readyState).toBe(3);
    expect(statuses.at(-1)).toBe('paused');

    stream.resync();
    expect(FakeWebSocket.instances).toHaveLength(2);
    const second = socketAt(1);
    second.open();
    expect(second.sent).toEqual([{ type: 'subscribe', token: 'secret', pane: '%7' }]);
    stream.close();
  });

  it('survives repeated background pause/resync cycles on one socket without mixing generations', async () => {
    vi.useFakeTimers();
    const delivered: number[] = [];
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      onData: (data) => { delivered.push(data[0] ?? -1); },
    });
    const ws = socketAt(0);
    ws.open();

    for (let cycle = 0; cycle < 100; cycle += 1) {
      stream.pause();
      stream.resync();
      ws.message(seedFrame());
      ws.message(new Uint8Array([cycle]).buffer);
      ws.message(readyFrame());
      // Drain the serialized parser callbacks before the next lifecycle boundary.
      // eslint-disable-next-line no-await-in-loop
      for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    }

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(delivered).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(ws.sent.filter(({ type }) => type === 'resync')).toHaveLength(100);
    await stream.close();
    vi.runOnlyPendingTimers();
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.useRealTimers();
  });

  it('keeps one reconnect chain through a prolonged weak-network failure storm', () => {
    vi.useFakeTimers();
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      reconnectMs: 10,
    });

    for (let failure = 0; failure < 100; failure += 1) {
      const ws = latestSocket();
      ws.open();
      ws.receiveClose(1006);
      // A stale duplicate close must not create a parallel reconnect timer.
      ws.onclose?.(new CloseEvent('close', { code: 1006 }));
      vi.advanceTimersByTime(10);
      expect(FakeWebSocket.instances).toHaveLength(failure + 2);
    }

    const current = latestSocket();
    current.open();
    stream.close();
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances).toHaveLength(101);
    vi.useRealTimers();
  });

  it('releases a connecting socket before the five-second subscribe deadline when paused', () => {
    vi.useFakeTimers();
    const onAuthFail = vi.fn();
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      onAuthFail,
    });
    const ws = socketAt(0);

    stream.pause();
    expect(ws.readyState).toBe(3);
    ws.onopen?.(new Event('open'));
    expect(ws.sent).toEqual([]);
    // A delayed close from the old socket must not interrupt the page before its
    // normal ten-second background suspension runs.
    vi.advanceTimersByTime(5000);
    ws.onclose?.(new CloseEvent('close', { code: 4001, reason: 'authentication timeout' }));
    expect(onAuthFail).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(1);

    stream.resync();
    expect(FakeWebSocket.instances).toHaveLength(2);
    latestSocket().open();
    expect(latestSocket().sent).toEqual([{ type: 'subscribe', token: 'secret', pane: '%7' }]);
    stream.close();
    vi.useRealTimers();
  });

  it('drops queued frames across a pause and resync boundary', async () => {
    const seed = deferred();
    const events: string[] = [];
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      onSeed: async () => {
        events.push('seed');
        await seed.promise;
      },
      onData: async () => { events.push('stale-data'); },
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(seedFrame());
    ws.message(new Uint8Array([1]).buffer);
    await vi.waitFor(() => expect(events).toEqual(['seed']));

    stream.pause();
    stream.resync();
    seed.resolve();
    await stream.close();
    expect(events).toEqual(['seed']);
  });

  it('resyncs on the same socket instead of painting frames queued for over 300ms', async () => {
    vi.useFakeTimers();
    const blockedData = deferred();
    let dataCount = 0;
    const onData = vi.fn<(data: Uint8Array) => Promise<void> | void>(() => {
      dataCount += 1;
      return dataCount === 1 ? blockedData.promise : undefined;
    });
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      connectTimeoutMs: 30000,
      maxFrameLagMs: 300,
      onData,
    });
    const first = socketAt(0);
    first.open();
    first.message(seedFrame());
    first.message(readyFrame());
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    first.message(new Uint8Array([1]).buffer);
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
    expect(onData).toHaveBeenCalledTimes(1);
    first.message(new Uint8Array([2]).buffer);

    vi.advanceTimersByTime(301);
    blockedData.resolve();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    expect(onData).toHaveBeenCalledTimes(1);
    expect(first.readyState).toBe(FakeWebSocket.OPEN);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(first.sent.at(-1)).toEqual({ type: 'resync' });

    first.message(new Uint8Array([9]).buffer);
    first.message(readyFrame());
    await Promise.resolve();
    expect(onData).toHaveBeenCalledTimes(1);

    first.message(seedFrame());
    first.message(new Uint8Array([3]).buffer);
    first.message(readyFrame());
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(onData).toHaveBeenCalledTimes(2);
    expect(Array.from(onData.mock.calls[1]?.[0] ?? [])).toEqual([3]);
    stream.close();
    vi.useRealTimers();
  });

  it('coalesces adjacent output queued behind an in-flight parser write', async () => {
    const blocked = deferred();
    let dataCount = 0;
    const onData = vi.fn<(data: Uint8Array) => Promise<void> | void>(() => {
      dataCount += 1;
      return dataCount === 1 ? blocked.promise : undefined;
    });
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      onData,
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(seedFrame());
    ws.message(readyFrame());
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    ws.message(new Uint8Array([1]).buffer);
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
    expect(onData).toHaveBeenCalledTimes(1);
    ws.message(new Uint8Array([2]).buffer);
    ws.message(new Uint8Array([3, 4]).buffer);
    ws.message(new Uint8Array([5]).buffer);

    blocked.resolve();
    await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(2));
    expect(Array.from(onData.mock.calls[0]?.[0] ?? [])).toEqual([1]);
    expect(Array.from(onData.mock.calls[1]?.[0] ?? [])).toEqual([2, 3, 4, 5]);
    stream.close();
  });

  it('never coalesces output across a ready protocol boundary', async () => {
    const seed = deferred();
    const events: Array<number[] | string> = [];
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      onSeed: () => seed.promise,
      onData: (data) => { events.push([...data]); },
      onReady: () => { events.push('ready'); },
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(seedFrame());
    await Promise.resolve();
    ws.message(new Uint8Array([1]).buffer);
    ws.message(new Uint8Array([2]).buffer);
    ws.message(readyFrame());
    ws.message(new Uint8Array([3]).buffer);

    seed.resolve();
    await vi.waitFor(() => expect(events).toEqual([[1, 2], 'ready', [3]]));
    stream.close();
  });

  it('resyncs on the same socket when queued output exceeds the byte limit', async () => {
    const seed = deferred();
    const onData = vi.fn();
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      maxPendingDataBytes: 3,
      onSeed: () => seed.promise,
      onData,
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(seedFrame());
    ws.message(new Uint8Array([1, 2]).buffer);
    ws.message(new Uint8Array([3, 4]).buffer);

    expect(ws.readyState).toBe(FakeWebSocket.OPEN);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(ws.sent.at(-1)).toEqual({ type: 'resync' });

    seed.resolve();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(onData).not.toHaveBeenCalled();
    stream.close();
  });

  it('does not let stale queued frames reduce the next resync generation byte count', async () => {
    const firstSeed = deferred();
    const freshSeed = deferred();
    let seedCount = 0;
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      maxPendingDataBytes: 3,
      onSeed: () => {
        seedCount += 1;
        return seedCount === 1 ? firstSeed.promise : freshSeed.promise;
      },
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(seedFrame());
    await vi.waitFor(() => expect(seedCount).toBe(1));
    ws.message(new Uint8Array([1, 2]).buffer);
    ws.message(new Uint8Array([3, 4]).buffer);
    expect(ws.sent.filter(({ type }) => type === 'resync')).toHaveLength(1);

    ws.message(seedFrame());
    ws.message(new Uint8Array([5, 6]).buffer);
    firstSeed.resolve();
    await vi.waitFor(() => expect(seedCount).toBe(2));

    ws.message(new Uint8Array([7, 8]).buffer);
    expect(ws.sent.filter(({ type }) => type === 'resync')).toHaveLength(2);

    freshSeed.resolve();
    await stream.close();
  });

  it('does not treat a slow initial seed as an overloaded output queue', async () => {
    vi.useFakeTimers();
    const seed = deferred();
    const onReady = vi.fn();
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      maxFrameLagMs: 300,
      onSeed: () => seed.promise,
      onReady,
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(seedFrame());
    ws.message(readyFrame());

    vi.advanceTimersByTime(301);
    seed.resolve();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    expect(onReady).toHaveBeenCalledOnce();
    expect(ws.sent).not.toContainEqual({ type: 'resync' });
    stream.close();
    vi.useRealTimers();
  });

  it('keeps resync catch-up output queued behind a slow seed', async () => {
    vi.useFakeTimers();
    const seed = deferred();
    const onSeed = vi.fn(() => seed.promise);
    const onData = vi.fn();
    const onReady = vi.fn();
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      maxFrameLagMs: 300,
      onSeed,
      onData,
      onReady,
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(seedFrame());
    await Promise.resolve();
    expect(onSeed).toHaveBeenCalledOnce();

    ws.message(new Uint8Array([1, 2, 3]).buffer);
    ws.message(readyFrame());
    vi.advanceTimersByTime(301);
    seed.resolve();
    for (let i = 0; i < 12; i += 1) await Promise.resolve();

    expect(onData).toHaveBeenCalledOnce();
    expect([...(onData.mock.calls[0]?.[0] ?? [])]).toEqual([1, 2, 3]);
    expect(onReady).toHaveBeenCalledOnce();
    expect(ws.sent).not.toContainEqual({ type: 'resync' });
    stream.close();
    vi.useRealTimers();
  });

  it('does not open a second socket when resync is requested while connecting', () => {
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
    });
    stream.resync();
    stream.resync();
    expect(FakeWebSocket.instances).toHaveLength(1);
    stream.close();
  });

  it('ignores a stale socket close after a newer connection exists', () => {
    vi.useFakeTimers();
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      reconnectMs: 10,
    });
    const first = socketAt(0);
    first.open();
    first.receiveClose(1006);
    vi.advanceTimersByTime(10);
    const second = socketAt(1);
    second.open();
    first.onclose?.(new CloseEvent('close', { code: 1006 }));
    stream.resync();
    expect(second.sent.at(-1)).toEqual({ type: 'resync' });
    expect(FakeWebSocket.instances).toHaveLength(2);
    stream.close();
    vi.useRealTimers();
  });

  it('uses a separate longer deadline after the WebSocket handshake opens', async () => {
    vi.useFakeTimers();
    const statuses: TerminalStreamStatus[] = [];
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      reconnectMs: 10,
      connectTimeoutMs: 20,
      readyTimeoutMs: 50,
      onStatus: (status) => statuses.push(status),
    });
    const ws = socketAt(0);
    ws.open();
    vi.advanceTimersByTime(20);
    expect(ws.readyState).toBe(FakeWebSocket.OPEN);
    vi.advanceTimersByTime(30);
    expect(ws.readyState).toBe(3);
    expect(statuses).not.toContain('reconnecting');

    vi.advanceTimersByTime(10);
    const retry = socketAt(1);
    retry.open();
    retry.message(seedFrame());
    retry.message(readyFrame());
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(statuses).toContain('live');
    expect(statuses).not.toContain('reconnecting');
    stream.close();
    vi.useRealTimers();
  });

  it('reports reconnecting only after two complete cold-start attempts fail', () => {
    vi.useFakeTimers();
    const statuses: TerminalStreamStatus[] = [];
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      reconnectMs: 10,
      connectTimeoutMs: 20,
      readyTimeoutMs: 50,
      onStatus: (status) => statuses.push(status),
    });

    vi.advanceTimersByTime(20); // first handshake never opens
    expect(statuses).not.toContain('reconnecting');
    vi.advanceTimersByTime(10); // start the complete retry
    expect(FakeWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(20); // retry handshake also fails
    expect(statuses).toContain('reconnecting');

    stream.close();
    vi.useRealTimers();
  });

  it('reports a drop immediately after the stream has already been live', async () => {
    const statuses: TerminalStreamStatus[] = [];
    const stream = openTerminalStream({
      pane: '%7',
      token: 'secret',
      WebSocketCtor: FakeWebSocket,
      onStatus: (status) => statuses.push(status),
    });
    const ws = socketAt(0);
    ws.open();
    ws.message(seedFrame());
    ws.message(readyFrame());
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    ws.receiveClose(1006);
    expect(statuses.at(-1)).toBe('reconnecting');
    stream.close();
  });
});
