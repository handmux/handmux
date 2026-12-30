import { hostWindow, pickSelectionPane, readSelectionPanes } from '../../workspace/navigation.js';
import { useCallback } from 'react';
import { getLastWindow, getLastPane, remember } from '../../storage.js';
import { getSessionTopology, getPanes, getWindows } from '../../api.js';
import type { CurrentWorkspace, HostSession } from '../../workspace/types.js';
import { writeSessionHash } from '../../hashRoute.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { usePaneRequests } from '../../workspace/usePaneRequests.js';

interface WorkspaceTarget {
  window?: string | null;
  pane?: string | null;
}

interface OpenSessionOptions {
  selection?: 'first';
  isCancelled?: () => boolean;
  privateTarget?: boolean;
  onEmptyRexSession?: () => void;
  freshTopology?: { sessionId: string; navigationEpoch: number; rows: Awaited<ReturnType<typeof getSessionTopology>> };
}

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'windowSwitchRef' | 'sessionSelectionRef' | 'currentRef' | 'setControlsRevision' | 'setCurrent'
  >;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>, 'prefetchedPanesRef'>;
}

export function useSessionLoader({ workspace, paneRequests }: Inputs) {
  const { windowSwitchRef, sessionSelectionRef, currentRef, setControlsRevision, setCurrent } = workspace;
  const { prefetchedPanesRef } = paneRequests;

  // Explicit destinations must match the fresh outline. Only ordinary opens may fall back
  // from a remembered window or pane, and a new binding deliberately starts at the first.
  const prepareSession = useCallback(async (
    session: HostSession,
    target: WorkspaceTarget | null = null,
    { isCancelled = () => false, privateTarget = false, freshTopology, selection, onEmptyRexSession }: OpenSessionOptions = {},
  ): Promise<{workspace:CurrentWorkspace;switchEpoch:number} | null> => {
    if (isCancelled() || (!privateTarget && session.projectOwned)) return null;
    const switchEpoch = ++windowSwitchRef.current;
    if (freshTopology && freshTopology.navigationEpoch !== sessionSelectionRef.current) return null;
    let topology = freshTopology?.sessionId === session.id ? freshTopology.rows : await getSessionTopology([session.id], { fresh: true });
    let row = topology.find(candidate => candidate.session.name === session.name);
    if (isCancelled() || switchEpoch !== windowSwitchRef.current) return null;
    // A restarted session can keep its name while receiving a new tmux ID. The
    // scoped response has its roster row but not its windows: resolve it once.
    // Private carriers never accept a replacement under the same name.
    if (row && row.session.id !== session.id) {
      if (privateTarget || row.session.projectOwned) return null;
      session = row.session;
      topology = await getSessionTopology([session.id], { fresh: true });
      row = topology.find(candidate => candidate.session.id === session.id && candidate.session.name === session.name);
    }
    if (!privateTarget && row?.session.projectOwned) return null;
    if (row) session = row.session;
    const windows = row?.windows.map(hostWindow) || [];
    if (isCancelled() || switchEpoch !== windowSwitchRef.current) return null;
    if (row?.session.backend === 'rex' && !windows.length && onEmptyRexSession) {
      // The aggregate roster tolerates Rex lookup failures as an empty outline.
      // Only the dedicated endpoint distinguishes that case from a real empty session.
      const verified = await getWindows(row.session.id, { fresh: true });
      if (!isCancelled() && switchEpoch === windowSwitchRef.current && !verified.length) onEmptyRexSession();
      return null;
    }
    if (!windows.length || (privateTarget && (!target?.window || !target.pane))) return null;
    const selectableWindows = session.backend === 'rex' ? windows.filter(window => window.panes > 0) : windows;
    const rememberedWindowId = selection === 'first' ? null : getLastWindow(session.id);
    const selectedWindow = target?.window != null
      ? windows.find(window => window.id === target.window)
      : selectableWindows.find(window => window.id === rememberedWindowId) ?? selectableWindows[0];
    if (!selectedWindow) return null;
    const structuralPanes = selectedWindow.paneList?.map(pane => ({ ...pane }));
    const structuralComplete = !!structuralPanes?.length
      && (!Number.isFinite(selectedWindow.panes) || structuralPanes.length >= selectedWindow.panes);
    let panes = structuralComplete ? structuralPanes! : [];
    if (!panes.length) {
      panes = session.epoch || target?.window != null || target?.pane != null
        ? await readSelectionPanes(session, selectedWindow.id)
        : await getPanes(selectedWindow.id, { fresh: true });
      if (isCancelled() || switchEpoch !== windowSwitchRef.current) return null;
    }
    const paneId = selection === 'first' && target?.pane == null ? panes[0]?.id
      : pickSelectionPane(panes, getLastPane(selectedWindow.id), target?.pane, selectedWindow.activePaneId);
    if (!paneId) return null;
    const hydratedWindow = { ...selectedWindow, panes: panes.length, paneList: panes.map((pane) => ({ ...pane })) };
    const hydratedWindows = windows.map((window) => window.id === hydratedWindow.id ? hydratedWindow : window);
    return {workspace:{ session: {...session,...(privateTarget?{projectOwned:true}:{})}, windows: hydratedWindows,
      window: hydratedWindow, panes, paneId },switchEpoch};
  }, []);
  const publishSession = useCallback((workspace:CurrentWorkspace,privateTarget=false):void=>{
    const {session,window,panes,paneId}=workspace;
    if(panes.every(pane=>Object.hasOwn(pane,'agent')))prefetchedPanesRef.current.add(panes);
    const previous = currentRef.current;
    if (previous?.session.id !== session.id || previous.session.epoch !== session.epoch
      || previous.window.id !== window.id || previous.paneId !== paneId) {
      setControlsRevision(revision => revision + 1);
    }
    currentRef.current=workspace;setCurrent(workspace);
    if(!privateTarget){
      remember({sessionId:session.id,sessionName:session.name,windowId:window.id,paneId});
      writeSessionHash(session.name);
    }
  },[]);
  const openSession = useCallback(async (session:HostSession,target:WorkspaceTarget|null=null,
    options:OpenSessionOptions={}):Promise<boolean>=>{
    const prepared=await prepareSession(session,target,options);
    if(!prepared || prepared.switchEpoch!==windowSwitchRef.current || options.isCancelled?.())return false;
    publishSession(prepared.workspace,options.privateTarget);
    return true;
  },[prepareSession,publishSession]);

  return {
    openSession, prepareSession, publishSession,
  };
}
