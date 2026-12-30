import { useToast } from '../../overlays/Toast.js';
import { useCallback, type Dispatch, type SetStateAction } from 'react';
import { getPanes, ApiError, splitPane as apiSplitPane, closePane as apiClosePane } from '../../api.js';
import { runSplitPane, runClosePane } from '../../paneActions.js';
import { remember } from '../../storage.js';
import { hostWindow, pickId } from '../../workspace/navigation.js';
import { isRexPaneAddress, isRexWindowAddress } from '../../terminalSessions.js';
import { t } from '../../i18n';
import type { HostWindow, HostPane, WorkspaceWindow } from '../../workspace/types.js';
import type { ManagementContext, ManagementNavigation } from './useManagementState.js';

interface PaneActions {
  refreshPanes: (windowId: string, panes: HostPane[]) => void;
  selectWindow: (window: WorkspaceWindow) => Promise<string | null | undefined>;
  selectPane: (id: string, panes: readonly HostPane[]) => void;
  selectSession: (name: string, window?: string, pane?: string) => Promise<boolean>;
  setDrawerOpen: (open: boolean) => void;
  forgetPaneAgent: (id: string) => void;
  setControlsRevision: Dispatch<SetStateAction<number>>;
}

export function usePaneManagement({
  management: { managePane, setManagePane, setManageWindow, closePaneManagement, setOpenMapFor,
    setManagedPaneWidth, setManagedPaneHeight, setPaneLayoutRestoreReady, setPaneSplitError,
    windowGeometryRevisionRef, savedLayoutsRef, managePaneWindowRef, rexPaneResizeRef, rexPaneManagementReadRef },
  current, currentRef, sessionSelectionRef, windowSwitchRef, perspectiveRef, setCurrent,
  setDrawerWindowOrderVersion, handledAuth, refreshPanes, selectWindow, selectPane,
  selectSession, setDrawerOpen, forgetPaneAgent, setControlsRevision,
}: ManagementContext & ManagementNavigation & PaneActions) {
  const openPaneManagement = useCallback(async (paneId: string, targetWindowId = current?.window?.id) => {
    if (!paneId) return;
    const rexRead = isRexPaneAddress(paneId) ? Symbol() : null;
    rexPaneManagementReadRef.current = rexRead;
    if (!targetWindowId) { setManagePane(paneId); return; }
    const sessionSelection = sessionSelectionRef.current;
    const windowAtStart = currentRef.current?.window.id;
    const isCurrentRead = () => {
      const windowId = currentRef.current?.window.id;
      return !rexRead || (rexPaneManagementReadRef.current === rexRead
        && sessionSelectionRef.current === sessionSelection && (windowId === targetWindowId || windowId === windowAtStart));
    };
    const advanceGeometryRevision = () => {
      if (!rexRead) return undefined;
      const revision = (windowGeometryRevisionRef.current.get(targetWindowId) ?? 0) + 1;
      windowGeometryRevisionRef.current.set(targetWindowId, revision);
      return revision;
    };
    const beginRexFlow = () => {
      if (!isRexPaneAddress(paneId)) {
        rexPaneResizeRef.current = null;
        return;
      }
      const selection = Symbol();
      if (rexPaneResizeRef.current?.windowId !== targetWindowId) {
        rexPaneResizeRef.current = { windowId: targetWindowId, selection, pending: Promise.resolve(), restore: null };
      } else {
        rexPaneResizeRef.current.selection = selection;
      }
      setPaneLayoutRestoreReady(!!rexPaneResizeRef.current.restore);
      setPaneSplitError(null);
    };
    // Fence topology and map reads started before or during the fresh ownership read.
    const revision = advanceGeometryRevision();
    try {
      let panes = await getPanes(targetWindowId, { fresh: true });
      if (!isCurrentRead()) return;
      const fresh = !rexRead || windowGeometryRevisionRef.current.get(targetWindowId) === revision;
      if (!fresh) {
        const opened = currentRef.current;
        if (opened?.window.id !== targetWindowId) return;
        panes = opened.panes;
      }
      if (!panes.some(pane => pane.id === paneId)) return;
      if (fresh) {
        advanceGeometryRevision();
        refreshPanes(targetWindowId, panes);
      }
      if (managePaneWindowRef.current !== targetWindowId) {
        if (managePaneWindowRef.current) savedLayoutsRef.current.delete(managePaneWindowRef.current);
        savedLayoutsRef.current.delete(targetWindowId);
        setPaneLayoutRestoreReady(false);
      }
      managePaneWindowRef.current = targetWindowId;
      setManagedPaneWidth(panes.find((pane) => pane.id === paneId)?.width ?? null);
      setManagedPaneHeight(panes.find((pane) => pane.id === paneId)?.height ?? null);
      beginRexFlow();
      setManagePane(paneId);
    } catch (e) {
      if (!handledAuth(e) && isCurrentRead()) {
        managePaneWindowRef.current = targetWindowId;
        setManagedPaneWidth(current?.panes?.find((pane) => pane.id === paneId)?.width ?? null);
        setManagedPaneHeight(current?.panes?.find((pane) => pane.id === paneId)?.height ?? null);
        beginRexFlow();
        setManagePane(paneId);
      }
    }
  }, [current?.window?.id, current?.panes, refreshPanes, handledAuth]);

  const refreshPaneMap = useCallback(async (targetWindowId = current?.window?.id) => {
    if (!targetWindowId) return;
    try {
      if (isRexWindowAddress(targetWindowId)) {
        const revision = windowGeometryRevisionRef.current.get(targetWindowId);
        const panes = await getPanes(targetWindowId, { fresh: true });
        if (windowGeometryRevisionRef.current.get(targetWindowId) === revision) refreshPanes(targetWindowId, panes);
      } else {
        refreshPanes(targetWindowId, await getPanes(targetWindowId, { fresh: true }));
      }
    } catch (e) {
      handledAuth(e);
    }
  }, [current?.window?.id, refreshPanes, handledAuth]);

  // Split `paneId` into two (dir 'h' left|right, 'v' top/bottom); jump the phone to the new pane. The
  // decision logic (call the api, refetch, pick the new pane) lives in paneActions.js — unit-tested there.
  const toast = useToast();
  const paneClosure = useToast();
  const splitPaneAction = useCallback(async (paneId: string, dir: string, showMap = true) => {
    const windowId = current?.window?.id;
    if (!windowId) return;
    const navigationEpoch = sessionSelectionRef.current;
    const windowEpoch = windowSwitchRef.current;
    closePaneManagement();
    setManageWindow(null);
    savedLayoutsRef.current.delete(windowId);
    try {
      const { panes, selectPaneId } = await runSplitPane({
        paneId, dir, windowId, api: { splitPane: apiSplitPane }, getPanes,
      });
      if (navigationEpoch !== sessionSelectionRef.current) return;
      refreshPanes(windowId, panes);
      setDrawerWindowOrderVersion((version) => version + 1);
      if ((isRexWindowAddress(windowId) || !showMap) && windowEpoch !== windowSwitchRef.current) return;
      if (!panes.some(pane => pane.id === selectPaneId)) return;
      if (showMap) setOpenMapFor(windowId);
      selectPane(selectPaneId, panes); // you split to work in the new pane
    } catch (e) {
      if (handledAuth(e)) return;
      toast.error(t('pane.splitFailed'));
    }
  }, [current, refreshPanes, selectPane, handledAuth, toast, closePaneManagement]);

  // Close `paneId`; if it was the pane being viewed, re-target to a survivor (via pickId).
  const closeManagedPane = useCallback(async (explicit?: string) => {
    const paneId = explicit ?? managePane;
    if (explicit && (!current?.panes.some(p => p.id === explicit) || current.panes.length < 2)) return;
    const windowId = current?.window?.id;
    const viewedPaneId = current?.paneId ?? null;
    if (!paneId || !windowId) return;
    paneClosure.dismiss();
    const navigationEpoch = sessionSelectionRef.current;
    const windowEpoch = windowSwitchRef.current;
    const rexFlow = isRexPaneAddress(paneId) ? rexPaneResizeRef.current : null;
    const rexSelection = rexFlow?.selection;
    const finishClose = () => {
      if (rexFlow) {
        if (rexPaneResizeRef.current === rexFlow && rexFlow.selection === rexSelection) closePaneManagement();
      } else {
        setManagePane(existing => existing === paneId ? null : existing);
      }
    };
    if (!rexFlow) {
      savedLayoutsRef.current.delete(windowId);
      managePaneWindowRef.current = null;
      setManagedPaneWidth(null);
      setManagedPaneHeight(null);
      setPaneLayoutRestoreReady(false);
    }
    let closeAccepted = false;
    try {
      const { panes, selectPaneId } = await runClosePane({
        paneId, windowId, viewedPaneId, getPanes, pickId,
        api: { closePane: async id => { await apiClosePane(id); closeAccepted = true; } },
      });
      if (!panes.length) {
        finishClose();
        paneClosure.warning(t('pane.closeUnconfirmed'));
        return;
      }
      const closed = !panes.some(pane => pane.id === paneId);
      if (closed) forgetPaneAgent(paneId);
      if (navigationEpoch !== sessionSelectionRef.current) return;
      finishClose();
      refreshPanes(windowId, panes);
      setDrawerWindowOrderVersion((version) => version + 1);
      if ((explicit || isRexWindowAddress(windowId)) && windowEpoch !== windowSwitchRef.current) return;
      if (!closed) {
        paneClosure.warning(t('pane.closeUnconfirmed'));
        return;
      }
      if (selectPaneId) selectPane(selectPaneId, panes);
      paneClosure.success(t('pane.closed'));
    } catch (error) {
      finishClose();
      if (handledAuth(error)) return;
      if (closeAccepted) {
        paneClosure.warning(t('pane.closeUnconfirmed'));
        return;
      }
      if (error instanceof ApiError && error.code === 'REX_LAST_PANE') {
        try {
          const panes = await getPanes(windowId, { fresh: true });
          if (navigationEpoch === sessionSelectionRef.current) {
            refreshPanes(windowId, panes);
            setDrawerWindowOrderVersion(version => version + 1);
          }
        } catch (refreshError) {
          if (handledAuth(refreshError)) return;
        }
        paneClosure.info(t('pane.lastPane'));
        return;
      }
      paneClosure.error(t('pane.closeFailed'));
    }
  }, [managePane, current, refreshPanes, selectPane, handledAuth, paneClosure, closePaneManagement, forgetPaneAgent]);

  // Split a SINGLE-pane window straight from its manage sheet — works whether or not it's the open
  // window (a background window has no map to long-press). We split its active pane, then switch the
  // view to that window and land on the new pane, so you actually see the split you just made.
  const splitWindowAction = useCallback(async (win: HostWindow, dir: string) => {
    const sessionId = win.manageSession?.id ?? current?.session?.id;
    const sessionName = win.manageSession?.name ?? current?.session?.name;
    if (!win || !sessionId) return;
    const navigationEpoch = sessionSelectionRef.current;
    const windowEpoch = windowSwitchRef.current;
    setManageWindow(null);
    try {
      const src = await getPanes(win.id, { fresh: true });
      const base = src.find((p) => p.active) || src[0];
      if (!base) return;
      const { panes, selectPaneId } = await runSplitPane({
        paneId: base.id, dir, windowId: win.id, api: { splitPane: apiSplitPane }, getPanes,
      });
      if (navigationEpoch !== sessionSelectionRef.current) return;
      if (isRexWindowAddress(win.id) && windowEpoch !== windowSwitchRef.current) {
        refreshPanes(win.id, panes);
        setDrawerWindowOrderVersion((version) => version + 1);
        return;
      }
      if (current?.session?.id === sessionId) {
        setControlsRevision((revision) => revision + 1);
        setCurrent((c) => {
          if (!c || c.session.id !== sessionId) return c;
          const paneList = panes.map((pane) => ({ ...pane }));
          const windows = c.windows.map((w) => (w.id === win.id
            ? { ...w, panes: panes.length, paneList }
            : w));
          const nextWindow = windows.find((w) => w.id === win.id) || { ...win, panes: panes.length, paneList };
          return { ...c, windows, window: nextWindow, panes, paneId: selectPaneId, navigationIdentityFromStructure: false };
        });
        if(!current.session.projectOwned && perspectiveRef.current==='session')
          remember({ sessionId, sessionName:current.session.name, windowId: win.id, paneId: selectPaneId });
      } else if (sessionName) {
        // Splitting a background window is the point at which the user explicitly asks to see it.
        const opened = await selectSession(sessionName, win.id, selectPaneId);
        if (!opened) return;
      }
      setDrawerWindowOrderVersion((version) => version + 1);
      setOpenMapFor(win.id);
    } catch (e) {
      if (handledAuth(e)) return;
      toast.error(t('pane.splitFailed'));
    }
  }, [current, handledAuth, refreshPanes, selectSession]);

  // "管理分屏" on a multi-pane window's manage sheet → open the split map AND its pane-manage sheet on the
  // current pane, so you land straight in "manage the split" (tap another tile to re-target). If that
  // window isn't the open one, switch to it first (only the active window renders a map).
  //
  // History-stack ordering matters: closing the manage-window sheet unwinds its back-button entry via a
  // DEFERRED history.back(). If we push the pane sheet's OWN back-button entry before that fires, the
  // deferred back() pops the pane sheet's fresh entry and its popstate slams the sheet shut — you'd see
  // only the map. So the manage-window entry must unwind BEFORE the pane sheet opens: the non-current
  // branch gets that gap for free from selectWindow's network await; the current-window branch explicitly
  // waits for the unwinding popstate.
  const manageSplit = useCallback(async (sourceWindow: WorkspaceWindow) => {
    const win = hostWindow(sourceWindow);
    if (!win) return;
    // The split map is portalled above the workspace surface. Close the Drawer only when
    // the user explicitly chooses this action; opening the Window action menu must leave it open.
    setDrawerOpen(false);
    let paneId = current?.paneId;
    const targetSessionId = win.manageSession?.id ?? current?.session?.id;
    const targetSessionName = win.manageSession?.name ?? current?.session?.name;
    if (targetSessionId !== current?.session?.id) {
      setManageWindow(null);
      if (!targetSessionName || !await selectSession(targetSessionName, win.id)) return;
      paneId = currentRef.current?.paneId;
    } else if (win.id !== current?.window?.id) {
      setManageWindow(null);
      paneId = (await selectWindow(win)) ?? undefined;
    } else {
      await new Promise<void>((resolve) => {
        const fin = () => { clearTimeout(timer); window.removeEventListener('popstate', fin); resolve(); };
        const timer = setTimeout(fin, 80); // fallback: no overlay entry to unwind → no popstate
        window.addEventListener('popstate', fin);
        setManageWindow(null);
      });
    }
    if (!paneId) return; // switch failed (no panes / auth) — don't strand an openMapFor for a window that never mounts
    setOpenMapFor(win.id);
    await openPaneManagement(paneId, win.id);
  }, [current, selectSession, selectWindow, openPaneManagement]);

  return { openPaneManagement, refreshPaneMap, splitPaneAction, closeManagedPane, splitWindowAction, manageSplit };
}
