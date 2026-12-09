// Pure geometry for the pane layout map: a SIMPLIFIED schematic of the real tiled split. No DOM —
// unit-tested. Same "extract the pure bits" pattern as terminalViewport.js / terminalSeed.js.
//
// Deliberately NOT proportional: we don't reproduce each pane's real cell size, only the split
// STRUCTURE. Every split divides its space EQUALLY (a left/right split → two equal columns; a top/
// bottom split → two equal rows), so the map is a clean binary-division diagram you read to pick a
// pane, never a pixel-faithful mirror. This also means tiles can never collapse to slivers, so there's
// no min-size / map-growth machinery — the map box is always the fixed base size.

export const MAP_W = 248;
export const MAP_H = 158;
// Inner gutter between tiles and the map's frosted edge. Baked into each cell's left/top by the
// COMPONENT (CSS `padding` can't inset absolutely-positioned children), while w/h include it both sides.
export const MAP_PAD = 6;
// A tmux pane border is 1 cell; that shows as a thin fixed seam between tiles, not an equal track.
const SEAM = 2;
// Below these rendered pixel sizes a cell can't legibly show its command, so content degrades:
// too NARROW → seq only; too FLAT (short) → seq + command on one row; both → seq only.
const NARROW_PX = 52;
const FLAT_PX = 34;

export interface NormalizedPaneLayout {
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
}

export interface PaneLayoutSource {
  id: string;
  layout?: NormalizedPaneLayout;
  active?: boolean;
  command?: string | null;
  left?: number | null;
  top?: number | null;
  width?: number | null;
  height?: number | null;
}

export interface PaneGeometry extends PaneLayoutSource {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PaneLayoutCell {
  id: string;
  active: boolean;
  command?: string | null;
  seq: number;
  left: number;
  top: number;
  width: number;
  height: number;
  cols?: number;
  rows?: number;
  layer?: number;
}

export interface PaneMapLayout {
  w: number;
  h: number;
  cells: PaneLayoutCell[];
}

export type PaneCellFit = '' | 'flat' | 'narrow' | 'tiny';

const fin = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

// True when panes is non-empty and every pane carries finite left/top/width/height, so a map can be
// drawn. When false, callers fall back to the flat pane list.
export function hasGeometry(panes: unknown): panes is PaneGeometry[] {
  return Array.isArray(panes) && panes.length > 0 &&
    panes.every((pane) => pane !== null && typeof pane === 'object' && !Array.isArray(pane)
      && typeof pane.id === 'string'
      && fin(pane.left) && fin(pane.top) && fin(pane.width) && fin(pane.height));
}

// A pane has an independently movable WIDTH only when one of its vertical edges meets another pane
// over a non-empty row range. Pure top/bottom stacks share the window width, so showing an x-stepper
// there would be a control that tmux cannot meaningfully apply. Accept a 0/1-cell gap because fixtures
// may omit tmux's one-cell border while live pane coordinates include it.
export function canResizePaneWidth(
  panes: readonly PaneLayoutSource[] | null | undefined,
  paneId: string,
): boolean {
  if (!hasGeometry(panes) || panes.length < 2) return false;
  const target = panes.find((pane) => pane.id === paneId);
  if (!target) return false;
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  return panes.some((pane) => {
    if (pane.id === paneId) return false;
    const overlapsRows = Math.min(bottom, pane.top + pane.height) > Math.max(target.top, pane.top);
    if (!overlapsRows) return false;
    const paneRight = pane.left + pane.width;
    return Math.abs(pane.left - right) <= 1 || Math.abs(target.left - paneRight) <= 1;
  });
}

// A pane's HEIGHT can change only when it shares a horizontal split boundary with a sibling.
// Pure side-by-side panes share the window height, so an independent height control would not work.
export function canResizePaneHeight(
  panes: readonly PaneLayoutSource[] | null | undefined,
  paneId: string,
): boolean {
  if (!hasGeometry(panes) || panes.length < 2) return false;
  const target = panes.find((pane) => pane.id === paneId);
  if (!target) return false;
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  return panes.some((pane) => {
    if (pane.id === paneId) return false;
    const overlapsColumns = Math.min(right, pane.left + pane.width) > Math.max(target.left, pane.left);
    if (!overlapsColumns) return false;
    const paneBottom = pane.top + pane.height;
    return Math.abs(pane.top - bottom) <= 1 || Math.abs(target.top - paneBottom) <= 1;
  });
}

const uniqSorted = (numbers: readonly number[]): number[] => [...new Set(numbers)].sort((a, b) => a - b);

// Split lines along one axis → equal pixel tracks. A track is a BORDER SEAM when it's ≤1 cell and no
// pane exactly fills it (tmux's 1-cell pane border); a seam gets a fixed hairline. Every other track
// gets an EQUAL share of the remaining length — that's the "binary division" simplification: real cell
// sizes are ignored, only the split structure is kept. `spans` are the panes' [start,end] extents on
// this axis. Returns [{ at }] prefix offsets: a pane spanning edges[i]..edges[j] gets left=out[i].at,
// width=out[j].at-out[i].at.
function trackOffsets(edges: readonly number[], spans: readonly (readonly [number, number])[], inner: number): { at: number }[] {
  const seams: boolean[] = [];
  for (let i = 0; i < edges.length - 1; i += 1) {
    const a = edges[i];
    const b = edges[i + 1];
    if (a === undefined || b === undefined) continue;
    const isPane = spans.some(([s, e]) => s === a && e === b);
    seams.push(b - a <= 1 && !isPane);
  }
  const realCount = seams.filter((s) => !s).length;
  const each = realCount > 0 ? (inner - seams.filter(Boolean).length * SEAM) / realCount : inner;
  const offsets = [{ at: 0 }];
  let acc = 0;
  for (let i = 0; i < seams.length; i += 1) {
    acc += seams[i] ? SEAM : each;
    offsets.push({ at: acc });
  }
  return offsets;
}

type PaneRect = Pick<PaneGeometry, 'left' | 'top' | 'width' | 'height'>;

function schematicLayout(rects: readonly PaneRect[], panes: readonly PaneLayoutSource[]): PaneMapLayout | null {
  const totalCols = Math.max(...rects.map((p) => p.left + p.width));
  const totalRows = Math.max(...rects.map((p) => p.top + p.height));
  if (totalCols <= 0 || totalRows <= 0) return null;

  const xs = uniqSorted(rects.flatMap((p) => [p.left, p.left + p.width]));
  const ys = uniqSorted(rects.flatMap((p) => [p.top, p.top + p.height]));
  const xSpans = rects.map((pane): [number, number] => [pane.left, pane.left + pane.width]);
  const ySpans = rects.map((pane): [number, number] => [pane.top, pane.top + pane.height]);
  const xOff = trackOffsets(xs, xSpans, MAP_W - MAP_PAD * 2);
  const yOff = trackOffsets(ys, ySpans, MAP_H - MAP_PAD * 2);

  const cells = rects.map((rect, seq) => {
    const pane = panes[seq]!;
    const x0 = xOff[xs.indexOf(rect.left)]?.at ?? 0;
    const x1 = xOff[xs.indexOf(rect.left + rect.width)]?.at ?? x0;
    const y0 = yOff[ys.indexOf(rect.top)]?.at ?? 0;
    const y1 = yOff[ys.indexOf(rect.top + rect.height)]?.at ?? y0;
    return {
      id: pane.id, active: !!pane.active,
      ...(pane.command !== undefined ? { command: pane.command } : {}),
      ...(pane.layout ? { layer: pane.layout.layer } : {}),
      seq,
      left: x0, top: y0, width: x1 - x0, height: y1 - y0,
      ...(fin(pane.width) && fin(pane.height) ? { cols: pane.width, rows: pane.height } : {}),
    };
  });
  return { w: MAP_W, h: MAP_H, cells };
}

// Rex adjacent edges share a coordinate. Number the distinct edges, merging only float noise.
function normalizedEdgeIndices(spans: readonly [number, number][]): Map<number, number> {
  const edges = uniqSorted(spans.flat());
  const tolerance = Math.min(1e-9, ...spans.map(([start, end]) => (end - start) / 2));
  const indices = new Map<number, number>();
  let index = 0;
  let start = edges[0] ?? 0;
  for (const edge of edges) {
    if (edge - start > tolerance) {
      index++;
      start = edge;
    }
    indices.set(edge, index);
  }
  return indices;
}

function rexTiledRects(layouts: readonly NormalizedPaneLayout[]): PaneRect[] {
  const xs = normalizedEdgeIndices(layouts.map(({ x, width }) => [x, x + width]));
  const ys = normalizedEdgeIndices(layouts.map(({ y, height }) => [y, y + height]));
  // Give each track two synthetic cells with a one-cell border, as in the tmux pane map.
  return layouts.map(({ x, y, width, height }) => {
    const left = xs.get(x)! * 3;
    const top = ys.get(y)! * 3;
    return { left, top, width: xs.get(x + width)! * 3 - 1 - left, height: ys.get(y + height)! * 3 - 1 - top };
  });
}

// The fixed tiled mosaic uses actual terminal columns and rows as tile metadata.
export function paneLayout(panes: readonly PaneLayoutSource[] | null | undefined): PaneMapLayout | null {
  if (panes?.length && panes.every((pane) => pane.layout !== undefined)) {
    const layouts = panes.map(pane => pane.layout!);
    if (layouts.every(layout => layout.layer === 0)) {
      const rects = rexTiledRects(layouts);
      return rects.every(rect => rect.width > 0 && rect.height > 0) ? schematicLayout(rects, panes) : null;
    }
    const innerWidth = MAP_W - MAP_PAD * 2;
    const innerHeight = MAP_H - MAP_PAD * 2;
    const cells = panes.map(({ id, active, layout }, seq) => {
      const { x, y, width, height, layer } = layout!;
      return { id, seq, active: !!active, layer, left: x * innerWidth, top: y * innerHeight,
        width: width * innerWidth, height: height * innerHeight };
    });
    return { w: MAP_W, h: MAP_H, cells };
  }
  return hasGeometry(panes) ? schematicLayout(panes, panes) : null;
}

// Classify one pixel-sized cell (a paneLayout cell) so the component can degrade content for cramped
// cells (only happens with many panes now): '' (full), 'flat' (short → seq + command on one row),
// 'narrow' (thin → seq only), 'tiny'.
export function cellFit(cell: Pick<PaneLayoutCell, 'width' | 'height'>): PaneCellFit {
  const narrow = cell.width < NARROW_PX;
  const flat = cell.height < FLAT_PX;
  if (narrow && flat) return 'tiny';
  if (narrow) return 'narrow';
  if (flat) return 'flat';
  return '';
}
