import { spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';
import { tokenEquals } from './auth.js';
import { isPaneId } from './tmux/commands.js';
import { restoreCaptureBackgrounds } from './captureBackground.js';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type WebSocket from 'ws';
import { decodeControlData } from './tmux/controlProtocol.js';
import { parseTmuxFields, tmuxFormat } from './tmux/format.js';
import type { DeviceAccessService, DevicePrincipal } from './deviceAccess.js';
import type { TerminalBackends } from './terminalBackends.js';
import { MAX_TERMINAL_STREAM_BUFFER_BYTES as MAX_BUFFERED_BYTES } from './terminalBackendProtocol.js';

export { decodeControlData } from './tmux/controlProtocol.js';

const MAX_CLIENT_MESSAGE_BYTES = 16 * 1024;
const START_TIMEOUT_MS = 5000;
const SUBSCRIBE_TIMEOUT_MS = 5000;
const HEARTBEAT_MS = 30000;
const INITIAL_HISTORY_LINES = 100;
const PANE_INFO = `"${tmuxFormat([
  'pane_width', 'pane_height', 'cursor_x', 'cursor_y',
  'cursor_flag', 'alternate_on', 'mouse_any_flag', 'mouse_sgr_flag',
])}"`;

type StreamPhase = 'attach' | 'capture' | 'buffer' | 'paused' | 'live' | 'closed';
type PaneInfoValues = [number, number, number, number, number, number, number, number];
type ControlLines = Buffer[];
type ControlOnEnd = (lines: ControlLines) => void;

interface TerminalSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string | Buffer): unknown;
  send(data: string | Buffer, options: { binary: boolean }): unknown;
  close(code?: number, reason?: string): unknown;
}

interface ControlDataStream {
  on(event: 'data', listener: (chunk: Buffer) => void): unknown;
}

interface ControlChild {
  readonly stdin: { write(value: string): unknown };
  readonly stdout: ControlDataStream;
  readonly stderr: ControlDataStream;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'exit', listener: (code: number | null) => void): unknown;
  kill(): unknown;
}

type SpawnControl = (
  command: string,
  args: readonly string[],
  options: { stdio: ['pipe', 'pipe', 'pipe'] },
) => ControlChild;

interface ControlWaiter {
  resolve(lines: ControlLines): void;
  reject(reason: unknown): void;
  onEnd?: ControlOnEnd;
}

interface ControlResponse { lines: ControlLines; waiter: ControlWaiter | null }
interface PaneControlStreamOptions {
  ws: TerminalSocket;
  pane: string;
  session: string;
  spawnControl?: SpawnControl;
  onTopologyChange?: () => void;
}
interface TerminalCommands { paneSession(pane: string): Promise<string> }
interface TerminalStreamOptions {
  token: string;
  commands: TerminalCommands;
  terminalBackends?: Pick<TerminalBackends, 'rexStream'>;
  spawnControl?: SpawnControl;
  onTopologyChange?: () => void;
  deviceAuth?: {
    service: DeviceAccessService;
    resolveOrigin(req: IncomingMessage): string | null;
  };
}
interface PaneStream {
  readonly lastError?: string;
  start(): Promise<void>;
  pause(): void;
  resync(): Promise<void>;
  close(): void;
}
type LiveWebSocket = WebSocket & { isAlive?: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const defaultSpawnControl: SpawnControl = (command, args, options) =>
  spawn(command, [...args], options);

export function echoTerminalProbe(ws: TerminalSocket, message: unknown): boolean {
  if (!isRecord(message) || message.type !== 'probe'
    || typeof message.id !== 'number' || !Number.isSafeInteger(message.id) || message.id < 0) return false;
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'probe', id: message.id }));
  return true;
}

export function startSubscribeDeadline(ws: TerminalSocket, timeoutMs = SUBSCRIBE_TIMEOUT_MS): () => void {
  const timer = setTimeout(() => {
    if (ws.readyState < 2) ws.close(4000, 'subscribe timeout');
  }, timeoutMs);
  timer.unref?.();
  return () => clearTimeout(timer);
}

function parsePaneInfo(infoLines: ControlLines): PaneInfoValues {
  const values = parseTmuxFields(
    Buffer.concat(infoLines).toString('utf8'),
    8,
    'tmux pane info',
  ).map(Number);
  if (!values.every(Number.isFinite) || values.length !== 8
    || (values[0] ?? 0) < 1 || (values[1] ?? 0) < 1) {
    throw new Error('invalid tmux pane info');
  }
  return values as PaneInfoValues;
}

const topologyEvents = new Set([
  '%layout-change', '%window-add', '%window-close', '%window-renamed', '%window-pane-changed',
  '%unlinked-window-add', '%unlinked-window-close', '%unlinked-window-renamed',
  '%session-changed', '%sessions-changed', '%session-renamed', '%session-window-changed',
]);

export class PaneControlStream {
  readonly ws: TerminalSocket;
  readonly pane: string;
  buffer: Buffer;
  waiters: ControlWaiter[];
  response: ControlResponse | null;
  phase: StreamPhase;
  wantLive: boolean;
  pendingOutput: Buffer[];
  pendingOutputBytes: number;
  resyncing: Promise<void> | null;
  readonly attached: Promise<void>;
  readonly startTimer: NodeJS.Timeout;
  readonly child: ControlChild;
  resolveAttached!: () => void;
  rejectAttached!: (reason?: unknown) => void;
  lastError?: string;

  private readonly onTopologyChange: (() => void) | undefined;

  constructor({ ws, pane, session, onTopologyChange, spawnControl = defaultSpawnControl }: PaneControlStreamOptions) {
    this.ws = ws;
    this.onTopologyChange = onTopologyChange;
    this.pane = pane;
    this.buffer = Buffer.alloc(0);
    this.waiters = [];
    this.response = null;
    this.phase = 'attach';
    this.wantLive = true;
    this.pendingOutput = [];
    this.pendingOutputBytes = 0;
    this.resyncing = null;
    this.attached = new Promise((resolve, reject) => {
      this.resolveAttached = resolve;
      this.rejectAttached = reject;
    });
    this.startTimer = setTimeout(
      () => this.rejectAttached(new Error('tmux control mode attach timed out')),
      START_TIMEOUT_MS,
    );
    this.child = spawnControl('tmux', ['-C', 'attach-session', '-t', session], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout.on('data', (chunk) => this.onChunk(chunk));
    this.child.stderr.on('data', (chunk) => { this.lastError = chunk.toString('utf8'); });
    this.child.on('error', (error) => this.fail(error));
    this.child.on('exit', (code) => {
      if (this.phase !== 'closed') this.fail(new Error(this.lastError || `tmux control mode exited (${code})`));
    });
  }

  onChunk(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const newline = this.buffer.indexOf(0x0a);
      if (newline < 0) break;
      const line = this.buffer.subarray(0, newline);
      this.buffer = this.buffer.subarray(newline + 1);
      this.onLine(line.at(-1) === 0x0d ? line.subarray(0, -1) : line);
    }
  }

  onLine(line: Buffer): void {
    if (line.subarray(0, 8).toString('ascii') === '%output ') {
      const split = line.indexOf(0x20, 8);
      if (split < 0 || line.subarray(8, split).toString('ascii') !== this.pane) return;
      // Paused/capturing output is intentionally discarded. Avoid decoding and allocating a second
      // byte buffer for data that no client will consume.
      if (this.phase !== 'buffer' && this.phase !== 'live') return;
      const output = decodeControlData(line.subarray(split + 1));
      if (this.phase === 'buffer') {
        if (this.pendingOutputBytes + output.length > MAX_BUFFERED_BYTES) {
          this.wantLive = false;
          this.phase = 'paused';
          this.pendingOutput = [];
          this.pendingOutputBytes = 0;
          if (this.ws.readyState < 2) this.ws.close(1013, 'stream fell behind');
        } else {
          this.pendingOutput.push(output);
          this.pendingOutputBytes += output.length;
        }
      }
      else if (this.phase === 'live') this.sendOutput(output);
      return;
    }
    if (line.subarray(0, 7).toString('ascii') === '%begin ') {
      this.response = { lines: [], waiter: this.waiters.shift() ?? null };
      return;
    }
    const end = line.subarray(0, 5).toString('ascii') === '%end ';
    const error = line.subarray(0, 7).toString('ascii') === '%error ';
    if (end || error) {
      const response = this.response;
      this.response = null;
      if (response?.waiter) {
        if (error) {
          response.waiter.reject(new Error(Buffer.concat(response.lines).toString('utf8')));
        } else {
          try {
            // Run the boundary callback synchronously, before onChunk can consume any notification
            // following this %end in the same stdout chunk. Resync uses this to publish ready before
            // later %output, so an older cursor snapshot can never overwrite newer streamed movement.
            response.waiter.onEnd?.(response.lines);
            response.waiter.resolve(response.lines);
          } catch (callbackError) {
            response.waiter.reject(callbackError);
          }
        }
      }
      return;
    }
    if (this.response) {
      this.response.lines.push(Buffer.from(line));
      return;
    }
    // Only unsolicited control notifications describe topology. Pane bytes and
    // command responses can contain the same text and must not trigger a refresh.
    const event = line.subarray(0, 40).toString('ascii').split(' ', 1)[0];
    if (event && topologyEvents.has(event)) this.onTopologyChange?.();
    if (event === '%session-changed') {
      clearTimeout(this.startTimer);
      this.resolveAttached();
    }
  }

  request(command: string, onEnd?: ControlOnEnd): Promise<ControlLines> {
    return new Promise<ControlLines>((resolve, reject) => {
      if (this.phase === 'closed') {
        reject(new Error('tmux control stream closed'));
        return;
      }
      this.waiters.push({ resolve, reject, ...(onEnd ? { onEnd } : {}) });
      this.child.stdin.write(`${command}\n`);
    });
  }

  sendOutput(output: Buffer): void {
    if (this.ws.readyState !== 1) return;
    if (this.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.ws.close(1013, 'stream fell behind');
      return;
    }
    this.ws.send(output, { binary: true });
  }

  sendJson(message: Record<string, unknown>): boolean {
    if (this.ws.readyState !== 1) return false;
    if (this.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.ws.close(1013, 'stream fell behind');
      return false;
    }
    this.ws.send(JSON.stringify(message));
    return true;
  }

  async start(): Promise<void> {
    await this.attached;
    await this.resync();
  }

  pause(): void {
    if (this.phase !== 'closed') {
      this.wantLive = false;
      this.phase = 'paused';
      this.pendingOutput = [];
      this.pendingOutputBytes = 0;
    }
  }

  private setPhase(phase: StreamPhase): void {
    this.phase = phase;
  }

  resync(): Promise<void> {
    this.wantLive = true;
    if (this.resyncing) return this.resyncing;
    this.resyncing = this.runResync().finally(() => { this.resyncing = null; });
    return this.resyncing;
  }

  async runResync(): Promise<void> {
    await this.attached;
    this.setPhase('capture');
    this.pendingOutput = [];
    this.pendingOutputBytes = 0;
    const captureLines = await this.request(
      `capture-pane -p -e -N -S -${INITIAL_HISTORY_LINES} -t ${this.pane}`,
      () => { this.phase = this.wantLive ? 'buffer' : 'paused'; },
    );
    const preliminaryInfo = await this.request(
      `display-message -p -t ${this.pane} ${PANE_INFO}`,
    );
    const [, height, , , , alternateOn] = parsePaneInfo(preliminaryInfo);
    if (!this.wantLive || this.phase === 'closed') {
      this.pendingOutput = [];
      this.pendingOutputBytes = 0;
      if (this.phase !== 'closed') this.phase = 'paused';
      return;
    }
    const sourceLines = alternateOn === 1 ? captureLines.slice(-height) : captureLines;
    const captured = Buffer.concat(sourceLines.flatMap((line) => [line, Buffer.from('\n')]))
      .toString('utf8');
    const restored = await restoreCaptureBackgrounds(captured, height, async (row) => {
      const exact = await this.request(
        `capture-pane -p -e -N -S ${row} -E ${row} -t ${this.pane}`,
      );
      return `${Buffer.concat(exact).toString('utf8')}\n`;
    });
    const restoredLines: Buffer[] = restored.ansi.endsWith('\n')
      ? restored.ansi.slice(0, -1).split('\n').map((line) => Buffer.from(line))
      : restored.ansi.split('\n').map((line) => Buffer.from(line));
    // Re-read size/cursor after the targeted row checks. Output produced while those checks ran is
    // buffered; the synchronous onEnd handoff below publishes seed → buffered output → fresh cursor
    // before any later %output from the same control chunk can overtake it.
    await this.request(
      `display-message -p -t ${this.pane} ${PANE_INFO}`,
      (infoLines) => this.finishResync(restoredLines, infoLines),
    );
  }

  finishResync(captureLines: ControlLines, infoLines: ControlLines): void {
    const [width, height, cursorX, cursorY, cursorFlag, alternateOn, mouseAny, mouseSgr] =
      parsePaneInfo(infoLines);
    if (!this.wantLive || this.phase === 'closed') {
      this.pendingOutput = [];
      this.pendingOutputBytes = 0;
      if (this.phase !== 'closed') this.phase = 'paused';
      return;
    }
    // Alternate-screen apps have no history of their own. tmux's -S capture may prepend the main
    // screen's scrollback, so keep only the alternate screen's real grid there.
    const visibleCapture = alternateOn === 1 ? captureLines.slice(-height) : captureLines;
    const historyLines = Math.max(0, visibleCapture.length - height);
    const ansi = Buffer.concat(visibleCapture.flatMap((line) => [line, Buffer.from('\n')])).toString('utf8');
    if (!this.sendJson({
      type: 'seed',
      ansi,
      width,
      height,
      historyLines,
      alt: alternateOn === 1,
      mouseAware: mouseAny === 1,
      mouseSgr: mouseSgr === 1,
    })) return;
    for (const output of this.pendingOutput) this.sendOutput(output);
    if (!this.sendJson({
      type: 'ready',
      cur: { row: height - 1 - cursorY, col: cursorX, vis: cursorFlag === 1 },
    })) return;
    this.pendingOutput = [];
    this.pendingOutputBytes = 0;
    this.phase = this.wantLive ? 'live' : 'paused';
  }

  fail(error: unknown): void {
    clearTimeout(this.startTimer);
    this.rejectAttached(error);
    this.response?.waiter?.reject(error);
    this.response = null;
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
    if (this.ws.readyState < 2) this.ws.close(1011, 'tmux stream failed');
  }

  close(): void {
    clearTimeout(this.startTimer);
    this.phase = 'closed';
    this.wantLive = false;
    const error = new Error('tmux control stream closed');
    this.response?.waiter?.reject(error);
    this.response = null;
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
    this.pendingOutput = [];
    this.pendingOutputBytes = 0;
    try { this.child.kill(); } catch { /* already gone */ }
  }
}

class RexPaneStream implements PaneStream {
  private active: AbortController | null = null;
  private closed = false;
  private outputPending = 0;

  constructor(private readonly ws: WebSocket, private readonly open: NonNullable<ReturnType<TerminalBackends['rexStream']>>) {}

  start(): Promise<void> { return this.resync(); }

  pause(): void {
    this.active?.abort();
    this.active = null;
  }

  close(): void {
    this.closed = true;
    this.pause();
  }

  async resync(): Promise<void> {
    if (this.closed || this.ws.readyState !== 1) return;
    this.pause();
    const controller = new AbortController();
    this.active = controller;
    let seeded = false;
    const canSend = (buffered: number) => {
      if (controller.signal.aborted || this.ws.readyState !== 1) return false;
      if (buffered <= MAX_BUFFERED_BYTES) return true;
      this.close();
      this.ws.close(1013, 'stream fell behind');
      return false;
    };
    try {
      await this.open(controller.signal, {
        seed: (nonce, snapshot) => {
          if (!canSend(this.ws.bufferedAmount)) return;
          this.ws.send(JSON.stringify({ type: 'rex-seed', nonce: nonce.toString() }));
          this.ws.send(snapshot, { binary: true });
          seeded = true;
        },
        output: bytes => {
          // The bounded snapshot has its own budget. Count queued PTY bytes independently
          // so output arriving while a large seed is in flight can use only the normal budget.
          if (!canSend(this.outputPending + bytes.length)) return;
          this.outputPending += bytes.length;
          this.ws.send(bytes, { binary: true }, () => { this.outputPending -= bytes.length; });
        },
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (!seeded) throw error;
      if (this.ws.readyState < 2) this.ws.close(1011, 'Rex stream ended');
    } finally {
      if (this.active === controller) this.active = null;
    }
  }
}

export function createTerminalStream({
  token,
  commands,
  terminalBackends,
  spawnControl,
  onTopologyChange,
  deviceAuth,
}: TerminalStreamOptions): {
  onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  close(): void;
} {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_CLIENT_MESSAGE_BYTES });
  const streams = new Set<PaneStream>();
  const principals = new WeakMap<WebSocket, DevicePrincipal>();
  const origins = new WeakMap<WebSocket, string>();
  const socketStreams = new Map<WebSocket, PaneStream>();
  const unsubscribe = deviceAuth?.service.onRevoke((deviceId) => {
    for (const ws of wss.clients) {
      if (principals.get(ws)?.deviceId !== deviceId) continue;
      const stream = socketStreams.get(ws);
      stream?.close();
      if (stream) streams.delete(stream);
      socketStreams.delete(ws);
      ws.close(4001, 'unauthorized');
    }
  });
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      const ws = socket as LiveWebSocket;
      if (ws.readyState !== 1) continue;
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  wss.on('connection', (socket) => {
    const ws = socket as LiveWebSocket;
    let principal = principals.get(ws);
    const stillAuthorized = (): boolean => {
      if (!deviceAuth) return true;
      try { return Boolean(principal && deviceAuth.service.isActive(principal)); } catch { return false; }
    };
    ws.isAlive = true;
    ws.on('pong', () => {
      if (!stillAuthorized()) { ws.close(4001, 'unauthorized'); return; }
      ws.isAlive = true;
      if (principal) deviceAuth?.service.touch(principal);
    });
    const cancelSubscribeDeadline = startSubscribeDeadline(ws);
    let authenticating = false;
    let stream: PaneStream | null = null;
    ws.on('message', async (raw, binary) => {
      if (principal && !stillAuthorized()) { ws.close(4001, 'unauthorized'); return; }
      if (principal) deviceAuth?.service.touch(principal);
      if (binary) return;
      let message: unknown;
      try { message = JSON.parse(raw.toString()); } catch { ws.close(1003, 'bad message'); return; }
      if (!isRecord(message)) { ws.close(1003, 'bad message'); return; }
      if (stream) {
        if (echoTerminalProbe(ws, message)) return;
        if (message.type === 'pause') stream.pause();
        else if (message.type === 'resync') {
          try { await stream.resync(); } catch {
            if (ws.readyState < 2) ws.close(1011, 'stream resync failed');
          }
        }
        return;
      }
      if (authenticating) return;
      const openRex = terminalBackends?.rexStream(message.pane);
      const tmuxPane = isPaneId(message.pane) ? message.pane : null;
      if (message.type !== 'subscribe' || (!tmuxPane && !openRex)) {
        ws.close(1003, 'bad subscribe message');
        return;
      }
      if (deviceAuth) {
        const origin = origins.get(ws) ?? '';
        const tokenPrincipal = deviceAuth.service.authenticateToken?.(message.token, origin);
        if (!tokenPrincipal) { ws.close(4001, 'unauthorized'); return; }
        // Trusted-device protection is an independent policy. When it is off,
        // the Token principal is sufficient and becomes the socket principal.
        if (!principal && deviceAuth.service.trustedDeviceEnabled === false) {
          principal = tokenPrincipal;
        }
        if (!principal || !stillAuthorized()) { ws.close(4001, 'unauthorized'); return; }
        principals.set(ws, principal);
      } else if (!tokenEquals(message.token ?? '', token)) {
        ws.close(4001, 'unauthorized'); return;
      }
      authenticating = true;
      cancelSubscribeDeadline();
      let setupStage = 'paneSession';
      let setupSession: string | undefined;
      try {
        if (openRex) {
          stream = new RexPaneStream(ws, openRex);
        } else if (tmuxPane) {
          setupSession = await commands.paneSession(tmuxPane);
          if (ws.readyState !== 1 || !stillAuthorized()) return;
          stream = new PaneControlStream({
            ws, pane: tmuxPane, session: setupSession,
            ...(onTopologyChange ? { onTopologyChange } : {}),
            ...(spawnControl ? { spawnControl } : {}),
          });
        } else return;
        setupStage = 'stream.start';
        streams.add(stream);
        socketStreams.set(ws, stream);
        await stream.start();
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const streamError = stream?.lastError?.trim();
        console.warn(`[handmux] terminal stream setup failed stage=${setupStage}`
          + ` pane=${message.pane}`
          + `${setupSession ? ` session=${setupSession}` : ''}`
          + ` pid=${process.pid}`
          + ` error=${detail.slice(0, 500)}`
          + `${streamError ? ` tmuxStderr=${streamError.slice(0, 500)}` : ''}`);
        if (ws.readyState < 2) ws.close(1011, 'stream setup failed');
      }
    });
    ws.on('close', () => {
      cancelSubscribeDeadline();
      socketStreams.delete(ws);
      if (stream) {
        stream.close();
        streams.delete(stream);
      }
    });
  });

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): boolean => {
    let pathname: string;
    try { pathname = new URL(req.url ?? '', 'http://handmux.local').pathname; } catch { return false; }
    if (pathname !== '/api/terminal-stream') return false;
    let principal: DevicePrincipal | null = null;
    let requestOrigin: string | null = null;
    if (deviceAuth) {
      try {
        const origin = deviceAuth.resolveOrigin(req);
        if (origin && req.headers.origin === origin) {
          requestOrigin = origin;
          principal = deviceAuth.service.authenticateRequest(req, origin);
        }
      } catch {
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        return true;
      }
      if (!requestOrigin || (!principal && !deviceAuth.service.tokenEnabled)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return true;
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (principal) principals.set(ws, principal);
      if (requestOrigin) origins.set(ws, requestOrigin);
      wss.emit('connection', ws, req);
    });
    return true;
  };

  const close = (): void => {
    clearInterval(heartbeat);
    unsubscribe?.();
    for (const stream of streams) stream.close();
    streams.clear();
    for (const ws of wss.clients) ws.close(1001, 'server shutting down');
    wss.close();
  };

  return { onUpgrade, close };
}
