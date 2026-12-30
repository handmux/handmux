// New names only. Existing terminals may use names outside this allowlist.
export const isValidSessionName = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9-]{1,16}$/.test(value);

export interface TerminalBackendCapabilities {
  snapshot: boolean;
  live: boolean;
  input: boolean;
  cwd: boolean;
  manage: boolean;
}

export interface TerminalPoint { col: number; row: number }
export interface TmuxDraftTarget { epoch: string; session: string; window: string }

export type PaneResizeAxis = 'width' | 'height';
export interface PaneSplitRatio { id: string; ratio: number; beforeRatio: number }
export type PaneSplitRatios = Partial<Record<PaneResizeAxis, PaneSplitRatio>>;
export interface PaneSplitSizeOwner { dividerIds: string[]; label?: string }
export interface PaneSplitTarget { axis: PaneResizeAxis; id: string }
export interface PaneSplitRestore { id: string; ratio: number; expectedRatio: number }
export type PaneSplitResize = (PaneSplitTarget & { delta: number }) | { restore: PaneSplitRestore[] };
export interface PaneSplitResizeResult { previousRatio: number; ratio: number }

export interface PaneGridSize { block: string; axis: PaneResizeAxis; size: number; expectedSize: number }
export interface PaneGridDividerState { id: string; signature: string; ratio: number }
export interface PaneGridRestore {
  dividers: PaneSplitRestore[];
  sizes: PaneGridSize[];
  layout: PaneGridDividerState[];
}
export type PaneGridResize = (PaneSplitTarget & { delta: number }) | { restore: PaneGridRestore };

export function isPaneGridRestore(value: unknown): value is PaneGridRestore {
  if (!value || typeof value !== 'object' || !('dividers' in value) || !('sizes' in value) || !('layout' in value)) return false;
  const { dividers, sizes, layout } = value;
  const validSize = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 2000;
  return Array.isArray(dividers) && dividers.length > 0 && dividers.every(divider =>
    typeof divider?.id === 'string' && divider.id.length > 0 && divider.id.length <= 128
    && isSplitRatio(divider.ratio) && isSplitRatio(divider.expectedRatio))
    && new Set(dividers.map(({ id }) => id)).size === dividers.length
    && Array.isArray(sizes) && sizes.length > 0 && sizes.every(size =>
      typeof size?.block === 'string' && /^block:[a-f0-9-]{36}$/i.test(size.block)
      && (size.axis === 'width' || size.axis === 'height') && validSize(size.size) && validSize(size.expectedSize))
    && new Set(sizes.map(({ block, axis }) => block + ':' + axis)).size === sizes.length
    && Array.isArray(layout) && layout.length >= dividers.length && layout.every(divider =>
      typeof divider?.id === 'string' && divider.id.length > 0 && divider.id.length <= 128
      && typeof divider.signature === 'string' && /^[a-f0-9]{64}$/.test(divider.signature) && isSplitRatio(divider.ratio))
    && new Set(layout.map(({ id }) => id)).size === layout.length;
}

export function isSplitRatio(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && value < 1;
}

export function resolveTerminalPoint(width: number, height: number, point?: TerminalPoint): TerminalPoint | null {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return null;
  const { col, row } = point ?? { col: Math.max(1, Math.floor(width / 2)), row: Math.max(1, Math.floor(height / 2)) };
  return Number.isSafeInteger(col) && col >= 1 && col <= width && Number.isSafeInteger(row) && row >= 1 && row <= height
    ? { col, row } : null;
}

export function sgrMouseReport(button: number, { col, row }: TerminalPoint, release = false): string {
  return `\x1b[<${button};${col};${row}${release ? 'm' : 'M'}`;
}

export const MAX_TERMINAL_STREAM_BUFFER_BYTES = 1024 * 1024;

export const TMUX_TERMINAL_CAPABILITIES: TerminalBackendCapabilities = {
  snapshot: true, live: true, input: true, cwd: true, manage: true,
};

export const REX_TERMINAL_CAPABILITIES: TerminalBackendCapabilities = {
  snapshot: true, live: true, input: true, cwd: true, manage: true,
};

export function isRexSessionBinding(value: string): boolean {
  return /^rex:session:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

export function rexWindowCustomName(uuid: string, label: string): string {
  const nativeId = `window:${uuid}`;
  // Rex's native default uses the last eight hex digits. Also tolerate older full-ID labels.
  if (!label.trim() || label === uuid || label === nativeId
    || label === `Window ${uuid.slice(-8)}` || label === `Window ${uuid}` || label === `Window ${nativeId}`) return '';
  return label;
}

const REX_RESOURCE_UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const REX_TERMINAL_PANE_ID = new RegExp(`^rex:p:[a-z0-9-]{1,128}(?::${REX_RESOURCE_UUID}){3}$`, 'i');

export function isRexTerminalPaneId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('rex:p:') && REX_TERMINAL_PANE_ID.test(value);
}
