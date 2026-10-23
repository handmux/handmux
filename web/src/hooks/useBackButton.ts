import { useEffect, useMemo, useRef } from 'react';
import {
  createOverlayStackEntry,
  overlayStackSize,
  registerOverlayStackEntry,
  removeOverlayStackEntry,
  topOverlayStackEntry,
  type OverlayStackEntry,
} from '../overlays/overlayStack.js';
import { useEscapeLayer } from './useEscapeLayer.js';

let popListenerInstalled = false;
let ignoredPops = 0;
// Keep parent links until the asynchronous cleanup pop arrives. A Sheet and its open Dropdown may
// unmount together; the child pop must then continue through the already-removed parent's entry.
const historyParents = new Map<number, number | null>();
const closedHistoryIds = new Set<number>();
const consumedHistoryIds = new Set<number>();
// Finish cleanup before pushing another entry. A rapid reopen must not cancel the traversal
// and strand the old entry or its pop suppression.
const pendingHistoryPushes = new Map<number | symbol, () => void>();
let pendingUnwindDepth = 0;
let unwindInFlight = false;
let cleanupScheduled = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
const historyBusy = (): boolean => consumedHistoryIds.size > 0 || unwindInFlight
  || pendingUnwindDepth > 0 || cleanupScheduled || pushTimer !== null;
const flushHistoryPushes = (): void => {
  if (!pendingHistoryPushes.size || pushTimer !== null) return;
  // Existing custom owners deliberately never push inside popstate (Android WebView contract).
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (historyBusy()) return;
    for (const [key, push] of pendingHistoryPushes) { pendingHistoryPushes.delete(key); push(); }
  }, 0);
};

const consumeClosedHistory = (): boolean => {
  const id: unknown = window.history.state?.overlayId;
  if (typeof id !== 'number' || !closedHistoryIds.delete(id)) return false;
  consumedHistoryIds.add(id);
  if (overlayStackSize('history') > 0) ignoredPops += 1;
  window.history.back();
  return true;
};

const advanceCleanup = (): boolean => {
  if (consumedHistoryIds.size > 0 || unwindInFlight) return true;
  if (consumeClosedHistory()) return true;
  if (pendingUnwindDepth > 0) {
    const depth = pendingUnwindDepth;
    pendingUnwindDepth = 0; unwindInFlight = true;
    if (overlayStackSize('history') > 0) ignoredPops += 1;
    window.history.go(-depth);
    return true;
  }
  return false;
};

// One Back/popstate must close only the visually topmost history-backed layer. Individual popstate
// listeners broadcast the same event to every open modal, which made nested sheets collapse together.
const onPopState = (): void => {
  const cleanupPop = consumedHistoryIds.size > 0 || unwindInFlight;
  unwindInFlight = false;
  for (const id of consumedHistoryIds) historyParents.delete(id);
  consumedHistoryIds.clear();
  if (ignoredPops > 0) {
    ignoredPops -= 1;
    if (!advanceCleanup()) flushHistoryPushes();
    return;
  }
  if (advanceCleanup()) return;
  if (cleanupPop) { flushHistoryPushes(); return; }
  topOverlayStackEntry('history')?.invoke();
};

const ensurePopListener = (): void => {
  if (popListenerInstalled) return;
  window.addEventListener('popstate', onPopState, true);
  popListenerInstalled = true;
};

const removeHistoryLayer = (layer: OverlayStackEntry): void => {
  removeOverlayStackEntry(layer);
  // With no parent left there is nothing an old cleanup pop could accidentally close. Dropping stale
  // suppression also prevents a boundary no-op history.back() from affecting a later, unrelated overlay.
  if (overlayStackSize('history') === 0) ignoredPops = 0;
};

// Register a history level whose push/pop bookkeeping is owned by the caller (FileManager, Git,
// notifications, etc.). Sharing the same registry with useBackButton lets a custom multi-level sheet
// sit above Settings without Settings intercepting the sheet's Back event.
export interface HistoryLayerControls {
  push: (commit: () => void) => void;
  unwind: (depth: number) => void;
}

export function useHistoryLayer(active: boolean, onBack: () => void): HistoryLayerControls {
  const callback = useRef(onBack);
  const layer = useRef<OverlayStackEntry | null>(null);
  const pending = useRef<symbol[]>([]);
  const live = useRef(active);
  callback.current = onBack;
  const controls = useMemo<HistoryLayerControls>(() => ({
    push(commit) {
      if (!live.current) return;
      if (!historyBusy()) { commit(); return; }
      const key = Symbol('history-push');
      pending.current.push(key);
      pendingHistoryPushes.set(key, () => {
        pending.current = pending.current.filter(value => value !== key);
        if (live.current) commit();
      });
    },
    unwind(depth) {
      let remaining = depth;
      while (remaining > 0 && pending.current.length) {
        pendingHistoryPushes.delete(pending.current.pop()!); remaining -= 1;
      }
      unwindHistory(remaining);
    },
  }), []);
  if (!layer.current) {
    layer.current = createOverlayStackEntry('history', () => callback.current());
  }
  useEscapeLayer(active, () => window.history.back(), layer.current.id);
  useEffect(() => {
    if (!active) return undefined;
    const entry = layer.current;
    if (!entry) return undefined;
    live.current = true;
    ensurePopListener();
    registerOverlayStackEntry(entry);
    return () => { live.current = false; removeHistoryLayer(entry); };
  }, [active]);
  return controls;
}

// A custom multi-level owner is closing by an on-screen control and must drop all history entries it
// still owns. If another registered layer sits underneath, swallow the resulting popstate so cleanup
// cannot accidentally close that parent.
export function unwindHistory(depth: number): void {
  if (depth <= 0) return;
  pendingUnwindDepth += depth;
  if (cleanupScheduled) return;
  cleanupScheduled = true;
  // Parent cleanup may run before its child. Retire all ordinary layers before unwinding custom depth.
  queueMicrotask(() => {
    cleanupScheduled = false;
    if (!advanceCleanup()) flushHistoryPushes();
  });
}

// While `active`, make the hardware/browser Back button close the overlay instead of leaving the
// page (on mobile, Back would otherwise exit the app). We push ONE history entry when `active` turns
// on; pressing Back pops it and fires popstate → onClose. If the overlay is dismissed by other means
// (a ▾/close button), we consume that pushed entry on cleanup so history stays balanced — otherwise
// the next Back would just silently undo our phantom entry.
//
// onClose is held in a ref so an unstable inline callback doesn't re-run the effect (which would
// pile up history entries); the effect depends only on `active`.
export function useBackButton(active: boolean, onClose: () => void): void {
  const callback = useRef(onClose);
  const layer = useRef<OverlayStackEntry | null>(null);
  callback.current = onClose;
  if (!layer.current) {
    layer.current = createOverlayStackEntry('history', () => callback.current());
  }
  // Route Escape through browser Back as well. That keeps the history entry balanced and makes
  // keyboard and mobile hardware Back follow the exact same close path.
  useEscapeLayer(active, () => window.history.back(), layer.current.id);
  useEffect(() => {
    if (!active) return undefined;
    const entry = layer.current;
    if (!entry) return undefined;
    ensurePopListener();
    registerOverlayStackEntry(entry);
    let pushed = false;
    const push = (): void => {
      const parentId: unknown = window.history.state?.overlayId;
      if (parentId !== entry.id) historyParents.set(entry.id, typeof parentId === 'number' ? parentId : null);
      window.history.pushState({ overlay: true, overlayId: entry.id }, '');
      pushed = true;
    };
    if (historyBusy()) pendingHistoryPushes.set(entry.id, push);
    else push();
    return () => {
      removeHistoryLayer(entry);
      pendingHistoryPushes.delete(entry.id);
      if (!pushed) return;
      // Only retire an entry still on the current history chain. Real Back already consumed it.
      let current: number | null = typeof window.history.state?.overlayId === 'number' ? window.history.state.overlayId : null;
      const visited = new Set<number>();
      while (current !== null && !visited.has(current)) {
        visited.add(current);
        if (current === entry.id) { closedHistoryIds.add(entry.id); break; }
        current = historyParents.get(current) ?? null;
      }
      if (!closedHistoryIds.has(entry.id)) historyParents.delete(entry.id);
      advanceCleanup();
    };
  }, [active]);
}
