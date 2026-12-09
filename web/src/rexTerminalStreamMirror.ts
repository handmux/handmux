import wasmUrl from './vendor/ghostty/ghostty-vt.wasm?url';
import type { ITheme } from '@xterm/xterm';
import type { TerminalStreamSnapshot } from './terminalStreamMirror.js';

const LIVE_HISTORY_LINES = 100;
const DECODER_LOAD_TIMEOUT_MS = 7_000;
const MAX_FORMAT_BYTES = 2 * 1024 * 1024;
const MAX_CONTROL_BYTES = 4096;
const MAX_TERMINAL_DIMENSION = 2000;
const TERMINAL_COLS = 1;
const TERMINAL_ROWS = 2;
const TERMINAL_CURSOR_COL = 3;
const TERMINAL_CURSOR_ROW = 4;
const TERMINAL_ACTIVE_SCREEN = 6;
const TERMINAL_CURSOR_VISIBLE = 7;
const TERMINAL_MOUSE_TRACKING = 11;
const TERMINAL_COLOR_FOREGROUND = 18;
const TERMINAL_COLOR_BACKGROUND = 19;
const TERMINAL_COLOR_CURSOR = 20;
const TERMINAL_COLOR_PALETTE = 21;
const TERMINAL_MODE = 37;
const SGR_MOUSE_MODE = 1006;
const TERMINAL_SCROLLBACK_LINES = 29;
const DECODER_SOURCE_OFFSET = 2;
const FORMATTER_FORMAT = 1;
const FORMATTER_TRIM = 3;
const FORMATTER_EXTRAS = 5;
const FORMAT_VT = 1;
const PALETTE_BYTES = 256 * 3;
const ANSI_COLORS = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
] as const;

function rgbHex(red: number, green: number, blue: number): string {
  return `#${((red << 16) | (green << 8) | blue).toString(16).padStart(6, '0')}`;
}

interface GhosttyExports {
  memory: WebAssembly.Memory;
  ghostty_wasm_alloc(length: number): number;
  ghostty_wasm_free(pointer: number, length: number): void;
  ghostty_free(allocator: number, pointer: number, length: number): void;
  ghostty_snapshot_decoder_new_buf(allocator: number, out: number, bytes: number, length: number): number;
  ghostty_snapshot_decoder_decode(decoder: number, out: number): number;
  ghostty_snapshot_decoder_get(decoder: number, kind: number, out: number): number;
  ghostty_snapshot_decoder_free(decoder: number): void;
  ghostty_terminal_get(terminal: number, kind: number, out: number): number;
  ghostty_terminal_set(terminal: number, kind: number, value: number): number;
  ghostty_terminal_resize(terminal: number, cols: number, rows: number, cellWidth: number, cellHeight: number): number;
  ghostty_terminal_vt_write(terminal: number, bytes: number, length: number): void;
  ghostty_terminal_free(terminal: number): void;
  ghostty_formatter_terminal_new(allocator: number, out: number, terminal: number): number;
  ghostty_formatter_set(formatter: number, kind: number, value: number): number;
  ghostty_formatter_format_alloc(formatter: number, allocator: number, out: number, length: number): number;
  ghostty_formatter_free(formatter: number): void;
}

export interface RexTerminalStreamMirror {
  data(bytes: Uint8Array): Promise<void>;
  snapshot(): TerminalStreamSnapshot;
  readonly revision: number;
  dispose(): void;
}

let modulePromise: Promise<WebAssembly.Module> | undefined;

async function fetchDecoder(): Promise<WebAssembly.Module> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Rex terminal decoder load timed out');
      controller.abort(error);
      reject(error);
    }, DECODER_LOAD_TIMEOUT_MS);
  });
  const download = async () => {
    const response = await fetch(wasmUrl, { signal: controller.signal });
    controller.signal.throwIfAborted();
    if (!response.ok) throw new Error('Unable to load the Rex terminal decoder');
    const bytes = await response.arrayBuffer();
    controller.signal.throwIfAborted();
    return WebAssembly.compile(bytes);
  };
  try {
    return await Promise.race([download(), timedOut]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function loadRexTerminalDecoder(): Promise<WebAssembly.Module> {
  modulePromise ??= fetchDecoder().catch((error: unknown) => {
    modulePromise = undefined;
    throw error;
  });
  return modulePromise;
}

function requireSuccess(result: number, operation: string): void {
  if (result !== 0) throw new Error(`Ghostty ${operation} failed (${result})`);
}

function requiredSize(value: unknown, upperBound: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > upperBound) {
    throw new Error('Invalid Rex terminal size');
  }
  return value;
}

function controlStart(bytes: Uint8Array, prefix: Uint8Array, from: number): number {
  for (let index = bytes.indexOf(0x1b, from); index !== -1; index = bytes.indexOf(0x1b, index + 1)) {
    const available = Math.min(prefix.length, bytes.length - index);
    let count = 0;
    while (count < available && bytes[index + count] === prefix[count]) count += 1;
    if (count === available) return index;
  }
  return -1;
}

function controlEnd(bytes: Uint8Array, from: number): number {
  for (let index = bytes.indexOf(0x1b, from); index !== -1; index = bytes.indexOf(0x1b, index + 1)) {
    if (bytes[index + 1] === 0x5c) return index;
  }
  return -1;
}

export async function createRexTerminalStreamMirror(
  module: WebAssembly.Module,
  nonce: string,
  frame: Uint8Array,
): Promise<RexTerminalStreamMirror> {
  const instance = await WebAssembly.instantiate(module);
  const w = instance.exports as unknown as GhosttyExports;
  const view = () => new DataView(w.memory.buffer);
  const allocate = (length: number): number => {
    const pointer = w.ghostty_wasm_alloc(length);
    if (!pointer) throw new Error('Unable to allocate Rex terminal buffer');
    return pointer;
  };
  const withBytes = (bytes: Uint8Array, execute: (pointer: number) => void): void => {
    if (!bytes.length) return;
    const pointer = allocate(bytes.length);
    try {
      new Uint8Array(w.memory.buffer, pointer, bytes.length).set(bytes);
      execute(pointer);
    } finally {
      w.ghostty_wasm_free(pointer, bytes.length);
    }
  };
  const fields = allocate(PALETTE_BYTES);
  const prefix = new TextEncoder().encode(`\x1b_rex1;${nonce};`);
  const text = new TextDecoder();
  let terminal = 0;
  let formatter = 0;
  let revision = 1;
  let pending = new Uint8Array(0);
  let disposed = false;
  let lastTheme: { signature: string; value: ITheme } | undefined;

  const get = (kind: number, length: 1 | 2 | 4): number => {
    requireSuccess(w.ghostty_terminal_get(terminal, kind, fields), 'terminal data');
    if (length === 1) return view().getUint8(fields);
    return length === 2 ? view().getUint16(fields, true) : view().getUint32(fields, true);
  };
  const getColor = (kind: number): string | undefined => {
    if (w.ghostty_terminal_get(terminal, kind, fields) !== 0) return undefined;
    const data = view();
    return rgbHex(data.getUint8(fields), data.getUint8(fields + 1), data.getUint8(fields + 2));
  };
  const readTheme = (): ITheme => {
    const foreground = getColor(TERMINAL_COLOR_FOREGROUND);
    const background = getColor(TERMINAL_COLOR_BACKGROUND);
    const cursor = getColor(TERMINAL_COLOR_CURSOR) ?? foreground;
    requireSuccess(w.ghostty_terminal_get(terminal, TERMINAL_COLOR_PALETTE, fields), 'terminal palette');
    const palette = new Uint8Array(w.memory.buffer, fields, PALETTE_BYTES);
    const signature = [foreground, background, cursor, String.fromCharCode(...palette)].join('|');
    if (lastTheme?.signature === signature) return lastTheme.value;
    const colors = Array.from({ length: 256 }, (_, index) => {
      const offset = index * 3;
      return rgbHex(palette[offset]!, palette[offset + 1]!, palette[offset + 2]!);
    });
    const value: ITheme = {
      ...Object.fromEntries(ANSI_COLORS.map((name, index) => [name, colors[index]])),
      extendedAnsi: colors.slice(ANSI_COLORS.length),
      ...(foreground === undefined ? {} : { foreground }),
      ...(background === undefined ? {} : { background, cursorAccent: background }),
      ...(cursor === undefined ? {} : { cursor }),
    };
    lastTheme = { signature, value };
    return value;
  };
  const write = (bytes: Uint8Array): void => {
    withBytes(bytes, (pointer) => w.ghostty_terminal_vt_write(terminal, pointer, bytes.length));
  };
  const resize = (control: Uint8Array): void => {
    const message: unknown = JSON.parse(text.decode(control));
    if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'resize') return;
    const geometry = message as Record<string, unknown>;
    const cols = requiredSize(geometry.cols, MAX_TERMINAL_DIMENSION);
    const rows = requiredSize(geometry.rows, MAX_TERMINAL_DIMENSION);
    const width = requiredSize(geometry.cell_width_px, 65535);
    const height = requiredSize(geometry.cell_height_px, 65535);
    requireSuccess(w.ghostty_terminal_resize(terminal, cols, rows, width, height), 'terminal resize');
  };
  const update = (chunk: Uint8Array): void => {
    if (disposed || !chunk.length) return;
    const bytes = pending.length ? new Uint8Array(pending.length + chunk.length) : chunk;
    if (pending.length) {
      bytes.set(pending);
      bytes.set(chunk, pending.length);
      pending = new Uint8Array(0);
    }
    let offset = 0;
    while (offset < bytes.length) {
      const start = controlStart(bytes, prefix, offset);
      if (start === -1) {
        write(bytes.subarray(offset));
        break;
      }
      write(bytes.subarray(offset, start));
      const bodyStart = start + prefix.length;
      const end = controlEnd(bytes, bodyStart);
      if (end === -1) {
        if (bytes.length - start > MAX_CONTROL_BYTES) throw new Error('Rex resize control exceeds the stream limit');
        pending = new Uint8Array(bytes.subarray(start));
        break;
      }
      if (end - start > MAX_CONTROL_BYTES) throw new Error('Rex resize control exceeds the stream limit');
      resize(bytes.subarray(bodyStart, end));
      offset = end + 2;
    }
    revision += 1;
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (formatter) w.ghostty_formatter_free(formatter);
    if (terminal) w.ghostty_terminal_free(terminal);
    w.ghostty_wasm_free(fields, PALETTE_BYTES);
  };

  try {
    let consumed = 0;
    withBytes(frame, (pointer) => {
      requireSuccess(w.ghostty_snapshot_decoder_new_buf(0, fields, pointer, frame.length), 'snapshot header');
      const decoder = view().getUint32(fields, true);
      try {
        requireSuccess(w.ghostty_snapshot_decoder_decode(decoder, fields), 'snapshot decode');
        terminal = view().getUint32(fields, true);
        requireSuccess(w.ghostty_snapshot_decoder_get(decoder, DECODER_SOURCE_OFFSET, fields), 'snapshot boundary');
        consumed = view().getUint32(fields, true);
      } finally {
        w.ghostty_snapshot_decoder_free(decoder);
      }
    });
    if (!terminal || !consumed || consumed > frame.length) throw new Error('Invalid Rex snapshot boundary');
    requiredSize(get(TERMINAL_COLS, 2), MAX_TERMINAL_DIMENSION);
    requiredSize(get(TERMINAL_ROWS, 2), MAX_TERMINAL_DIMENSION);
    // Ghostty prunes complete pages at this limit. Requests for older history still use
    // the existing pane capture path after the visible terminal scrolls away from live.
    view().setUint32(fields, LIVE_HISTORY_LINES, true);
    requireSuccess(w.ghostty_terminal_set(terminal, TERMINAL_SCROLLBACK_LINES, fields), 'scrollback limit');
    update(frame.subarray(consumed));
    requireSuccess(w.ghostty_formatter_terminal_new(0, fields, terminal), 'formatter allocation');
    formatter = view().getUint32(fields, true);
    view().setUint32(fields, FORMAT_VT, true);
    requireSuccess(w.ghostty_formatter_set(formatter, FORMATTER_FORMAT, fields), 'VT formatting');
    view().setUint32(fields, 0, true);
    // The visible xterm sets cursor position from the projected cells, after its own fit.
    requireSuccess(w.ghostty_formatter_set(formatter, FORMATTER_EXTRAS, fields), 'formatter mode');
    requireSuccess(w.ghostty_formatter_set(formatter, FORMATTER_TRIM, fields), 'formatter layout');
  } catch (error) {
    dispose();
    throw error;
  }

  let lastProjection: TerminalStreamSnapshot | null = null;
  return {
    async data(bytes) { update(bytes); },

    snapshot() {
      if (disposed) throw new Error('Rex terminal mirror disposed');
      if (lastProjection?.revision === revision) return lastProjection;
      const paneCols = get(TERMINAL_COLS, 2);
      const paneRows = get(TERMINAL_ROWS, 2);
      const cursorCol = get(TERMINAL_CURSOR_COL, 2);
      const cursorRow = get(TERMINAL_CURSOR_ROW, 2);
      const cursorVisible = !!get(TERMINAL_CURSOR_VISIBLE, 1);
      const alt = get(TERMINAL_ACTIVE_SCREEN, 4) === 1;
      let mouseAware = false;
      if (alt && get(TERMINAL_MOUSE_TRACKING, 1)) {
        // GhosttyMode is a packed uint16. DEC private mode numbers have the ANSI bit clear.
        view().setUint16(fields, SGR_MOUSE_MODE, true);
        requireSuccess(w.ghostty_terminal_get(terminal, TERMINAL_MODE, fields), 'mouse format');
        mouseAware = !!view().getUint8(fields + 2);
      }
      requireSuccess(w.ghostty_formatter_format_alloc(formatter, 0, fields, fields + 4), 'VT projection');
      const pointer = view().getUint32(fields, true);
      const length = view().getUint32(fields + 4, true);
      let lines: string[];
      try {
        if (length > MAX_FORMAT_BYTES) throw new Error('Rex terminal projection exceeds the render limit');
        lines = text.decode(new Uint8Array(w.memory.buffer, pointer, length)).split('\r\n');
      } finally {
        if (pointer) w.ghostty_free(0, pointer, length);
      }
      while (lines.length < paneRows) lines.push('');
      const historyRows = Math.max(0, lines.length - paneRows);
      const cursorLine = historyRows + cursorRow;
      if (!alt) {
        while (lines.length > cursorLine + 2 && lines.at(-1) === '') lines.pop();
      }
      lastProjection = {
        revision,
        ansi: (alt ? '\x1b[?1049h\x1b[H' : '') + lines.join('\r\n'),
        theme: readTheme(),
        cur: { row: Math.max(0, lines.length - 1 - cursorLine), col: cursorCol, vis: cursorVisible },
        cursorVisible, alt, mouseAware, boundaryLine: alt ? null : historyRows,
        bufferRows: lines.length, paneRows, paneCols,
      };
      return lastProjection;
    },

    get revision() { return revision; },
    dispose,
  };
}
