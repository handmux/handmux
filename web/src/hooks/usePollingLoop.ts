import { useEffect, useRef } from 'react';

export interface PollingLoopOptions<T> {
  fetch: () => Promise<T>;
  // Only timer ticks use this alternative. Entry, explicit wakes and recovery remain immediate.
  fetchInterval?: () => Promise<T>;
  apply: (result: T) => void;
  onError?: (error: unknown) => void;
  intervalMs: number;
  enabled?: boolean;
  deps?: readonly unknown[];
  burstKey?: unknown;
  burstIntervalMs?: number;
  burstCount?: number;
  burstDelaysMs?: readonly number[];
  burstEnabled?: boolean;
  repeat?: boolean;
}

// A self-scheduling poll loop (NOT setInterval): fetch → apply on a fixed cadence, paused entirely while
// the tab is hidden and re-polled immediately on return. Extracted from the two identical inbox loops in
// App (states @5s, orphans @15s). `fetch`/`apply` are split so the loop owns the cancelled guard — a fetch
// still in flight when the effect re-runs (a dep changed) or unmounts must NOT apply its now-stale result
// (e.g. a states poll for the OLD bound-session filter overwriting the new one). `fetch`/`apply` are held
// in refs so an unstable inline closure doesn't restart the loop every render; the loop restarts (and
// immediately re-polls) only when `enabled`, cadence or a value in `deps` changes. A new operation key wakes the existing
// loop and supplies bounded follow-up delays; restarts and repeated wake events never refill them.
export function usePollingLoop<T>({
  fetch,
  fetchInterval,
  apply,
  onError,
  intervalMs,
  enabled = true,
  deps = [],
  burstKey = null,
  burstIntervalMs = intervalMs,
  burstCount = 0,
  burstDelaysMs,
  burstEnabled = true,
  repeat = true,
}: PollingLoopOptions<T>): void {
  const fetchRef = useRef(fetch);
  const intervalRef = useRef(fetchInterval);
  const applyRef = useRef(apply);
  const errorRef = useRef(onError);
  fetchRef.current = fetch;
  intervalRef.current = fetchInterval;
  applyRef.current = apply;
  errorRef.current = onError;
  // Consume an operation key once, independently of cadence/dependency or visibility restarts.
  const burstRef = useRef({ key: burstKey, enabled: burstEnabled, delays: [] as number[], index: 0 });
  const requestBurstRef = useRef<((wake?: boolean) => void) | null>(null);
  const progressive = burstDelaysMs !== undefined;
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let repollAfterFlight = false;
    let requestEpoch = 0;
    let hiddenObserved = document.hidden;
    let wakePending = false;
    let legacyBurstRemaining = !progressive && burstKey != null ? burstCount : 0;
    const tick = async (myRequestEpoch: number, periodic: boolean): Promise<void> => {
      if (document.hidden) return;
      try {
        const r = await (periodic && intervalRef.current ? intervalRef.current : fetchRef.current)();
        if (!cancelled && myRequestEpoch === requestEpoch) applyRef.current(r);
      } catch (error) {
        // Most polling surfaces intentionally keep the last good state. Callers that need to explain a
        // missing capability (for example the managed Codex connection) may additionally expose the error.
        if (!cancelled && myRequestEpoch === requestEpoch) errorRef.current?.(error);
      }
    };
    const nextDelay = (): number => {
      if (!progressive) {
        if (legacyBurstRemaining > 0) { legacyBurstRemaining -= 1; return burstIntervalMs; }
        return intervalMs;
      }
      const burst = burstRef.current;
      return burst.index < burst.delays.length ? burst.delays[burst.index++]! : intervalMs;
    };
    const loop = async (periodic = false): Promise<void> => {
      if (cancelled || document.hidden) return;
      if (inFlight) { repollAfterFlight = true; return; }
      inFlight = true;
      const myRequestEpoch = ++requestEpoch;
      await tick(myRequestEpoch, periodic);
      // Returning from a long mobile background invalidates the request that was suspended there and
      // starts a fresh one. Its eventual result must neither apply stale state nor disturb the new loop.
      if (myRequestEpoch !== requestEpoch) return;
      inFlight = false;
      if (cancelled || document.hidden) return;
      if (!repeat) { wakePending = false; return; }
      const regular = !repollAfterFlight;
      const delay = regular ? nextDelay() : 0;
      repollAfterFlight = false;
      timer = setTimeout(() => { wakePending = false; void loop(regular); }, delay);
    };
    requestBurstRef.current = (wake = true) => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (!wake) {
        repollAfterFlight = false;
        if (!inFlight && !document.hidden) timer = setTimeout(() => { wakePending = false; void loop(true); }, intervalMs);
        return;
      }
      void loop(); // In-flight operations coalesce into one follow-up, without parallel reads.
    };
    void loop();
    const abandonInFlight = (): void => {
      if (!inFlight) return;
      requestEpoch += 1;
      inFlight = false;
      repollAfterFlight = false;
    };
    const suspend = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      // A fetch suspended by the OS may never settle after a long app switch. Logically abandon it now;
      // the epoch guard above drops its result if it eventually returns, preserving authoritative order.
      abandonInFlight();
      wakePending = false;
    };
    const resume = ({ abandon = false }: { abandon?: boolean } = {}): void => {
      if (cancelled || document.hidden) return;
      if (progressive && wakePending) return;
      wakePending = true;
      // Merge only this synchronous wake batch; a later restore must abandon a frozen request.
      if (progressive) queueMicrotask(() => { wakePending = false; });
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (inFlight) {
        if (abandon) abandonInFlight();
        else { repollAfterFlight = true; return; }
      }
      void loop();
    };
    const onVis = (): void => {
      if (document.hidden) {
        hiddenObserved = true;
        suspend();
        return;
      }
      const returning = hiddenObserved;
      hiddenObserved = false;
      resume({ abandon: returning });
    };
    // Installed mobile WebViews do not always deliver a complete visibilitychange pair. `pageshow`
    // covers BFCache/process restoration and `focus` covers an ordinary app switch. Both must discard a
    // logically frozen request; otherwise every surface sharing this loop stays stale until it remounts.
    // Installed mobile browsers also emit a normal pageshow (`persisted === false`) for some app restores.
    // The listener is installed after the initial page show, so every pageshow observed here is a useful
    // wake signal; restricting this to BFCache restores leaves a frozen request stuck until a remount.
    const onPageShow = (): void => resume({ abandon: true });
    const onFocus = (): void => resume({ abandon: true });
    const onOnline = (): void => resume({ abandon: true });
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    return () => {
      cancelled = true;
      requestBurstRef.current = null;
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetch/apply via refs; restart only on these
  }, [enabled, intervalMs, progressive ? null : burstKey, burstIntervalMs, burstCount, repeat, progressive, ...deps]);
  useEffect(() => {
    if (!progressive) return;
    const burst = burstRef.current;
    if (burst.enabled !== burstEnabled) {
      burst.enabled = burstEnabled;
      if (!burstEnabled) {
        burst.delays = [];
        burst.index = 0;
        requestBurstRef.current?.(false);
      }
    }
    if (Object.is(burst.key, burstKey)) return;
    burst.key = burstKey;
    if (!burstEnabled || burstKey == null || burstKey === 0) return;
    burst.delays = burstDelaysMs ? [...burstDelaysMs] : Array.from({length: burstCount}, () => burstIntervalMs);
    burst.index = 0;
    requestBurstRef.current?.();
  }, [burstKey, burstCount, burstIntervalMs, burstDelaysMs, burstEnabled, progressive]);
}
