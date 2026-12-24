import { useEffect, useState, useCallback, useRef } from 'react';
import { getRootView, setRootView } from '../storage.js';
import type { RootView } from '../storage.js';
import { type WorkspaceFailure } from '../hooks/useWorkspaceNotice.js';
import type { CurrentWorkspace } from './types.js';
import { readRoute } from '../hashRoute.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useBoundSessions } from '../features/session/useBoundSessions.js';

interface Inputs {
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'setOpeningProjectId' | 'projectSelectionRef' | 'projectAgent' | 'projectTerminal'
  >;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>, 'setBindToast' | 'noticePerspective'>;
}

export function useNavigationState({ projects, boundSessions }: Inputs) {
  const { setOpeningProjectId, projectSelectionRef, projectAgent, projectTerminal } = projects;
  const { setBindToast, noticePerspective } = boundSessions;

  const [rootView, setRootViewState] = useState<RootView>(()=>{
    const route=readRoute();return route.projectId?'project':route.session?'session':getRootView();
  });
  const perspectiveRef=useRef(rootView);
  perspectiveRef.current=rootView;
  const [navigationError,setNavigationError]=useState<WorkspaceFailure|null>(null);
  const [projectOpeningError, setProjectOpeningError] = useState<WorkspaceFailure | null>(null);
  const navigationRetryRef=useRef<(()=>void)|null>(null);
  const bindingRetryOwnerRef=useRef<{name:string;retry:()=>void;isOwner:()=>boolean}|null>(null);
  const boundProjectRetryRef = useRef<{projectId:string;retry:()=>void} | null>(null);
  const [current, setCurrent] = useState<CurrentWorkspace | null>(null); // { session, windows, window, panes, paneId }
  // Controls reset for an intentional pane navigation, while a background topology poll may only
  // replace a cached pane id with the authoritative id for the same selected window. Keeping that
  // distinction prevents the drawer's fast path from remounting a focused composer.
  const [controlsRevision, setControlsRevision] = useState(0);
  const [sessionLoading, setSessionLoading] = useState(false);
  const currentRef = useRef<CurrentWorkspace | null>(null);
  currentRef.current = current;
  const windowSwitchRef = useRef(0); // only the newest async pane lookup may finish a window switch
  const sessionSelectionRef = useRef(0);
  const [navigationRevision, setNavigationRevision] = useState(0);
  const projectTargetRequestRef = useRef(0);
  const invalidateProjectTarget = useCallback(() => {
    setOpeningProjectId(null);
    ++projectTargetRequestRef.current;
  }, []);
  const drawerCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDrawerSelectionRef = useRef<{name:string;epoch:number} | null>(null);
  const pendingBoundProjectRef = useRef<{projectId:string;request:number}|null>(null);
  useEffect(() => {
    try { localStorage.removeItem('handmux.project-agent-display.v1'); } catch { /* device storage unavailable */ }
  }, []);
  const [booting, setBooting] = useState(true);
  const activatePerspective=useCallback((view:RootView,reset=false):void=>{
    if(reset || perspectiveRef.current!==view){
      currentRef.current=null;setCurrent(null);
      projectSelectionRef.current=null;projectAgent.clear();projectTerminal.clear();
    }
    // Project-only notices expire when the user opens an independent session.
    if (noticePerspective.current && noticePerspective.current !== view) setBindToast(null);
    perspectiveRef.current=view;setRootViewState(view);setRootView(view);
  },[projectAgent.clear,projectTerminal.clear]);

  return {
    drawerCloseTimerRef, sessionSelectionRef, windowSwitchRef, invalidateProjectTarget,
    pendingDrawerSelectionRef, pendingBoundProjectRef, bindingRetryOwnerRef, navigationRetryRef,
    boundProjectRetryRef, setNavigationRevision, setNavigationError, setProjectOpeningError,
    setBooting, activatePerspective, current, navigationRevision, rootView, currentRef,
    perspectiveRef, setCurrent, setControlsRevision, setSessionLoading, projectTargetRequestRef,
    controlsRevision, projectOpeningError, navigationError, sessionLoading, booting,
  };
}
