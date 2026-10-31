import {useEffect, useMemo, useRef} from 'react';
import {getPanes} from '../api.js';
import type {TmuxPane, TmuxWindow} from '../api.js';
import {usePollingLoop} from './usePollingLoop.js';

export const navigationStructure = (window: TmuxWindow): string => JSON.stringify([
  window.id, window.name, window.panes, window.activePaneId, window.width, window.height,
  window.paneList?.map(pane => [pane.id, pane.command, pane.index, pane.active, pane.left, pane.top, pane.width, pane.height]),
]);
const identity = (panes: readonly TmuxPane[]): string => JSON.stringify(panes.map(pane => [
  pane.id, Object.hasOwn(pane, 'agent'), pane.agent, pane.agentIdentityPending,
]));

// Do not install topology from a process probe. Only identity fields of the same existing panes may change.
export function mergeNavigationIdentity<T extends TmuxPane>(
  current: readonly T[], expected: readonly TmuxPane[], fresh: readonly TmuxPane[],
): T[] | null {
  if (identity(current) !== identity(expected) || current.length !== expected.length || fresh.length !== expected.length) return null;
  const probes = new Map(fresh.map(pane => [pane.id, pane]));
  if (expected.some((pane, index) => pane.id !== current[index]?.id || pane.command !== current[index]?.command
    || !probes.has(pane.id) || (pane.command !== undefined && probes.get(pane.id)?.command !== pane.command))) return null;
  let changed = false;
  const next = current.map(pane => {
    const probe = probes.get(pane.id)!;
    if (!probe.agentIdentityPending && probe.agent !== null && typeof probe.agent !== 'string') return pane;
    const updated = {...pane};
    delete updated.agentIdentityPending;
    if (probe.agentIdentityPending) {
      delete updated.agent;
      updated.agentIdentityPending = true;
    } else updated.agent = probe.agent!;
    if (identity([updated]) === identity([pane])) return pane;
    changed = true;
    return updated;
  });
  return changed ? next : null;
}

// Only background navigation reads share these two slots. Selected-window reads use getPanes directly.
let backgroundReads = 0;
const waitingReads: Array<() => void> = [];
async function readBackgroundPanes(windowId: string, valid: () => boolean): Promise<TmuxPane[] | null> {
  await new Promise<void>(resolve => {
    const enter = (): void => { backgroundReads += 1; resolve(); };
    if (backgroundReads < 2) enter(); else waitingReads.push(enter);
  });
  try { return valid() ? await getPanes(windowId) : null; }
  finally { backgroundReads -= 1; waitingReads.shift()?.(); }
}

interface Options {
  windows: readonly TmuxWindow[];
  enabled: boolean;
  scope: string;
  refreshKey?: unknown;
  repeat?: boolean;
  onIdentity: (expected: TmuxWindow, fresh: TmuxPane[]) => void;
}

// Reuse the normal pane endpoint's identity in-flight coalescing. No second identity cache or UI state.
export function useNavigationIdentityRefresh({windows, enabled, scope, refreshKey = null, repeat = true, onIdentity}: Options): void {
  const structure = JSON.stringify(windows.map(navigationStructure));
  // A routine refresh must not restart a slow unchanged batch at its first two windows.
  const owner = useMemo(() => ({}), [enabled, scope, structure]);
  const ownerRef = useRef<object | null>(owner);
  const onIdentityRef = useRef(onIdentity);
  const inFlightRef = useRef<{owner: object; epoch: number; promise: Promise<void>} | null>(null);
  const visibilityEpochRef = useRef(0);
  ownerRef.current = owner;
  onIdentityRef.current = onIdentity;
  useEffect(() => () => { if (ownerRef.current === owner) ownerRef.current = null; }, [owner]);
  // Per-window publication happens before the batch settles, so retain the polling loop's wake guard.
  useEffect(() => {
    const invalidate = (): void => { visibilityEpochRef.current += 1; };
    document.addEventListener('visibilitychange', invalidate);
    window.addEventListener('pageshow', invalidate);
    window.addEventListener('focus', invalidate);
    window.addEventListener('online', invalidate);
    return () => {
      document.removeEventListener('visibilitychange', invalidate);
      window.removeEventListener('pageshow', invalidate);
      window.removeEventListener('focus', invalidate);
      window.removeEventListener('online', invalidate);
    };
  }, []);
  usePollingLoop({
    fetch: async () => {
      const epoch = visibilityEpochRef.current;
      const before = inFlightRef.current;
      if (before) {
        await before.promise;
        if (before.owner === owner && before.epoch === epoch) return;
        if (inFlightRef.current) { await inFlightRef.current.promise; return; }
      }
      const valid = (): boolean => ownerRef.current === owner && visibilityEpochRef.current === epoch && !document.hidden;
      if (!valid()) return;
      const targets = windows.filter(window => window.paneList?.length && window.paneList.length === window.panes)
        .map(window => ({...window, paneList: window.paneList!.map(pane => ({...pane}))}));
      let index = 0;
      const worker = async (): Promise<void> => {
        while (valid() && index < targets.length) {
          const expected = targets[index++]!;
          try {
            const fresh = await readBackgroundPanes(expected.id, valid);
            if (fresh && valid()) onIdentityRef.current(expected, fresh);
          } catch { /* Unknown/failed reads retry on the next existing refresh. */ }
        }
      };
      const promise = Promise.all([worker(), worker()]).then(() => {}).finally(() => {
        if (inFlightRef.current?.promise === promise) inFlightRef.current = null;
      });
      inFlightRef.current = {owner, epoch, promise};
      await promise;
    },
    apply: () => {},
    intervalMs: 5_000,
    enabled,
    deps: [owner, refreshKey],
    repeat,
  });
}
