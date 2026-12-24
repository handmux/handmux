import { useToast } from '../../overlays/Toast.js';
import { useEffect, useState, useRef } from 'react';
import { t } from '../../i18n';
import { getReadInboxIds, addReadInboxId, pruneReadInboxIds, getNotifSeenTs, setNotifSeenTs } from '../../storage.js';
import { getNotifications, deleteNotification } from '../../push.js';
import type { PushInboxItem } from '../../push.js';
import { useHistoryLayer } from '../../hooks/useBackButton.js';
import { recordOf } from '../../app/recordOf.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useAccessState } from '../../app/useAccessState.js';

interface Inputs {
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function usePushInbox({ authentication, access }: Inputs) {
  const { handledAuth } = authentication;
  const { needToken } = access;

  const [notifItems, setNotifItems] = useState<PushInboxItem[]>([]);            // manual-push inbox records (newest-first)
  const notifDeletion = useToast();
  const [notifError, setNotifError] = useState('');            // load/delete failure; last good items stay visible
  const [notifRetrySeq, setNotifRetrySeq] = useState(0);       // explicit retry trigger for the non-polling inbox
  const [notifDeletingId, setNotifDeletingId] = useState<string | null>(null);// server-confirmed delete in flight
  const notifDeleteRef = useRef(false);                        // synchronous double-tap guard (state updates lag)
  const notifMutationRef = useRef(0);                          // stale loads cannot undo a confirmed delete
  const [readIds, setReadIds] = useState(getReadInboxIds);      // ids already opened (per-device)
  const [notifInboxOpen, setNotifInboxOpen] = useState(false);  // full-screen inbox list page
  const [notifDetailId, setNotifDetailId] = useState<string | null>(null);     // open message detail (null = list only)
  const [pendingNotifDetail, setPendingNotifDetail] = useState<string | null>(null); // deep-link: drill here once the list is open
  const [notifSeenTs, setNotifSeenTsState] = useState(getNotifSeenTs); // newest ts seen by opening the inbox (top-dot high-water)
  // Manual-push inbox open/close/detail/delete — declared this early (ahead of the SW-message and
  // boot deep-link effects further down) so nothing references them before their const initializer runs.
  // Settings remains mounted underneath: the inbox is a real child history layer, not a swap to root.
  const openNotifInbox = () => setNotifInboxOpen(true);
  // Multi-level Back for the inbox, mirroring GitPanel/FileManager (see the comment on their useBackButton
  // group): we MIRROR the nav depth into browser history — one entry for the open list, one more for a drill
  // into a message detail. Back pops one entry → the popstate handler (below) pops one level; at the base
  // (list) Back closes the panel. CRITICAL: the popstate handler only READS state + decrements the counter —
  // it NEVER pushState()s, because some Android WebViews DROP a pushState made inside a popstate handler,
  // unbalancing history so the next Back exits the app (the exact bug the naive re-push approach hit). Every
  // level change (row tap drills, on-screen ‹, hardware Back) flows through history push/back → the one handler.
  const notifDepthRef = useRef(0);
  const notifDetailRef = useRef<string | null>(null);
  notifDetailRef.current = notifDetailId;
  const pushNotifHist = () => { notificationHistory.push(() => window.history.pushState({ overlay: true }, '')); notifDepthRef.current += 1; };
  const openNotifDetail = (id: string) => {
    pushNotifHist();                 // drill entry (a click handler — safe to pushState here)
    setNotifDetailId(id);
    addReadInboxId(id);
    setReadIds(getReadInboxIds());
  };
  const closeNotifDetail = () => window.history.back(); // route the ‹ through Back → the popstate handler
  const closeNotifInbox = () => { setNotifDetailId(null); setNotifInboxOpen(false); }; // ⌄ collapse → cleanup unwinds
  const markAllNotifRead = () => { notifItems.forEach((n) => addReadInboxId(n.id)); setReadIds(getReadInboxIds()); };
  const deleteNotifItem = async (id: string): Promise<boolean> => {
    if (notifDeleteRef.current) return false;
    notifDeleteRef.current = true;
    notifMutationRef.current += 1;
    setNotifDeletingId(id); notifDeletion.dismiss();
    try {
      await deleteNotification(id);
      notifDeletion.success(t('pushInbox.deleted'));
      setNotifItems((cur) => cur.filter((n) => n.id !== id));
      return true;
    } catch (e) {
      if (!handledAuth(e)) notifDeletion.error(t('pushInbox.deleteFailed'));
      return false;
    } finally {
      // Also invalidate refreshes that started WHILE the DELETE was in flight; an early GET response must
      // not re-add a record after the server has confirmed its deletion (or clear a delete-failure banner).
      notifMutationRef.current += 1;
      notifDeleteRef.current = false;
      setNotifDeletingId(null);
    }
  };
  // This page owns a multi-level history stack. Register it in the shared layer order so it can sit
  // above Settings and consume Back/Escape before the parent.
  const notificationHistory = useHistoryLayer(notifInboxOpen, () => {
    notifDepthRef.current = Math.max(0, notifDepthRef.current - 1);
    if (notifDetailRef.current) { setNotifDetailId(null); return; }
    setNotifInboxOpen(false);
  });
  // Inbox multi-level Back (GitPanel pattern — see notifDepthRef above): push the base entry on open, pop one
  // level per Back, close at the base. The handler NEVER pushState()s (Android-WebView-safe). Close-by-button
  // (⌄) sets notifInboxOpen=false → the cleanup unwinds any entries we still own so history stays balanced.
  useEffect(() => {
    if (!notifInboxOpen) return undefined;
    pushNotifHist();                          // base entry for the open list
    return () => {
      if (notifDepthRef.current > 0) { notificationHistory.unwind(notifDepthRef.current); notifDepthRef.current = 0; }
    };
  }, [notifInboxOpen]); // eslint-disable-line react-hooks/exhaustive-deps -- refs/handlers are stable-by-ref
  // Deep-link (SW postMessage / cold boot) targets a specific message: once the list is open (base entry
  // pushed above), drill into it — so history is base-then-drill in order (Back: detail→list→close).
  useEffect(() => {
    if (notifInboxOpen && pendingNotifDetail) {
      openNotifDetail(pendingNotifDetail);
      setPendingNotifDetail(null);
    }
  }, [notifInboxOpen, pendingNotifDetail]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opening the inbox = "seen": advance the top-dot high-water to the newest ts present (covers items that
  // load right after open). Clears the gear / 通知记录 dot even if some messages inside stay unread.
  useEffect(() => {
    const newest = notifItems[0];
    if (notifInboxOpen && newest && newest.ts > notifSeenTs) {
      setNotifSeenTs(newest.ts); setNotifSeenTsState(newest.ts);
    }
  }, [notifInboxOpen, notifItems, notifSeenTs]);

  // Fetch the manual-push inbox: on mount, on foreground, and each time the inbox page opens/closes (so a
  // delete/open-detail reconciles). Manual pushes are low-frequency → no live polling. Prune the read-id
  // set to ids still present so it can't grow unbounded.
  useEffect(() => {
    if (needToken) return;
    let alive = true;
    const refresh = async () => {
      const mutation = notifMutationRef.current;
      try {
        const list = await getNotifications();
        if (!alive || mutation !== notifMutationRef.current) return;
        setNotifItems(list);
        setReadIds(pruneReadInboxIds(list.map((n) => n.id)));
        setNotifError('');
      } catch (e) {
        if (alive && !handledAuth(e)) {
          // Preserve known client stages (SW/config timeouts) and HTTP status instead of collapsing
          // every real failure into the same generic text. Unknown network errors stay user-friendly.
          const error = recordOf(e);
          const detail = typeof error?.code === 'string' && error.code.startsWith('push.')
            ? (typeof error.message === 'string' ? error.message : '')
            : (typeof error?.status === 'number' ? `HTTP ${error.status}` : '');
          setNotifError(detail ? `${t('pushInbox.loadFailed')} (${detail})` : t('pushInbox.loadFailed'));
        }
      }
    };
    refresh();
    const onVis = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; document.removeEventListener('visibilitychange', onVis); };
  }, [needToken, notifInboxOpen, notifRetrySeq, handledAuth]);
  const readSet = new Set(readIds);
  const notifUnreadCount = notifItems.filter((n) => !readSet.has(n.id)).length; // per-message → in-page count
  // Top red dot follows the LATEST-time high-water: it shows only while a notification newer than the last
  // one you've SEEN (by opening the page) exists. Opening the page clears it even if messages inside are
  // still unread; a newer push relights it. (Per-message unread lives on the rows / the count, not here.)
  const hasNewNotif = (notifItems[0]?.ts ?? -Infinity) > notifSeenTs; // items are newest-first

  return {
    setNotifInboxOpen, setPendingNotifDetail, hasNewNotif, openNotifInbox, notifInboxOpen,
    notifDetailId, notifItems, readIds, openNotifDetail, closeNotifDetail, closeNotifInbox,
    deleteNotifItem, notifDeletingId, notifError, setNotifRetrySeq, markAllNotifRead,
    notifUnreadCount,
  };
}
