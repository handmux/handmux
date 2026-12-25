import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { assertRequestAuthority } from './requestAuthority.js';
import { capTrailingBlankRows } from './trimCapture.js';
import {
  REX_DATA_PROTOCOL, hasRexSnapshotDefaultBackground, readRexTerminalSeed, receiveRexTerminalData, type RexDataReceiver,
} from './rexTerminalData.js';
import { openRexSocket } from './rexSocket.js';
import { isSplitRatio, MAX_TERMINAL_STREAM_BUFFER_BYTES, resolveTerminalPoint, rexWindowCustomName, sgrMouseReport } from './terminalBackendProtocol.js';
import type { PaneGridDividerState, PaneGridResize, PaneGridRestore, PaneResizeAxis, PaneSplitResize, PaneSplitResizeResult, PaneSplitSizeOwner, TerminalPoint } from './terminalBackendProtocol.js';

const TERMINAL = 'com.superlogical.terminal';
const API_REVISION = 31;
const DISCOVERY_TIMEOUT_MS = 1_000;
const PANE_PROCESS_TIMEOUT_MS = 250;
const SESSION_VIEW_RESERVE_MS = 100;
const WINDOW_NAMES_TIMEOUT_MS = 250;
const PANE_SIZES_TIMEOUT_MS = 250;
const PANE_SIZE_OWNER_LABELS_TIMEOUT_MS = 250;
const CAPTURE_LIMIT = 2 * 1024 * 1024;
const MAX_PENDING_FRAMES = 1024;
const STARTUP_THEME_WAIT_MS = 2_500;
const STARTUP_THEME_SAMPLE_MS = 150;
// Match the foreground and background already used by Handmux's terminal.
const STARTUP_THEME = { foreground: '#e6e6e6', background: '#1a1b1e', scheme: 'dark' };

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
const missingWindow = () => new RexTerminalError(404, 'REX_WINDOW_MISSING', 'Rex window no longer exists');
const lastPane = () => new RexTerminalError(409, 'REX_LAST_PANE', 'last pane');
const topologyChanged = () => new RexTerminalError(409, 'REX_TOPOLOGY_CHANGED', 'The Rex layout changed. Confirm the target again.');
const gridOwned = () => new RexTerminalError(409, 'REX_GRID_OWNED', 'A Rex client controls the terminal size.');
const gridUnavailable = () => new RexTerminalError(409, 'REX_GRID_UNAVAILABLE', 'Some affected Rex terminal sizes cannot be read.');
const gridLimit = () => new RexTerminalError(409, 'REX_GRID_LIMIT', 'The neighboring Rex panes have no room for this adjustment.');
const gridPartial = () => new RexTerminalError(409, 'REX_GRID_PARTIAL', 'The Rex split changed during adjustment. Review the current sizes.');
const sameRatio = (first: number, second: number) => Math.abs(first - second) < 1e-9;
const invalidResponse = () => new RexTerminalError(502, 'REX_INVALID_RESPONSE', 'Rex Server returned an invalid terminal response');

type Call = (method: string, payload?: Record<string, unknown>, beforeSend?: () => void, readTimeoutMs?: number) => Promise<Record<string, unknown>>;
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
async function withControl<T>(
  path: string,
  operation: (call: Call, connection: RexControlConnection) => Promise<T>,
  lifetime?: RexRequestLifetime,
  timeoutMs = 5_000,
): Promise<T> {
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
  const timer = setTimeout(() => fail(unavailable()), timeoutMs);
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
  const receive = (readTimeoutMs?: number) => new Promise<Record<string, unknown>>((resolve, reject) => {
    // A slow discovery read can be skipped. Late replies cannot match the next request id.
    const deadline = readTimeoutMs && setTimeout(() => pending?.(unavailable()), readTimeoutMs);
    pending = (error, value) => {
      if (deadline) clearTimeout(deadline);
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
    return await operation((method, payload = {}, beforeSend, readTimeoutMs) => {
      lifetime?.assertActive();
      assertRequestAuthority();
      if (socket.readyState !== WebSocket.OPEN) throw unavailable();
      beforeSend?.();
      expectedId = String(++id);
      const response = receive(readTimeoutMs);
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
export interface RexWindowTarget extends RexSessionTarget { window: string }
export interface RexPaneTarget extends RexWindowTarget { block: string }
export interface RexProcessEntry { pid: number; uid: number; executable?: string }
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
  return topologyRows(view.windows).map((row) => {
    const window = rexRecord(row);
    if (!isRexWindow(window?.window_id)) throw invalidResponse();
    const dividers = new Map<string, PaneDivider>();
    const sizeOwners = new Map<string, { clientId: string; dividerIds: string[] }>();
    const panes = topologyRows(window.layers).flatMap((rawLayer, layerIndex) => {
      const layer = rexRecord(rawLayer);
      if (!layer) throw invalidResponse();
      const panes = layoutPanes(layer.layout, dividers);
      return topologyRows(layer.blocks).map(raw => {
        const block = rexRecord(raw);
        if (!isRexBlock(block?.block_id)) throw invalidResponse();
        const paneType = nameOf(block.creator_name);
        const renderable = paneType === TERMINAL && host !== '' && block.host_id === host;
        const geometry = panes.get(block.block_id);
        if (paneType === TERMINAL && typeof block.owner === 'string' && block.owner && geometry?.dividerPath.length) {
          sizeOwners.set(block.block_id, { clientId: block.owner, dividerIds: geometry.dividerPath.map(split => split.id) });
        }
        return {
          id: block.block_id, name: nameOf(block.label), active: block.block_id === window.focused_block_id,
          paneType, renderable, splits: geometry?.splits, dividerPath: geometry?.dividerPath ?? [],
          ...(geometry?.rect ? { layout: { ...geometry.rect, layer: layerIndex } } : {}),
        };
      });
    });
    return { id: window.window_id, name: nameOf(window.label), active: window.window_id === view.active_window_id, panes, dividers, sizeOwners };
  });
}

function topologyRows(value: unknown): unknown[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw invalidResponse();
  return value;
}

type LayoutRect = { x: number; y: number; width: number; height: number };
type PaneDivider = {
  id: string;
  direction: 'horizontal' | 'vertical';
  before: string;
  after: string;
  ratio: number;
};
type PaneSplit = PaneDivider & { isBefore: boolean };
type PaneSplits = Partial<Record<PaneResizeAxis, PaneSplit | undefined>>;

function firstLayoutBlock(value: unknown): string | undefined {
  let node = rexRecord(value);
  while (node) {
    if (isRexBlock(node.block_id)) return node.block_id;
    node = rexRecord(rexRecord(node.split)?.before);
  }
  return undefined;
}

function layoutPanes(layout: unknown, dividers: Map<string, PaneDivider>) {
  const result = new Map<string, { rect?: LayoutRect; splits: PaneSplits; dividerPath: PaneSplit[] }>();
  const nodes: Array<{ value: unknown; splits: PaneSplits; dividerPath: PaneSplit[] }> = [{ value: layout, splits: {}, dividerPath: [] }];
  while (nodes.length) {
    const { value, splits, dividerPath } = nodes.pop()!;
    const node = rexRecord(value);
    if (!node) continue;
    if (isRexBlock(node.block_id)) {
      const value = rowsOf(node.rect);
      let rect: LayoutRect | undefined;
      if (value.length === 4 && value.every((part): part is number => typeof part === 'number' && Number.isFinite(part))) {
        const [x, y, width, height] = value as [number, number, number, number];
        if (width > 0 && height > 0) rect = { x, y, width, height };
      }
      result.set(node.block_id, { ...(rect ? { rect } : {}), splits, dividerPath });
    }
    const split = rexRecord(node.split);
    if (!split) continue;
    const { direction, ratio, split_id: id } = split;
    if (direction !== 'horizontal' && direction !== 'vertical') {
      nodes.push({ value: split.after, splits, dividerPath }, { value: split.before, splits, dividerPath });
      continue;
    }
    const axis = direction === 'horizontal' ? 'width' : 'height';
    const before = firstLayoutBlock(split.before);
    const after = firstLayoutBlock(split.after);
    const divider = typeof id === 'string' && id !== '' && before && after && isSplitRatio(ratio)
      ? { id, direction, before, after, ratio } satisfies PaneDivider
      : undefined;
    if (divider) dividers.set(divider.id, divider);
    // A divider moves every descendant, including those with a closer divider on the same axis.
    for (const [isBefore, value] of [[false, split.after], [true, split.before]] as const) {
      const child = divider && { ...divider, isBefore };
      nodes.push({ value, splits: { ...splits, [axis]: child }, dividerPath: child ? [...dividerPath, child] : dividerPath });
    }
  }
  return result;
}

type RexWindows = Awaited<ReturnType<typeof readWindows>>;
function findWindow(windows: RexWindows, id: string) {
  const window = windows.find(candidate => candidate.id === id);
  if (!window) throw missingWindow();
  return window;
}
function findPane(window: RexWindows[number], id: string) {
  const pane = window.panes.find(candidate => candidate.id === id);
  if (!pane) throw notFound();
  return pane;
}

async function readRexClientLabels(call: Call, connection: RexControlConnection, session: string) {
  const labels = new Map<string, string>();
  if (connection.signal.aborted) return labels;
  const deadline = setTimeout(() => connection.fail(unavailable()), PANE_SIZE_OWNER_LABELS_TIMEOUT_MS);
  try {
    const { clients } = await call('client.list', { session_id: session });
    for (const row of rowsOf(clients)) {
      const client = rexRecord(row);
      if (!client || typeof client.client_id !== 'string') continue;
      const id = client.client_id;
      const info = rexRecord(client.info);
      const label = [info?.label, info?.name].map(value => nameOf(value).trim()).find(value => value && value !== id);
      if (label) labels.set(id, label);
    }
  } catch (error) {
    if (!(error instanceof RexTerminalError)) throw error;
  } finally {
    clearTimeout(deadline);
  }
  return labels;
}

function terminalCall(call: Call, { session, block }: RexPaneTarget): Call {
  return (method, args = {}, beforeSend, readTimeoutMs) => call(`${TERMINAL}.${method}`, { session_id: session, block_id: block, args }, beforeSend, readTimeoutMs);
}

async function terminalCwd(terminal: Call): Promise<string> {
  const process = await terminal('process');
  const cwd = rexRecord(process.foreground)?.cwd ?? rexRecord(process.child)?.cwd;
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) {
    throw new RexTerminalError(404, 'REX_CWD_UNAVAILABLE', 'Rex terminal working directory is unavailable');
  }
  return cwd;
}

function readProcessEntry(value: unknown): RexProcessEntry | null {
  const entry = rexRecord(value);
  if (!entry || typeof entry.pid !== 'number' || !Number.isSafeInteger(entry.pid) || entry.pid < 1
    || typeof entry.user_id !== 'number' || !Number.isSafeInteger(entry.user_id) || entry.user_id < 0) return null;
  return {
    pid: entry.pid, uid: entry.user_id,
    ...(typeof entry.path === 'string' && isAbsolute(entry.path) ? { executable: entry.path } : {}),
  };
}

function foregroundName(process: Record<string, unknown>): string {
  return nameOf(rexRecord(process.foreground)?.name).trim();
}

function readTerminalProcess(process: Record<string, unknown>) {
  return { child: readProcessEntry(process.child), foreground: readProcessEntry(process.foreground) };
}

const shellLayout = (cwd: string) => ({ block: { flavor: `${TERMINAL}.shell`, options: { cwd } } });
function createdBlock(result: Record<string, unknown>): string {
  const blocks = rowsOf(result.block_ids);
  if (blocks.length !== 1 || !isRexBlock(blocks[0])) throw invalidResponse();
  return blocks[0];
}

async function readSessionList(call: Call) {
  const result = await call('session.list');
  if (result.sessions !== null && !Array.isArray(result.sessions)) throw invalidResponse();
  return rowsOf(result.sessions).map(raw => {
    const session = rexRecord(raw);
    if (!isRexSession(session?.session_id)) throw invalidResponse();
    return { id: session.session_id, name: nameOf(session.label) };
  });
}

async function assertSessionNameAvailable(call: Call, label: string, ownSession?: string) {
  const { sessions } = await call('session.list');
  if (sessions !== null && !Array.isArray(sessions)) throw invalidResponse();
  if (rowsOf(sessions).some(row => {
    const session = rexRecord(row);
    return session?.label === label && session.session_id !== ownSession;
  })) throw new RexTerminalError(409, 'REX_SESSION_EXISTS', 'exists');
}

async function openPane(call: Call, { instance, session, block, window }: RexPaneTarget) {
  const { host } = await readInstance(call, instance);
  const verifyWindow = async (attached: boolean) => {
    const windows = await readWindows(call, session, host, attached);
    const pane = windows.find(candidate => candidate.id === window)?.panes.find(candidate => candidate.id === block);
    if (!pane?.renderable) throw notFound();
  };
  await verifyWindow(false);
  const terminal = terminalCall(call, { instance, session, window, block });
  return { terminal, verifyWindow };
}

async function prepareRexStartupTheme(socket: string, target: RexPaneTarget, lifetime: RexRequestLifetime) {
  const wait = new AbortController();
  const deadline = setTimeout(() => wait.abort(), STARTUP_THEME_WAIT_MS);
  const signal = AbortSignal.any([lifetime.signal, wait.signal]);
  try {
    await withControl(socket, async (call, connection) => {
      const { terminal, verifyWindow } = await openPane(call, target);
      const { clients } = await call('client.list', { session_id: target.session, kinds: ['app'] });
      if (!rowsOf(clients).some(row => {
        const client = rexRecord(row);
        // Rex defines omitted and unknown connection states as connected.
        return typeof client?.client_id === 'string' && client.connection_state !== 'lost';
      })) return;
      if ((await terminal('size')).owner !== null) return;

      for (;;) {
        const { ticket } = await call('data.connect', {
          session_id: target.session, block_id: target.block, data_ref_id: 'terminal', subprotocol: REX_DATA_PROTOCOL,
        });
        const snapshot = await readRexTerminalSeed(socket, ticket, connection.signal).catch(() => undefined);
        const initialized = snapshot && hasRexSnapshotDefaultBackground(snapshot);
        if (initialized === undefined) return;
        if (initialized) break;
        await delay(STARTUP_THEME_SAMPLE_MS, undefined, { signal: connection.signal });
      }

      clearTimeout(deadline);
      await verifyWindow(true);
      // An app can claim the pane while we wait. Leave its theme to its owner.
      if ((await terminal('size')).owner === null) await terminal('set_theme', STARTUP_THEME);
    }, { signal, assertActive: () => { lifetime.assertActive(); signal.throwIfAborted(); } });
  } catch (error) {
    lifetime.assertActive();
    if (!wait.signal.aborted && !(error instanceof RexTerminalError && error.code === 'REX_REQUEST_FAILED')) throw error;
  } finally {
    clearTimeout(deadline);
  }
}

function readSize(value: Record<string, unknown>) {
  const { columns, rows } = value;
  if (typeof columns !== 'number' || typeof rows !== 'number' || !Number.isInteger(columns)
    || !Number.isInteger(rows) || columns < 1 || rows < 1 || columns > 2000 || rows > 2000) throw invalidResponse();
  return { width: columns, height: rows };
}

type RexWindow = RexWindows[number];
type RexPane = RexWindow['panes'][number];
const splitAxis = (divider: PaneDivider): PaneResizeAxis => divider.direction === 'horizontal' ? 'width' : 'height';

function gridMembers(window: RexWindow, divider: PaneDivider) {
  const panes = window.panes.filter(pane => pane.paneType === TERMINAL && pane.dividerPath.some(split => split.id === divider.id));
  if (panes.some(pane => window.sizeOwners.has(pane.id))) throw gridOwned();
  if (panes.some(pane => !pane.renderable)) throw gridUnavailable();
  return panes;
}

function gridLayout(window: RexWindow, dividers: PaneGridRestore['dividers']): PaneGridDividerState[] {
  const related = new Set<string>();
  const members = new Map<string, string[]>();
  for (const pane of window.panes) {
    const path = pane.dividerPath;
    const member = JSON.stringify([pane.id, pane.paneType, pane.renderable, pane.layout?.layer,
      path.map(split => [split.id, split.direction, split.isBefore])]);
    for (const split of path) {
      const group = members.get(split.id);
      if (group) group.push(member);
      else members.set(split.id, [member]);
    }
    const axes = new Set(path.filter(split => dividers.some(divider => divider.id === split.id)).map(split => split.direction));
    for (const split of path) if (axes.has(split.direction)) related.add(split.id);
  }
  return [...related].sort().map(id => {
    const divider = window.dividers.get(id);
    if (!divider) throw topologyChanged();
    const signature = createHash('sha256').update(JSON.stringify([
      divider.before, divider.after, divider.direction, members.get(id)?.sort(),
    ])).digest('hex');
    return { id, ratio: divider.ratio, signature };
  });
}

function expectedGridLayout(layout: PaneGridDividerState[], dividers: PaneGridRestore['dividers']) {
  const ratios = new Map(dividers.map(divider => [divider.id, divider.expectedRatio]));
  return layout.map(divider => ({ ...divider, ratio: ratios.get(divider.id) ?? divider.ratio }));
}

function gridDelta(pane: RexPane, divider: PaneDivider, beforeDelta: number) {
  // Partition integer changes at shared edges so sibling widths/heights add up after rounding.
  const index = pane.dividerPath.findIndex(split => split.id === divider.id);
  let start = 0;
  let length = 1;
  for (const split of pane.dividerPath.slice(index + 1)) {
    if (split.direction !== divider.direction) continue;
    if (!split.isBefore) start += length * split.ratio;
    length *= split.isBefore ? split.ratio : 1 - split.ratio;
  }
  const delta = pane.dividerPath[index]!.isBefore ? beforeDelta : -beforeDelta;
  const magnitude = Math.abs(delta);
  return Math.sign(delta) * (Math.round((start + length) * magnitude) - Math.round(start * magnitude));
}

async function applyRexPaneGrid(
  target: RexPaneTarget, resize: PaneGridResize, initial: RexWindow,
  readWindow: () => Promise<RexWindow>, call: Call, request: Call,
): Promise<PaneGridRestore | { ok: true }> {
  findPane(initial, target.block);
  const terminal = (block: string) => terminalCall(call, { ...target, block });
  const readGrid = async (block: string) => {
    const value = await terminal(block)('size');
    if (typeof value.owner === 'string' && value.owner) throw gridOwned();
    if (value.owner !== null) throw gridUnavailable();
    return readSize(value);
  };
  const dividerAt = (window: RexWindow, id: string) => {
    const divider = window.dividers.get(id);
    const first = initial.dividers.get(id);
    if (!divider || !first || divider.direction !== first.direction
      || divider.before !== first.before || divider.after !== first.after) throw topologyChanged();
    return divider;
  };
  const inspect = (window: RexWindow, plan: PaneGridRestore) => {
    const expected = new Set<string>();
    for (const change of plan.dividers) {
      const divider = dividerAt(window, change.id);
      if (!sameRatio(divider.ratio, change.expectedRatio)) throw topologyChanged();
      const axis = splitAxis(divider);
      for (const pane of gridMembers(window, divider)) expected.add(pane.id + ':' + axis);
    }
    const layout = gridLayout(window, plan.dividers);
    const saved = new Map(plan.layout.map(divider => [divider.id, divider]));
    if (layout.length !== saved.size || layout.some(divider => {
      const prior = saved.get(divider.id);
      return !prior || divider.signature !== prior.signature || !sameRatio(divider.ratio, prior.ratio);
    }) || expected.size !== plan.sizes.length || plan.sizes.some(size => !expected.has(size.block + ':' + size.axis))) {
      throw topologyChanged();
    }
  };

  let plan: PaneGridRestore;
  if ('restore' in resize) {
    plan = resize.restore;
  } else {
    const selected = findPane(initial, target.block);
    const divider = selected.splits?.[resize.axis];
    if (!divider || divider.id !== resize.id) throw topologyChanged();
    if (!selected.renderable) throw gridUnavailable();
    const beforeDelta = (divider.isBefore ? 1 : -1) * resize.delta;
    const sizes = [];
    for (const pane of gridMembers(initial, divider)) {
      const size = (await readGrid(pane.id))[resize.axis];
      const expectedSize = size + gridDelta(pane, divider, beforeDelta);
      if (expectedSize < 1 || expectedSize > 2000) throw gridLimit();
      sizes.push({ block: pane.id, axis: resize.axis, size, expectedSize });
    }
    const selectedSize = sizes.find(size => size.block === selected.id)!.size;
    const sideRatio = divider.isBefore ? divider.ratio : 1 - divider.ratio;
    // Rex's layout can have been set independently of the terminal grids. Move it from its
    // current position in the requested direction, using the selected side's character scale.
    const expectedRatio = divider.ratio + beforeDelta * sideRatio / selectedSize;
    if (!isSplitRatio(expectedRatio)) throw gridLimit();
    const dividers = [{ id: divider.id, ratio: divider.ratio, expectedRatio }];
    plan = { dividers, sizes, layout: expectedGridLayout(gridLayout(initial, dividers), dividers) };
  }

  const restoring = 'restore' in resize;
  const reversedDividers = plan.dividers.map(change => ({ ...change, expectedRatio: change.ratio }));
  const original = {
    dividers: reversedDividers,
    sizes: plan.sizes.map(size => ({ ...size, expectedSize: size.size })),
    layout: expectedGridLayout(plan.layout, reversedDividers),
  };
  const current = restoring ? plan : original;
  const destination = restoring ? original : plan;
  inspect(await readWindow(), current);
  for (const size of current.sizes) {
    if ((await readGrid(size.block))[size.axis] !== size.expectedSize) throw topologyChanged();
  }

  const rollbacks: Array<() => Promise<void>> = [];
  try {
    // Check the other axis immediately before writing since Rex requires both dimensions.
    for (const [index, { block, axis, expectedSize }] of destination.sizes.entries()) {
      const from = current.sizes[index]!.expectedSize;
      if (from === expectedSize) continue;
      const write = (grid: { width: number; height: number }, size: number) => {
        const next = { ...grid, [axis]: size };
        return terminal(block)('resize', { columns: next.width, rows: next.height });
      };
      inspect(await readWindow(), current);
      const grid = await readGrid(block);
      if (grid[axis] !== from) throw topologyChanged();
      rollbacks.push(async () => {
        const window = await readWindow();
        if (!window.panes.some(pane => pane.id === block && pane.renderable)) throw topologyChanged();
        const actual = await readGrid(block);
        if (actual[axis] === from) return;
        if (actual[axis] !== expectedSize) throw topologyChanged();
        await write(actual, from);
        if ((await readGrid(block))[axis] !== from) throw topologyChanged();
      });
      await write(grid, expectedSize);
    }
    const dividerState = [...current.dividers];
    for (const [index, change] of destination.dividers.entries()) {
      const window = await readWindow();
      inspect(window, { ...destination, dividers: dividerState, layout: expectedGridLayout(destination.layout, dividerState) });
      const divider = dividerAt(window, change.id);
      const from = current.dividers[index]!.expectedRatio;
      if (sameRatio(from, change.expectedRatio)) continue;
      const write = (ratio: number) => request('session.resize_pane', {
        direction: divider.direction, before_block_id: divider.before, after_block_id: divider.after, ratio,
      });
      rollbacks.push(async () => {
        const window = await readWindow();
        const actual = dividerAt(window, divider.id);
        if (sameRatio(actual.ratio, from)) return;
        if (!sameRatio(actual.ratio, change.expectedRatio)) throw topologyChanged();
        gridMembers(window, actual);
        await write(from);
        if (!sameRatio(dividerAt(await readWindow(), divider.id).ratio, from)) throw topologyChanged();
      });
      await write(change.expectedRatio);
      dividerState[index] = change;
    }
    inspect(await readWindow(), destination);
    for (const size of destination.sizes) {
      if ((await readGrid(size.block))[size.axis] !== size.expectedSize) throw topologyChanged();
    }
  } catch (error) {
    let complete = true;
    for (const rollback of rollbacks.reverse()) {
      try { await rollback(); } catch { complete = false; }
    }
    if (!complete) throw gridPartial();
    throw error;
  }
  return restoring ? { ok: true } : plan;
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

function autoNamePane(window: RexWindows[number]) {
  if (rexWindowCustomName(window.id.slice(7), window.name)) return;
  return window.panes.find(pane => pane.active && pane.renderable);
}

async function addWindowNames(call: Call, connection: RexControlConnection, target: RexSessionTarget,
  windows: Array<RexWindows[number] & { autoName?: string }>) {
  // Foreground names are optional, with one budget shared by the whole window list.
  const deadline = setTimeout(() => connection.fail(unavailable()), WINDOW_NAMES_TIMEOUT_MS);
  try {
    for (const window of windows) {
      if (connection.signal.aborted) break;
      const pane = autoNamePane(window);
      if (!pane) continue;
      try {
        const terminal = terminalCall(call, { ...target, window: window.id, block: pane.id });
        const name = foregroundName(await terminal('process'));
        if (name) window.autoName = name;
      } catch (error) {
        if (!(error instanceof RexTerminalError)) throw error;
      }
    }
  } finally {
    clearTimeout(deadline);
  }
}

export function createRexTerminal(socket: string) {
  // One attach pins both the window strip and the selected map. Probe grid sizes only
  // for the selected window, before optional labels that can exhaust their own budget.
  const windowLayout = (target: RexWindowTarget, includeWindows: boolean) =>
    withControl(socket, async (call, connection) => {
      const { host } = await readInstance(call, target.instance);
      const windows = await readWindows(call, target.session, host);
      const window = findWindow(windows, target.window);
      const panes: Array<typeof window.panes[number] & Partial<ReturnType<typeof readSize>> & {
        splitSizeOwner?: PaneSplitSizeOwner;
      }> = window.panes;
      if (panes.length >= 2) {
        // Grid sizes decorate one open pane map. Return the outline even if a size probe stalls.
        const deadline = setTimeout(() => connection.fail(unavailable()), PANE_SIZES_TIMEOUT_MS);
        try {
          for (const pane of panes) {
            if (connection.signal.aborted) break;
            if (!pane.renderable) continue;
            try {
              const terminal = terminalCall(call, { ...target, block: pane.id });
              Object.assign(pane, readSize(await terminal('size')));
            } catch (error) {
              if (!(error instanceof RexTerminalError)) throw error;
            }
          }
        } finally {
          clearTimeout(deadline);
        }
      }
      if (window.sizeOwners.size) {
        const labels = await readRexClientLabels(call, connection, target.session);
        for (const pane of panes) {
          const owner = window.sizeOwners.get(pane.id);
          if (!owner) continue;
          const label = labels.get(owner.clientId);
          pane.splitSizeOwner = { dividerIds: owner.dividerIds, ...(label ? { label } : {}) };
        }
      }
      if (includeWindows) await addWindowNames(call, connection, target, windows);
      return { selected: { ...window, panes }, windows };
    });
  const manage = <T>(target: RexSessionTarget, lifetime: RexRequestLifetime,
    operation: (request: Call, windows: RexWindows, readView: () => Promise<RexWindows>, call: Call) => Promise<T>) =>
    withControl(socket, async (call) => {
      const { host } = await readInstance(call, target.instance);
      const windows = await readWindows(call, target.session, host);
      const request: Call = (method, payload = {}) => call(method, { session_id: target.session, ...payload });
      return operation(request, windows, () => readWindows(call, target.session, host, true), call);
    }, lifetime);
  return {
    renameSession: (target: RexSessionTarget, label: string, lifetime: RexRequestLifetime) =>
      manage(target, lifetime, async (request, _windows, _readView, call) => {
        await assertSessionNameAvailable(call, label, target.session);
        await request('session.set_label', { label });
      }),
    closeSession: (target: RexSessionTarget, lifetime: RexRequestLifetime) =>
      manage(target, lifetime, request => request('session.destroy', { undoable: false })),
    renameWindow: (target: RexWindowTarget, label: string, lifetime: RexRequestLifetime) =>
      manage(target, lifetime, (request, windows) => {
        findWindow(windows, target.window);
        return request('session.set_window_label', { window_id: target.window, label });
      }),
    transferWindow: (source: RexWindowTarget & { label: string | undefined }, target: RexSessionTarget & { label: string | undefined },
      before: string | undefined, last: boolean, lifetime: RexRequestLifetime) =>
      manage(source, lifetime, async (request, _windows, readView, call) => {
        const sessions = await readSessionList(call);
        for (const expected of [source, target]) {
          if (!sessions.some(row => row.id === expected.session && (expected.label === undefined || row.name === expected.label))) throw topologyChanged();
        }
        const windows = await readView();
        if ((windows.length === 1) !== last || !windows.some(row => row.id === source.window)) throw topologyChanged();
        // Rex validates the destination anchor in the write. Attaching to the
        // destination here would make this temporary connection the block owner.
        await request('session.transfer_window', {
          window_id: source.window, to_session_id: target.session, ...(before ? { before_window_id: before } : {}),
        });
      }).catch(error => {
        if (error instanceof RexTerminalError && error.status === 404) throw topologyChanged();
        throw error;
      }),
    moveWindow: (target: RexWindowTarget, neighbor: RexWindowTarget, lifetime: RexRequestLifetime) =>
      manage(target, lifetime, (request, windows) => {
        findWindow(windows, target.window);
        findWindow(windows, neighbor.window);
        const index = windows.findIndex(window => window.id === target.window);
        const adjacent = windows.findIndex(window => window.id === neighbor.window);
        if (Math.abs(index - adjacent) !== 1) throw topologyChanged();
        const before = adjacent < index ? neighbor.window : windows[adjacent + 1]?.id;
        return request('session.move_window', { window_id: target.window, ...(before ? { before_window_id: before } : {}) });
      }),
    closeWindow: (target: RexWindowTarget, wholeSession: boolean, lifetime: RexRequestLifetime) =>
      manage(target, lifetime, (request, windows) => {
        findWindow(windows, target.window);
        if ((windows.length === 1) !== wholeSession) throw topologyChanged();
        return wholeSession ? request('session.destroy', { undoable: false })
          : request('session.close_window', { window_id: target.window, undoable: false });
      }),
    newWindow: (target: RexSessionTarget, source: RexPaneTarget | undefined, cwd: string | undefined,
      label: string | undefined, lifetime: RexRequestLifetime) =>
      manage(target, lifetime, async (request, windows, readView, call) => {
        let startDir = cwd ?? homedir();
        if (source) {
          const pane = findPane(findWindow(windows, source.window), source.block);
          if (cwd === undefined && pane.renderable) {
            startDir = await terminalCwd(terminalCall(call, source));
            findPane(findWindow(await readView(), source.window), source.block);
          }
        }
        const result = await request('session.new_window', {
          ...(label ? { window_label: label } : {}), focus: false, layout: shellLayout(startDir), idempotency_key: randomUUID(),
        });
        if (!isRexWindow(result.window_id)) throw invalidResponse();
        return { ...target, window: result.window_id, block: createdBlock(result) };
      }),
    splitPane: (target: RexPaneTarget, direction: 'h' | 'v', lifetime: RexRequestLifetime) =>
      manage(target, lifetime, async (request, windows, readView, call) => {
        const anchor = findPane(findWindow(windows, target.window), target.block);
        const cwd = anchor.renderable ? await terminalCwd(terminalCall(call, target)) : homedir();
        if (anchor.renderable) findPane(findWindow(await readView(), target.window), target.block);
        const result = await request('session.new_split', {
          anchor_id: target.block, direction: direction === 'h' ? 'horizontal' : 'vertical',
          side: 'after', focus: false, layout: shellLayout(cwd), idempotency_key: randomUUID(),
        });
        return { ...target, block: createdBlock(result) };
      }),
    resizeSplit: (target: RexPaneTarget, resize: PaneSplitResize, lifetime: RexRequestLifetime) =>
      manage(target, lifetime, async (request, windows, readView): Promise<PaneSplitResizeResult | { ok: true }> => {
        const paneSplit = (view: RexWindows, change: { axis: PaneResizeAxis; id: string }) => {
          const split = view.find(window => window.id === target.window)
            ?.panes.find(pane => pane.id === target.block)?.splits?.[change.axis];
          if (!split || split.id !== change.id) throw topologyChanged();
          return split;
        };
        const findDivider = (view: RexWindows, id: string) => {
          const window = view.find(window => window.id === target.window);
          const split = window?.dividers.get(id);
          if (!split || !window?.panes.some(pane => pane.id === target.block)) throw topologyChanged();
          return split;
        };
        const apply = (split: PaneDivider, ratio: number) => request('session.resize_pane', {
          direction: split.direction, before_block_id: split.before, after_block_id: split.after,
          ratio,
        });
        // Preserve Rex's before-side ratio in replies, so either side of a divider can restore it.
        if ('restore' in resize) {
          const check = (view: RexWindows, change: typeof resize.restore[number]) => {
            const split = findDivider(view, change.id);
            if (!sameRatio(split.ratio, change.expectedRatio)) throw topologyChanged();
            return split;
          };
          for (const change of resize.restore) check(windows, change);
          for (const change of resize.restore) {
            const split = check(windows, change);
            await apply(split, change.ratio);
            windows = await readView();
            if (!sameRatio(findDivider(windows, change.id).ratio, change.ratio)) throw topologyChanged();
          }
          return { ok: true };
        }
        const split = paneSplit(windows, resize);
        const { ratio: previousRatio } = split;
        const delta = split.isBefore ? resize.delta : -resize.delta;
        const ratio = Math.max(.01, Math.min(.99, previousRatio + delta / 100));
        if ((ratio - previousRatio) * delta <= 0) return { previousRatio, ratio: previousRatio };
        await apply(split, ratio);
        const current = paneSplit(await readView(), resize);
        if (!sameRatio(current.ratio, ratio)) throw topologyChanged();
        return { previousRatio, ratio: current.ratio };
      }),
    resizeGrid: (target: RexPaneTarget, resize: PaneGridResize, lifetime: RexRequestLifetime) =>
      manage(target, lifetime, (request, windows, readView, call) => applyRexPaneGrid(
        target, resize, findWindow(windows, target.window), async () => findWindow(await readView(), target.window), call, request,
      )),
    closePane: (target: RexPaneTarget, lifetime: RexRequestLifetime) =>
      manage(target, lifetime, async (request, windows, readView) => {
        const window = findWindow(windows, target.window);
        findPane(window, target.block);
        if (window.panes.length <= 1) throw lastPane();
        try {
          await request('block.close', { block_id: target.block, keep_last: true, undoable: false });
        } catch (error) {
          if (error instanceof RexTerminalError && error.code === 'REX_REQUEST_FAILED') {
            const latest = findWindow(await readView(), target.window);
            findPane(latest, target.block);
            if (latest.panes.length <= 1) throw lastPane();
          }
          throw error;
        }
      }),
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
      const { instance, host } = await readInstance(call);
      if (!host) throw invalidResponse();
      const sessions = await readSessionList(call);
      return { instance, sessions };
    }, undefined, DISCOVERY_TIMEOUT_MS),
    createSession: (name: string, cwd: string | undefined, attempt: RexCreateAttempt, lifetime: RexRequestLifetime): Promise<RexPaneTarget> => withControl(socket, async (call) => {
      const { instance } = await readInstance(call);
      await assertSessionNameAvailable(call, name);
      const unconfirmed = () => new RexTerminalError(502, 'REX_CREATE_UNCONFIRMED',
        'Could not confirm the new Rex session. Refresh the session list before retrying.');
      let created: Record<string, unknown>;
      try {
        created = await call('session.create', { label: name, idempotency_key: attempt.idempotencyKey, initial_windows: [
          { layout: shellLayout(cwd ?? homedir()) },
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
    windows: (target: RexSessionTarget, lifetime?: RexRequestLifetime, includeAutoNames = false) => withControl(socket, async (call, connection) => {
      const { host } = await readInstance(call, target.instance);
      const windows: Array<RexWindows[number] & { autoName?: string }> = await readWindows(call, target.session, host);
      if (!includeAutoNames) return { windows };

      await addWindowNames(call, connection, target, windows);
      lifetime?.assertActive();
      return { windows };
    }, lifetime),
    windowPanes: async (target: RexWindowTarget) => (await windowLayout(target, false)).selected,
    currentLayout: (target: RexWindowTarget) => windowLayout(target, true),
    history: (target: RexPaneTarget, depth: number) => withControl(socket, async (call) => {
      const { terminal } = await openPane(call, target);
      const { width, height } = readSize(await terminal('size'));
      const mode = await terminal('modes');
      return snapshot(await capture(terminal), width, height, mode, depth);
    }),
    cwd: (target: RexPaneTarget) => withControl(socket, async (call) => {
      const { terminal } = await openPane(call, target);
      return terminalCwd(terminal);
    }),
    verifyPane: (target: RexPaneTarget, lifetime?: RexRequestLifetime) => withControl(socket, async (call) => {
      await openPane(call, target);
    }, lifetime, DISCOVERY_TIMEOUT_MS),
    process: (target: RexPaneTarget, lifetime?: RexRequestLifetime) => withControl(socket, async (call) => {
      const { terminal, verifyWindow } = await openPane(call, target);
      const process = readTerminalProcess(await terminal('process'));
      await verifyWindow(true);
      return process;
    }, lifetime, DISCOVERY_TIMEOUT_MS),
    sessionProcesses: (session: RexSessionTarget, lifetime: RexRequestLifetime & { deadline: number }) =>
      withControl(socket, async (call, connection) => {
        const { host } = await readInstance(call, session.instance);
        const windows = await readWindows(call, session.session, host);
        const targets = windows.flatMap(window => window.panes.filter(pane => pane.renderable).map(pane => ({
          target: { ...session, window: window.id, block: pane.id }, windowName: window.name,
        })));
        // Share remaining time fairly, reserving the final view that validates all process reports.
        const reports: Array<typeof targets[number] & {
          report: ReturnType<typeof readTerminalProcess> | null; windowAutoName?: string;
        }> = [];
        const names = new Map<string, string>();
        for (const location of targets) {
          const remaining = lifetime.deadline - performance.now() - SESSION_VIEW_RESERVE_MS;
          const share = Math.floor(remaining / (targets.length - reports.length));
          const process = share <= 0 ? null : await terminalCall(call, location.target)(
            'process', {}, undefined, Math.min(share, PANE_PROCESS_TIMEOUT_MS),
          ).catch(error => {
            if (connection.signal.aborted || !(error instanceof RexTerminalError)) throw error;
            return null;
          });
          if (process) names.set(location.target.block, foregroundName(process));
          reports.push({ ...location, report: process ? readTerminalProcess(process) : null });
        }
        if (reports.length) {
          const view = await readWindows(call, session.session, host, true);
          // Use the final view's focus for every pane in the window, including
          // notifications from background panes. No extra process probes.
          const placements = new Map<string, { id: string; name: string; autoName?: string }>();
          for (const window of view) {
            const focused = autoNamePane(window);
            const autoName = focused && names.get(focused.id);
            const label = { id: window.id, name: window.name, ...(autoName ? { autoName } : {}) };
            for (const pane of window.panes) if (pane.renderable) placements.set(pane.id, label);
          }
          for (const entry of reports) {
            const window = placements.get(entry.target.block);
            if (!window || window.id !== entry.target.window) entry.report = null;
            else {
              entry.windowName = window.name;
              if (window.autoName) entry.windowAutoName = window.autoName;
            }
          }
        }
        return reports;
      }, lifetime, DISCOVERY_TIMEOUT_MS),
    prepareStartupTheme: (target: RexPaneTarget, lifetime: RexRequestLifetime) => prepareRexStartupTheme(socket, target, lifetime),
    input: (target: RexPaneTarget, input: RexInput, lifetime: RexRequestLifetime,
      verifyProcess?: () => Promise<void>, beforeSend?: () => void) => withControl(socket, async (call) => {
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
      await verifyProcess?.();
      // Resize/mode and process reads can take time. Recheck the addressed window immediately before writing.
      await verifyWindow(true);
      const result = await terminal('write', { data }, beforeSend);
      if (result.bytes_written !== Buffer.byteLength(data)) throw invalidResponse();
      return true;
    }, lifetime),
  };
}
