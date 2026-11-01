import { useCallback, useEffect, useRef, useState } from 'react';
import { scheduledRequest } from '../scheduledMessagesApi.js';
import type { ScheduledSnapshot, ScheduledScope } from '../scheduledMessagesApi.js';
import { t } from '../i18n';

export interface ScheduledMessagesSnapshotController {
  snapshot: ScheduledSnapshot | null;
  error: string;
  refresh(): Promise<void>;
}

/** One owner in the composer feeds both the shortcut and its sheet, including while the sheet is closed. */
export function useScheduledMessagesSnapshot(scope: ScheduledScope, enabled = true): ScheduledMessagesSnapshotController {
  const { tmuxSession, paneId } = scope;
  const scopeKey = JSON.stringify([tmuxSession, paneId]);
  const [state, setState] = useState<{ scopeKey: string; snapshot: ScheduledSnapshot | null; error: string }>({
    scopeKey, snapshot: null, error: '',
  });
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!enabled || !tmuxSession || !paneId) { refreshRef.current = async () => {}; return; }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let epoch = 0;
    let pending: { epoch: number; promise: Promise<void> } | null = null;
    setState({ scopeKey, snapshot: null, error: '' });
    const read = (requestEpoch = epoch): Promise<void> => {
      if (pending?.epoch === requestEpoch) return pending.promise;
      const operation = (async () => {
        try {
          const snapshot = await scheduledRequest<ScheduledSnapshot>({ tmuxSession, paneId }, null, 'snapshot');
          if (!Array.isArray(snapshot.tasks) || !Array.isArray(snapshot.exceptions)
            || !Number.isFinite(snapshot.serverNow) || typeof snapshot.timeZone !== 'string') {
            throw new Error(t('scheduled.loadFailed'));
          }
          if (active && requestEpoch === epoch) setState({ scopeKey, snapshot, error: '' });
        } catch (cause) {
          if (active && requestEpoch === epoch) setState((current) => ({ ...current, error: cause instanceof Error ? cause.message : t('scheduled.loadFailed') }));
          throw cause;
        }
      })();
      pending = { epoch: requestEpoch, promise: operation };
      void operation.finally(() => { if (pending?.promise === operation) pending = null; }).catch(() => {});
      return operation;
    };
    // A mutation refresh must read after an older in-flight poll, rather than reuse its stale response.
    refreshRef.current = async () => {
      while (active && pending) await pending.promise.catch(() => {});
      if (active) await read();
    };
    const poll = async (requestEpoch: number): Promise<void> => {
      if (!active || requestEpoch !== epoch || document.hidden) return;
      try { await read(requestEpoch); } catch { /* shortcut colors only reflect confirmed task data */ }
      if (active && requestEpoch === epoch && !document.hidden) {
        timer = setTimeout(() => { void poll(requestEpoch); }, 3000);
      }
    };
    const suspend = (): void => {
      epoch += 1;
      clearTimeout(timer);
      timer = undefined;
      // The API has no AbortSignal. Abandon a frozen poll logically so it cannot block a fresh wake.
      pending = null;
    };
    const wake = (): void => {
      if (!active || document.hidden) return;
      suspend();
      void poll(epoch);
    };
    const onVisibility = (): void => { if (document.hidden) suspend(); else wake(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    wake();
    return () => {
      active = false;
      suspend();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
      refreshRef.current = async () => {};
    };
  }, [tmuxSession, paneId, enabled]);
  const refresh = useCallback(async () => { await refreshRef.current(); }, []);
  return {
    snapshot: enabled && state.scopeKey === scopeKey ? state.snapshot : null,
    error: enabled && state.scopeKey === scopeKey ? state.error : '',
    refresh,
  };
}
