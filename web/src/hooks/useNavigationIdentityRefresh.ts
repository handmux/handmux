import {useEffect, useMemo, useRef} from 'react';
import {getPanes} from '../api.js';
import type {TmuxPane, TmuxWindow} from '../api.js';
import type {AgentRunRef} from '../agentCatalog.js';
import {usePollingLoop} from './usePollingLoop.js';

export const navigationStructure = (window: TmuxWindow): string => JSON.stringify([
  window.id, window.name, window.panes, window.activePaneId, window.width, window.height,
  window.paneList?.map(pane => [pane.id, pane.command, pane.index, pane.active, pane.left, pane.top, pane.width, pane.height]),
]);
// A discovery signature is only an invalidation token; it never supplies a pane identity.
export const navigationIdentitySignal = (window: TmuxWindow, runs: readonly AgentRunRef[], loaded: boolean): string => JSON.stringify([
  window.paneList?.map(pane => [pane.id, pane.command]),
  loaded ? runs.filter(run => window.paneList?.some(pane => pane.id === run.paneId))
    .map(run => [run.paneId, run.agentId, run.runId, run.sessionId]).sort() : null,
]);
export interface NavigationIdentityConfirmation { window: TmuxWindow; signal: string }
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
  confirmationScope?: string;
  windowSessions?: Readonly<Record<string, string>>;
  targetWindowIds?: readonly string[];
  excludedWindowId?: string | null | undefined;
  confirmation?: NavigationIdentityConfirmation | undefined;
  runs?: readonly AgentRunRef[];
  runsLoaded?: boolean;
  refreshKey?: unknown;
  repeat?: boolean;
  onIdentity: (expected: TmuxWindow, fresh: TmuxPane[]) => void;
  onStructureMismatch?: (expected: TmuxWindow) => void;
}

// Reuse the normal pane endpoint's identity in-flight coalescing. No second identity cache or UI state.
export function useNavigationIdentityRefresh({windows, enabled, scope, confirmationScope = scope, windowSessions = {}, targetWindowIds, excludedWindowId = null, confirmation, runs = [], runsLoaded = false, refreshKey = null, repeat = true, onIdentity, onStructureMismatch}: Options): void {
  // Bookkeeping only: a run change invalidates a prior /panes confirmation, never supplies identity.
  const checked = useMemo(() => new Map<string, string>(), [confirmationScope]);
  const signalFor = (window: TmuxWindow): string => JSON.stringify([
    windowSessions[window.id] ?? null, navigationIdentitySignal(window, runs, runsLoaded),
  ]);
  // Only an accepted raw canonical read can acknowledge a run signal. Structural/inconclusive
  // merges may allocate new arrays with inherited identity, and are not confirmation evidence.
  useEffect(() => {
    const window = confirmation?.window;
    if (window && window.paneList?.length === window.panes
      && confirmation.signal === navigationIdentitySignal(window, runs, runsLoaded)
      && window.paneList.every(pane => !pane.agentIdentityPending
        && (pane.agent === null || (typeof pane.agent === 'string' && !!pane.agent)))) {
      checked.set(window.id, signalFor(window));
    }
  }, [checked, confirmation?.window.id, confirmation?.window.paneList, confirmation?.signal]);
  useEffect(() => {
    const invalidate = (): void => checked.clear();
    window.addEventListener('offline', invalidate);
    return () => window.removeEventListener('offline', invalidate);
  }, [checked]);
  const signals = JSON.stringify(windows.map(window => [window.id, signalFor(window)]));
  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const targetKey = targetWindowIds ? JSON.stringify([...targetWindowIds].sort()) : null;
  const structure = JSON.stringify(windows.map(navigationStructure));
  // A routine refresh must not restart a slow unchanged batch at its first two windows.
  const owner = useMemo(() => ({}), [enabled, scope, structure, signals, confirmationScope, excludedWindowId, targetKey]);
  const ownerRef = useRef<object | null>(owner);
  const onIdentityRef = useRef(onIdentity);
  const onStructureMismatchRef = useRef(onStructureMismatch);
  const inFlightRef = useRef<{owner: object; epoch: number; promise: Promise<void>} | null>(null);
  const visibilityEpochRef = useRef(0);
  ownerRef.current = owner;
  onIdentityRef.current = onIdentity;
  onStructureMismatchRef.current = onStructureMismatch;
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
      const targetIds = new Set(windows.map(window => window.id));
      for (const id of checked.keys()) if (!targetIds.has(id)) checked.delete(id);
      for (const window of windows) {
        if (!valid()) return;
        if (window.id === excludedWindowId || (targetWindowIds && !targetWindowIds.includes(window.id))) continue;
        if (!window.paneList || window.paneList.length !== window.panes) {
          // A partial outline cannot enter the identity queue, but its structure owner must retry.
          onStructureMismatchRef.current?.(window);
        }
      }
      const targets = windows.filter(window => window.id !== excludedWindowId && (!targetWindowIds || targetWindowIds.includes(window.id)) && window.paneList?.length && window.paneList.length === window.panes
        && (window.paneList.some(pane => pane.agentIdentityPending || !Object.hasOwn(pane, 'agent')
          || (pane.agent !== null && (typeof pane.agent !== 'string' || !pane.agent)))
          || checked.get(window.id) !== signalFor(window)))
        .map(window => ({...window, paneList: window.paneList!.map(pane => ({...pane}))}));
      let index = 0;
      const worker = async (): Promise<void> => {
        while (valid() && index < targets.length) {
          const expected = targets[index++]!;
          try {
            const fresh = await readBackgroundPanes(expected.id, valid);
            if (fresh && valid()) {
              const live = windowsRef.current.find(window => window.id === expected.id);
              if (!live || navigationStructure(live) !== navigationStructure(expected)
                || identity(live.paneList ?? []) !== identity(expected.paneList ?? [])) continue;
              const samePanes = fresh.length === expected.paneList!.length && expected.paneList!.every(pane =>
                fresh.some(probe => probe.id === pane.id && probe.command === pane.command));
              if (!samePanes) {
                // The structure owner must refresh topology; an identity probe cannot install it.
                onStructureMismatchRef.current?.(expected);
                continue;
              }
              onIdentityRef.current(expected, fresh);
              // A partial or pending identity cannot acknowledge this run signal.
              if (fresh.every(probe => !probe.agentIdentityPending
                && (probe.agent === null || (typeof probe.agent === 'string' && !!probe.agent)))) {
                checked.set(expected.id, signalFor(expected));
              }
            }
          } catch { if (valid()) checked.delete(expected.id); /* Obsolete reads cannot invalidate newer confirmations. */ }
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
