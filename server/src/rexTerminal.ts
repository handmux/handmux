import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import WebSocket from 'ws';
import { assertRequestAuthority } from './requestAuthority.js';
import { capTrailingBlankRows } from './trimCapture.js';
import { REX_DATA_PROTOCOL, receiveRexTerminalData, type RexDataReceiver } from './rexTerminalData.js';
import { openRexSocket } from './rexSocket.js';
import { MAX_TERMINAL_STREAM_BUFFER_BYTES, resolveTerminalPoint, sgrMouseReport } from './terminalBackendProtocol.js';
import type { TerminalPoint } from './terminalBackendProtocol.js';

const TERMINAL = 'com.superlogical.terminal';
const API_REVISION = 31;
const CAPTURE_LIMIT = 2 * 1024 * 1024;
const MAX_PENDING_FRAMES = 1024;

export function rexRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

const rowsOf = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const nameOf = (value: unknown): string => typeof value === 'string' ? value : '';

export class RexTerminalError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const unavailable = () => new RexTerminalError(503, 'REX_UNAVAILABLE', 'Rex Server is unavailable');
const notFound = () => new RexTerminalError(404, 'REX_PANE_MISSING', 'Rex session or pane no longer exists');
const changed = () => new RexTerminalError(409, 'REX_RESTARTED', 'Rex Server restarted; reopen the pane');
const invalidResponse = () => new RexTerminalError(502, 'REX_INVALID_RESPONSE', 'Rex Server returned an invalid terminal response');

type Call = (method: string, payload?: Record<string, unknown>, beforeSend?: () => void) => Promise<Record<string, unknown>>;
export interface RexRequestLifetime { signal: AbortSignal; assertActive(): void }
interface RexCreateAttempt { idempotencyKey: string; sending(): void; settled(): void }
interface RexControlConnection {
  signal: AbortSignal;
  live(): void;
  observe(listener: (payload: unknown) => void): void;
  fail(error: Error): void;
}

// Each HTTP operation has a bounded, private control connection. Do not take pane ownership,
// switch Rex's focused window, reconnect an in-flight write, or forward Rex events to the browser.
async function withControl<T>(path: string, operation: (call: Call, connection: RexControlConnection) => Promise<T>, lifetime?: RexRequestLifetime): Promise<T> {
  lifetime?.assertActive();
  const signal = lifetime?.signal;
  let socket: WebSocket;
  try { socket = openRexSocket(path, '/api/control', 'rex.control.v1', CAPTURE_LIMIT); }
  catch { throw unavailable(); }
  let pending: ((error: Error | null, value?: Record<string, unknown>) => void) | undefined;
  let expectedId: string | undefined;
  let id = 0;
  let observer: ((payload: unknown) => void) | undefined;
  const stopped = new AbortController();
  const fail = (error: Error): void => {
    if (stopped.signal.aborted) return;
    stopped.abort(error);
    pending?.(error);
    if (socket.readyState < WebSocket.CLOSING) socket.terminate();
  };
  const timer = setTimeout(() => fail(unavailable()), 5_000);
  const abort = () => fail(signal?.reason instanceof Error ? signal.reason : unavailable());
  signal?.addEventListener('abort', abort, { once: true });
  socket.on('error', () => fail(unavailable()));
  socket.on('close', () => fail(unavailable()));
  socket.on('message', (data, binary) => {
    let reply: Record<string, unknown> | null;
    try { reply = binary ? null : rexRecord(JSON.parse(data.toString())); }
    catch { fail(invalidResponse()); return; }
    if (!reply) { fail(invalidResponse()); return; }
    if (reply.type === 'event') { observer?.(reply.payload); return; }
    if (expectedId === undefined) {
      if (reply.type === 'reject') {
        fail(new RexTerminalError(503, 'REX_UNSUPPORTED', 'Rex Server does not support API revision 31'));
      } else if (reply.type === 'welcome') {
        if (reply.api_revision === API_REVISION) pending?.(null, reply);
        else fail(new RexTerminalError(503, 'REX_UNSUPPORTED', 'Rex Server does not support API revision 31'));
      }
    } else if (reply.type === 'response' && reply.id === expectedId) {
      const error = rexRecord(reply.error);
      const payload = rexRecord(reply.payload);
      if (error) {
        pending?.(['session_not_found', 'block_not_found', 'not_found'].includes(nameOf(error.code))
          ? notFound() : new RexTerminalError(502, 'REX_REQUEST_FAILED', 'Rex Server could not complete the terminal operation'));
      } else if (payload) pending?.(null, payload);
      else pending?.(invalidResponse());
    }
  });
  const receive = () => new Promise<Record<string, unknown>>((resolve, reject) => {
    pending = (error, value) => {
      pending = undefined;
      if (error) reject(error);
      else resolve(value!);
    };
  });
  const send = (value: Record<string, unknown>) => socket.send(JSON.stringify(value), error => {
    if (error) fail(unavailable());
  });
  try {
    const welcome = receive();
    socket.once('open', () => send({ type: 'hello', api_revision: API_REVISION,
      client: { kind: 'agent', platform: process.platform === 'darwin' ? 'macos' : 'linux', name: 'Handmux' } }));
    await welcome;
    return await operation((method, payload = {}, beforeSend) => {
      lifetime?.assertActive();
      assertRequestAuthority();
      if (socket.readyState !== WebSocket.OPEN) throw unavailable();
      beforeSend?.();
      expectedId = String(++id);
      const response = receive();
      send({ type: 'request', id: expectedId, method, payload });
      return response;
    }, { signal: stopped.signal, live: () => clearTimeout(timer), observe: listener => { observer = listener; }, fail });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    socket.terminate();
  }
}

export interface RexSessionTarget { instance: string; session: string }
export interface RexPaneTarget extends RexSessionTarget { block: string; window: string }
export type RexInput = { text: string; enter: boolean } | { keys: string[] } | { raw: string }
  | { click: TerminalPoint } | { wheel: { direction: 'up' | 'down'; count: number; point?: TerminalPoint } };

const idPattern = (kind: string) => new RegExp(`^${kind}:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$`, 'i');
const sessionPattern = idPattern('session');
const windowPattern = idPattern('window');
const blockPattern = idPattern('block');
export const isRexSession = (value: unknown): value is string => typeof value === 'string' && sessionPattern.test(value);
export const isRexWindow = (value: unknown): value is string => typeof value === 'string' && windowPattern.test(value);
export const isRexBlock = (value: unknown): value is string => typeof value === 'string' && blockPattern.test(value);
export const isRexInstance = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9-]{1,128}$/.test(value);

async function readInstance(call: Call, expected?: string) {
  const status = await call('server.status');
  if (!isRexInstance(status.instance_id)) throw invalidResponse();
  if (expected !== undefined && expected !== status.instance_id) throw changed();
  return { instance: status.instance_id, host: nameOf(status.host_id) };
}

async function readWindows(call: Call, session: string, host: string, attached = false) {
  const response = await call(attached ? 'session.view' : 'session.attach', { session_id: session });
  const view = attached ? response : rexRecord(response.view);
  if (view?.session_id !== session) throw invalidResponse();
  return rowsOf(view.windows).flatMap((row) => {
    const window = rexRecord(row);
    if (!isRexWindow(window?.window_id)) return [];
    const panes = rowsOf(window.layers).flatMap(layer => rowsOf(rexRecord(layer)?.blocks).flatMap((raw) => {
      const block = rexRecord(raw);
      return isRexBlock(block?.block_id) && block.creator_name === TERMINAL && host && block.host_id === host
        ? [{ id: block.block_id, name: nameOf(block.label), active: block.block_id === window.focused_block_id }] : [];
    }));
    return [{ id: window.window_id, name: nameOf(window.label), active: window.window_id === view.active_window_id, panes }];
  });
}

async function openPane(call: Call, { instance, session, block, window }: RexPaneTarget) {
  const { host } = await readInstance(call, instance);
  const verifyWindow = async (attached: boolean) => {
    const windows = await readWindows(call, session, host, attached);
    if (!windows.some(candidate => candidate.id === window && candidate.panes.some(pane => pane.id === block))) throw notFound();
  };
  await verifyWindow(false);
  const terminal: Call = (method, args = {}) => call(`${TERMINAL}.${method}`, { session_id: session, block_id: block, args });
  return { terminal, verifyWindow };
}

function readSize(value: Record<string, unknown>) {
  const { columns, rows } = value;
  if (typeof columns !== 'number' || typeof rows !== 'number' || !Number.isInteger(columns)
    || !Number.isInteger(rows) || columns < 1 || rows < 1 || columns > 2000 || rows > 2000) throw invalidResponse();
  return { width: columns, height: rows };
}

function modeSet(value: Record<string, unknown>, number: number): boolean {
  return rowsOf(value.modes).some(raw => {
    const mode = rexRecord(raw);
    return mode?.number === number && !mode.ansi && mode.set === true;
  });
}

function sgrMouseMode(value: Record<string, unknown>): boolean {
  return value.screen === 'alternate' && modeSet(value, 1006) && [9, 1000, 1002, 1003].some(number => modeSet(value, number));
}

async function capture(terminal: Call): Promise<string> {
  const maxBytes = 960 * 1024;
  const result = await terminal('format', { format: 'vt', trim: false, extra_cursor: true, extra_modes: false, max_bytes: maxBytes });
  if (typeof result.content !== 'string') throw invalidResponse();
  if (result.id === undefined) return result.content;
  if (typeof result.id !== 'number' || !Number.isSafeInteger(result.id)) throw invalidResponse();
  let content = result.content;
  let offset = Buffer.byteLength(content);
  while (offset < CAPTURE_LIMIT && !(typeof result.total === 'number' && result.total > CAPTURE_LIMIT)) {
    const page = await terminal('blob_read', { id: result.id, offset, max_bytes: maxBytes });
    if (typeof page.data !== 'string') throw invalidResponse();
    content += page.data;
    offset += Buffer.byteLength(page.data);
    if (page.eof === true && offset <= CAPTURE_LIMIT) return content;
    if (!page.data) throw invalidResponse();
  }
  throw new RexTerminalError(413, 'REX_CAPTURE_TOO_LARGE', 'Rex terminal history exceeds the snapshot limit');
}

function snapshot(content: string, width: number, height: number, mode: Record<string, unknown>, depth: number) {
  const alt = mode.screen === 'alternate';
  // Rex appends the cursor to its VT export. Handmux restores the cursor separately after
  // painting row data, since the visible mobile grid can be shorter than the source pane.
  const cursor = /\x1b\[(\d*)(?:;(\d*))?H$/.exec(content);
  const body = cursor ? content.slice(0, cursor.index) : content;
  const lines = body.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  while (lines.length < height) lines.push('');
  const kept = lines.slice(-(height + (alt ? 0 : depth)));
  const historyLines = kept.length - height;
  const raw = `${kept.join('\n')}\n`;
  const ansi = alt ? raw : capTrailingBlankRows(raw);
  const cur = cursor ? {
    row: Math.max(0, height - (Number(cursor[1]) || 1) - (kept.length - ansi.slice(0, -1).split('\n').length)),
    col: Math.min(width - 1, (Number(cursor[2]) || 1) - 1),
    vis: modeSet(mode, 25),
  } : null;
  const frame = { ansi, width, height, historyLines, alt, cur, mouseAware: sgrMouseMode(mode) };
  return { ...frame, hash: createHash('sha1').update(JSON.stringify(frame)).digest('hex').slice(0, 16) };
}

const keySequences: Record<string, string> = {
  Enter: '\r', Escape: '\x1b', BSpace: '\x7f', Tab: '\t', BTab: '\x1b[Z', Space: ' ',
  PageUp: '\x1b[5~', PageDown: '\x1b[6~', Delete: '\x1b[3~',
};
const cursorKeys: Record<string, string> = { Up: 'A', Down: 'B', Right: 'C', Left: 'D', Home: 'H', End: 'F' };

function keyBytes(key: string, applicationCursor: boolean): string {
  const parts = key.split('-');
  const base = parts.pop()!;
  const control = parts.includes('C');
  const meta = parts.includes('M');
  const shift = parts.includes('S');
  const modifier = 1 + Number(shift) + 2 * Number(meta) + 4 * Number(control);
  if (Object.hasOwn(cursorKeys, base)) {
    const prefix = modifier > 1 ? `\x1b[1;${modifier}` : applicationCursor ? '\x1bO' : '\x1b[';
    return `${prefix}${cursorKeys[base]}`;
  }
  if (base === 'PageUp' || base === 'PageDown') {
    return `\x1b[${base === 'PageUp' ? 5 : 6}${modifier > 1 ? `;${modifier}` : ''}~`;
  }
  const value = base === 'Tab' && shift ? keySequences.BTab
    : control && base === 'Space' ? '\0'
      : control && /^[a-z]$/.test(base) ? String.fromCharCode(base.charCodeAt(0) & 31)
        : control && /^[2-8]$/.test(base) ? '\0\x1b\x1c\x1d\x1e\x1f\x7f'[Number(base) - 2]
          : keySequences[base] ?? base;
  return `${meta ? '\x1b' : ''}${value}`;
}

export function createRexTerminal(socket: string) {
  return {
    stream: (target: RexPaneTarget, signal: AbortSignal, receiver: RexDataReceiver) => withControl(socket, async (call, connection) => {
      const { verifyWindow } = await openPane(call, target);
      let tracking = false;
      let dirty = true;
      let checking = false;
      let pendingBytes = 0;
      const pendingFrames: Array<() => void> = [];
      const publish = (bytes: number, deliver: () => void) => {
        if (connection.signal.aborted) return;
        if (!checking) { deliver(); return; }
        // Small PTY frames still retain a Buffer and a callback until the view is confirmed.
        if (pendingFrames.length >= MAX_PENDING_FRAMES || pendingBytes + bytes > MAX_TERMINAL_STREAM_BUFFER_BYTES) {
          throw new Error('Rex terminal stream fell behind');
        }
        pendingBytes += bytes;
        pendingFrames.push(deliver);
      };
      const recheck = async () => {
        if (checking || connection.signal.aborted) return;
        checking = true;
        const deadline = setTimeout(() => connection.fail(unavailable()), 5_000);
        try {
          // Only one RPC may be pending on a control connection. Coalesce another
          // notification arriving mid-check and release frames once the latest view is verified.
          do { dirty = false; await verifyWindow(true); } while (dirty);
          for (const frame of pendingFrames) {
            if (connection.signal.aborted) break;
            frame();
          }
        } catch (error) {
          connection.fail(error instanceof Error ? error : unavailable());
        } finally {
          clearTimeout(deadline);
          pendingFrames.length = 0;
          pendingBytes = 0;
          checking = false;
        }
      };
      connection.observe(payload => {
        const envelope = rexRecord(payload);
        const event = rexRecord(envelope?.payload);
        if (envelope?.type !== 'session_event' || event?.session_id !== target.session
          || rexRecord(event.event)?.type !== 'session_view_changed') return;
        dirty = true;
        if (tracking) void recheck();
      });
      const { ticket } = await call('data.connect', {
        session_id: target.session, block_id: target.block, data_ref_id: 'terminal', subprotocol: REX_DATA_PROTOCOL,
      });
      tracking = true;
      await recheck();
      // Revision 31 closes the data channel if the client providing its ticket detaches.
      await receiveRexTerminalData(socket, ticket, connection.signal, {
        seed: (nonce, snapshot) => publish(0, () => { connection.live(); receiver.seed(nonce, snapshot); }),
        output: bytes => publish(bytes.length, () => receiver.output(bytes)),
      });
      connection.signal.throwIfAborted();
    }, { signal, assertActive: () => signal.throwIfAborted() }),
    sessions: () => withControl(socket, async (call) => {
      const { instance } = await readInstance(call);
      const result = await call('session.list');
      const sessions = rowsOf(result.sessions).flatMap(raw => {
        const session = rexRecord(raw);
        return isRexSession(session?.session_id) ? [{ id: session.session_id, name: nameOf(session.label) }] : [];
      });
      return { instance, sessions };
    }),
    createSession: (name: string, cwd: string | undefined, attempt: RexCreateAttempt, lifetime: RexRequestLifetime): Promise<RexPaneTarget> => withControl(socket, async (call) => {
      const { instance } = await readInstance(call);
      const { sessions } = await call('session.list');
      if (sessions !== null && !Array.isArray(sessions)) throw invalidResponse();
      if (rowsOf(sessions).some(row => rexRecord(row)?.label === name)) {
        throw new RexTerminalError(409, 'REX_SESSION_EXISTS', 'exists');
      }
      const unconfirmed = () => new RexTerminalError(502, 'REX_CREATE_UNCONFIRMED',
        'Could not confirm the new Rex session. Refresh the session list before retrying.');
      let created: Record<string, unknown>;
      try {
        created = await call('session.create', { label: name, idempotency_key: attempt.idempotencyKey, initial_windows: [
          { layout: { block: { flavor: `${TERMINAL}.shell`, options: { cwd: cwd ?? homedir() } } } },
        ] }, attempt.sending);
      } catch (error) {
        if (error instanceof RexTerminalError) {
          if (error.code === 'REX_REQUEST_FAILED' || error.code === 'REX_PANE_MISSING') attempt.settled();
          if (error.code === 'REX_UNAVAILABLE' || error.code === 'REX_INVALID_RESPONSE') throw unconfirmed();
        }
        throw error;
      }
      const session = created.session_id;
      const windows = rowsOf(created.initial_windows);
      const initialWindow = rexRecord(windows[0]);
      const window = initialWindow?.window_id;
      const blocks = rowsOf(initialWindow?.block_ids);
      const block = blocks[0];
      if (!isRexSession(session) || windows.length !== 1 || !isRexWindow(window) || blocks.length !== 1 || !isRexBlock(block)) {
        throw unconfirmed();
      }
      attempt.settled();
      return { instance, session, window, block };
    }, lifetime),
    windows: (target: RexSessionTarget) => withControl(socket, async (call) => {
      const { host } = await readInstance(call, target.instance);
      return { windows: await readWindows(call, target.session, host) };
    }),
    history: (target: RexPaneTarget, depth: number) => withControl(socket, async (call) => {
      const { terminal } = await openPane(call, target);
      const { width, height } = readSize(await terminal('size'));
      const mode = await terminal('modes');
      return snapshot(await capture(terminal), width, height, mode, depth);
    }),
    cwd: (target: RexPaneTarget) => withControl(socket, async (call) => {
      const { terminal } = await openPane(call, target);
      const process = await terminal('process');
      const cwd = rexRecord(process.foreground)?.cwd ?? rexRecord(process.child)?.cwd;
      if (typeof cwd !== 'string' || !isAbsolute(cwd)) {
        throw new RexTerminalError(404, 'REX_CWD_UNAVAILABLE', 'Rex terminal working directory is unavailable');
      }
      return cwd;
    }),
    input: (target: RexPaneTarget, input: RexInput, lifetime: RexRequestLifetime) => withControl(socket, async (call) => {
      const { terminal, verifyWindow } = await openPane(call, target);
      const mode = 'raw' in input ? null : await terminal('modes');
      let data: string;
      if ('raw' in input) {
        data = input.raw;
      } else if ('keys' in input) {
        data = input.keys.map(key => keyBytes(key, mode !== null && modeSet(mode, 1))).join('');
      } else if ('wheel' in input || 'click' in input) {
        if (!mode || !sgrMouseMode(mode)) return false;
        const { width, height } = readSize(await terminal('size'));
        const coords = resolveTerminalPoint(width, height, 'wheel' in input ? input.wheel.point : input.click);
        if (!coords) return false;
        if ('wheel' in input) {
          data = sgrMouseReport(input.wheel.direction === 'up' ? 64 : 65, coords).repeat(input.wheel.count);
        } else {
          data = sgrMouseReport(0, coords);
          if (!modeSet(mode, 9)) data += sgrMouseReport(0, coords, true);
        }
      } else {
        data = input.text && mode && modeSet(mode, 2004) ? `\x1b[200~${input.text}\x1b[201~` : input.text;
        if (input.enter) data += '\r';
      }
      // Resize/mode reads can take time. Recheck the addressed window immediately before writing.
      await verifyWindow(true);
      const result = await terminal('write', { data });
      if (result.bytes_written !== Buffer.byteLength(data)) throw invalidResponse();
      return true;
    }, lifetime),
  };
}
