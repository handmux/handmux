import { hasGeometry, type NormalizedPaneLayout } from '../../paneLayout.js';
import type { HostPane } from '../../workspace/types.js';

type Axis = 'width' | 'height';
export interface Cell extends NormalizedPaneLayout { pane: HostPane }
export interface Divider {
  axis: Axis;
  position: number;
  start: number;
  end: number;
  center: number;
  pane: string;
  size: number;
  units: number;
  locked: boolean;
  id?: string;
}
export type ResizeIntent = { pane: string; axis: Axis } & ({ size: number } | { id: string; delta: number });

export function resizeIntent(split: Divider, fraction: number): ResizeIntent | null {
  if (split.locked || !Number.isFinite(fraction)) return null;
  const {pane,axis,size,id} = split;
  const delta = Math.round((fraction - split.position) * split.units + 1e-8);
  if (id) return delta ? {pane,axis,id,delta} : null;
  const next = Math.min(500, Math.max(axis === 'width' ? 20 : 5, size + delta));
  return next === size || (next - size) * delta <= 0 ? null : {pane,axis,size:next};
}

// Unlike the mobile selection map, these coordinates preserve the real proportions.
// Assign half a tmux border to each neighbour so every pair shares an exact seam.
export function desktopGeometry(panes: readonly HostPane[]): { cells: Cell[]; dividers: Divider[] } {
  const tiled = panes.every(p => !!p.layout);
  const measured = hasGeometry(panes);
  if (!tiled && !measured) return {
    cells: panes.map((pane,i) => ({pane, x: i / panes.length, y:0, width:1 / panes.length, height:1, layer:0})),
    dividers: [],
  };
  const cols = Math.max(1, ...panes.map(p => (p.left ?? 0) + (p.width ?? 0)));
  const rows = Math.max(1, ...panes.map(p => (p.top ?? 0) + (p.height ?? 0)));
  const cells = panes.map((pane): Cell => {
    if (tiled) return { pane, ...pane.layout! };
    const left = pane.left!, top = pane.top!;
    const right = left + pane.width!, bottom = top + pane.height!;
    const x = Math.max(0,left - .5) / cols, y = Math.max(0,top - .5) / rows;
    return {pane, x, y, width: Math.min(cols,right + .5) / cols - x,
      height: Math.min(rows,bottom + .5) / rows - y, layer:0};
  });
  const dividers: Divider[] = [];
  for (const axis of ['width','height'] as const) {
    const startKey = axis === 'width' ? 'x' : 'y';
    const cross = axis === 'width' ? 'y' : 'x';
    const span = axis === 'width' ? 'height' : 'width';
    // Visit tmux neighbours along each pane edge in order so contiguous
    // segments can join even when list-panes returns the lower one first.
    const neighbours = tiled ? cells : [...cells].sort((a,b) => a[startKey] - b[startKey] || a[cross] - b[cross]);
    const overlaps = (a: Cell, b: Cell) => a[cross] < b[cross] + b[span] - 1e-8 && b[cross] < a[cross] + a[span] - 1e-8;
    for (const a of cells) for (const b of neighbours) {
      const position = a[startKey] + a[axis];
      if (a === b || a.layer !== b.layer || Math.abs(position - b[startKey]) > 1e-8) continue;
      const start = Math.max(a[cross], b[cross]), end = Math.min(a[cross] + a[span], b[cross] + b[span]);
      if (end - start < 1e-8) continue;
      const base = {axis,position,start,end};
      if (!tiled) {
        const units = axis === 'width' ? cols : rows;
        // For a nested group on the left/top, try the widest adjacent leaf.
        // Trace crossed edges backwards to check it spans the whole group.
        if (a[span] < b[span] - 1e-8) {
          const leading = neighbours.filter(cell => Math.abs(cell[startKey] + cell[axis] - position) < 1e-8
            && cell[cross] >= b[cross] - 1e-8 && cell[cross] + cell[span] <= b[cross] + b[span] + 1e-8);
          const owner = leading[0];
          if (owner && Math.abs(leading.reduce((sum, cell) => sum + cell[span], 0) - b[span]) < 1e-8) {
            if (a !== owner) continue;
            base.start = b[cross];
            base.end = b[cross] + b[span];
            let near = a[startKey];
            for (let i = neighbours.length - 1; i >= 0; i--) {
              const cell = neighbours[i]!;
              if (cell[startKey] < near - 1e-8 && cell[startKey] + cell[axis] > near + 1e-8 && overlaps(cell,b)) {
                near = cell[startKey];
              }
            }
            if (near < a[startKey] - 1e-8) {
              // All leading leaves resize inner splits. Only the last pane
              // can move its preceding edge with tmux resize-pane.
              if (b[startKey] + b[axis] < 1 - 1e-8) continue;
              dividers.push({...base,center:(near + 1) / 2,pane:b.pane.id,size:b.pane[axis]!,units:-units,locked:false});
              continue;
            }
          }
        }
        // A shorter neighbour can be just one leaf of a nested split. Extend
        // past every edge crossed by another leaf along this pane's span,
        // stopping at the first boundary that spans the whole group.
        let far = b[startKey] + b[axis];
        for (const cell of neighbours) {
          if (cell[startKey] >= far - 1e-8) break;
          if (!overlaps(cell,a)) continue;
          far = Math.max(far, cell[startKey] + cell[axis]);
        }
        const center = (a[startKey] + far) / 2;
        dividers.push({...base,center,pane:a.pane.id,size:a.pane[axis]!,units,locked:false});
        continue;
      }
      // Rex reports terminal dimensions separately from fractional layout. The
      // grid API scales changes in character units on the selected side.
      const left = a.pane.splitRatios?.[axis], right = b.pane.splitRatios?.[axis];
      // Each leaf exposes only its nearest same-axis split. For A | (B | C),
      // A can prove ownership of the outer seam by its ratio or the left edge.
      // Never guess when both or neither side might own the border.
      const before = !!left && Math.abs(left.ratio - left.beforeRatio) < 1e-8
        && (a[startKey] < 1e-8 || Math.abs(left.ratio - .5) > 1e-8);
      const after = !!right && Math.abs(1 - right.ratio - right.beforeRatio) < 1e-8
        && (1 - b[startKey] - b[axis] < 1e-8 || Math.abs(right.ratio - .5) > 1e-8);
      const same = !!left && left.id === right?.id;
      if (!same && before === after) continue;
      const target = same ? (a.pane.renderable !== false && a.pane[axis] ? a : b) : before ? a : b;
      const divider = target.pane.splitRatios?.[axis], size = target.pane[axis];
      if (!divider || !size || target.pane.renderable === false) continue;
      const locked = panes.some(p => p.splitSizeOwner?.dividerIds.includes(divider.id));
      const units = (target === a ? 1 : -1) * size / target[axis];
      dividers.push({...base,pane:target.pane.id,id:divider.id,size,units,locked,
        center:position + (.5 - divider.beforeRatio) * target[axis] / divider.ratio});
    }
  }
  const joined: Divider[] = [];
  for (const split of dividers) {
    const existing = joined.find(row => row.pane === split.pane && row.axis === split.axis
      && row.center === split.center && Math.abs(row.end - split.start) < 1e-8);
    if (existing) existing.end = split.end;
    else joined.push(split);
  }
  return {cells,dividers:joined};
}
