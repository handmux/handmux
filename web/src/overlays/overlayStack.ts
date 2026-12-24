export type OverlayStackChannel = 'escape' | 'history';

export interface OverlayStackEntry {
  readonly id: number;
  readonly channel: OverlayStackChannel;
  readonly invoke: () => void;
  readonly page?: boolean;
  readonly preserveInput?: boolean;
}

let nextOverlayId = 1;
const overlayStack: OverlayStackEntry[] = [];
const subscribers = new Set<() => void>();

function emitOverlayStackChange(): void {
  for (const subscriber of subscribers) subscriber();
}

export function createOverlayStackEntry(
  channel: OverlayStackChannel,
  invoke: () => void,
  id = nextOverlayId++,
  page = false,
): OverlayStackEntry {
  return page ? { id, channel, invoke, page: true } : { id, channel, invoke };
}

export function removeOverlayStackEntry(entry: OverlayStackEntry): void {
  const index = overlayStack.lastIndexOf(entry);
  if (index < 0) return;
  overlayStack.splice(index, 1);
  emitOverlayStackChange();
}

export function registerOverlayStackEntry(entry: OverlayStackEntry): () => void {
  const existing = overlayStack.lastIndexOf(entry);
  if (existing >= 0) overlayStack.splice(existing, 1);
  // A page is a logical parent even when an already open Drawer survives a perspective switch.
  const firstOverlay = entry.page ? overlayStack.findIndex(row => !row.page) : -1;
  if (firstOverlay >= 0) overlayStack.splice(firstOverlay, 0, entry);
  else overlayStack.push(entry);
  emitOverlayStackChange();
  return () => removeOverlayStackEntry(entry);
}

export function topOverlayStackEntry(channel: OverlayStackChannel): OverlayStackEntry | null {
  for (let index = overlayStack.length - 1; index >= 0; index -= 1) {
    const entry = overlayStack[index];
    if (entry?.channel === channel) return entry;
  }
  return null;
}

export function overlayStackSize(channel: OverlayStackChannel): number {
  let count = 0;
  for (const entry of overlayStack) if (entry.channel === channel) count += 1;
  return count;
}

export function overlayStackActive(): boolean {
  return overlayStack.some(entry => !entry.page);
}

// Hover previews own Escape like other overlays but leave the underlying editor active.
export function overlayStackOwnsInput(): boolean {
  return overlayStack.some(entry => !entry.page && !entry.preserveInput);
}

export function subscribeOverlayStack(subscriber: () => void): () => void {
  subscribers.add(subscriber);
  return () => subscribers.delete(subscriber);
}
