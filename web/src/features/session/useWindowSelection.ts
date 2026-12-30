import { t } from '../../i18n';
import type { useNavigation } from '../../workspace/useNavigation.js';
import { hostWindow, getSelectionPanes, selectionNavigationPanes } from '../../workspace/navigation.js';
import { useCallback } from 'react';
import { getLastPane, remember } from '../../storage.js';
import type { HostPane, WorkspaceWindow } from '../../workspace/types.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useManagementState } from '../terminal/useManagementState.js';
import type { usePaneRequests } from '../../workspace/usePaneRequests.js';
import type { useAuthentication } from '../../app/useAuthentication.js';

interface Inputs {
  navigation: Pick<ReturnType<typeof useNavigation>, 'reportNavigationError'>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'currentRef' | 'bindingRetryOwnerRef' | 'setSessionLoading' | 'navigationRetryRef'
    | 'setNavigationError' | 'invalidateProjectTarget' | 'windowSwitchRef'
    | 'setControlsRevision' | 'setCurrent' | 'perspectiveRef'
  >;
  management: Pick<ReturnType<typeof useManagementState>, 'rexPaneManagementReadRef'>;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>,
    'paneRequestsRef' | 'pendingWindowPaneRef' | 'prefetchedPanesRef' | 'setTopologyRefreshRevision'
  >;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth' | 'onAuthFail'>;
}

export function useWindowSelection({ navigation: { reportNavigationError }, workspace, management, paneRequests, authentication }: Inputs) {
  const { currentRef, bindingRetryOwnerRef, setSessionLoading, navigationRetryRef, setNavigationError,
    invalidateProjectTarget, windowSwitchRef, setControlsRevision, setCurrent, perspectiveRef } = workspace;
  const { rexPaneManagementReadRef } = management;
  const { paneRequestsRef, pendingWindowPaneRef, prefetchedPanesRef, setTopologyRefreshRevision } = paneRequests;
  const { handledAuth, onAuthFail } = authentication;

  // Switch to another window within the current session (its active pane). Session/hash unchanged.
  // Keep the old workspace mounted until the fresh pane snapshot is ready, then publish Window + panes
  // together. A topology gap must never expose a pane-less/one-pane intermediate state to WindowBar.
  const selectWindow = useCallback(async (sourceWindow: WorkspaceWindow): Promise<string | null | undefined> => {
    const window = hostWindow(sourceWindow);
    const currentSession = currentRef.current;
    if (!currentSession) return null;
    if (window.id !== currentSession.window.id) rexPaneManagementReadRef.current = null;
    const bindingOwner=bindingRetryOwnerRef.current;
    if(bindingOwner?.isOwner())setSessionLoading(false);
    navigationRetryRef.current=null;setNavigationError(null);
    invalidateProjectTarget();
    const switchEpoch = ++windowSwitchRef.current;
    const rememberedPaneId = getLastPane(window.id);
    const structuralPanes = window.paneList?.map((pane) => ({ ...pane })) as HostPane[] | undefined;
    // The pane route is intentionally fresh on an explicit WindowBar click. The previous outline only
    // hints at the target; its confirmed identity may survive in navigation after the fresh structure arrives.
    const initialPaneId = (structuralPanes?.find((pane) => pane.id === rememberedPaneId)?.id)
      || structuralPanes?.find((pane) => pane.active)?.id
      || window.activePaneId
      || structuralPanes?.[0]?.id
      || rememberedPaneId
      || '';
    const selectionRequest = getSelectionPanes(currentSession.session, window, rememberedPaneId, initialPaneId);
    const paneRequest = selectionRequest.then(result => result.panes);
    paneRequestsRef.current.set(window.id, paneRequest);
    pendingWindowPaneRef.current = { windowId: window.id, initialPaneId, rememberedPaneId, request: paneRequest };
    try {
      const panes = await paneRequest;
      const { structural, paneId } = await selectionRequest;
      if (switchEpoch !== windowSwitchRef.current) return null;
      // An empty response means the target no longer has a usable pane. Keep the previous complete
      // workspace mounted; a non-empty /panes response is the authoritative snapshot for this window.
      if (!paneId) {
        reportNavigationError(null, t('app.workspaceTargetUnavailable'));
        return null;
      }
      if (pendingWindowPaneRef.current?.windowId === window.id
        && pendingWindowPaneRef.current.request === paneRequest) pendingWindowPaneRef.current = null;
      // If the topology poll starts after this request settles, let it consume the same result instead
      // of issuing a second lookup between the switch commit and its first tick.
      const latest = currentRef.current;
      // The WindowBar row can come from a topology snapshot that has not been published into `current`
      // yet. The switch epoch and session identity already reject late work from another navigation; do
      // not discard a valid explicit click merely because the local window list is one poll behind.
      if (!latest || latest.session.id !== currentSession.session.id) return null;
      prefetchedPanesRef.current.add(panes);
      // Wake identity enrichment even when this is a reselect of the current window.
      if (panes.some(pane => pane.agentIdentityPending)) setTopologyRefreshRevision(revision => revision + 1);
      if (latest.window.id !== window.id || latest.paneId !== paneId) setControlsRevision((revision) => revision + 1);
      setCurrent((c) => {
        if (!c || c.session.id !== currentSession.session.id) return c;
        const previous = c.windows.find(item => item.id === window.id)?.paneList ?? window.paneList;
        const hydratedWindow = { ...window, panes: panes.length,
          paneList: structural ? selectionNavigationPanes(previous, panes) : panes };
        const windows = c.windows.map((item) => item.id === window.id ? hydratedWindow : item);
        return { ...c, windows, window: hydratedWindow, panes, paneId, navigationIdentityFromStructure: structural };
      });
      if(!currentSession.session.projectOwned && perspectiveRef.current==='session')
        remember({ sessionId: currentSession.session.id, sessionName: currentSession.session.name, windowId: window.id, paneId });
      return paneId; // callers (管理分屏) need the now-current pane to open its manage sheet
    } catch (e) {
      if (switchEpoch === windowSwitchRef.current && currentRef.current?.session.id === currentSession.session.id) reportNavigationError(e);
      return null;
    } finally {
      if (pendingWindowPaneRef.current?.windowId === window.id
        && pendingWindowPaneRef.current.request === paneRequest) pendingWindowPaneRef.current = null;
      if (paneRequestsRef.current.get(window.id) === paneRequest) paneRequestsRef.current.delete(window.id);
    }
  }, [reportNavigationError, invalidateProjectTarget]);

  const selectPane = useCallback((paneId: string, panes: readonly HostPane[] | undefined = currentRef.current?.panes) => {
    // Selecting a pane is also a navigation decision. Cancel an older in-flight Window switch so its
    // response cannot overwrite this user's explicit pane choice.
    const bindingOwner=bindingRetryOwnerRef.current;
    if(bindingOwner?.isOwner())setSessionLoading(false);
    navigationRetryRef.current=null;setNavigationError(null);
    ++windowSwitchRef.current;invalidateProjectTarget();
    pendingWindowPaneRef.current = null;
    // A delayed map tap can outlive the pane. Split/close supply the list just read back,
    // since their refresh and selection are batched into a single render.
    if (!panes?.some(pane => pane.id === paneId)) {
      reportNavigationError(null, t('app.workspaceTargetUnavailable'));
      return;
    }
    if (currentRef.current?.paneId !== paneId) setControlsRevision((revision) => revision + 1);
    setCurrent((c) => {
      if (!c || !c.panes.some(pane => pane.id === paneId)) return c;
      if(!c.session.projectOwned && perspectiveRef.current==='session')
        remember({ sessionId:c.session.id, sessionName:c.session.name, windowId: c.window.id, paneId });
      return { ...c, paneId, navigationIdentityFromStructure: c.paneId === paneId && !!c.navigationIdentityFromStructure };
    });
  }, [invalidateProjectTarget, reportNavigationError]);

  return {
    selectWindow, selectPane,
  };
}
