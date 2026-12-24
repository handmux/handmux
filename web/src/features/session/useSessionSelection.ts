import { hostWindow, pickSelectionPane, getSelectionPanes, selectionNavigationPanes } from '../../workspace/navigation.js';
import { useCallback } from 'react';
import { t } from '../../i18n';
import { getLastPane, remember, getBoundSessions } from '../../storage.js';
import { mergePaneAgents } from '../../paneAgents.js';
import type { DrawerSelection } from '../../components/Drawer.jsx';
import { writeSessionHash } from '../../hashRoute.js';
import { sessionCandidates } from './sessionCandidates.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useNavigation } from '../../workspace/useNavigation.js';
import type { usePaneRequests } from '../../workspace/usePaneRequests.js';
import type { useBoundSessions } from './useBoundSessions.js';
import type { useWorkspaceLayout } from '../../layout/useWorkspaceLayout.js';
import type { useProjectOpening } from '../project/useProjectOpening.js';
import type { useSessionLoader } from './useSessionLoader.js';

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'perspectiveRef' | 'pendingDrawerSelectionRef' | 'navigationRetryRef' | 'bindingRetryOwnerRef'
    | 'sessionSelectionRef' | 'windowSwitchRef' | 'setSessionLoading' | 'activatePerspective'
    | 'setNavigationRevision' | 'setControlsRevision' | 'setCurrent' | 'currentRef'
    | 'setNavigationError'
  >;
  navigation: Pick<ReturnType<typeof useNavigation>, 'beginNavigation' | 'reportNavigationError'>;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>,
    'pendingWindowPaneRef' | 'paneRequestsRef' | 'prefetchedPanesRef' | 'setTopologyRefreshRevision'
  >;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>, 'setDrawerRevealRevision' | 'setBindToast'>;
  layout: Pick<ReturnType<typeof useWorkspaceLayout>, 'setOpen'>;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'resumeProjectOpening'>;
  sessionLoader: Pick<ReturnType<typeof useSessionLoader>, 'openSession'>;
}

export function useSessionSelection({ workspace, navigation, paneRequests, boundSessions, layout, projectOpening, sessionLoader }: Inputs) {
  const { perspectiveRef, pendingDrawerSelectionRef, navigationRetryRef, bindingRetryOwnerRef,
    sessionSelectionRef, windowSwitchRef, setSessionLoading, activatePerspective,
    setNavigationRevision, setControlsRevision, setCurrent, currentRef, setNavigationError } = workspace;
  const { beginNavigation, reportNavigationError } = navigation;
  const { pendingWindowPaneRef, paneRequestsRef, prefetchedPanesRef, setTopologyRefreshRevision } = paneRequests;
  const { setDrawerRevealRevision, setBindToast } = boundSessions;
  const { setOpen: setDrawerOpen } = layout;
  const { resumeProjectOpening } = projectOpening;
  const { openSession } = sessionLoader;

  // Drawer rows carry a session/window outline, but their paneList can be a transient topology gap.
  // Resolve the selected Window's fresh pane snapshot first, then publish Session + Window + panes in
  // one state commit. Until that succeeds the previous complete workspace remains on screen.
  const selectCachedSession = useCallback(async (selection: DrawerSelection, requireBound=false): Promise<boolean> => {
    const session = selection.session;
    if(session.projectOwned || (requireBound && !getBoundSessions().includes(session.name)))return false;
    // Project and session rows share a drawer. Keep the project mounted until
    // we have a usable pane, including when a stale session row fails to load.
    const fromProject = perspectiveRef.current === 'project';
    const selectionEpoch=beginNavigation(undefined, false, fromProject);
    const pending={name:session.name,epoch:selectionEpoch};
    if(requireBound)pendingDrawerSelectionRef.current=pending;
    const selectable=()=>!requireBound || getBoundSessions().includes(session.name);
    if(!selectable())return false;
    const retry=()=>{if(selectable())void selectCachedSession(selection,requireBound);};
    navigationRetryRef.current=retry;
    if(requireBound)bindingRetryOwnerRef.current={name:session.name,retry,isOwner:()=>selectionEpoch===sessionSelectionRef.current};
    const windows = selection.windows.map(hostWindow);
    const selectedWindow = windows.find((candidate) => candidate.id === selection.window.id);
    if (!selectedWindow || !windows.length) return false;
    // Invalidate a slower name-only selection that may still be resolving getSessions. Its
    // openSession call observes this epoch and must not overwrite the row the user just chose.
    // A cached same-window tap is still a user navigation decision. Invalidate any older WindowBar
    // request before taking the fast path, so a late response cannot jump back to the previous target.
    ++windowSwitchRef.current;
    pendingWindowPaneRef.current = null;
    setDrawerRevealRevision((revision) => revision + 1);

    const loadAndCommit = async (): Promise<boolean> => {
      const switchEpoch = ++windowSwitchRef.current;
      const rememberedPaneId = getLastPane(selectedWindow.id);
      const preferredPaneId = selection.paneId || rememberedPaneId;
      const selectionRequest = getSelectionPanes(selectedWindow.id, rememberedPaneId,
        preferredPaneId || selectedWindow.activePaneId || selectedWindow.paneList?.[0]?.id || '', selection.paneId);
      const paneRequest = selectionRequest.then(result => result.panes);
      paneRequestsRef.current.set(selectedWindow.id, paneRequest);
      pendingWindowPaneRef.current = {
        windowId: selectedWindow.id,
        initialPaneId: preferredPaneId || selectedWindow.activePaneId || '',
        rememberedPaneId,
        request: paneRequest,
      };
      setSessionLoading(true);
      try {
        const panes = await paneRequest;
        const { structural } = await selectionRequest;
        if (switchEpoch !== windowSwitchRef.current || selectionEpoch !== sessionSelectionRef.current || !selectable()) return false;
        // An empty response means the target no longer has a usable pane. Keep the previous complete
        // workspace mounted; a non-empty /panes response is the authoritative snapshot for this window.
        if (!panes.length) {
          if (fromProject) reportNavigationError(null, t('app.workspaceSessionGone'));
          return false;
        }
        if (fromProject) {
          activatePerspective('session');
          setNavigationRevision(selectionEpoch);
          if (requireBound) setDrawerOpen(false);
        }
        const paneId = pickSelectionPane(panes, rememberedPaneId, selection.paneId);
        // The request is authoritative for the next topology poll, so consume it instead of issuing a
        // duplicate lookup after the current Window id changes.
        prefetchedPanesRef.current.add(panes);
        // Wake identity enrichment even when this is a reselect of the current window.
        if (panes.some(pane => pane.agentIdentityPending)) setTopologyRefreshRevision(revision => revision + 1);
        setControlsRevision((revision) => revision + 1);
        setCurrent((current) => {
          // A different Session is the intended result of a drawer selection. Only discard this
          // commit when a newer selection/window switch has superseded the request while it awaited panes.
          if (selectionEpoch !== sessionSelectionRef.current || switchEpoch !== windowSwitchRef.current || !selectable()) {
            return current;
          }
          const outline = current?.session.id === session.id
            ? current.windows.find(item => item.id === selectedWindow.id)?.paneList : undefined;
          const cached = selection.panes ?? selectedWindow.paneList;
          // App's explicit identity/pending wins; a structural outline can borrow the Drawer's
          // confirmed fields, but only for the same pane and command.
          const previous = outline ? mergePaneAgents(cached?.filter(old => outline.some(pane =>
            pane.id === old.id && pane.command === old.command)), outline) : cached;
          const hydratedWindow = { ...selectedWindow, panes: panes.length,
            paneList: structural ? selectionNavigationPanes(previous, panes) : panes };
          const hydratedWindows = windows.map(item => item.id === hydratedWindow.id ? hydratedWindow : item);
          return { session, windows: hydratedWindows, window: hydratedWindow, panes, paneId, navigationIdentityFromStructure: structural };
        });
        writeSessionHash(session.name);
        remember({ sessionId: session.id, sessionName: session.name, windowId: selectedWindow.id, paneId });
        return true;
      } catch (error) {
        if(switchEpoch===windowSwitchRef.current && selectionEpoch===sessionSelectionRef.current && selectable())reportNavigationError(error);
        return false;
      } finally {
        if (pendingWindowPaneRef.current?.windowId === selectedWindow.id
          && pendingWindowPaneRef.current.request === paneRequest) pendingWindowPaneRef.current = null;
        if (paneRequestsRef.current.get(selectedWindow.id) === paneRequest) paneRequestsRef.current.delete(selectedWindow.id);
        if(pendingDrawerSelectionRef.current===pending)pendingDrawerSelectionRef.current=null;
        if (selectionEpoch === sessionSelectionRef.current) setSessionLoading(false);
        if (fromProject) resumeProjectOpening(selectionEpoch);
      }
    };

    const existing = currentRef.current;
    if (!fromProject && existing?.session.id === session.id
      && existing.window.id === selectedWindow.id
      && existing.panes.length > 0) {
      // Re-tapping the visible Window is a no-op, unless an Inbox deep-link names another pane in
      // that same window. A stale deep-link is resolved below without clearing the current snapshot.
      const requestedPane = selection.paneId || '';
      if (requestedPane && requestedPane !== existing.paneId) {
        if (existing.panes.some((pane) => pane.id === requestedPane)) {
          setControlsRevision((revision) => revision + 1);
          setCurrent((current) => (current && current.session.id === session.id && current.window.id === selectedWindow.id
            ? { ...current, paneId: requestedPane, navigationIdentityFromStructure: false } : current));
          remember({ sessionId: session.id, sessionName:session.name, windowId: selectedWindow.id, paneId: requestedPane });
        } else {
          // Fall through to one fresh lookup. Do not publish the requested id with an empty pane list:
          // that intermediate state is what caused the WindowBar to render twice.
          return await loadAndCommit();
        }
      }
      if(pendingDrawerSelectionRef.current===pending)pendingDrawerSelectionRef.current=null;
      setSessionLoading(false);
      return true;
    }

    return await loadAndCommit();
  }, [reportNavigationError,beginNavigation,activatePerspective,resumeProjectOpening]);

  // Explicit targets may name unbound sessions. Resolve the live target without changing device bindings.
  const selectSession = useCallback(async (name: string, windowId?: string, paneId?:string, selection?: 'first'): Promise<boolean> => {
    if(selection === 'first' && !getBoundSessions().includes(name))return false;
    const epoch=beginNavigation();
    let windowEpoch=windowSwitchRef.current;
    const binding = selection === 'first' ? {name,epoch} : null;
    if(binding)pendingDrawerSelectionRef.current=binding;
    const cancelled=()=>epoch!==sessionSelectionRef.current || windowEpoch!==windowSwitchRef.current
      || (binding!==null && (pendingDrawerSelectionRef.current!==binding || !getBoundSessions().includes(name)));
    const retry=()=>{
      if(selection === 'first' && !getBoundSessions().includes(name)){
        if(navigationRetryRef.current===retry && epoch===sessionSelectionRef.current && windowEpoch===windowSwitchRef.current){navigationRetryRef.current=null;setNavigationError(null);}
        return;
      }
      void selectSession(name,windowId,paneId,selection);
    };
    navigationRetryRef.current=retry;
    if (binding || getBoundSessions().includes(name)) {
      bindingRetryOwnerRef.current={name,retry,isOwner:()=>epoch===sessionSelectionRef.current && windowEpoch===windowSwitchRef.current};
    }
    const failed = (error: unknown) => {
      if (binding) setBindToast(null);
      reportNavigationError(error, binding ? t('app.boundOpenFailed') : t('app.workspaceOpenFailed'));
      return false;
    };
    setSessionLoading(true);
    try {
      const session=(await sessionCandidates([name])).find(row=>row.name===name);
      if(cancelled())return false;
      if(!session || session.projectOwned) {
        if (binding) setBindToast(null);
        reportNavigationError(null,t('app.workspaceSessionGone'));
        return false;
      }
      activatePerspective('session');
      const opening=openSession(session,{window:windowId??null,pane:paneId??null},{isCancelled:cancelled,...(selection?{selection}:{})});
      // prepareSession synchronously claims its own switch revision before its first await.
      windowEpoch=windowSwitchRef.current;
      const opened=await opening;
      if(cancelled())return false;
      if(!opened) return failed(null);
      setDrawerOpen(false);return true;
    }catch(error){
      if(!cancelled())return failed(error);
      return false;
    }finally{
      if(binding && pendingDrawerSelectionRef.current===binding)pendingDrawerSelectionRef.current=null;
      if(epoch===sessionSelectionRef.current && (!binding || windowEpoch===windowSwitchRef.current))setSessionLoading(false);
      resumeProjectOpening(epoch);
    }
  }, [beginNavigation,activatePerspective,openSession,reportNavigationError,resumeProjectOpening,setBindToast]);

  return {
    selectCachedSession, selectSession,
  };
}
