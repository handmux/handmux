import { useCallback, useEffect, useRef, useState } from 'react';
import { scheduledRequest } from '../scheduledMessagesApi.js';
import type { ScheduledSnapshot, ScheduledScope } from '../scheduledMessagesApi.js';
import type { ScheduleChanges } from '../agentConversationApi.js';
import { t } from '../i18n';

export interface ScheduledMessagesSnapshotController {
  snapshot: ScheduledSnapshot | null;
  error: string;
  refresh(): Promise<void>;
}

/** The shortcut and sheet share one owner. Only a calibrated stream for this exact scope replaces polling. */
export function useScheduledMessagesSnapshot(
  scope: ScheduledScope, enabled = true, changes?: ScheduleChanges, open = false,
) {
  const { tmuxSession, paneId } = scope;
  const live = changes?.tmuxSession === tmuxSession && changes.paneId === paneId ? changes : undefined;
  const scopeKey = JSON.stringify([tmuxSession, paneId]);
  const [state, setState] = useState<{
    scopeKey: string; snapshot: ScheduledSnapshot | null; error: string; sampledAt: number; readWhileOpen: boolean;
  }>({ scopeKey, snapshot: null, error: '', sampledAt: 0, readWhileOpen: false });
  const owner = useRef<{
    refresh(): Promise<void>;
    update(changes: ScheduleChanges | undefined, open: boolean): void;
  } | null>(null);
  useEffect(() => {
    if (!enabled || !tmuxSession || !paneId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let notification: ReturnType<typeof setTimeout> | undefined;
    let epoch = 0;
    let pending: Promise<void> | undefined;
    let trailing: Promise<void> | undefined;
    let subscribed: ScheduleChanges | undefined;
    let initialized = false;
    let sheet = false;
    let opening = 0;
    let calibrated = false;
    setState({ scopeKey, snapshot: null, error: '', sampledAt: 0, readWhileOpen: false });

    const poll = () => { void read().catch(() => {}); };
    const read = async (): Promise<void> => {
      if (document.hidden) return;
      if (pending) return pending;
      clearTimeout(timer);
      clearTimeout(notification);
      notification = undefined;
      const start = epoch;
      const subscription = subscribed;
      const sheetGeneration = opening;
      pending = (async () => {
        const snapshot = await scheduledRequest<ScheduledSnapshot>({ tmuxSession, paneId }, null, 'snapshot');
        if (!Array.isArray(snapshot.tasks) || !Array.isArray(snapshot.exceptions)
          || !Number.isFinite(snapshot.serverNow) || typeof snapshot.timeZone !== 'string') {
          throw new Error(t('scheduled.loadFailed'));
        }
        if (start !== epoch) return;
        calibrated = subscription === subscribed;
        setState({ scopeKey, snapshot, error: '', sampledAt: performance.now(), readWhileOpen: sheetGeneration === opening && sheet });
      })();
      try {
        await pending;
      } catch (cause) {
        if (start === epoch) {
          calibrated = false;
          setState(current => ({ ...current, error: cause instanceof Error ? cause.message : t('scheduled.loadFailed') }));
        }
        throw cause;
      } finally {
        if (start === epoch) {
          pending = undefined;
          if (!document.hidden && (!subscribed || !calibrated || sheet)) timer = setTimeout(poll, 3000);
        }
      }
    };
    // Invalidation and completed writes require a read started after the change. Fold them into one tail.
    const refresh = (): Promise<void> => {
      if (!pending) return read();
      const start = epoch;
      return trailing ??= pending.catch(() => {}).then(() => {
        if (start !== epoch) return;
        trailing = undefined;
        return read();
      });
    };
    owner.current = {
      refresh,
      update(next, opened) {
        const changed = !initialized || next !== subscribed;
        const invalidation = subscribed && next && next.revision > 0 && changed;
        initialized = true;
        const justOpened = opened && !sheet;
        if (justOpened) opening++;
        if (sheet && !opened) setState(current => ({ ...current, readWhileOpen: false }));
        sheet = opened;
        subscribed = next;
        if (invalidation && !justOpened && !document.hidden) {
          // Commit notifications can precede the writer response. An explicit refresh supersedes
          // this short burst window, which never delays an opening, reconnect or failed read retry.
          notification ??= setTimeout(() => {
            notification = undefined;
            void refresh().catch(() => {});
          }, 100);
        } else if (changed || justOpened) void refresh().catch(() => {});
        else if (!opened && subscribed && calibrated) clearTimeout(timer);
      },
    };

    let lastWake = -Infinity;
    const suspend = (): void => {
      epoch++;
      clearTimeout(timer);
      clearTimeout(notification);
      notification = undefined;
      pending = trailing = undefined;
      lastWake = -Infinity;
    };
    const wake = (event: Event): void => {
      if (document.hidden) return suspend();
      if (event.type === 'focus' && subscribed && calibrated && !sheet) return;
      if (performance.now() - lastWake < 100) return;
      suspend();
      lastWake = performance.now();
      poll();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    return () => {
      suspend();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
      owner.current = null;
    };
  }, [tmuxSession, paneId, enabled]);
  useEffect(() => {
    owner.current?.update(live, open);
  }, [tmuxSession, paneId, enabled, live, open]);
  const refresh = useCallback(async () => { await owner.current?.refresh(); }, []);
  const visible = enabled && state.scopeKey === scopeKey;
  const snapshot = visible ? state.snapshot : null;
  return {
    snapshot,
    // A previously idle stream may have a very old clock. Don't seed editors until the opening read.
    sheetSnapshot: state.readWhileOpen ? snapshot : null,
    sampledAt: state.sampledAt,
    error: visible ? state.error : '',
    refresh,
  };
}
