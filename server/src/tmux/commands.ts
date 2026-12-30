import type { ReleasedProjectCarriers } from '../projectTask/agentLaunchStore.js';
import { createTmuxPaneSnapshot } from './paneSnapshot.js';
import { execFile } from 'node:child_process';
import os from 'node:os';
import { isTmuxServerAbsent, parseTmuxRows, tmuxFormat, tmuxLiteral } from './format.js';
import { TmuxPaneOutputCapture } from './paneOutputCapture.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import { isValidSessionName, sgrMouseReport } from '../terminalBackendProtocol.js';
import type { TmuxDraftTarget } from '../terminalBackendProtocol.js';
import { submitStartupCommand } from '../terminalStartup.js';

export interface TmuxSession { id: string; name: string; epoch?: string; logicalId?: string | null; projectOwned?: boolean }
export interface TmuxWindow {
  id: string;
  name: string;
  active: boolean;
  panes: number;
  width: number;
  height: number;
  activePaneId: string;
}
export interface TmuxPane {
  id: string;
  index: number;
  active: boolean;
  width: number;
  height: number;
  command: string;
  cwd: string;
  left: number;
  top: number;
  tty: string;
}
export interface LiveTmuxPane {
  id: string;
  cmd: string;
  tty: string;
  session: string;
  window: string;
  windowName: string;
}
export interface PaneInfo {
  width: number;
  height: number;
  cursorX: number;
  cursorY: number;
  cursorVisible: boolean;
  altScreen: boolean;
  mouseAware: boolean;
  mouseSgr: boolean;
  mouseUtf8?: boolean;
}
export interface PaneLocation { session: string; window: string; windowName: string }
export interface WheelOptions { sgr?: boolean; utf8?: boolean; col?: number; row?: number }
export type WheelDirection = 'up' | 'down';
export const LEGACY_MOUSE_MAX_COORDINATE = 223;

export const isPaneId = (value: unknown): value is string => typeof value === 'string' && /^%\d+$/.test(value);
export const isWindowId = (value: unknown): value is string => typeof value === 'string' && /^@\d+$/.test(value);
export const isSessionId = (value: unknown): value is string => typeof value === 'string' && /^\$\d+$/.test(value);

export { isValidSessionName };

// Optional startup command run in a freshly-created window/session (e.g. "claude"). It's typed via
// send-keys + Enter, so it must be a single line: reject control chars (newline/CR/tab included) and
// cap the length. No shell-arg restriction — it runs in the new shell exactly as if typed, same trust
// model as the existing sendText. Empty means "no command" and is handled by the caller, not here.
export const isValidStartupCmd = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200
  && [...value].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 0x20 && code !== 0x7f;
  });

// One stalled client must not pin every reader. The snapshot's read-only
// tmux child has a hard deadline, before the next background discovery tick.
const inventory = createTmuxPaneSnapshot(args => execTmux(args, { timeout: 2_500, killSignal: 'SIGKILL' }));
// Display consumers cannot invalidate the shared generation or force another scan.
export const paneSnapshot = Object.freeze({ rows: inventory.rows, project: inventory.project });
export const invalidatePaneSnapshot = inventory.invalidate;
// Guarded project operations (if-shell) may swap, destroy or rename a carrier.
const topologyWrites = new Set([
  'new-session', 'new-window', 'split-window', 'kill-session', 'kill-window', 'kill-pane',
  'rename-session', 'rename-window', 'swap-window', 'swap-pane', 'select-layout', 'set-window-option',
  'resize-window', 'resize-pane', 'break-pane', 'join-pane', 'move-window', 'link-window', 'unlink-window',
  'select-window', 'select-pane', 'if-shell',
]);

// The API consumes UTF-8 even when launchd or systemd supplies no locale to the tmux client.
export function runTmux(args: string[], signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  return execTmux(args, signal ? {signal, killSignal: 'SIGKILL'} : undefined);
}

function execTmux(args: string[], limits?: { timeout?: number; signal?: AbortSignal; killSignal: NodeJS.Signals }): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    assertRequestAuthority();
    execFile('tmux', ['-u', ...args], { maxBuffer: 32 * 1024 * 1024, ...limits }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr?.toString() || err.message));
      else {
        if (topologyWrites.has(args[0]!)) invalidatePaneSnapshot();
        resolve(stdout.toString());
      }
    });
  });
}

// Read both options with one client, only when a creation form opens.
// A configured default-command can start something other than the shell.
export async function defaultShellName(session?: string): Promise<string | null> {
  const show = session === undefined ? ['show-options', '-gv'] : ['show-options', '-Av', '-t', session];
  const output = await execTmux([...show, 'default-shell', ';', ...show, 'default-command'],
    { timeout: 2500, killSignal: 'SIGKILL' });
  return /^\/(?:[^\r\n]*\/)?([\w.+-]+)\n\n$/.exec(output)?.[1] ?? null;
}

// Keep large payloads out of tmux's command argument buffer. `load-buffer -` reads the payload from
// stdin, so its size is limited by the request and tmux buffer rather than the length of one command.
function runTmuxWithInput(args: string[], input: string | Uint8Array): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    assertRequestAuthority();
    const child = execFile('tmux', ['-u', ...args], { maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr?.toString() || err.message));
      else resolve(stdout.toString());
    });
    const stdin = child.stdin;
    if (!stdin) {
      child.kill();
      reject(new Error('tmux stdin unavailable'));
      return;
    }
    // If tmux exits before consuming the payload, suppress the stream-level EPIPE; the execFile
    // callback above reports the actual tmux failure and settles the operation.
    stdin.on('error', () => {});
    stdin.end(input);
  });
}

const lines = (output: string): string[] => output.split('\n').filter((line) => line.length > 0);
const firstRow = <T extends string[]>(rows: T[], label: string): T => {
  const row = rows[0];
  if (!row) throw new Error(`invalid ${label} format: expected row`);
  return row;
};

export function sessionsFromRows(
  rows: [string, string, string, string, string, string, string, string?, string?][],
  releasedCarriers?: ReleasedProjectCarriers,
): TmuxSession[] {
  const claims = rows.flatMap(([sessionId, , roleId, terminalId, agentProject, operationId, terminalProject]) => {
    const projectId = terminalId ? terminalProject : agentProject;
    return (!!roleId !== !!terminalId) && projectId && operationId ? [{sessionId,projectId,roleId,terminalId,operationId}] : [];
  });
  const released = claims.length ? releasedCarriers?.(claims) : undefined;
  return rows.map(([id, name, role, terminal, , , , logicalId, epoch]) => ({
    ...(epoch ? { epoch } : {}),
    ...(logicalId === undefined ? {} : {
      logicalId: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(logicalId) ? logicalId : null,
    }),
    id, name, ...((role || terminal) && !released?.has(id) ? {projectOwned:true} : {}),
  }));
}

export async function listSessions(releasedCarriers?: ReleasedProjectCarriers, run = runTmux): Promise<TmuxSession[]> {
  try {
    const fields = ['session_id', 'session_name', 'HANDMUX_PROJECT_ROLE', 'HANDMUX_PROJECT_TERMINAL',
      'HANDMUX_AGENT_PROJECT', 'HANDMUX_PROJECT_OPERATION', 'HANDMUX_TERMINAL_PROJECT'];
    const rows = parseTmuxRows(await run(['list-sessions', '-F', tmuxFormat(fields)]), 7, 'session');
    return sessionsFromRows(rows, releasedCarriers);
  } catch (error) {
    // tmux exits non-zero with "no server running" or "no sessions" when nothing is up yet.
    const msg = error instanceof Error ? error.message : '';
    if (msg.includes('no server') || msg.includes('no sessions') || msg.includes('error connecting')) return [];
    throw error;
  }
}

export async function listWindows(sessionId: string): Promise<TmuxWindow[]> {
  const out = await runTmux(['list-windows', '-t', sessionId, '-F', tmuxFormat([
    'window_id', 'window_name', 'window_active', 'window_panes', 'window_width', 'window_height', 'pane_id',
  ])]);
  return parseTmuxRows(out, 7, 'window').map(([id, name, active, panes, width, height, activePaneId]) => {
    return { id, name, active: active === '1', panes: Number(panes), width: Number(width), height: Number(height), activePaneId };
  });
}

export async function listPanes(windowId: string): Promise<TmuxPane[]> {
  const out = await runTmux(['list-panes', '-t', windowId, '-F', tmuxFormat(['pane_id', 'pane_index', 'pane_active', 'pane_width', 'pane_height', 'pane_current_command', 'pane_current_path', 'pane_left', 'pane_top', 'pane_tty'])]);
  return parseTmuxRows(out, 10, 'pane').map(([id, index, active, width, height, command, cwd, left, top, tty]) => {
    return { id, index: Number(index), active: active === '1', width: Number(width), height: Number(height), command, cwd, left: Number(left), top: Number(top), tty };
  });
}

export async function listAllPanes(sessionId?: string): Promise<Array<TmuxPane & { windowId: string }>> {
  // `-s -t <session>` keeps topology reads scoped to the sessions the caller is
  // expanding. The no-target form retains the existing all-sessions behavior for
  // reconciliation callers.
  const target = sessionId ? ['-s', '-t', sessionId] : ['-a'];
  const out = await runTmux(['list-panes', ...target, '-F', tmuxFormat(['window_id', 'pane_id', 'pane_index', 'pane_active', 'pane_width', 'pane_height', 'pane_current_command', 'pane_current_path', 'pane_left', 'pane_top', 'pane_tty'])]);
  return parseTmuxRows(out, 11, 'pane').map(([windowId, id, index, active, width, height, command, cwd, left, top, tty]) => ({
    windowId, id, index: Number(index), active: active === '1', width: Number(width), height: Number(height), command, cwd, left: Number(left), top: Number(top), tty,
  }));
}

// All live pane ids across every session — used to reconcile the in-memory Claude paneState against
// reality. A hard-killed pane fires no hook, so its last state would otherwise linger as a ghost.
// If a target is provided (window id or session id), list only panes in that target.
export async function listPaneIds(target?: string): Promise<string[]> {
  const args = ['list-panes', '-F', '#{pane_id}'];
  if (target) {
    args.push('-t', target);
  } else {
    args.push('-a');
  }
  return lines(await runTmux(args));
}

// Every live pane across all sessions WITH its foreground command AND its tmux location, in ONE call.
// getStates uses this to (a) catch "pane alive but Claude exited" (cmd flips from 'claude' back to the
// shell — a hard kill / crash / Ctrl-C-out fires no SessionEnd yet the shell keeps the pane, so it
// still EXISTS) and (b) resolve each recorded pane to its session/window for the inbox roster without a
// per-pane display-message. Only explicit roster projections may use a recent result.
export async function listLivePanes(mode?: 'roster' | 'refresh'): Promise<LiveTmuxPane[]> {
  const fields = ['pane_id', 'pane_current_command', 'pane_tty', 'session_name', 'window_id', 'window_name'] as const;
  const rows = mode
    ? await (mode === 'refresh' ? inventory.refreshRows(fields) : paneSnapshot.rows(fields))
    : parseTmuxRows(await runTmux(['list-panes', '-a', '-F', tmuxFormat(fields)]), fields.length, 'live pane');
  return rows.map(([id, cmd, tty, session, window, windowName]) => ({ id, cmd, tty, session, window, windowName }));
}

// -N preserves trailing whitespace. Without it, capture-pane trims trailing cells at each line
// end — including background-colored padding — which both drops the right-hand part of a
// full-width highlight (Claude Code's sent-message bar) AND loses the SGR reset that closes the
// background, so the highlight bleeds onto the rows below when re-rendered. With -N the capture
// faithfully reproduces the pane, so the client can write it verbatim (see prepareSeed).
export async function capturePane(paneId: string, linesBack: number): Promise<string> {
  return runTmux(['capture-pane', '-p', '-e', '-N', '-S', String(-Math.abs(linesBack)), '-t', paneId]);
}

// A single row capture re-emits that row's real starting attributes. The combined capture above
// intentionally compresses SGR state across newlines, which makes an inherited background ambiguous.
export async function capturePaneRow(paneId: string, row: number): Promise<string> {
  return runTmux([
    'capture-pane', '-p', '-e', '-N',
    '-S', String(row), '-E', String(row),
    '-t', paneId,
  ]);
}

// Plain visible-screen capture — NO SGR escapes (unlike capturePane's `-e`), so the text parses cleanly.
// Used to scrape a pending prompt/menu off the screen (see pendingPrompt.js).
export async function capturePlain(paneId: string): Promise<string> {
  return runTmux(['capture-pane', '-p', '-t', paneId]);
}

// Size AND cursor in one display-message (capture-pane carries neither the cursor position nor its
// visibility — it snapshots cells only — so we read them here for the client to re-place xterm's own
// cursor onto Claude's input cell). cursor_x/cursor_y are 0-based, relative to the visible screen;
// cursor_flag is DECTCEM visibility (1 while Claude accepts input, 0 while it's working / in a dialog).
// alternate_on = the pane is on the ALT screen (a full-screen app: vim/htop/less/a mouse-mode TUI). The
// alt buffer has no scrollback, so the phone can't swipe-scroll it. mouse_any_flag = the app has requested
// mouse reporting (any mode); mouse_sgr_flag = it negotiated the SGR (1006) encoding. Together they let the
// client translate a swipe into wheel events the app scrolls on (sendWheel) instead of a dead swipe.
export async function paneInfo(paneId: string): Promise<PaneInfo> {
  const out = await runTmux(['display-message', '-p', '-t', paneId,
    tmuxFormat(['pane_width', 'pane_height', 'cursor_x', 'cursor_y', 'cursor_flag', 'alternate_on', 'mouse_any_flag', 'mouse_sgr_flag', 'mouse_utf8_flag'])]);
  const [width, height, cx, cy, cflag, alt, mAny, mSgr, mUtf8] = firstRow(
    parseTmuxRows(out, 9, 'pane info'),
    'pane info',
  );
  return {
    width: Number(width), height: Number(height),
    cursorX: Number(cx), cursorY: Number(cy), cursorVisible: cflag === '1',
    altScreen: alt === '1', mouseAware: mAny === '1', mouseSgr: mSgr === '1', mouseUtf8: mUtf8 === '1',
  };
}

// Inject mouse-wheel scroll events so a full-screen app on the ALT screen scrolls itself — exactly what a
// desktop wheel does. dir 'up' scrolls toward earlier content (SGR button 64), 'down' toward later (65);
// `count` notches go out in ONE send-keys as a repeated escape run. Only meaningful when the app requested
// mouse reporting — the CALLER MUST verify paneInfo().mouseAware first, or these escape bytes land in the
// shell as literal text. Use the app's SGR, UTF-8 or legacy byte encoding and the 1-based pointer position.
export async function sendWheel(
  paneId: string,
  dir: WheelDirection,
  count: number,
  opts: WheelOptions = {},
): Promise<void> {
  const sequence = wheelSeq(dir, count, opts);
  await sendHexInput(paneId, Buffer.from(sequence, opts.utf8 ? 'utf8' : 'latin1').toString('hex'));
}

// Pure: build the terminal byte run for `count` wheel notches (kept separate so the encoding is unit-
// tested without spawning tmux). `count` is clamped to 1..60 (one flick shouldn't inject hundreds).
export function wheelSeq(
  dir: WheelDirection,
  count: number,
  { sgr = true, col = 1, row = 1 }: WheelOptions = {},
): string {
  const n = Math.min(Math.max(Math.trunc(Number(count)) || 1, 1), 60);
  const btn = dir === 'up' ? 64 : 65;
  const c = Math.max(1, Math.trunc(col) || 1);
  const r = Math.max(1, Math.trunc(row) || 1);
  const unit = sgr
    ? sgrMouseReport(btn, { col: c, row: r })
    // legacy X10: ESC [ M  <btn+32> <col+32> <row+32>, each coordinate byte capped at 223.
    : `\x1b[M${String.fromCharCode(btn + 32, Math.min(c, LEGACY_MOUSE_MAX_COORDINATE) + 32, Math.min(r, LEGACY_MOUSE_MAX_COORDINATE) + 32)}`;
  return unit.repeat(n);
}

// Resolve a pane to its tmux session name + window for routing a notification back to it. The hook
// gives us only $TMUX_PANE; this turns "%263" into the session/window the phone navigates by.
export async function paneLocation(paneId: string): Promise<PaneLocation> {
  const out = await runTmux(['display-message', '-p', '-t', paneId,
    tmuxFormat(['session_name', 'window_id', 'window_name'])]);
  const [session, windowId, windowName] = firstRow(
    parseTmuxRows(out, 3, 'pane location'),
    'pane location',
  );
  return { session, window: windowId, windowName };
}

export async function paneSession(paneId: string): Promise<string> {
  const out = await runTmux(['display-message', '-p', '-t', paneId, '#{session_id}']);
  const id = out.trim();
  if (!isSessionId(id)) throw new Error('pane session not found');
  return id;
}

export async function openPaneOutputCapture(paneId: string): Promise<TmuxPaneOutputCapture> {
  if (!isPaneId(paneId)) throw new TypeError('invalid pane id');
  const capture = new TmuxPaneOutputCapture({ pane: paneId, session: await paneSession(paneId) });
  try {
    await capture.start();
    return capture;
  } catch (error) {
    capture.close();
    throw error;
  }
}

export class TmuxDraftTargetChanged extends Error {}

export function isTmuxDraftTarget(value: unknown): value is TmuxDraftTarget {
  return !!value && typeof value === 'object'
    && 'session' in value && isSessionId(value.session) && 'window' in value && isWindowId(value.window)
    && 'epoch' in value && typeof value.epoch === 'string' && /^\d+:\d+$/.test(value.epoch);
}

// Resolve the full address for linked windows, then check what tmux actually
// resolved (a missing target may fall back to the active pane). Each mutation
// has its own guard, including after loading stdin and after the submit gap.
async function writeDraft(pane: string, expected: TmuxDraftTarget, args: string[], input = '') {
  if (!isPaneId(pane) || !isTmuxDraftTarget(expected)) throw new TmuxDraftTargetChanged();
  const target = `${expected.session}:${expected.window}.${pane}`;
  const guard = `#{==:#{pid}:#{start_time} #{session_id}:#{window_id}.#{pane_id} #{pane_dead},${expected.epoch} ${target} 0}`;
  try {
    const result = await runTmuxWithInput(['if-shell', '-F', '-t', target, guard,
      tmuxCommand(args), 'display-message -p stale'], input);
    if (result.trim()) throw new TmuxDraftTargetChanged();
  } catch (error) {
    if (error instanceof Error && (isTmuxServerAbsent(error.message)
      || /can't find (session|window|pane):/.test(error.message))) throw new TmuxDraftTargetChanged();
    throw error;
  }
}

// Exit tmux copy/scroll mode if the pane is currently in it. Called before any user input so
// text and keys reach the shell instead of being swallowed by tmux's mode key-bindings.
export async function exitCopyModeIfActive(paneId: string, expected?: TmuxDraftTarget): Promise<void> {
  if (expected) return writeDraft(paneId, expected, ['if-shell', '-F', '-t', paneId, '#{pane_in_mode}',
    `send-keys -t ${paneId} -X cancel`]);
  const out = await runTmux(['display-message', '-p', '-t', paneId, '#{pane_in_mode}']);
  if (out.trim() === '1') await runTmux(['send-keys', '-t', paneId, 'Escape']);
}

let inputBufferSerial = 0;

const nextInputBufferName = (): string => {
  inputBufferSerial = (inputBufferSerial + 1) % Number.MAX_SAFE_INTEGER;
  return `handmux-input-${process.pid}-${inputBufferSerial}`;
};

export async function sendText(paneId: string, text: string, beforeWrite?: () => Promise<void>, expected?: TmuxDraftTarget): Promise<void> {
  if (!text) return;
  const buffer = nextInputBufferName();
  try {
    const load = ['load-buffer', '-b', buffer, '-'];
    if (expected) await writeDraft(paneId, expected, load, text);
    else await runTmuxWithInput(load, text);
    // `-p` asks tmux to wrap the payload in bracketed-paste markers when the target application has
    // enabled that terminal mode. The explicit end marker lets TUIs distinguish the pasted body from a
    // following Enter without guessing from byte timing; shells/apps without the mode still receive the
    // same literal text. A per-call named buffer prevents concurrent panes from overwriting each other.
    await beforeWrite?.();
    const paste = ['paste-buffer', '-p', '-d', '-b', buffer, '-t', paneId];
    if (expected) await writeDraft(paneId, expected, paste);
    else await runTmux(paste);
  } catch (error) {
    // `-d` removes the buffer on success. If the target disappeared first, avoid retaining the payload in
    // tmux's global buffer list; cleanup failure must not hide the original send error.
    try { await runTmux(['delete-buffer', '-b', buffer]); } catch { /* best effort */ }
    throw error;
  }
}

const MAX_RAW_KEY_BYTES = 1024;

export async function sendHexInput(paneId: string, hex: string): Promise<void> {
  if (!hex) return;
  // tmux paste-buffer marks its payload as literal paste. Interactive programs then insert escape
  // sequences and Backspace as visible characters instead of handling them as keys. xterm keyboard
  // events are small; send those bytes as keys, while retaining the buffer path for bulk input.
  const bytes = hex.match(/../g) || [];
  if (bytes.length <= MAX_RAW_KEY_BYTES) {
    await runTmux(['send-keys', '-t', paneId, '-H', ...bytes]);
    return;
  }
  const buffer = nextInputBufferName();
  try {
    // Bulk input can exceed tmux's command argument limit. The input queue caps each batch, so
    // large text is sent through a tmux buffer without expanding every byte into an argument.
    await runTmuxWithInput(['load-buffer', '-b', buffer, '-'], Buffer.from(hex, 'hex'));
    await runTmux(['paste-buffer', '-d', '-b', buffer, '-t', paneId]);
  } catch (error) {
    try { await runTmux(['delete-buffer', '-b', buffer]); } catch { /* best effort */ }
    throw error;
  }
}

export async function sendEnter(paneId: string, expected?: TmuxDraftTarget): Promise<void> {
  const args = ['send-keys', '-t', paneId, 'Enter'];
  if (expected) await writeDraft(paneId, expected, args);
  else await runTmux(args);
}

export async function sendKey(paneId: string, key: string): Promise<void> {
  await runTmux(['send-keys', '-t', paneId, key]);
}

// Force the window to an explicit width (and optionally height) so tmux reflows to it. This
// sets the window-size option to `manual`, so it sticks (and applies to every client on this
// window — including the PC) until restoreWindowSize is called. Pass rows = null to change
// only the column count and leave the height untouched.
export async function resizeWindow(windowId: string, cols: number | null, rows?: number | null): Promise<void> {
  const args = ['resize-window', '-t', windowId];
  if (cols != null) args.push('-x', String(cols));
  if (rows != null) args.push('-y', String(rows));
  if (cols == null && rows == null) throw new Error('resize-window requires a width or height');
  await runTmux(args);
}

// Hand sizing back to the attached clients (tmux default), so the PC's terminal dictates
// the window size again instead of the phone-sized grid left by resizeWindow.
export async function restoreWindowSize(windowId: string): Promise<void> {
  await runTmux(['set-window-option', '-t', windowId, 'window-size', 'latest']);
}

// Resize one pane along either or both axes inside its window (siblings absorb the difference).
// A lone pane can't be resized this way (it fills the window).
export async function resizePane(paneId: string, cols: number | null, rows?: number | null): Promise<void> {
  const args = ['resize-pane', '-t', paneId];
  if (cols != null) args.push('-x', String(cols));
  if (rows != null) args.push('-y', String(rows));
  if (cols == null && rows == null) throw new Error('resize-pane requires a width or height');
  await runTmux(args);
}

// The window's exact pane arrangement, captured so "restore" can put a split back the way it
// was after resizePane changed the ratio. resizePane doesn't touch window size, so window-size
// latest alone can't undo it — select-layout with this string does.
export async function getWindowLayout(windowId: string): Promise<string> {
  const out = await runTmux(['display-message', '-p', '-t', windowId, '#{window_layout}']);
  return out.trim();
}

export async function applyWindowLayout(windowId: string, layout: string): Promise<void> {
  await runTmux(['select-layout', '-t', windowId, layout]);
}

// -d: detached (the node server has no tty). -c cwd (defaults to $HOME): start dir for the session.
// Session and window creation are final once tmux returns the pane receipt.
// A failed startup write must not send users back to create the same target twice.
export async function newSession(
  name: string, cwd?: string | null, cmd?: string | null, onDispatch?: () => void,
) {
  const created = await createLaunchPane(name, cwd || os.homedir(), undefined);
  return finishCreation(created, created.session, cmd, onDispatch);
}

async function finishCreation(created: AgentLaunchPane, id: string, cmd?: string | null, onDispatch?: () => void) {
  if (cmd) {
    try { await startCreatedPane(created, cmd, runTmux, onDispatch); }
    catch { return { id, startupUnconfirmed: true }; }
  }
  return { id };
}

async function runStartupCmd(target: string, cmd: string, beforeWrite?:()=>Promise<void>): Promise<void> {
  await beforeWrite?.();
  await submitStartupCommand(cmd, text => sendText(target, text, beforeWrite), async () => {
    await beforeWrite?.();
    await sendEnter(target);
  });
}

// Type a validated single-line command into an existing pane after its foreground TUI has returned to
// the shell. This does not kill or replace anything; callers must first prove the previous process exited.
export async function runPaneCommand(paneId: string, cmd: string, beforeWrite?:()=>Promise<void>): Promise<void> {
  if (!isPaneId(paneId)) throw new Error(`invalid pane id: ${JSON.stringify(paneId)}`);
  if (!isValidStartupCmd(cmd)) throw new Error('invalid startup command');
  await runStartupCmd(paneId, cmd, beforeWrite);
}

// Read a pane's working directory, so a new window can open in the dir you're working in.
export async function paneCurrentPath(paneId: string, expected?: TmuxSession): Promise<string> {
  // display-message can resolve a linked pane to a different session, or
  // combine a specified session with a pane that does not belong to it.
  const format = tmuxFormat(['pid', 'start_time', 'session_id', 'pane_id', 'pane_current_path']);
  const output = await runTmux(expected
    ? ['list-panes', '-s', '-t', expected.id, '-F', format]
    : ['display-message', '-p', '-t', paneId, format]);
  const row = parseTmuxRows(output, 5).find(fields => fields[3] === paneId);
  if (!row || (expected && (row[2] !== expected.id || row[0] + ':' + row[1] !== expected.epoch)))
    throw new Error('Session target changed');
  return row[4];
}

export async function newWindow(
  target: TmuxSession, cwd?: string | null, name?: string | null, cmd?: string | null, onDispatch?: () => void,
) {
  const created = await createLaunchPane(target, cwd, name);
  return finishCreation(created, created.window, cmd, onDispatch);
}

// rename-session keeps the session's $id — only the name changes. Self-guard the name (exported
// boundary to tmux; a name with target-syntax chars would create a hard-to-address session). A
// duplicate name makes tmux error (runTmux rejects); the route pre-checks and returns a clean 409.
export async function renameSession(id: string, name: string, expected?: TmuxSession): Promise<void> {
  if (!isValidSessionName(name)) throw new Error(`invalid session name: ${JSON.stringify(name)}`);
  if (expected) return changeSession(id, expected, { rename: name });
  await runTmux(['rename-session', '-t', id, name]);
}

// rename-window sets the name manually (and implicitly turns off that window's automatic-rename,
// so the chosen name sticks instead of tracking the running command — the expected tmux behavior).
export async function renameWindow(id: string, name: string): Promise<void> {
  if (!isValidSessionName(name)) throw new Error(`invalid window name: ${JSON.stringify(name)}`);
  await runTmux(['rename-window', '-t', id, name]);
}

// Observational only. killWindow checks the confirmed scope inside its write.
export async function sessionWindowCount(id: string): Promise<number> {
  const out = await runTmux(['display-message', '-p', '-t', id, '#{session_windows}']);
  return Number(out.trim());
}

// Split a pane into two. -d: don't move the PC's active pane (the phone navigates to the new pane
// itself, client-side). dir 'h' → left|right (`-h`), 'v' → top/bottom (`-v`). -c: the new pane's
// start dir (the target pane's cwd), omitted when falsy. -P -F prints the new pane id.
export async function splitPane(
  paneId: string,
  dir: 'h' | 'v',
  cwd?: string | null,
): Promise<string> {
  const flag = dir === 'v' ? '-v' : '-h';
  const args = ['split-window', '-d', flag, '-t', paneId, '-P', '-F', '#{pane_id}'];
  if (cwd) args.push('-c', tmuxLiteral(cwd));
  return (await runTmux(args)).trim(); // e.g. "%91"
}

// Panes in the window that owns this pane — the kill guard refuses to kill the last one (killing it
// would take the window, and if it's the last window, the whole session).
export async function windowPaneCount(paneId: string): Promise<number> {
  const out = await runTmux(['display-message', '-p', '-t', paneId, '#{window_panes}']);
  return Number(out.trim());
}

export async function killPane(paneId: string): Promise<void> {
  await runTmux(['kill-pane', '-t', paneId]);
}

// Resolve the exact original name and compare the server generation and runtime id
// in the same tmux command as the write. Never interpolate the PC-created name.
function sessionWriteGuard(id: string, expected: TmuxSession) {
  if (!isSessionId(id) || expected.id !== id || expected.projectOwned || !expected.name
    || !expected.epoch || !/^\d+:\d+$/.test(expected.epoch)) throw new Error('Invalid session target');
  const [pid, start] = expected.epoch.split(':');
  return `#{&&:#{==:#{pid},${pid}},#{&&:#{==:#{start_time},${start}},#{==:#{session_id},${id}}}}`;
}

function guardedSessionWrite(id: string, expected: TmuxSession, command: string, run: typeof runTmux) {
  return run(['if-shell', '-F', '-t', `=${expected.name}:`, sessionWriteGuard(id, expected), command, 'display-message -p stale']);
}

// Quote each nested command argument once. if-shell parses it as tmux syntax,
// including existing PC-created names that may contain quotes or separators.
const tmuxCommand = (args: string[]) => args.map(word => "'" + word.replaceAll("'", `'"'"'`) + "'").join(' ');

export async function transferWindow(id: string, source: TmuxSession, target: TmuxSession, before: string | undefined, last: boolean) {
  if (!isWindowId(id) || (before !== undefined && !isWindowId(before)) || source.id === target.id) {
    throw new Error('Invalid window transfer');
  }
  // Validate both exact session names and generations, the insertion point and
  // the confirmed scope in the same tmux queue. Never use -k (replace).
  const sourceGuard = [
    sessionWriteGuard(source.id, source), `#{==:#{window_id},${id}}`, '#{==:#{window_linked},0}', '#{==:#{session_grouped},0}',
    last ? '#{==:#{session_windows},1}' : '#{>:#{session_windows},1}',
  ].reduce((a, b) => `#{&&:${a},${b}}`);
  const anchor = before ?? '$';
  const targetGuard = [
    sessionWriteGuard(target.id, target), '#{==:#{session_grouped},0}',
    before ? `#{==:#{window_id},${before}}` : '#{==:#{window_end_flag},1}',
  ].reduce((a, b) => `#{&&:${a},${b}}`);
  const move = tmuxCommand(['move-window', '-d', before ? '-b' : '-a', '-s', `${source.id}:${id}`, '-t', `${target.id}:${anchor}`]);
  const guarded = tmuxCommand(['if-shell', '-F', '-t', `=${target.name}:${anchor}`, targetGuard, move, 'display-message -p stale']);
  const result = await runTmux(['if-shell', '-F', '-t', `=${source.name}:${id}`, sourceGuard, guarded,
    `display-message -p -t '${id}' '#{?window_linked,linked,stale}'`]);
  return result.trim() === 'linked' ? 'linked' : result.trim() ? 'stale' : 'moved';
}

export async function killWindow(id: string, expected: TmuxSession, scope: 'session' | 'window') {
  if (!isWindowId(id) || (scope !== 'session' && scope !== 'window')) throw new Error('Invalid window target');
  // A missing @id can resolve to the active window. Verify the exact window too.
  // kill-window also closes links in other sessions, outside the confirmed scope.
  const guard = [
    sessionWriteGuard(expected.id, expected), `#{==:#{window_id},${id}}`, '#{==:#{window_linked},0}',
    scope === 'session' ? '#{==:#{session_windows},1}' : '#{>:#{session_windows},1}',
  ].reduce((left, right) => `#{&&:${left},${right}}`);
  const result = await runTmux(['if-shell', '-F', '-t', `=${expected.name}:${id}`, guard,
    `kill-window -t '${id}'`, `display-message -p -t '${id}' '#{?window_linked,linked,stale}'`]);
  return result.trim() === 'linked' ? 'linked' : result.trim() ? 'stale' : 'deleted';
}

// Use the receipt from the actual creation command for every terminal launch:
// a subsequent window lookup can point at an entirely different tmux server.
const launchFields = ['pid', 'start_time', 'session_id', 'session_name', 'window_id', 'pane_id'];
export interface AgentLaunchPane { epoch: string; session: string; name: string; window: string; pane: string }

export async function readAgentLaunchPane(target: AgentLaunchPane, run = runTmux) {
  const format = tmuxFormat([...launchFields, 'pane_current_command', 'pane_tty']);
  const output = await run(['list-panes', '-s', '-t', target.session, '-F', format]);
  const row = parseTmuxRows(output, 8).find(fields => fields[5] === target.pane);
  if (!row || row[0] + ':' + row[1] !== target.epoch || row[2] !== target.session || row[3] !== target.name
    || row[4] !== target.window) return null;
  return { command: row[6], tty: row[7] };
}

export async function launchAgentPane(
  target: TmuxSession | string, cwd: string, windowName: string, cmd: string, run = runTmux, beforeDispatch?: () => void,
) {
  const created = await createLaunchPane(target, cwd, windowName, run);
  if (cmd) await startCreatedPane(created, cmd, run, beforeDispatch);
  return created;
}

async function startCreatedPane(created: AgentLaunchPane, cmd: string, run: typeof runTmux, beforeDispatch?: () => void) {
  await runStartupCmd(created.pane, cmd, async () => {
    if (!await readAgentLaunchPane(created, run)) throw new Error('Session target changed');
    beforeDispatch?.();
  });
}

async function createLaunchPane(
  target: TmuxSession | string, cwd: string | null | undefined, windowName: string | null | undefined, run = runTmux,
) {
  if (typeof target === 'string' && !isValidSessionName(target)) throw new Error('Invalid session name');
  const args = typeof target === 'string'
    ? ['new-session', '-d', '-s', target]
    : ['new-window', '-d', '-t', target.id];
  if (windowName && typeof target !== 'string') args.push('-n', windowName);
  if (cwd) args.push('-c', tmuxLiteral(cwd));
  args.push('-P', '-F', tmuxFormat(launchFields));
  const output = typeof target === 'string' ? await run(args)
    : await guardedSessionWrite(target.id, target, tmuxCommand(args), run);
  if (output.trim() === 'stale') throw new Error('Session target changed');
  const [pid, start, session, name, window, pane] = firstRow(parseTmuxRows(output, 6), 'created pane');
  if (!isSessionId(session) || !isWindowId(window) || !isPaneId(pane) || !pid || !start
    || name !== (typeof target === 'string' ? target : target.name)
    || (typeof target !== 'string' && (session !== target.id || target.epoch !== pid + ':' + start))) throw new Error('Session target changed');
  return { epoch: pid + ':' + start, session, name, window, pane };
}

export async function changeSession(id: string, expected: TmuxSession, change: 'delete' | { rename: string }, run = runTmux): Promise<void> {
  if (change !== 'delete' && !isValidSessionName(change.rename)) throw new Error('Invalid session target');
  const command = change === 'delete' ? `kill-session -t '${id}'` : `rename-session -t '${id}' -- ${change.rename}`;
  const result = await guardedSessionWrite(id, expected, command, run);
  if (result.trim()) throw new Error('Session target changed');
}

export async function killSession(id: string, expected?: TmuxSession): Promise<void> {
  if (expected) return changeSession(id, expected, 'delete');
  await runTmux(['kill-session', '-t', id]);
}

// Check the original left-to-right order inside the write. W iterates the session's actual
// windows in index order (indices can have gaps). Delimit both IDs and exclude shared links.
export async function swapWindows(left: string, right: string, expected: TmuxSession) {
  if (!isWindowId(left) || !isWindowId(right) || left === right) throw new Error('Invalid window pair');
  const guard = [
    sessionWriteGuard(expected.id, expected), '#{==:#{session_grouped},0}',
    `#{m:*|${left}:0|${right}:0|*,|#{W:#{window_id}:#{window_linked}|}}`,
  ].reduce((a, b) => `#{&&:${a},${b}}`);
  const swap = tmuxCommand(['swap-window', '-d', '-s', `${expected.id}:${left}`, '-t', `${expected.id}:${right}`]);
  const result = await runTmux(['if-shell', '-F', '-t', `=${expected.name}:`, guard, swap, 'display-message -p stale']);
  return result.trim() ? 'stale' : 'swapped';
}
