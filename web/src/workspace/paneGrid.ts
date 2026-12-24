import type { PaneGridRestore, PaneResizeAxis, PaneSplitRestore } from '../../../server/src/terminalBackendProtocol.js';
import type { HostPane } from './types.js';

export function rememberRexGrid(previous: PaneGridRestore | null, change: PaneGridRestore): PaneGridRestore | null {
  const oldDividers = new Map(previous?.dividers.map(divider => [divider.id, divider]));
  const sizeKey = (size: PaneGridRestore['sizes'][number]) => size.block + ':' + size.axis;
  const oldSizes = new Map(previous?.sizes.map(size => [sizeKey(size), size]));
  const oldLayout = new Map(previous?.layout.map(divider => [divider.id, divider]));
  const previousRatios = new Map(change.dividers.map(divider => [divider.id, divider.ratio]));
  const layoutChanged = change.layout.some(divider => {
    const prior = oldLayout.get(divider.id);
    return prior && (prior.signature !== divider.signature
      || Math.abs(prior.ratio - (previousRatios.get(divider.id) ?? divider.ratio)) >= 1e-9);
  }) || change.sizes.some(size => {
    const prior = oldSizes.get(sizeKey(size));
    return prior && prior.expectedSize !== size.size;
  });
  if (layoutChanged) {
    oldDividers.clear();
    oldSizes.clear();
    oldLayout.clear();
  }
  for (const divider of change.layout) oldLayout.set(divider.id, divider);
  for (const divider of change.dividers) {
    oldDividers.set(divider.id, { ...divider, ratio: oldDividers.get(divider.id)?.ratio ?? divider.ratio });
  }
  for (const size of change.sizes) {
    const key = sizeKey(size);
    oldSizes.set(key, { ...size, size: oldSizes.get(key)?.size ?? size.size });
  }
  const dividers = [...oldDividers.values()];
  const sizes = [...oldSizes.values()];
  return dividers.some(divider => Math.abs(divider.expectedRatio - divider.ratio) >= 1e-9)
    || sizes.some(size => size.expectedSize !== size.size) ? { dividers, sizes, layout: [...oldLayout.values()] } : null;
}

export function rexGridRestoreChanged(restore: PaneGridRestore, panes: readonly HostPane[]) {
  const ratios = new Map<string, number>();
  const dimensions = new Map(panes.map(pane => ['block:' + pane.id.split(':').at(-1), pane]));
  for (const pane of panes) {
    for (const split of Object.values(pane.splitRatios ?? {})) {
      if (split) ratios.set(split.id, split.beforeRatio);
    }
  }
  return restore.dividers.some(divider => {
    const ratio = ratios.get(divider.id);
    return ratio === undefined || Math.abs(ratio - divider.expectedRatio) >= 1e-9;
  }) || restore.sizes.some(size => {
    const pane = dimensions.get(size.block);
    return !pane || (pane[size.axis] !== undefined && pane[size.axis] !== size.expectedSize);
  });
}

export const paneSizeAxes = ['width', 'height'] as const;

export function rexGridSplit(pane: HostPane | undefined, axis: PaneResizeAxis) {
  const size = pane?.[axis];
  return typeof size === 'number' && Number.isFinite(size) ? pane?.splitRatios?.[axis] : undefined;
}

export function rexPaneSizeOwners(panes: readonly HostPane[], pane: HostPane | undefined, restore: readonly PaneSplitRestore[] = []) {
  const dividers = new Set(restore.map(change => change.id));
  for (const axis of paneSizeAxes) {
    const split = rexGridSplit(pane, axis);
    if (split) dividers.add(split.id);
  }
  const owners = new Set<string | undefined>();
  for (const candidate of panes) {
    const owner = candidate.splitSizeOwner;
    if (owner?.dividerIds.some(id => dividers.has(id))) owners.add(owner.label);
  }
  return owners;
}
