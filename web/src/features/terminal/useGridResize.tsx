import { recordOf } from '../../app/recordOf.js';
import { useCallback, useEffect, useState, useRef, type RefObject } from 'react';
import type { PaneGridResize, PaneResizeAxis } from '../../../../server/src/terminalBackendProtocol.js';
import { getPanes, getWindows, ApiError, resizeWindow, resizePane, resizeRexGrid,
  getWindowLayout, applyWindowLayout, restoreWindowSize } from '../../api.js';
import { rememberRexGrid, rexGridRestoreChanged, rexPaneSizeOwners } from '../../workspace/paneGrid.js';
import { hostWindow, managedWindow } from '../../workspace/navigation.js';
import { isRexPaneAddress, isRexWindowAddress } from '../../terminalSessions.js';
import { canResizePaneHeight, canResizePaneWidth } from '../../paneLayout.js';
import ColumnStepper from '../../components/ColumnStepper.jsx';
import type { TerminalHandle } from '../../components/Terminal.jsx';
import { t } from '../../i18n';
import type { HostWindow, HostPane } from '../../workspace/types.js';
import type { ManagementContext } from './useManagementState.js';

const clampCols = (cols: number): number => Math.max(20, Math.min(500, cols));
const clampRows = (rows: number): number => Math.max(5, Math.min(500, rows));

interface GridActions {
  termRef: RefObject<TerminalHandle | null>;
  refreshWindows: (sessionId: string, windows: HostWindow[]) => void;
  refreshPanes: (windowId: string, panes: HostPane[]) => void;
}

export function useGridResize({
  management: { windowInManagement, managePane, setManageWindow, setManagedPaneWidth, setManagedPaneHeight, setPaneLayoutRestoreReady,
    setPaneSplitError, windowResizePending, setWindowResizePending, setPaneResizePending, windowGeometryRevisionRef,
    savedLayoutsRef, managePaneWindowRef, rexPaneResizeRef },
  current, currentRef, sessionSelectionRef, setCurrent, setDrawerWindowOrderVersion, handledAuth,
  refreshWindows, refreshPanes, termRef,
}: ManagementContext & GridActions) {
  const [windowSizeUnconfirmed, setWindowSizeUnconfirmed] = useState(false);
  const sizeRequest = useRef(0);
  useEffect(() => {
    sizeRequest.current++;
    setWindowSizeUnconfirmed(false);
    setPaneSplitError(null);
  }, [windowInManagement?.id, windowInManagement?.projectSizeOwner?.menu, managePane]);
  const refreshWindowGeometry = useCallback(async (windowId: string, sessionId: string) => {
    const revision = windowGeometryRevisionRef.current.get(windowId);
    const [windows, panes] = await Promise.all([getWindows(sessionId, { fresh: true }), getPanes(windowId, { fresh: true })]);
    if (revision !== windowGeometryRevisionRef.current.get(windowId)) return null;
    refreshWindows(sessionId, windows);
    refreshPanes(windowId, panes);
    const freshWindow = windows.find((window) => window.id === windowId);
    if (freshWindow) {
      setManageWindow((managed) => managed?.id === windowId
        ? { ...managed, ...freshWindow, panes: panes.length, paneList: panes.map((pane) => ({ ...pane })) }
        : managed);
    }
    return { window: freshWindow, panes, windows };
  }, [refreshPanes, refreshWindows]);

  const setManagedWindowDimension = useCallback((windowId: string, axis: 'width' | 'height', size: number) => {
    setManageWindow((win) => (win?.id === windowId ? { ...win, [axis]: size } : win));
    setCurrent((state) => {
      if (!state) return state;
      const windows = state.windows.map((win) => (win.id === windowId ? { ...win, [axis]: size } : win));
      return {
        ...state,
        windows,
        window: state.window.id === windowId ? { ...state.window, [axis]: size } : state.window,
      };
    });
  }, []);

  const readResizedPanes = useCallback(async (windowId: string) => {
    const revision = windowGeometryRevisionRef.current.get(windowId);
    const panes = await getPanes(windowId, { fresh: true });
    if (revision !== windowGeometryRevisionRef.current.get(windowId)) return null;
    refreshPanes(windowId, panes);
    return panes;
  }, [refreshPanes]);

  // Neighboring splits may resize the visible pane. Consecutive readbacks can arrive
  // before React commits either, so keep the last accepted dimensions for overlapping steps.
  const lastResizedPane = useRef<HostPane | null>(null);
  const watchGridResize = useCallback((windowId: string, sessionId?: string) => {
    const opened = currentRef.current;
    const terminal = termRef.current;
    if (!terminal || opened?.window.id !== windowId || (sessionId && opened.session.id !== sessionId)) return;
    const atStart = lastResizedPane.current;
    return (panes: readonly HostPane[], showSize = true) => {
      const active = currentRef.current;
      if (termRef.current !== terminal || active?.paneId !== opened.paneId
        || active.window.id !== windowId || active.session.id !== opened.session.id) return;
      const pane = panes.find(item => item.id === opened.paneId);
      if (pane?.width == null || pane.height == null) return;
      const latest = lastResizedPane.current;
      const before = latest !== atStart && latest?.id === pane.id ? latest : opened.panes.find(item => item.id === pane.id);
      lastResizedPane.current = pane;
      if (showSize) terminal.flash({ cols: pane.width, rows: pane.height });
      if (pane.height !== before?.height) terminal.refreshGrid('height');
      else if (pane.width !== before?.width) terminal.refreshGrid('width');
    };
  }, []);

  // Window resizing changes the total grid; tmux redistributes the change through the current layout.
  const resizeManagedWindowDimension = async (win: HostWindow, axis: 'width' | 'height', delta: number, displayedSize: number) => {
    if (!Number.isFinite(displayedSize) || (win.projectSizeOwner && win.projectSizeOwner.epoch !== sessionSelectionRef.current)) return;
    const size = axis === 'width' ? clampCols(displayedSize + delta) : clampRows(displayedSize + delta);
    const sessionId = win.manageSession?.id ?? current?.session?.id;
    const request = ++sizeRequest.current;
    setWindowSizeUnconfirmed(false);
    const resized = watchGridResize(win.id, sessionId);
    setManagedWindowDimension(win.id, axis, size);
    setWindowResizePending((count) => count + 1);
    try {
      await resizeWindow(win.id, axis === 'width' ? size : null, axis === 'height' ? size : null);
      windowGeometryRevisionRef.current.set(win.id, (windowGeometryRevisionRef.current.get(win.id) ?? 0) + 1);
      if (sessionId) {
        const fresh = await refreshWindowGeometry(win.id, sessionId);
        if (fresh) resized?.(fresh.panes);
      }
    } catch (e) {
      if (handledAuth(e) || request !== sizeRequest.current) return;
      setWindowSizeUnconfirmed(true);
      try {
        if (!sessionId) return;
        const fresh = (await refreshWindowGeometry(win.id, sessionId))?.window;
        if (request === sizeRequest.current && fresh?.[axis] !== undefined) setManagedWindowDimension(win.id, axis, fresh[axis]!);
      } catch (refreshError) { handledAuth(refreshError); }
    } finally { setWindowResizePending((count) => Math.max(0, count - 1)); }
  };

  const restoreManagedWindowSize = async (win: HostWindow) => {
    const sessionId = win.manageSession?.id ?? current?.session?.id;
    const sessionName = win.manageSession?.name ?? current?.session?.name;
    if (!sessionId || (win.projectSizeOwner && win.projectSizeOwner.epoch !== sessionSelectionRef.current)) return;
    const request = ++sizeRequest.current;
    setWindowSizeUnconfirmed(false);
    const resized = watchGridResize(win.id, sessionId);
    try {
      await restoreWindowSize(win.id);
      windowGeometryRevisionRef.current.set(win.id, (windowGeometryRevisionRef.current.get(win.id) ?? 0) + 1);
      const geometry = await refreshWindowGeometry(win.id, sessionId);
      if (!geometry) return;
      const { window: fresh, panes, windows } = geometry;
      if (fresh && sessionName) {
        setManageWindow(managed => managed?.id === win.id && managed.projectSizeOwner === win.projectSizeOwner
          ? { ...managed, ...managedWindow({ ...hostWindow(fresh), panes: panes.length, paneList: panes.map((pane) => ({ ...pane })) },
            win.manageSession ?? { id: sessionId, name: sessionName }, windows.map(hostWindow)) }
          : managed);
      }
      resized?.(panes);
      setDrawerWindowOrderVersion((version) => version + 1);
    } catch (e) {
      if (!handledAuth(e) && request === sizeRequest.current) setWindowSizeUnconfirmed(true);
    }
  };

  const windowSizeControls = (win: HostWindow | null) => win && !isRexWindowAddress(win.id) && <>
    {(['width', 'height'] as const).map(axis => {
      const size = win[axis];
      if (typeof size !== 'number' || !Number.isFinite(size)) return null;
      return <ColumnStepper key={axis}
        label={t(axis === 'width' ? 'resize.windowWidth' : 'resize.windowHeight')}
        cols={size} unit={axis === 'width' ? 'resize.columns' : 'resize.rows'}
        onAdjust={(delta, displayedSize) => void resizeManagedWindowDimension(win, axis, delta, displayedSize)}
        onRestore={() => void restoreManagedWindowSize(win)}
        restoreLabel={t('resize.restoreAutoSize')} restoreDisabled={windowResizePending > 0}
      />;
    })}
    {windowSizeUnconfirmed && <p className="sheet-error" role="alert">{t('resize.windowUnconfirmed')}</p>}
  </>;

  const resizeManagedRexGrid = useCallback((resize: PaneGridResize) => {
    const flow = rexPaneResizeRef.current;
    const paneId = managePane;
    if (!flow || !paneId) return;
    const isOpen = () => rexPaneResizeRef.current === flow && currentRef.current?.window.id === flow.windowId;
    setPaneResizePending(count => count + 1);
    flow.pending = flow.pending.then(async () => {
      if (!isOpen()) return;
      const panes = currentRef.current?.panes ?? [];
      if (rexPaneSizeOwners(panes, panes.find(pane => pane.id === paneId), flow.restore?.dividers).size) return;
      const resized = watchGridResize(flow.windowId);
      setPaneSplitError(null);
      let error: string | null = null;
      try {
        const result = await resizeRexGrid(paneId, resize);
        flow.restore = 'dividers' in result ? rememberRexGrid(flow.restore, result) : null;
      } catch (cause) {
        if (handledAuth(cause)) return;
        const code = cause instanceof ApiError ? cause.code : null;
        if ('restore' in resize && code === 'REX_TOPOLOGY_CHANGED') flow.restore = null;
        if (code === 'REX_GRID_OWNED') error = t('resize.rexSizeUnknown');
        else if (code === 'REX_GRID_LIMIT') error = t('resize.rexSizeLimit');
        else if (code === 'REX_GRID_UNAVAILABLE') error = t('resize.rexSizeUnavailable');
        else error = t(cause instanceof ApiError && cause.status === 409 ? 'resize.splitChanged' : 'resize.splitFailed');
      }
      const readbackRevision = (windowGeometryRevisionRef.current.get(flow.windowId) ?? 0) + 1;
      windowGeometryRevisionRef.current.set(flow.windowId, readbackRevision);
      try {
        const panes = await getPanes(flow.windowId, { fresh: true });
        const isCurrentReadback = windowGeometryRevisionRef.current.get(flow.windowId) === readbackRevision;
        if (isCurrentReadback) {
          refreshPanes(flow.windowId, panes);
          if (!error) resized?.(panes, false);
          if (error && flow.restore && rexGridRestoreChanged(flow.restore, panes)) flow.restore = null;
          if (error === t('resize.rexSizeUnknown') && rexPaneSizeOwners(
            panes, panes.find(pane => pane.id === paneId), flow.restore?.dividers,
          ).size) error = null;
        }
      } catch (cause) {
        if (handledAuth(cause)) return;
        error ??= t('resize.splitFailed');
      }
      if (isOpen()) {
        setPaneSplitError(error);
        setPaneLayoutRestoreReady(!!flow.restore);
      }
    }).finally(() => setPaneResizePending(count => count - 1));
  }, [managePane, handledAuth, refreshPanes, watchGridResize]);

  const resizeManagedPaneDimension = useCallback(async (axis: PaneResizeAxis, delta: number, displayedValue: number) => {
    const windowId = current?.window?.id;
    const pane = current?.panes?.find((item) => item.id === managePane);
    const canResize = axis === 'width' ? canResizePaneWidth : canResizePaneHeight;
    if (!windowId || !pane || !canResize(current.panes, pane.id) || !Number.isFinite(displayedValue)) return;
    const size = axis === 'width' ? clampCols(displayedValue + delta) : clampRows(displayedValue + delta);
    const request = ++sizeRequest.current;
    setPaneSplitError(null);
    const resized = watchGridResize(windowId);
    if (axis === 'width') setManagedPaneWidth(size);
    else setManagedPaneHeight(size);
    setPaneResizePending((count) => count + 1);
    try {
      let saved = savedLayoutsRef.current.get(windowId);
      if (saved == null) {
        saved = getWindowLayout(windowId)
          .then((result) => {
            const layout = recordOf(result)?.layout;
            return typeof layout === 'string' ? layout : '';
          })
          .catch(() => '');
        savedLayoutsRef.current.set(windowId, saved);
      }
      const layout = await saved;
      if (layout) {
        savedLayoutsRef.current.set(windowId, layout);
        if (managePaneWindowRef.current === windowId) setPaneLayoutRestoreReady(true);
      } else {
        savedLayoutsRef.current.delete(windowId);
      }
      await resizePane(pane.id, axis === 'width' ? size : null, axis === 'height' ? size : undefined);
      windowGeometryRevisionRef.current.set(windowId, (windowGeometryRevisionRef.current.get(windowId) ?? 0) + 1);
      const panes = await readResizedPanes(windowId);
      if (!panes) return;
      const freshPane = panes.find((item) => item.id === pane.id);
      setManagedPaneWidth(freshPane?.width ?? null);
      setManagedPaneHeight(freshPane?.height ?? null);
      resized?.(panes, pane.id === current.paneId);
    } catch (e) {
      if (handledAuth(e) || request !== sizeRequest.current) return;
      setPaneSplitError(t('resize.splitFailed'));
      try {
        const panes = await readResizedPanes(windowId);
        if (!panes || request !== sizeRequest.current) return;
        const freshPane = panes.find((item) => item.id === pane.id);
        setManagedPaneWidth(freshPane?.width ?? null);
        setManagedPaneHeight(freshPane?.height ?? null);
      }
      catch (refreshError) { handledAuth(refreshError); }
    } finally { setPaneResizePending((count) => Math.max(0, count - 1)); }
  }, [current, managePane, readResizedPanes, handledAuth, watchGridResize]);

  const restoreManagedPaneLayout = useCallback(async () => {
    if (isRexPaneAddress(managePane)) {
      const restore = rexPaneResizeRef.current?.restore;
      if (restore) resizeManagedRexGrid({ restore });
      return;
    }
    const windowId = current?.window?.id;
    if (!windowId) return;
    const saved = savedLayoutsRef.current.get(windowId);
    const request = ++sizeRequest.current;
    setPaneSplitError(null);
    const resized = watchGridResize(windowId);
    const layout = saved && await saved;
    if (!layout) return;
    try {
      await applyWindowLayout(windowId, layout);
      windowGeometryRevisionRef.current.set(windowId, (windowGeometryRevisionRef.current.get(windowId) ?? 0) + 1);
      const panes = await readResizedPanes(windowId);
      if (!panes) return;
      const restoredPane = panes.find((item) => item.id === managePane);
      setManagedPaneWidth(restoredPane?.width ?? null);
      setManagedPaneHeight(restoredPane?.height ?? null);
      resized?.(panes);
      savedLayoutsRef.current.delete(windowId);
      setPaneLayoutRestoreReady(false);
    } catch (e) {
      if (!handledAuth(e) && request === sizeRequest.current) setPaneSplitError(t('resize.splitFailed'));
    }
  }, [current, managePane, readResizedPanes, handledAuth, resizeManagedRexGrid, watchGridResize]);

  return { windowSizeControls, resizeManagedRexGrid, resizeManagedPaneDimension, restoreManagedPaneLayout };
}
