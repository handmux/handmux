import { getToken } from './storage.js';
import {
  parseTerminalStreamMessage,
  type TerminalReadyMessage,
  type TerminalSeedMessage,
  type TerminalStreamMessage,
} from './terminalStreamProtocol.js';

const RECONNECT_MS = 1000;
const CONNECT_TIMEOUT_MS = 3000;
const READY_TIMEOUT_MS = 8000;
const MAX_FRAME_LAG_MS = 300;
const MAX_PENDING_DATA_BYTES = 256 * 1024;
const MAX_REX_SEED_BYTES = 8 * 1024 * 1024;
const PROBE_INTERVAL_MS = 10000;
const PROBE_TIMEOUT_MS = 5000;

function safeSavedToken(): string {
  try { return getToken() ?? ''; } catch { return ''; }
}

export type TerminalStreamStatus = 'connecting' | 'live' | 'paused' | 'reconnecting' | 'error';
export type TerminalProbeResult = { ok: true; rttMs: number } | { ok: false };

type AsyncCallback<Result = void> = Result | Promise<Result>;
type TerminalClientMessage =
  | { type: 'subscribe'; token?: string; pane: string }
  | { type: 'resync' }
  | { type: 'pause' }
  | { type: 'probe'; id: number };

interface PendingProbe {
  id: number;
  sentAt: number;
}

interface DataBatch {
  epoch: number;
  queuedAt: number;
  chunks: ArrayBuffer[];
  byteLength: number;
}

export interface TerminalWebSocket {
  readyState: number;
  binaryType: BinaryType;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface TerminalWebSocketConstructor {
  readonly OPEN: number;
  new(url: string | URL): TerminalWebSocket;
}

export interface TerminalStreamOptions {
  pane: string;
  onSeed?: (message: TerminalSeedMessage) => AsyncCallback;
  onRexSeed?: (nonce: string, snapshot: Uint8Array, isCurrent: () => boolean) => AsyncCallback;
  onData?: (data: Uint8Array) => AsyncCallback;
  onReady?: (message: TerminalReadyMessage) => AsyncCallback;
  onStatus?: (status: TerminalStreamStatus) => void;
  onProbe?: (result: TerminalProbeResult) => void;
  onAuthFail?: () => void;
  WebSocketCtor?: TerminalWebSocketConstructor;
  token?: string;
  reconnectMs?: number;
  connectTimeoutMs?: number;
  readyTimeoutMs?: number;
  maxFrameLagMs?: number;
  maxPendingDataBytes?: number;
  probeIntervalMs?: number;
  probeTimeoutMs?: number;
  now?: () => number;
}

export interface TerminalStreamController {
  pause(): void;
  suspend(): Promise<void>;
  resync(): void;
  close(): Promise<void>;
}

export function openTerminalStream({
  pane,
  onSeed,
  onRexSeed,
  onData,
  onReady,
  onStatus,
  onProbe,
  onAuthFail,
  WebSocketCtor = window.WebSocket,
  token = safeSavedToken(),
  reconnectMs = RECONNECT_MS,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
  readyTimeoutMs = READY_TIMEOUT_MS,
  maxFrameLagMs = MAX_FRAME_LAG_MS,
  maxPendingDataBytes = MAX_PENDING_DATA_BYTES,
  probeIntervalMs = PROBE_INTERVAL_MS,
  probeTimeoutMs = PROBE_TIMEOUT_MS,
  now = () => Date.now(),
}: TerminalStreamOptions): TerminalStreamController {
  let socket: TerminalWebSocket | null = null;
  let subscribedSocket: TerminalWebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let paused = false;
  let writes: Promise<void> = Promise.resolve();
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let messageEpoch = 0;
  let probeTimer: ReturnType<typeof setInterval> | null = null;
  let probeTimeout: ReturnType<typeof setTimeout> | null = null;
  let probeId = 0;
  let pendingProbe: PendingProbe | null = null;
  let pendingDataBytes = 0;
  let awaitingSeed = true;
  let rexSeedNonce: string | null = null;
  let queuedRexSeed: { bytes: ArrayBuffer | null } | null = null;
  let streamReady = false;
  let queuedDataBatch: DataBatch | null = null;
  let hasBeenLive = false;
  let startupFailures = 0;

  const clearProbe = (): void => {
    if (probeTimer) clearInterval(probeTimer);
    if (probeTimeout) clearTimeout(probeTimeout);
    probeTimer = null;
    probeTimeout = null;
    pendingProbe = null;
  };

  const clearConnectTimer = (): void => {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  };
  const armConnectTimer = (target: TerminalWebSocket, timeoutMs: number): void => {
    clearConnectTimer();
    connectTimer = setTimeout(() => {
      if (socket === target && target.readyState !== 3) target.close(4000, 'stream timeout');
    }, timeoutMs);
  };

  const send = (message: TerminalClientMessage): void => {
    if (socket?.readyState === WebSocketCtor.OPEN) socket.send(JSON.stringify(message));
  };
  const probe = (): void => {
    if (closed || paused || !subscribedSocket || pendingProbe) return;
    const id = ++probeId;
    pendingProbe = { id, sentAt: now() };
    send({ type: 'probe', id });
    probeTimeout = setTimeout(() => {
      if (pendingProbe?.id !== id) return;
      pendingProbe = null;
      probeTimeout = null;
      onProbe?.({ ok: false });
    }, probeTimeoutMs);
  };
  const startProbes = (): void => {
    clearProbe();
    if (closed || paused || !subscribedSocket) return;
    probe();
    probeTimer = setInterval(probe, probeIntervalMs);
  };
  const markLive = (): void => {
    streamReady = true;
    hasBeenLive = true;
    startupFailures = 0;
    clearConnectTimer();
    onStatus?.('live');
    startProbes();
  };

  const clearReconnectTimer = (): void => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const clearRexSeed = (): void => {
    rexSeedNonce = null;
    if (queuedRexSeed) queuedRexSeed.bytes = null;
    queuedRexSeed = null;
  };

  const detachSocket = (): void => {
    const target = socket;
    socket = null;
    if (subscribedSocket === target) subscribedSocket = null;
    pendingDataBytes = 0;
    awaitingSeed = true;
    clearRexSeed();
    // Rex restoration is scoped to its socket. A cancelled loader must neither delay
    // snapshot polling nor sit ahead of the next socket's decoder on this queue.
    if (onRexSeed) writes = Promise.resolve();
    streamReady = false;
    queuedDataBatch = null;
    clearConnectTimer();
    clearProbe();
    try { target?.close(); } catch { /* already closed */ }
  };

  let connect: () => void;

  const beginResync = (): void => {
    messageEpoch += 1;
    pendingDataBytes = 0;
    awaitingSeed = true;
    clearRexSeed();
    streamReady = false;
    queuedDataBatch = null;
    // Rex seed metadata has no resync generation on the wire. Replacing the socket
    // makes a delayed seed from the previous native attachment unambiguous.
    if (onRexSeed && socket && subscribedSocket === socket) detachSocket();
    if (socket?.readyState === WebSocketCtor.OPEN) {
      onStatus?.('connecting');
      armConnectTimer(socket, readyTimeoutMs);
      clearProbe();
      if (subscribedSocket === socket) send({ type: 'resync' });
      else {
        subscribedSocket = socket;
        send({ type: 'subscribe', token, pane });
      }
    } else connect();
  };

  const requestFreshSeed = (): void => {
    if (closed || paused || awaitingSeed) return;
    beginResync();
  };

  connect = (): void => {
    if (closed || paused) return;
    if (socket && (socket.readyState === 0 || socket.readyState === WebSocketCtor.OPEN)) return;
    clearReconnectTimer();
    onStatus?.('connecting');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const nextSocket = new WebSocketCtor(`${protocol}//${window.location.host}/api/terminal-stream`);
    socket = nextSocket;
    pendingDataBytes = 0;
    awaitingSeed = true;
    clearRexSeed();
    streamReady = false;
    queuedDataBatch = null;
    // The network handshake and the first tmux frame are different operations. Keep a short deadline
    // while WebSocket itself is unavailable, then give the server's cold tmux attach/capture path enough
    // time to finish (the server allows five seconds for attach alone).
    armConnectTimer(nextSocket, connectTimeoutMs);
    // Browsers accept 1003/1009 from a peer but reject them in close(). Use
    // an application code distinct from timeout (4000) and auth failure (4001).
    const rejectFrame = (reason: string): void => {
      if (socket !== nextSocket) return;
      // Retire queued output immediately. The close event arrives after the handshake.
      messageEpoch += 1;
      nextSocket.close(4002, reason);
    };
    nextSocket.binaryType = 'arraybuffer';
    nextSocket.onopen = () => {
      if (socket !== nextSocket || closed || paused) return;
      subscribedSocket = nextSocket;
      armConnectTimer(nextSocket, readyTimeoutMs);
      send({ type: 'subscribe', token, pane });
    };
    nextSocket.onmessage = (event: MessageEvent<unknown>) => {
      if (socket !== nextSocket || nextSocket.readyState !== WebSocketCtor.OPEN) return;
      const incoming: unknown = event.data;
      let message: TerminalStreamMessage | null = null;
      let binaryData: ArrayBuffer | null = null;
      if (typeof incoming === 'string') {
        let decoded: unknown;
        try { decoded = JSON.parse(incoming); } catch {
          rejectFrame('bad stream frame');
          return;
        }
        message = parseTerminalStreamMessage(decoded);
        if (!message) {
          rejectFrame('bad stream frame');
          return;
        }
        if (message.type === 'probe') {
          if (pendingProbe?.id === message.id) {
            const rttMs = Math.max(0, now() - pendingProbe.sentAt);
            pendingProbe = null;
            if (probeTimeout) clearTimeout(probeTimeout);
            probeTimeout = null;
            onProbe?.({ ok: true, rttMs });
          }
          return;
        }
        // A protocol frame is an ordering boundary. Binary output received after it must not merge
        // into a batch that will be parsed before it.
        queuedDataBatch = null;
        if (message.type === 'rex-seed') {
          if (!onRexSeed || !awaitingSeed || rexSeedNonce !== null || paused) {
            if (!paused) rejectFrame('unexpected Rex seed');
            return;
          }
          rexSeedNonce = message.nonce;
          return;
        }
        if (awaitingSeed && message.type !== 'seed') return;
        if (message.type === 'seed') {
          if (rexSeedNonce !== null) {
            rejectFrame('unexpected terminal seed');
            return;
          }
          awaitingSeed = false;
          streamReady = false;
        }
      } else {
        if (!(incoming instanceof ArrayBuffer)) {
          rejectFrame('bad stream frame');
          return;
        }
        if (rexSeedNonce !== null && onRexSeed) {
          if (!incoming.byteLength || incoming.byteLength > MAX_REX_SEED_BYTES) {
            rejectFrame('Rex seed exceeds stream limit');
            return;
          }
          const nonce = rexSeedNonce;
          rexSeedNonce = null;
          awaitingSeed = false;
          const seedEpoch = messageEpoch;
          const isCurrent = () => !closed && !paused && socket === nextSocket && seedEpoch === messageEpoch;
          const snapshot: { bytes: ArrayBuffer | null } = { bytes: incoming };
          queuedRexSeed = snapshot;
          writes = writes.then(async () => {
            if (queuedRexSeed === snapshot) queuedRexSeed = null;
            const bytes = snapshot.bytes;
            snapshot.bytes = null;
            if (!bytes || !isCurrent()) return;
            await onRexSeed(nonce, new Uint8Array(bytes), isCurrent);
            if (isCurrent()) markLive();
          }).catch(() => {
            if (!isCurrent()) return;
            onStatus?.('error');
            rejectFrame('bad Rex seed');
          });
          return;
        }
        if (awaitingSeed) return;
        binaryData = incoming;
        pendingDataBytes += binaryData.byteLength;
        if (pendingDataBytes > maxPendingDataBytes) {
          requestFreshSeed();
          return;
        }
        if (queuedDataBatch?.epoch === messageEpoch) {
          queuedDataBatch.chunks.push(binaryData);
          queuedDataBatch.byteLength += binaryData.byteLength;
          return;
        }
      }
      const frameEpoch = messageEpoch;
      const queuedAt = Date.now();
      const dataBatch: DataBatch | null = binaryData ? {
        epoch: frameEpoch,
        queuedAt,
        chunks: [binaryData],
        byteLength: binaryData.byteLength,
      } : null;
      if (dataBatch) queuedDataBatch = dataBatch;
      writes = writes.then(async () => {
        if (dataBatch && queuedDataBatch === dataBatch) queuedDataBatch = null;
        if (closed || paused || frameEpoch !== messageEpoch || socket !== nextSocket) return;
        pendingDataBytes = Math.max(0, pendingDataBytes - (dataBatch?.byteLength ?? 0));
        if (streamReady && dataBatch && Date.now() - dataBatch.queuedAt > maxFrameLagMs) {
          requestFreshSeed();
          return;
        }
        if (dataBatch) {
          if (dataBatch.chunks.length === 1) {
            const chunk = dataBatch.chunks[0];
            if (chunk) await onData?.(new Uint8Array(chunk));
            return;
          }
          const joined = new Uint8Array(dataBatch.byteLength);
          let offset = 0;
          for (const chunk of dataBatch.chunks) {
            const bytes = new Uint8Array(chunk);
            joined.set(bytes, offset);
            offset += bytes.byteLength;
          }
          await onData?.(joined);
          return;
        }
        if (!message) return;
        if (message.type === 'seed') await onSeed?.(message);
        else if (message.type === 'ready') {
          await onReady?.(message);
          if (!closed && !paused && frameEpoch === messageEpoch && socket === nextSocket) markLive();
        }
      }).catch(() => {
        if (closed || paused || frameEpoch !== messageEpoch || socket !== nextSocket) return;
        onStatus?.('error');
        rejectFrame('bad stream frame');
      });
    };
    nextSocket.onclose = (event) => {
      if (socket !== nextSocket) return;
      socket = null;
      clearRexSeed();
      if (onRexSeed) writes = Promise.resolve();
      if (subscribedSocket === nextSocket) subscribedSocket = null;
      clearConnectTimer();
      clearProbe();
      if (closed) return;
      if (event.code === 4001) {
        // 4001 is the server's explicit authentication-failure close code.
        // Handle it directly; transient restarts that produce no response stay
        // on the normal network-error/reconnect path instead.
        clearReconnectTimer();
        onAuthFail?.();
        return;
      }
      // A cold app launch can lose its first stream while the tunnel and tmux control path warm up.
      // Complete one fresh connection attempt before telling Terminal to fall back to snapshots. Once a
      // stream has been live, preserve the existing fast-fallback behaviour for real network drops.
      const retryColdStart = !hasBeenLive && startupFailures === 0;
      if (!hasBeenLive) startupFailures += 1;
      onStatus?.(retryColdStart ? 'connecting' : 'reconnecting');
      if (!paused) reconnectTimer = setTimeout(connect, reconnectMs);
    };
    nextSocket.onerror = () => {
      if (socket === nextSocket) nextSocket.close();
    };
  };

  connect();
  return {
    pause() {
      if (closed || paused) return;
      paused = true;
      messageEpoch += 1;
      pendingDataBytes = 0;
      awaitingSeed = true;
      clearRexSeed();
      streamReady = false;
      queuedDataBatch = null;
      clearReconnectTimer();
      clearConnectTimer();
      clearProbe();
      // A background tab can pause before its handshake's open event delivers subscribe.
      // Release that socket now: an unauthenticated pause violates the protocol, and keeping
      // it idle races the server's five-second subscribe deadline.
      if (socket && subscribedSocket === socket) send({ type: 'pause' });
      else detachSocket();
      onStatus?.('paused');
    },
    suspend() {
      if (closed) return writes;
      paused = true;
      messageEpoch += 1;
      clearReconnectTimer();
      detachSocket();
      onStatus?.('paused');
      return writes;
    },
    resync() {
      if (closed) return;
      paused = false;
      beginResync();
    },
    close() {
      closed = true;
      messageEpoch += 1;
      pendingDataBytes = 0;
      streamReady = false;
      queuedDataBatch = null;
      clearReconnectTimer();
      detachSocket();
      return writes;
    },
  };
}
