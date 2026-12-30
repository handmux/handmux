import { useToast } from '../../overlays/Toast.js';
import type { useBoundSessions } from '../session/useBoundSessions.js';
import { workspaceNavigationMessage } from '../../workspace/navigationMessage.js';
import { reorderWindows, sameOwner } from '../../components/desktopNavigationOrder.js';
import { useCallback, useRef, useState } from 'react';
import { getSessionTopology, getWindows, getSessions, getPanes, swapWindows, deleteWindow, ApiError } from '../../api.js';
import { remember, getLastPane, getBoundSessions } from '../../storage.js';
import { hostWindow, managedWindow, withNavigationWindows, pickId } from '../../workspace/navigation.js';
import { executeTransfer, movedPaneAddress, TransferRefreshFailed, TransferUncertain } from './executeWindowTransfer.js';
import type { useSessionLoader } from '../session/useSessionLoader.js';
import type { usePaneRequests } from '../../workspace/usePaneRequests.js';
import { moveTarget } from '../../windowOrder.js';
import { isRexWindowAddress } from '../../terminalSessions.js';
import { t } from '../../i18n';
import type { HostSession, HostWindow, WorkspaceWindow } from '../../workspace/types.js';
import type { ManagementContext, ManagementNavigation } from './useManagementState.js';

export function useWindowManagement({
  management: { manageWindow, setManageWindow, transferringWindowRef }, current, currentRef, sessionSelectionRef, windowSwitchRef,
  perspectiveRef, setCurrent, setDrawerWindowOrderVersion, handledAuth, forgetDeletedSession, openSession, pendingWindowPaneRef,
}: ManagementContext & ManagementNavigation & Pick<ReturnType<typeof useSessionLoader>, 'openSession'>
  & Pick<ReturnType<typeof usePaneRequests>, 'pendingWindowPaneRef'>
  & Pick<ReturnType<typeof useBoundSessions>, 'forgetDeletedSession'>) {
  // Delete the long-pressed window. Deleting the session's ONLY window takes the whole session down
  // with it (the menu warns about this first) — so we drop the now-dead device pin and fall back to
  // the empty state, mirroring unbind. Otherwise: if we deleted the OPEN window, jump to tmux's
  // now-active window (else the first); otherwise just drop it from the list.
  const toast = useToast();
  const windowRefreshFailed = useCallback((error: unknown) => {
    if (!handledAuth(error)) toast.warning(t('app.windowRefreshFailed'));
    return null;
  }, [handledAuth, toast]);
  const windowDeletion = useToast();
  const deleteManagedWindow = useCallback(async (lastWindow: boolean) => {
    const w = manageWindow;
    const session = current?.session;
    const expected = w?.manageSession;
    if (!w || !expected) return;
    const { id: sessionId, name: sessionName } = expected;
    windowDeletion.dismiss();
    const rex = isRexWindowAddress(w.id);
    const navigationEpoch = sessionSelectionRef.current;
    const windowEpoch = windowSwitchRef.current;
    const ownsMenu = (existing: HostWindow | null) => existing?.managementOwner === w.managementOwner && existing?.id === w.id;
    try {
      if (rex) await deleteWindow(w.id, lastWindow ? 'session' : 'window');
      else await deleteWindow(w.id, lastWindow ? 'session' : 'window', expected);
    } catch (error) {
      if (handledAuth(error)) return;
      if (rex && error instanceof ApiError && error.code === 'REX_TOPOLOGY_CHANGED') {
        setDrawerWindowOrderVersion(version => version + 1);
        try {
          const windows = (await getWindows(sessionId, { fresh: true })).map(hostWindow);
          const fresh = windows.find(candidate => candidate.id === w.id);
          setCurrent(existing => existing?.session.id === sessionId ? withNavigationWindows(existing, windows) : existing);
          setManageWindow(existing => ownsMenu(existing)
            ? fresh ? { ...managedWindow(fresh, expected, windows, w.managementOwner),
              ...(w.transferSessions && { transferSessions: w.transferSessions }), manageError: t('app.windowScopeChanged') } : null
            : existing);
          return;
        } catch (refreshError) {
          if (handledAuth(refreshError)) return;
        }
      }
      if (error instanceof ApiError && error.code === 'TMUX_TOPOLOGY_CHANGED') {
        setDrawerWindowOrderVersion(version => version + 1);
        windowDeletion.warning(t('app.windowTargetChanged'));
      } else if (error instanceof ApiError && error.code === 'TMUX_WINDOW_LINKED') {
        windowDeletion.warning(t('app.windowLinked'));
      } else windowDeletion.error(t('app.deleteFailed'));
      setManageWindow(existing => ownsMenu(existing) ? null : existing);
      return;
    }
    setManageWindow(existing => ownsMenu(existing) ? null : existing);
    setDrawerWindowOrderVersion(version => version + 1);
    const refreshFailed = (error: unknown) => {
      if (!handledAuth(error)) windowDeletion.warning(t('app.windowRefreshFailed'));
      return null;
    };
    // tmux only confirms kill-window. Recheck the complete roster and this session's
    // windows once, since another client can open a window while the menu is up.
    let remaining;
    if (lastWindow) {
      if (!rex) {
        const rows = await getSessionTopology([sessionId], { fresh: true }).catch(refreshFailed);
        if (!rows) return;
        const row = rows.find(item => item.session.id === sessionId || item.session.name === sessionName);
        if (row) {
          if (row.session.id !== sessionId || row.session.name !== sessionName || row.session.projectOwned) {
            windowDeletion.warning(t('app.windowRefreshFailed'));
            return;
          }
          remaining = row.windows;
        }
      }
      if (!remaining) {
        forgetDeletedSession(sessionName, windowDeletion, t('app.lastWindowDeleted'));
        if (navigationEpoch === sessionSelectionRef.current)
          setCurrent(c => c?.session.id === sessionId ? null : c);
        return;
      }
    }
    const windows = remaining ?? await getWindows(sessionId, { fresh: true }).catch(refreshFailed);
    if (!windows || navigationEpoch !== sessionSelectionRef.current) return;
    if (!windows.length || windows.some(window => window.id === w.id)) {
      windowDeletion.warning(t('app.windowRefreshFailed'));
      return;
    }
    const active = currentRef.current;
    if (active?.session.id === sessionId && w.id === active.window.id) {
      const next = windows.find(x => x.active && (!rex || x.panes > 0)) ?? windows.find(x => !rex || x.panes > 0);
      if (!next) {
        if (rex && windowEpoch === windowSwitchRef.current) {
          setCurrent(existing => existing?.session.id === sessionId && existing.window.id === w.id ? null : existing);
        }
        windowDeletion.success(t('app.windowDeleted'));
        return;
      }
      const panes = next.paneList?.length && next.paneList.length >= next.panes
        ? next.paneList : await getPanes(next.id, { fresh: true }).catch(refreshFailed);
      if (!panes || navigationEpoch !== sessionSelectionRef.current || windowEpoch !== windowSwitchRef.current) return;
      if (!panes.length) {
        windowDeletion.warning(t('app.windowRefreshFailed'));
        return;
      }
      const paneId = pickId(panes, getLastPane(next.id));
      setCurrent((c) => {
        if (c?.session.id !== sessionId) return c;
        const workspace = rex ? withNavigationWindows(c, windows) : { ...c, windows };
        return { ...workspace, window: next, panes, paneId, navigationIdentityFromStructure: false };
      });
      if(!session?.projectOwned && perspectiveRef.current==='session')
        remember({ sessionId, sessionName, windowId: next.id, paneId });
    } else if (session?.id === sessionId) {
      setCurrent((c) => (c && c.session.id === sessionId ? withNavigationWindows(c, windows) : c));
    }
    windowDeletion.success(t('app.windowDeleted'));
  }, [manageWindow, current, handledAuth, windowDeletion, forgetDeletedSession]);

  // Sizes can change outside handmux (another tmux client, terminal resize, etc.). Management sheets
  // must therefore resolve their target from tmux when they open instead of reusing the dimensions
  // captured when the session/window was first selected. If the refresh itself fails, keep the existing
  // management action available with the last known snapshot; auth failures still return to login.
  const openWindowManagement = useCallback(async (sourceWindow: WorkspaceWindow) => {
    const win = hostWindow(sourceWindow);
    if (!win) return;
    const session = current?.session;
    const sessionId = session?.id;
    if (!sessionId || !session) { setManageWindow(win); return; }
    try {
      const [windows, transferSessions] = await Promise.all([
        getWindows(sessionId, { fresh: true }),
        getBoundSessions().length > 1 ? getSessions().catch(() => []) : [],
      ]);
      const freshWindow = windows.find((w) => w.id === win.id);
      if (!freshWindow) return;
      setCurrent((c) => {
        if (!c || c.session.id !== sessionId) return c;
        return withNavigationWindows(c, windows);
      });
      setManageWindow({ ...managedWindow(hostWindow(freshWindow), session, windows.map(hostWindow)), transferSessions });
    } catch (e) {
      if (!handledAuth(e)) setManageWindow(managedWindow(win, session, current.windows));
    }
  }, [current?.session?.id, handledAuth]);

  function openDrawerWindow(sessionName: string, window: WorkspaceWindow, targetSession?: HostSession, sessionWindows?: WorkspaceWindow[], transferSessions?: HostSession[]) {
    if (targetSession && sessionWindows?.length) {
      const windows = sessionWindows.map(hostWindow);
      const targetWindow = windows.find((item) => item.id === window.id) || hostWindow(window);
      // Opening a Window menu is an inspection/action request. It must not navigate away from
      // the current Session; actions that need the target view switch explicitly when chosen.
      setManageWindow({ ...managedWindow(targetWindow, targetSession, windows), ...(transferSessions && { transferSessions }) });
      return;
    }
    if (current?.session?.name === sessionName) {
      void openWindowManagement(window);
      return;
    }
    // Older/partial Drawer snapshots may lack the session id. Resolve the target in the
    // background without changing the visible workspace.
    void getSessions().then((sessions) => {
      const session = sessions.find((candidate) => candidate.name === sessionName);
      if (!session) return toast.error(t('app.workspaceSessionGone'));
      return getWindows(session.id, { fresh: true }).then((windows) => {
        const targetWindow = windows.find((item) => item.id === window.id);
        if (!targetWindow) return toast.error(t('app.workspaceTargetUnavailable'));
        setManageWindow({ ...managedWindow(hostWindow(targetWindow), session, windows.map(hostWindow)), transferSessions: sessions });
      });
    }).catch((error) => { if (!handledAuth(error)) toast.error(workspaceNavigationMessage(error, t('app.workspaceOpenFailed'))); });
  }

  const reordering = useRef(false);
  const [transferredTo, setTransferredTo] = useState<{ name: string } | null>(null);
  const transferDrawerWindow = useCallback(async (source: HostSession, target: HostSession,
    win: Pick<HostWindow, 'id'|'name'|'panes'>, before: string | undefined, last: boolean) => {
    if (reordering.current) return false;
    reordering.current = true;
    const navigation = sessionSelectionRef.current, switching = windowSwitchRef.current;
    const initial = currentRef.current;
    const follow = initial?.session.id === source.id && initial.window.id === win.id
      && perspectiveRef.current === 'session';
    if (follow) transferringWindowRef.current = win.id;
    try {
      const result = await executeTransfer(source, target, win, before, last);
      const { destination, remaining, window } = result;
      setTransferredTo({ name: target.name });
      // Follow the live pane only for the original selection. Explicit navigation always wins.
      const visible = currentRef.current;
      const sameWindow = visible?.session.id === source.id && visible.window.id === win.id;
      const cancelled = () => sessionSelectionRef.current !== navigation || perspectiveRef.current !== 'session'
        || !getBoundSessions().includes(target.name);
      let followFailed = false;
      if (follow && !cancelled() && !pendingWindowPaneRef.current
        && (windowSwitchRef.current === switching || sameWindow)) {
        const pane = sameWindow ? visible.paneId : initial.paneId;
        const selected = await openSession(destination.session, { window: window.id,
          pane: movedPaneAddress(pane, window.id) }, {
          isCancelled: cancelled, freshTopology: { sessionId: target.id, navigationEpoch: navigation, rows: [destination] },
        }).catch(() => false);
        if (!selected && !cancelled()) {
          setCurrent(active => active?.session.id === source.id && active.window.id === win.id ? null : active);
          followFailed = true;
        }
      } else {
        setCurrent(active => {
          if (!active) return active;
          const row = [remaining, destination].find(item => item && sameOwner(active.session, item.session));
          return row && row.windows.some(item => item.id === active.window.id)
            ? withNavigationWindows(active, row.windows) : active;
        });
      }
      if (result.sourceGone) forgetDeletedSession(source.name, toast, t('app.transferDone'));
      if (followFailed) toast.warning(t('app.transferRefreshFailed'));
      else if (result.localFailed) toast.warning(t('app.transferLocalFailed'));
      return true;
    } catch (error) {
      if (!handledAuth(error)) {
        if (error instanceof TransferRefreshFailed) {
          setCurrent(active => active?.session.id === source.id && active.window.id === win.id ? null : active);
          toast.warning(t('app.transferRefreshFailed'));
        }
        else if (error instanceof TransferUncertain) toast.warning(t('app.transferUncertain'));
        else if (error instanceof ApiError && error.code === 'TMUX_WINDOW_LINKED') toast.warning(t('app.windowLinked'));
        else toast.warning(t('app.transferFailed'));
      }
      return false;
    } finally {
      transferringWindowRef.current = null;
      reordering.current = false;
      setDrawerWindowOrderVersion(version => version + 1);
    }
  }, [sessionSelectionRef, windowSwitchRef, perspectiveRef, currentRef, pendingWindowPaneRef, openSession, setCurrent,
    forgetDeletedSession, toast, handledAuth, setDrawerWindowOrderVersion, transferringWindowRef]);

  const reorderDrawerWindow = useCallback(async (session: HostSession, order: string[], id: string, destination: number) => {
    if (reordering.current) return;
    reordering.current = true;
    const read = () => getSessionTopology([session.id], {fresh:true});
    const publish = (windows: WorkspaceWindow[]) => setCurrent(active => active && sameOwner(active.session, session)
      ? withNavigationWindows(active, windows.map(hostWindow)) : active);
    try {
      const windows = await reorderWindows(session, order, id, destination, {read, swap:swapWindows});
      publish(windows);
      return windows.map(hostWindow);
    } catch (error) {
      if (handledAuth(error)) return null;
      toast.warning(error instanceof ApiError && error.status === 409 && error.code === 'TMUX_TOPOLOGY_CHANGED'
        ? t('app.windowTargetChanged') : t('app.moveFailed'));
      const rows = await read().catch(windowRefreshFailed);
      const fresh = rows?.find(entry => sameOwner(entry.session, session));
      if (fresh) publish(fresh.windows);
      return null;
    } finally {
      reordering.current = false;
      setDrawerWindowOrderVersion(version => version + 1);
    }
  }, [handledAuth, toast, setCurrent, setDrawerWindowOrderVersion, windowRefreshFailed]);

  // The menu and drag use the same verified adjacent swaps. Ignore a response after the user
  // has dismissed this menu or opened another, even if it refers to the same window.
  const moveManagedWindow = useCallback(async (dir: 'left' | 'right') => {
    const w = manageWindow;
    const session = w?.manageSession;
    const windows = w?.manageSessionWindows;
    if (!w || !session || !windows) return;
    const target = moveTarget(windows, w.id, dir);
    if (!target) return;
    const order = windows.map(item => item.id);
    const updated = await reorderDrawerWindow(session, order, w.id, order.indexOf(target.id));
    if (updated === undefined) return;
    const fresh = updated?.find(item => item.id === w.id);
    setManageWindow(existing => existing?.managementOwner !== w.managementOwner ? existing
      : updated && fresh ? { ...managedWindow(fresh, session, updated, w.managementOwner),
          ...(w.transferSessions && { transferSessions: w.transferSessions }) } : null);
  }, [manageWindow, reorderDrawerWindow, setManageWindow]);

  return { transferDrawerWindow, transferredTo, reorderDrawerWindow, openDrawerWindow, openWindowManagement, deleteManagedWindow, moveManagedWindow };
}
