import { createHash, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { restoreCaptureBackgrounds } from './captureBackground.js';
import { serializePaneInput } from './paneInput.js';
import type { ReleasedProjectCarriers } from './projectTask/agentLaunchStore.js';
import { assertRequestAuthority } from './requestAuthority.js';
import {
  createRexTerminal, isRexBlock, isRexInstance, isRexWindow, isRexSession, RexTerminalError,
} from './rexTerminal.js';
import type { RexInput, RexPaneTarget, RexRequestLifetime, RexSessionTarget, RexWindowTarget } from './rexTerminal.js';
import type { RexDataReceiver } from './rexTerminalData.js';
import { REX_TERMINAL_CAPABILITIES, TMUX_TERMINAL_CAPABILITIES, resolveTerminalPoint, sgrMouseReport } from './terminalBackendProtocol.js';
import type { PaneGridResize, PaneSplitResize, TerminalBackendCapabilities, TerminalPoint, TmuxDraftTarget } from './terminalBackendProtocol.js';
import { submitStartupCommand } from './terminalStartup.js';
import { capTrailingBlankRows } from './trimCapture.js';
import { isPaneId, isSessionId, isValidStartupCmd, isWindowId, LEGACY_MOUSE_MAX_COORDINATE } from './tmux/commands.js';
import type { PaneInfo, TmuxPane, TmuxSession, TmuxWindow, WheelDirection } from './tmux/commands.js';

type Tmux = typeof import('./tmux/commands.js');
export type TmuxTerminalCommands = Pick<Tmux,
  'paneInfo' | 'capturePane' | 'exitCopyModeIfActive' | 'sendText' | 'sendEnter' | 'sendHexInput' | 'sendKey' | 'sendWheel'
> & Partial<Pick<Tmux, 'capturePaneRow'>>;
type RexTerminal = ReturnType<typeof createRexTerminal>;
type HistoryFrame = Awaited<ReturnType<RexTerminal['history']>>;
interface RequestLifetime {
  destroyed: boolean;
  once(event: 'close', listener: () => void): unknown;
  off(event: 'close', listener: () => void): unknown;
}

export interface TerminalPaneBackend {
  readonly capabilities: TerminalBackendCapabilities;
  history(lines: number): Promise<HistoryFrame>;
  send(text: string, enter: boolean, request: RequestLifetime, expected?: TmuxDraftTarget): Promise<void>;
  raw(hex: string, request: RequestLifetime): Promise<void>;
  click(point: TerminalPoint, request: RequestLifetime): Promise<boolean>;
  keys(keys: string[], request: RequestLifetime): Promise<void>;
  scroll(direction: WheelDirection, lines: number, request: RequestLifetime, point?: TerminalPoint): Promise<boolean>;
}

export type TerminalSession = TmuxSession | (TmuxSession & {
  backend: 'rex'; binding: string; capabilities: TerminalBackendCapabilities;
});

interface RexSessionHint { id: string; binding: string; label: string | undefined }

type RexResource = (RexSessionTarget & { kind: 's' })
  | (RexWindowTarget & { kind: 'w' })
  | (RexPaneTarget & { kind: 'p' });

function rexResource(value: unknown): RexResource | null {
  if (typeof value !== 'string' || !value.startsWith('rex:')) return null;
  const [, kind, instance, sid, wid, bid, extra] = value.split(':');
  const session = `session:${sid}`;
  if (!isRexInstance(instance) || !isRexSession(session) || extra !== undefined) return null;
  if (kind === 's' && wid === undefined) return { kind, instance, session };
  const window = `window:${wid}`;
  if (!isRexWindow(window)) return null;
  if (kind === 'w' && bid === undefined) return { kind, instance, session, window };
  const block = `block:${bid}`;
  return kind === 'p' && isRexBlock(block) ? { kind, instance, session, window, block } : null;
}

export function isTerminalSessionId(value: unknown): value is string {
  return isSessionId(value) || rexResource(value)?.kind === 's';
}

export function isTerminalWindowId(value: unknown): value is string {
  return isWindowId(value) || rexResource(value)?.kind === 'w';
}

export function isTerminalPaneId(value: unknown): value is string {
  return isPaneId(value) || rexResource(value)?.kind === 'p';
}

const missingRex = () => new RexTerminalError(503, 'REX_UNAVAILABLE', 'Rex Server is unavailable');
const missingWindow = () => new RexTerminalError(404, 'REX_WINDOW_MISSING', 'Rex window no longer exists');
const badInput = () => new RexTerminalError(400, 'REX_BAD_INPUT', 'Invalid Rex terminal input');
const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const REX_CREATE_RECOVERY_MS = 30_000;

async function tmuxHistory(commands: TmuxTerminalCommands, pane: string, lines: number): Promise<HistoryFrame> {
  const { width, height, cursorX, cursorY, cursorVisible, altScreen, mouseAware } = await commands.paneInfo(pane);
  // Alternate screens have no history of their own. Keep their complete viewport.
  const captured = await commands.capturePane(pane, altScreen ? 0 : lines);
  const captureRow = commands.capturePaneRow;
  const rowsOf = (value: string) => (value.endsWith('\n') ? value.slice(0, -1) : value).split('\n').length;
  const restored = typeof captureRow === 'function'
    ? await restoreCaptureBackgrounds(captured, height, row => captureRow(pane, row))
    : { ansi: captured, historyLines: Math.max(0, rowsOf(captured) - height) };
  const raw = restored.ansi;
  const ansi = altScreen ? raw : capTrailingBlankRows(raw);
  const historyLines = altScreen ? 0 : restored.historyLines;
  const cur = { row: Math.max(0, height - 1 - cursorY - (rowsOf(raw) - rowsOf(ansi))), col: cursorX, vis: cursorVisible };
  // A cursor-only movement or changed mouse mode must produce a new frame too.
  const hash = createHash('sha1')
    .update(`${width}x${height}\n${cur.col},${cursorY},${cur.vis ? 1 : 0}\n${altScreen ? 1 : 0}${mouseAware ? 'm' : ''}\n${ansi}`)
    .digest('hex').slice(0, 16);
  return { ansi, width, height, historyLines, hash, cur, alt: altScreen, mouseAware };
}

export function tmuxPaneBackend(commands: TmuxTerminalCommands, pane: string): TerminalPaneBackend {
  const write = (action: () => Promise<void>, expected?: TmuxDraftTarget) => serializePaneInput(pane, async () => {
    if (expected) await commands.exitCopyModeIfActive(pane, expected);
    else await commands.exitCopyModeIfActive(pane);
    assertRequestAuthority();
    await action();
  });
  const mouseWrite = (point: TerminalPoint | undefined, action: (coords: TerminalPoint, info: PaneInfo) => Promise<boolean>) => serializePaneInput(pane, async () => {
    const info = await commands.paneInfo(pane);
    if (!info.altScreen || !info.mouseAware) return false;
    const coords = resolveTerminalPoint(info.width, info.height, point);
    if (!coords) return false;
    assertRequestAuthority();
    return action(coords, info);
  });
  return {
    capabilities: TMUX_TERMINAL_CAPABILITIES,
    history: depth => tmuxHistory(commands, pane, depth),
    send: (text, enter, _request, expected) => write(async () => {
      if (expected) await commands.sendText(pane, text, undefined, expected);
      else await commands.sendText(pane, text);
      if (enter) {
        // Supporting TUIs receive the explicit bracketed boundary. The gap helps older shells.
        if (text) await delay(120);
        assertRequestAuthority();
        if (expected) await commands.sendEnter(pane, expected);
        else await commands.sendEnter(pane);
      }
    }, expected),
    raw: hex => write(() => commands.sendHexInput(pane, hex)),
    click: point => mouseWrite(point, async (coords, info) => {
      if (!info.mouseSgr) return false;
      const sequence = sgrMouseReport(0, coords) + sgrMouseReport(0, coords, true);
      await commands.sendHexInput(pane, Buffer.from(sequence).toString('hex'));
      return true;
    }),
    keys: keys => write(async () => {
      for (const key of keys) { assertRequestAuthority(); await commands.sendKey(pane, key); }
    }),
    scroll: (direction, lines, _response, point) => mouseWrite(point, async (coords, { mouseSgr, mouseUtf8 }) => {
      if (point && !mouseSgr && (coords.col > LEGACY_MOUSE_MAX_COORDINATE || coords.row > LEGACY_MOUSE_MAX_COORDINATE)) return false;
      await commands.sendWheel(pane, direction, lines, {
        sgr: mouseSgr, ...coords, ...(!mouseSgr && mouseUtf8 ? { utf8: true } : {}),
      });
      return true;
    }),
  };
}

async function runRexRequest<T>(response: RequestLifetime, timeoutError: () => RexTerminalError,
  operation: (lifetime: RexRequestLifetime) => Promise<T>): Promise<T> {
  const cancellation = new AbortController();
  const { signal } = cancellation;
  const disconnect = () => cancellation.abort();
  const timeoutMs = 7_000;
  const expires = performance.now() + timeoutMs;
  const expire = () => cancellation.abort(timeoutError());
  const assertActive = () => {
    if (response.destroyed) disconnect();
    else if (performance.now() >= expires) expire();
    signal.throwIfAborted();
  };
  const deadline = setTimeout(expire, timeoutMs);
  response.once('close', disconnect);
  try {
    // Start the deadline before waiting for any per-pane queue and carry it through native RPCs.
    const aborted = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return await Promise.race([aborted, operation({ signal, assertActive })]);
  } finally {
    response.off('close', disconnect);
    clearTimeout(deadline);
  }
}

function withRexPaneInput<T>(target: RexPaneTarget, response: RequestLifetime,
  operation: (lifetime: RexRequestLifetime) => Promise<T>): Promise<T> {
  return runRexRequest(response, () => new RexTerminalError(504, 'REX_INPUT_TIMED_OUT', 'Rex terminal input timed out'),
    lifetime => serializePaneInput(rexInputKey(target), () => operation(lifetime)));
}

const rexInputKey = ({ instance, block }: RexPaneTarget): string => `rex:${instance}:${block}`;

async function runRexStartupCommand(terminal: RexTerminal, target: RexPaneTarget, command: string,
  response: RequestLifetime): Promise<void> {
  if (!isValidStartupCmd(command)) throw badInput();
  await withRexPaneInput(target, response, lifetime => submitStartupCommand(
    command,
    text => terminal.input(target, { text, enter: false }, lifetime),
    async () => {
      await terminal.prepareStartupTheme(target, lifetime);
      await terminal.input(target, { keys: ['Enter'] }, lifetime);
    },
  ));
}

function rexPaneBackend(terminal: RexTerminal, target: RexPaneTarget): TerminalPaneBackend {
  const write = (input: RexInput, response: RequestLifetime) =>
    withRexPaneInput(target, response, lifetime => terminal.input(target, input, lifetime));
  return {
    capabilities: REX_TERMINAL_CAPABILITIES,
    history: depth => terminal.history(target, depth),
    send: async (text, enter, response) => {
      if (Buffer.byteLength(text) > 16 * 1024 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw badInput();
      if (text || enter) await write({ text, enter }, response);
    },
    raw: async (hex, response) => {
      const bytes = Buffer.from(hex, 'hex');
      const raw = bytes.toString('utf8');
      if (!Buffer.from(raw).equals(bytes)) throw badInput();
      await write({ raw }, response);
    },
    click: (point, response) => write({ click: point }, response),
    keys: async (keys, response) => {
      if (keys.length > 40) throw badInput();
      if (keys.length) await write({ keys }, response);
    },
    scroll: (direction, lines, response, point) => write({
      wheel: { direction, count: Math.min(40, Math.max(1, Math.trunc(lines) || 1)), ...(point ? { point } : {}) },
    }, response),
  };
}

export const rexWindowId = ({ instance, session, window }: RexWindowTarget) =>
  `rex:w:${instance}:${session.slice(8)}:${window.slice(7)}`;
export const rexPaneId = ({ instance, session, window, block }: RexPaneTarget): string =>
  `rex:p:${instance}:${session.slice(8)}:${window.slice(7)}:${block.slice(6)}`;

export function parseRexPaneAddress(value: unknown): RexPaneTarget | null {
  const target = rexResource(value);
  if (target?.kind !== 'p') return null;
  const { instance, session, window, block } = target;
  return { instance, session, window, block };
}

export const rexSessionId = ({ instance, session }: RexSessionTarget): string =>
  `rex:s:${instance}:${session.slice(8)}`;

function requireResource<K extends RexResource['kind']>(id: unknown, kind: K): Extract<RexResource, { kind: K }> {
  const target = rexResource(id);
  if (target?.kind !== kind) throw new RexTerminalError(400, 'REX_BAD_TARGET', 'Invalid Rex terminal target');
  return target as Extract<RexResource, { kind: K }>;
}

function assertSameSession(a: RexSessionTarget, b: RexSessionTarget): void {
  if (a.instance !== b.instance || a.session !== b.session) {
    throw new RexTerminalError(400, 'REX_BAD_TARGET', 'The Rex targets must belong to the same session');
  }
}

const rexSession = ({ instance, session }: RexSessionTarget, name: string) => ({
  id: rexSessionId({ instance, session }), name, backend: 'rex' as const,
  binding: `rex:${session}`, capabilities: REX_TERMINAL_CAPABILITIES,
});

// Rex layout includes live process names and grid sizes. Share only overlapping
// reads of the same address. Never retain a result or a control connection.
function rexDisplay(socket: string) {
  const terminal = createRexTerminal(socket);
  function share<T, V>(key: (target: T) => string, load: (target: T) => Promise<V>) {
    const pending = new Map<string, Promise<V>>();
    return (target: T, fresh = false) => {
      assertRequestAuthority();
      const id = key(target);
      const current = pending.get(id);
      if (current && !fresh) return current;
      const result = load(target).finally(() => {
        if (pending.get(id) === result) pending.delete(id);
      });
      pending.set(id, result);
      return result;
    };
  }
  return {
    socket,
    sessions: share(() => 'sessions', (_: void) => terminal.sessions()),
    windows: share(rexSessionId, target => terminal.windows(target, undefined, true)),
    panes: share(rexWindowId, terminal.windowPanes),
    currentLayout: share(rexWindowId, terminal.currentLayout),
  };
}

function navigationPanes(legacyPanes: Array<Array<TmuxPane & { windowId: string }>>) {
  // tmux may link one window into several sessions. Resolve pane lists by its native window id.
  const panesByWindow = new Map<string, Array<Omit<TmuxPane, 'tty'>>>();
  const seen = new Set<string>();
  for (const panes of legacyPanes) {
    for (const { windowId, tty: _tty, ...pane } of panes) {
      if (seen.has(pane.id)) continue;
      seen.add(pane.id);
      const group = panesByWindow.get(windowId) || [];
      group.push(pane);
      panesByWindow.set(windowId, group);
    }
  }
  return panesByWindow;
}

type Layout = ReturnType<typeof import('./tmux/terminalLayout.js').terminalLayout>;
export function createTerminalBackends(commands: Tmux, rexSocket?: string | (() => string | undefined),
  readLayout: (fresh?: boolean) => Layout = async () => commands) {
  const currentSocket = () => typeof rexSocket === 'function' ? rexSocket() : rexSocket;
  let display: ReturnType<typeof rexDisplay> | undefined;
  const readRex = () => {
    const socket = currentSocket();
    if (!socket) { display = undefined; throw missingRex(); }
    if (display?.socket !== socket) display = rexDisplay(socket);
    return display;
  };
  const rexAtCurrentSocket = () => {
    const socket = currentSocket();
    return socket ? createRexTerminal(socket) : undefined;
  };
  const requireRex = () => {
    const rex = rexAtCurrentSocket();
    if (!rex) throw missingRex();
    return rex;
  };
  const reservedRexLabels = new Set<string>();
  const unconfirmedRex = new Map<string, string>();
  const reserveRexLabel = (name: string) => {
    if (reservedRexLabels.has(name)) throw new RexTerminalError(409, 'REX_SESSION_CREATING', 'A Rex session with this name is being updated');
    reservedRexLabels.add(name);
  };
  const managementKey = (target: RexSessionTarget) => `rex:manage:${target.instance}:${target.session}`;
  const manage = <T>(target: RexSessionTarget, response: RequestLifetime,
    operation: (terminal: RexTerminal, lifetime: RexRequestLifetime) => Promise<T>) => {
    const terminal = requireRex();
    return runRexRequest(response, () => new RexTerminalError(504, 'REX_MANAGE_TIMED_OUT',
      'Rex terminal management timed out. Refresh the session before retrying.'),
    lifetime => serializePaneInput(managementKey(target), () => operation(terminal, lifetime)))
      .finally(() => { display = undefined; });
  };
  const rexWindow = (target: RexSessionTarget,
    window: Awaited<ReturnType<RexTerminal['windowPanes']>> & { autoName?: string }) => {
    const address = { ...target, window: window.id };
    const paneList = window.panes.map(({ id, splits, dividerPath: _dividerPath, ...pane }, index) => {
      const width = splits?.width;
      const height = splits?.height;
      return {
        ...pane, id: rexPaneId({ ...address, block: id }), index, ...(!pane.renderable ? { agent: null } : {}),
        ...(width || height ? { splitRatios: {
          ...(width ? { width: { id: width.id, ratio: width.isBefore ? width.ratio : 1 - width.ratio, beforeRatio: width.ratio } } : {}),
          ...(height ? { height: { id: height.id, ratio: height.isBefore ? height.ratio : 1 - height.ratio, beforeRatio: height.ratio } } : {}),
        } } : {}),
      };
    });
    const activePaneId = paneList.find(pane => pane.active)?.id ?? paneList[0]?.id;
    return {
      id: rexWindowId(address), name: window.name, active: window.active, panes: paneList.length,
      ...(window.autoName ? { autoName: window.autoName } : {}),
      ...(activePaneId ? { activePaneId } : {}), paneList,
    };
  };
  const rexWindows = async (target: RexSessionTarget, fresh = false) => {
    const { windows } = await readRex().windows(target, fresh);
    return windows.map(window => rexWindow(target, window));
  };
  const probeRex = async (fresh = false) => {
    try { return await readRex().sessions(undefined, fresh); }
    catch (error) {
      if (error instanceof RexTerminalError) return null;
      throw error;
    }
  };
  const sessions = async (released?: ReleasedProjectCarriers, layout = readLayout(), fresh = false): Promise<TerminalSession[]> => {
    const [tmuxSessions, roster] = await Promise.all([layout.then(view => view.listSessions(released)), probeRex(fresh)]);
    const rexSessions = roster?.sessions.map(({ id, name }) =>
      rexSession({ instance: roster.instance, session: id }, name)) ?? [];
    return [...tmuxSessions, ...rexSessions];
  };
  const topologyWindows = async (id: string, view: Awaited<Layout>, fresh: boolean) => {
    const target = rexResource(id);
    if (target?.kind !== 's') return view.listWindows(id);
    try { return await rexWindows(target, fresh); }
    catch (error) {
      if (error instanceof RexTerminalError) return [];
      throw error;
    }
  };
  return {
    async sessionCreateBackends() {
      return await probeRex() ? ['tmux', 'rex'] as const : ['tmux'] as const;
    },
    async createRexSession(name: string, cwd: string | undefined, cmd: string | undefined, response: RequestLifetime, onDispatch?: () => void) {
      const terminal = requireRex();
      reserveRexLabel(name);
      const idempotencyKey = randomUUID();
      let pendingNativeResult = false;
      const attempt = {
        idempotencyKey,
        sending() {
          // A disconnected create can still become visible later. The roster is checked first,
          // then a short hold prevents a second native create during that uncertainty.
          if (unconfirmedRex.has(name)) throw new RexTerminalError(503, 'REX_CREATE_UNCONFIRMED',
            'The previous Rex creation is unconfirmed. Refresh the session list before retrying.');
          pendingNativeResult = true;
        },
        settled() { pendingNativeResult = false; },
      };
      try {
        const target = await runRexRequest(response,
          () => new RexTerminalError(504, 'REX_CREATE_UNCONFIRMED', 'Rex session creation timed out. Refresh the session list before retrying.'),
          lifetime => terminal.createSession(name, cwd, attempt, lifetime));
        if (cmd) {
          onDispatch?.();
          try { await runRexStartupCommand(terminal, target, cmd, response); }
          catch (error) {
            if (!(error instanceof RexTerminalError)) throw error;
            return { ...rexSession(target, name), startupUnconfirmed: true };
          }
        }
        return rexSession(target, name);
      } finally {
        display = undefined;
        if (pendingNativeResult) {
          unconfirmedRex.set(name, idempotencyKey);
          setTimeout(() => {
            if (unconfirmedRex.get(name) === idempotencyKey) unconfirmedRex.delete(name);
          }, REX_CREATE_RECOVERY_MS).unref();
        }
        reservedRexLabels.delete(name);
      }
    },
    async renameRexSession(id: string, name: string, response: RequestLifetime) {
      const target = requireResource(id, 's');
      reserveRexLabel(name);
      try {
        if (unconfirmedRex.has(name)) throw new RexTerminalError(503, 'REX_CREATE_UNCONFIRMED',
          'A Rex session may have been created with this name. Refresh the session list before retrying.');
        await manage(target, response, (terminal, lifetime) => terminal.renameSession(target, name, lifetime));
      } finally { reservedRexLabels.delete(name); }
    },
    closeRexSession(id: string, response: RequestLifetime) {
      const target = requireResource(id, 's');
      return manage(target, response, (terminal, lifetime) => terminal.closeSession(target, lifetime));
    },
    async newRexWindow(id: string, pane: string | undefined, cwd: string | undefined, name: string | undefined,
      cmd: string | undefined, response: RequestLifetime, onDispatch?: () => void) {
      const target = requireResource(id, 's');
      const source = pane === undefined ? undefined : requireResource(pane, 'p');
      if (source) assertSameSession(target, source);
      const created = await manage(target, response, (terminal, lifetime) => terminal.newWindow(target, source, cwd, name, lifetime));
      const window = { id: rexWindowId(created) };
      if (!cmd) return window;
      onDispatch?.();
      try { await runRexStartupCommand(requireRex(), created, cmd, response); }
      catch (error) {
        if (!(error instanceof RexTerminalError)) throw error;
        return { ...window, startupUnconfirmed: true };
      }
      return window;
    },
    renameRexWindow(id: string, name: string, response: RequestLifetime) {
      const target = requireResource(id, 'w');
      return manage(target, response, (terminal, lifetime) => terminal.renameWindow(target, name, lifetime));
    },
    async transferRexWindow(id: string, from: RexSessionHint, to: RexSessionHint,
      before: string | undefined, last: boolean, response: RequestLifetime) {
      const source = requireResource(id, 'w');
      const target = requireResource(to.id, 's');
      const anchor = before === undefined ? undefined : requireResource(before, 'w');
      assertSameSession(source, requireResource(from.id, 's'));
      if (anchor) assertSameSession(target, anchor);
      if (source.instance !== target.instance || source.session === target.session) throw badInput();
      if (from.binding !== `rex:${source.session}` || to.binding !== `rex:${target.session}`) throw badInput();
      // Lock both sessions in stable order, including the native scope check.
      const [first, second] = source.session < target.session ? [source, target] : [target, source];
      await manage(first, response, (terminal, lifetime) =>
        serializePaneInput(managementKey(second), () => terminal.transferWindow(
          { ...source, label: from.label }, { ...target, label: to.label }, anchor?.window, last, lifetime)));
      return rexWindowId({ ...target, window: source.window });
    },
    moveRexWindow(id: string, adjacentId: string, response: RequestLifetime) {
      const target = requireResource(id, 'w');
      const adjacent = requireResource(adjacentId, 'w');
      assertSameSession(target, adjacent);
      return manage(target, response, (terminal, lifetime) => terminal.moveWindow(target, adjacent, lifetime));
    },
    closeRexWindow(id: string, wholeSession: boolean, response: RequestLifetime) {
      const target = requireResource(id, 'w');
      return manage(target, response, (terminal, lifetime) => terminal.closeWindow(target, wholeSession, lifetime));
    },
    async splitRexPane(id: string, direction: 'h' | 'v', response: RequestLifetime) {
      const target = requireResource(id, 'p');
      const created = await manage(target, response, (terminal, lifetime) => terminal.splitPane(target, direction, lifetime));
      return rexPaneId(created);
    },
    resizeRexSplit(id: string, resize: PaneSplitResize, response: RequestLifetime) {
      const target = requireResource(id, 'p');
      return manage(target, response, (terminal, lifetime) => terminal.resizeSplit(target, resize, lifetime));
    },
    resizeRexGrid(id: string, resize: PaneGridResize, response: RequestLifetime) {
      const target = requireResource(id, 'p');
      return manage(target, response, (terminal, lifetime) => terminal.resizeGrid(target, resize, lifetime));
    },
    closeRexPane(id: string, response: RequestLifetime) {
      const target = requireResource(id, 'p');
      return manage(target, response, (terminal, lifetime) => terminal.closePane(target, lifetime));
    },
    rexStream(id: unknown) {
      const target = rexResource(id);
      if (target?.kind !== 'p') return null;
      const rex = rexAtCurrentSocket();
      return rex ? (signal: AbortSignal, receiver: RexDataReceiver) => rex.stream(target, signal, receiver) : null;
    },
    async rexAgentPaneEpoch(pane: string): Promise<string | null> {
      const target = parseRexPaneAddress(pane);
      if (!target) return null;
      try {
        await requireRex().verifyPane(target);
        return target.instance;
      } catch (error) {
        if (error instanceof RexTerminalError) return null;
        throw error;
      }
    },
    rexAgentWrite(pane: string, input: RexInput, signal: AbortSignal, assertActive: () => void,
      verifyProcess: () => Promise<void>, beforeSend?: () => void): Promise<boolean> {
      const target = requireResource(pane, 'p');
      const lifetime = { signal, assertActive: () => { signal.throwIfAborted(); assertActive(); } };
      return serializePaneInput(rexInputKey(target), () => requireRex().input(target, input, lifetime, verifyProcess, beforeSend));
    },
    rexAgentInputSequence<T>(pane: string, signal: AbortSignal, assertActive: () => void,
      verifyProcess: () => Promise<void>, sequence: (write: (input: RexInput) => Promise<boolean>) => Promise<T>): Promise<T> {
      const target = requireResource(pane, 'p');
      const lifetime = { signal, assertActive: () => { signal.throwIfAborted(); assertActive(); } };
      return serializePaneInput(rexInputKey(target), () => sequence(input => (
        requireRex().input(target, input, lifetime, verifyProcess)
      )));
    },
    rexAgentWithPane<T>(pane: string, signal: AbortSignal, verify: () => Promise<void>,
      operation: () => T | Promise<T>): Promise<T> {
      const target = requireResource(pane, 'p');
      const lifetime = { signal, assertActive: () => signal.throwIfAborted() };
      return serializePaneInput(rexInputKey(target), async () => {
        const terminal = requireRex();
        await terminal.verifyPane(target, lifetime);
        await verify();
        await terminal.verifyPane(target, lifetime);
        signal.throwIfAborted();
        assertRequestAuthority();
        return operation();
      });
    },
    pane(pane: unknown): TerminalPaneBackend | null {
      if (isPaneId(pane)) return tmuxPaneBackend(commands, pane);
      const target = rexResource(pane);
      return target?.kind === 'p' ? rexPaneBackend(requireRex(), target) : null;
    },
    sessions,
    async tmuxSessions(released?: ReleasedProjectCarriers, fresh = false) {
      return (await readLayout(fresh)).listSessions(released);
    },
    async topology(targetIds: ReadonlySet<string> | null, released?: ReleasedProjectCarriers, fresh = false) {
      const layout = readLayout(fresh);
      const roster = await sessions(released, layout, fresh);
      const view = await layout;
      const selected = (id: string) => targetIds === null || targetIds.has(id);
      const legacySessions = roster.filter(session => isSessionId(session.id) && selected(session.id));
      const [legacyPanes, windowRows] = await Promise.all([
        Promise.all(legacySessions.map(session => view.listAllPanes(session.id))),
        Promise.all(roster.map(session => selected(session.id) ? topologyWindows(session.id, view, fresh) : Promise.resolve([] as TmuxWindow[]))),
      ]);
      const panesByWindow = navigationPanes(legacyPanes);
      return roster.map((session, index) => ({
        session,
        windows: (windowRows[index] ?? []).map(window => ({
          ...window, paneList: 'paneList' in window ? window.paneList : panesByWindow.get(window.id) ?? [],
        })),
      }));
    },
    async windows(id: string, fresh = false) {
      const target = rexResource(id);
      if (target?.kind !== 's') return (fresh ? commands : await readLayout()).listWindows(id);
      return (await rexWindows(target, fresh)).map(({ paneList: _panes, ...window }) => window);
    },
    async currentLayout(session: string, id: string, fresh: boolean, released?: ReleasedProjectCarriers) {
      if (isWindowId(id)) {
        if (!isSessionId(session)) return null;
        const view = await readLayout(fresh);
        const windows = await view.listWindows(session);
        if (!windows.some(window => window.id === id)) return null;
        // The selected pane list is supplied once, with identity, by the /panes route.
        // Only ordinary multi-window sessions need navigation hints for other windows.
        const panes = await view.listPanes(id);
        if (windows.length === 1 || (await view.listSessions(released)).find(row => row.id === session)?.projectOwned) {
          return { panes, identify: true as const, epoch: view.epoch, windows };
        }
        const byWindow = navigationPanes([await view.listAllPanes(session)]);
        return { panes, identify: true as const, epoch: view.epoch, windows: windows.map(window => window.id === id ? window :
          { ...window, paneList: byWindow.get(window.id) ?? [] }) };
      }
      const target = requireResource(id, 'w');
      assertSameSession(requireResource(session, 's'), target);
      const layout = await readRex().currentLayout(target, fresh);
      const windows = layout.windows.map(window => rexWindow(target, window));
      const selected = windows.find(window => window.id === id);
      if (!selected) throw missingWindow();
      return { panes: selected.paneList, identify: false as const,
        windows: windows.map(({ paneList, ...window }) => window.id === id ? window : { ...window, paneList }) };
    },
    async panes(id: string, fresh = false) {
      if (isWindowId(id)) return { panes: await (fresh ? commands : await readLayout()).listPanes(id), identify: true as const };
      const target = rexResource(id);
      if (target?.kind !== 'w') throw missingWindow();
      const window = rexWindow(target, await readRex().panes(target, fresh));
      return { panes: window.paneList, identify: false as const };
    },
    async cwd(id: unknown) {
      if (isPaneId(id)) return commands.paneCurrentPath(id);
      const target = rexResource(id);
      if (target?.kind === 'p') return requireRex().cwd(target);
      return null;
    },
  };
}

export type TerminalBackends = ReturnType<typeof createTerminalBackends>;

export function replyTerminalError(response: Response, error: unknown): boolean {
  if (response.destroyed) return true;
  if (!(error instanceof RexTerminalError)) return false;
  response.status(error.status).set('Cache-Control', 'no-store').json({ error: error.message, code: error.code });
  return true;
}
