import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { PaneGridRestore } from '../../../../server/src/terminalBackendProtocol.js';
import type { CurrentWorkspace, HostWindow, HostPane } from '../../workspace/types.js';
import { useBackButton } from '../../hooks/useBackButton.js';

interface RexPaneResizeFlow {
  windowId: string;
  selection: symbol;
  pending: Promise<void>;
  restore: PaneGridRestore | null;
}

export function useManagementState() {
  const [windowInManagement, setManageWindow] = useState<HostWindow | null>(null);
  const manageWindow = windowInManagement?.projectSizeOwner ? null : windowInManagement;
  const [managePane, setManagePane] = useState<string | null>(null); // pane id long-pressed in the map
  const [managedPaneWidth, setManagedPaneWidth] = useState<number | null>(null);
  const [managedPaneHeight, setManagedPaneHeight] = useState<number | null>(null);
  const [paneLayoutRestoreReady, setPaneLayoutRestoreReady] = useState(false);
  const [paneSplitError, setPaneSplitError] = useState<string | null>(null);
  const [windowResizePending, setWindowResizePending] = useState(0);
  const [paneResizePending, setPaneResizePending] = useState(0);
  const [, setPaneMapOpen] = useState(false);
  const [openMapFor, setOpenMapFor] = useState<string | null>(null); // window id whose split map "管理分屏" asked to open
  const transferringWindowRef = useRef<string | null>(null);
  const windowGeometryRevisionRef = useRef(new Map<string, number>());
  // Pane-width undo is scoped to one open management flow. Map values may briefly be the in-flight
  // layout request so rapid taps share one pre-resize snapshot instead of racing to capture later ratios.
  const savedLayoutsRef = useRef<Map<string, unknown | Promise<unknown>>>(new Map());
  const managePaneWindowRef = useRef<string | null>(null);
  const rexPaneResizeRef = useRef<RexPaneResizeFlow | null>(null);
  const rexPaneManagementReadRef = useRef<symbol | null>(null);
  const closePaneManagement = useCallback(() => {
    if (managePaneWindowRef.current) savedLayoutsRef.current.delete(managePaneWindowRef.current);
    managePaneWindowRef.current = null;
    rexPaneResizeRef.current = null;
    rexPaneManagementReadRef.current = null;
    setManagedPaneWidth(null);
    setManagedPaneHeight(null);
    setPaneLayoutRestoreReady(false);
    setPaneSplitError(null);
    setManagePane(null);
  }, []);

  function applyGeometry(fresh: { sessionId: string; windowId: string; panes: HostPane[] },
    windows: HostWindow[] | null, sessionId: string | undefined) {
    // The open steppers are separate from the topology snapshot. Follow accepted external
    // geometry changes, but let an in-flight mutation retain its optimistic value/readback.
    if (paneResizePending === 0 && managePaneWindowRef.current === fresh.windowId) {
      const pane = fresh.panes.find((candidate) => candidate.id === managePane);
      setManagedPaneWidth(pane?.width ?? null);
      setManagedPaneHeight(pane?.height ?? null);
    }
    if (windowResizePending === 0 && windows) {
      setManageWindow((managed) => {
        if (!managed || (managed.manageSession?.id ?? sessionId) !== fresh.sessionId) return managed;
        const window = windows.find((candidate) => candidate.id === managed.id);
        return window ? { ...managed, ...window } : managed;
      });
    }
  }

  return {
    windowInManagement, manageWindow, setManageWindow, managePane, setManagePane,
    managedPaneWidth, setManagedPaneWidth, managedPaneHeight, setManagedPaneHeight,
    paneLayoutRestoreReady, setPaneLayoutRestoreReady, paneSplitError, setPaneSplitError,
    windowResizePending, setWindowResizePending, paneResizePending, setPaneResizePending,
    openMapFor, setOpenMapFor, setPaneMapOpen, transferringWindowRef, windowGeometryRevisionRef, savedLayoutsRef, managePaneWindowRef,
    rexPaneResizeRef, rexPaneManagementReadRef, closePaneManagement, applyGeometry,
  };
}

export type ManagementState = ReturnType<typeof useManagementState>;

export interface ManagementContext {
  management: ManagementState;
  current: CurrentWorkspace | null;
  currentRef: { readonly current: CurrentWorkspace | null };
  sessionSelectionRef: { readonly current: number };
  setCurrent: Dispatch<SetStateAction<CurrentWorkspace | null>>;
  setDrawerWindowOrderVersion: Dispatch<SetStateAction<number>>;
  handledAuth: (error: unknown) => boolean;
}

export interface ManagementNavigation {
  windowSwitchRef: { readonly current: number };
  perspectiveRef: { readonly current: 'session' | 'project' };
}

// Register alongside the other history layers to preserve their Back order.
export function useManagementBack({ manageWindow, managePane, setManageWindow, closePaneManagement }: ManagementState,
  renaming: boolean, cancelRename: () => void) {
  useBackButton(!!manageWindow || renaming, () => {
    if (renaming) cancelRename(); else setManageWindow(null);
  });
  useBackButton(!!managePane, closePaneManagement);
}
