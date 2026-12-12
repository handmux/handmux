import { useEffect, useMemo, useRef } from 'react';
import {
  createOverlayStackEntry,
  overlayStackSize,
  registerOverlayStackEntry,
  removeOverlayStackEntry,
  subscribeOverlayStack,
  topOverlayStackEntry,
  type OverlayStackEntry,
} from '../overlays/overlayStack.js';
import { useEscapeLayer } from './useEscapeLayer.js';

let popListenerInstalled = false;
const handledPops = new WeakSet<PopStateEvent>();
// Exit protection must not interpret an asynchronous layer cleanup as a root Back.
export const historyPopHandled = (event: PopStateEvent): boolean => handledPops.has(event);
let ignoredPops = 0;
// Keep parent links until the asynchronous cleanup pop arrives. A Sheet and its open Dropdown may
// unmount together; the child pop must then continue through the already-removed parent's entry.
const historyParents = new Map<number, number | null>();
// Registry ids are positive; every custom owner's physical level needs its own identity, including
// two consecutive levels belonging to the same owner. Sharing the owner's id would create a self-loop.
let nextCustomHistoryId = -1;
const pruneCustomHistory = (): void => {
  const state = window.history.state;
  let current: number | null = typeof state?.overlayId === 'number' ? state.overlayId : null;
  // A fresh external navigation has not joined our chain yet. It cannot prove which ancestors left.
  if (current === null && !state?.exitRoot && !state?.exitGuard) return;
  const ancestors = new Set<number>();
  while (current !== null && !ancestors.has(current)) {
    ancestors.add(current);
    current = historyParents.get(current) ?? null;
  }
  for (const id of historyParents.keys()) {
    if (id < 0 && !ancestors.has(id)) historyParents.delete(id);
  }
};
const pushCustomHistory = (commit: () => void): void => {
  const parentId: unknown = window.history.state?.overlayId;
  commit();
  const id = nextCustomHistoryId--;
  historyParents.set(id, typeof parentId === 'number' ? parentId : null);
  // Preserve the tool's state flags and URL. Callers still own exactly one push and their UI depth.
  window.history.replaceState({ ...window.history.state, overlayId: id }, '');
  pruneCustomHistory();
};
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
const onPopState = (event: PopStateEvent): void => {
  pruneCustomHistory();
  const cleanupPop = consumedHistoryIds.size > 0 || unwindInFlight;
  if (cleanupPop || ignoredPops > 0) handledPops.add(event);
  unwindInFlight = false;
  for (const id of consumedHistoryIds) historyParents.delete(id);
  consumedHistoryIds.clear();
  if (ignoredPops > 0) {
    ignoredPops -= 1;
    if (!advanceCleanup()) flushHistoryPushes();
    return;
  }
  const top = topOverlayStackEntry('history');
  const landedId: unknown = window.history.state?.overlayId;
  if (!cleanupPop && top && typeof landedId === 'number' && closedHistoryIds.has(landedId)) {
    // The user's Back consumed the last level of a still-open tool above a retired page. Deliver
    // that ONE tool Back before skipping the retired page; the resulting cleanup pop is suppressed.
    handledPops.add(event);
    top.invoke();
    if (!advanceCleanup()) flushHistoryPushes();
    return;
  }
  if (advanceCleanup()) { handledPops.add(event); return; }
  if (cleanupPop) { flushHistoryPushes(); return; }
  if (top) { handledPops.add(event); top.invoke(); }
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
      if (!historyBusy()) { pushCustomHistory(commit); return; }
      const key = Symbol('history-push');
      pending.current.push(key);
      pendingHistoryPushes.set(key, () => {
        pending.current = pending.current.filter(value => value !== key);
        if (live.current) pushCustomHistory(commit);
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
// `page` is a fixed option for this hook instance: it registers below overlays, does not own input
// focus, and waits for existing overlay history to finish before pushing its single entry.
export function useBackButton(active: boolean, onClose: () => void, page = false, isLocked?: () => boolean): void {
  const callback = useRef(onClose);
  const locked = useRef(isLocked);
  const restoreHistory = useRef<(() => void) | null>(null);
  const layer = useRef<OverlayStackEntry | null>(null);
  callback.current = onClose;
  locked.current = isLocked;
  if (!layer.current) {
    layer.current = createOverlayStackEntry('history', () => {
      if (locked.current?.()) restoreHistory.current?.();
      else callback.current();
    }, undefined, page);
  }
  // Modal Escape follows Back. A nonmodal page must leave Escape to terminal/draft input owners.
  useEscapeLayer(active && !page, () => {
    if (!locked.current?.()) window.history.back();
  }, layer.current.id);
  useEffect(() => {
    if (!active) return undefined;
    const entry = layer.current;
    if (!entry) return undefined;
    ensurePopListener();
    registerOverlayStackEntry(entry);
    let pushed = false;
    let disposed = false;
    let pageTimer: ReturnType<typeof setTimeout> | null = null;
    const push = (): void => {
      const parentId: unknown = window.history.state?.overlayId;
      if (parentId !== entry.id) historyParents.set(entry.id, typeof parentId === 'number' ? parentId : null);
      window.history.pushState({ overlay: true, overlayId: entry.id }, '');
      pushed = true;
    };
    restoreHistory.current = () => {
      // Let the exit guard schedule its own restoration before re-arming the overlay above it.
      setTimeout(() => {
        if (disposed || window.history.state?.overlayId === entry.id) return;
        // The browser consumed our entry. Re-arm outside popstate for Android WebViews.
        pendingHistoryPushes.set(entry.id, push);
        flushHistoryPushes();
      }, 0);
    };
    // A page may activate underneath an existing sheet. Keep its registry priority below overlays,
    // but defer its physical history entry until those overlays and their cleanup are gone. Registry
    // notifications fire before cleanup bookkeeping, so checks must never reenter push synchronously.
    const schedulePagePush = (): void => {
      if (disposed || pushed || pageTimer !== null) return;
      pageTimer = setTimeout(() => {
        pageTimer = null;
        if (disposed || pushed || topOverlayStackEntry('history') !== entry) return;
        if (historyBusy()) pendingHistoryPushes.set(entry.id, schedulePagePush);
        else push();
      }, 0);
    };
    const unsubscribe = page ? subscribeOverlayStack(schedulePagePush) : null;
    if (page) schedulePagePush();
    else if (historyBusy()) pendingHistoryPushes.set(entry.id, push);
    else push();
    return () => {
      disposed = true;
      restoreHistory.current = null;
      unsubscribe?.();
      if (pageTimer !== null) clearTimeout(pageTimer);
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
  }, [active, page]);
}
