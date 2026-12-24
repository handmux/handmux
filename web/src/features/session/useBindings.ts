import { useToast } from '../../overlays/Toast.js';
import { useEffect, useCallback } from 'react';
import { t } from '../../i18n';
import { getBoundSessions, addBoundSession, removeBoundSession } from '../../storage.js';
import { getSessionTopology } from '../../api.js';
import { reportBound } from '../../push.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useSessionLoader } from './useSessionLoader.js';
import type { useBoundSessions } from './useBoundSessions.js';
import type { useNavigation } from '../../workspace/useNavigation.js';
import type { useWorkspaceLayout } from '../../layout/useWorkspaceLayout.js';
import type { useSettings } from '../../app/useSettings.js';
import type { useWorkspaceRecoveryDialog } from '../../app/useWorkspaceRecoveryDialog.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useSessionSelection } from './useSessionSelection.js';
import type { useProjectForms } from '../project/useProjectForms.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useProjectOpening } from '../project/useProjectOpening.js';
import type { usePaneRequests } from '../../workspace/usePaneRequests.js';
import type { useAccessState } from '../../app/useAccessState.js';

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'sessionSelectionRef' | 'windowSwitchRef' | 'setSessionLoading' | 'boundProjectRetryRef'
    | 'navigationRetryRef' | 'setNavigationError' | 'perspectiveRef' | 'pendingBoundProjectRef'
    | 'projectTargetRequestRef' | 'invalidateProjectTarget' | 'bindingRetryOwnerRef'
    | 'pendingDrawerSelectionRef' | 'setCurrent'
  >;
  sessionLoader: Pick<ReturnType<typeof useSessionLoader>, 'prepareSession' | 'publishSession'>;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>,
    'setBound' | 'setDrawerBoundRevealRevision' | 'setBindToast'
  >;
  navigation: Pick<ReturnType<typeof useNavigation>, 'beginNavigation'>;
  layout: Pick<ReturnType<typeof useWorkspaceLayout>, 'setOpen'>;
  settings: Pick<ReturnType<typeof useSettings>, 'setSettingsOpen' | 'setBindOpen'>;
  workspaceRecoveryDialog: Pick<ReturnType<typeof useWorkspaceRecoveryDialog>, 'closeRecovery'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
  sessionSelection: Pick<ReturnType<typeof useSessionSelection>, 'selectSession'>;
  forms: Pick<ReturnType<typeof useProjectForms>, 'invalidateProjectBinding'>;
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'projectSelectionRef' | 'projectTerminalNavigationRef'
  >;
  surface: Pick<ReturnType<typeof useSurface>, 'projectAccessRef'>;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'roleOpenedRef'>;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>, 'pendingWindowPaneRef'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function useBindings({ workspace, sessionLoader, boundSessions, navigation, layout, settings,
  workspaceRecoveryDialog, authentication, sessionSelection, forms, projects, surface,
  projectOpening, paneRequests, access }: Inputs) {
  const { sessionSelectionRef, windowSwitchRef, setSessionLoading, boundProjectRetryRef, navigationRetryRef,
    setNavigationError, perspectiveRef, pendingBoundProjectRef, projectTargetRequestRef,
    invalidateProjectTarget, bindingRetryOwnerRef, pendingDrawerSelectionRef, setCurrent } = workspace;
  const { prepareSession, publishSession } = sessionLoader;
  const { setBound, setDrawerBoundRevealRevision, setBindToast } = boundSessions;
  const { beginNavigation } = navigation;
  const { setOpen: setDrawerOpen } = layout;
  const { setSettingsOpen, setBindOpen } = settings;
  const { closeRecovery } = workspaceRecoveryDialog;
  const { handledAuth } = authentication;
  const { selectSession } = sessionSelection;
  const { invalidateProjectBinding } = forms;
  const { projectSelectionRef, projectTerminalNavigationRef } = projects;
  const { projectAccessRef } = surface;
  const { roleOpenedRef } = projectOpening;
  const { pendingWindowPaneRef } = paneRequests;
  const { needToken } = access;

  // Resolve exactly the restored session once. Ordinary navigation may follow
  // name changes or replacement ids, which would be unsafe for this result.
  async function openRestoredSession(
    target: { id: string; name: string; logicalId: string }, bind: boolean, dismissed: () => boolean,
  ): Promise<boolean> {
    const navigationEpoch = sessionSelectionRef.current;
    const cancelled = () => dismissed() || navigationEpoch !== sessionSelectionRef.current
      || (!bind && !getBoundSessions().includes(target.name));
    try {
      const rows = await getSessionTopology([target.id], { fresh: true });
      const row = rows.find(({ session }) => session.id === target.id && session.name === target.name
        && !session.projectOwned && !session.backend
        && session.logicalId === target.logicalId);
      if (!row || cancelled()) return false;
      const prepared = await prepareSession(row.session, null, {
        freshTopology: { sessionId: target.id, navigationEpoch, rows: [row] }, isCancelled: cancelled,
      });
      if (!prepared || prepared.switchEpoch !== windowSwitchRef.current || cancelled()) return false;
      if (bind) { setBound(addBoundSession(target.name)); void reportBound(); }
      beginNavigation('session');
      publishSession(prepared.workspace);
      setSessionLoading(false);
      setDrawerOpen(false);
      setSettingsOpen(false);
      closeRecovery();
      return true;
    } catch (error) {
      if (!cancelled()) handledAuth(error);
      return false;
    }
  }

  // Existing sessions bind and open their first window/pane through the normal navigation owner.
  const toast = useToast();
  const unbinding = useToast();
  const bindExistingSession = useCallback(async (name: string, label = name): Promise<void> => {
    try { setBound(addBoundSession(name)); }
    catch { throw new Error(t('app.bindingNotSaved')); }
    reportBound();
    setDrawerBoundRevealRevision((revision) => revision + 1);
    setBindOpen(false);
    setBindToast({text:t('bind.bound', { name: label })});
    await selectSession(name,undefined,undefined,'first');
  }, [reportBound,selectSession,setBindToast]);

  // A newly created session is live and opens immediately.
  const bindSession = useCallback((name: string) => {
    try { setBound(addBoundSession(name)); void reportBound(); }
    catch { toast.warning(t('app.sessionCreatedUnbound')); }
    setBindOpen(false);
    selectSession(name);
  }, [selectSession, toast]);

  const unbindProject = useCallback((projectId:string):void=>{
    invalidateProjectBinding(projectId);
    const retryOwner=boundProjectRetryRef.current;
    if(retryOwner?.projectId===projectId && navigationRetryRef.current===retryOwner.retry){
      boundProjectRetryRef.current=null;navigationRetryRef.current=null;setNavigationError(null);
    }
    if (perspectiveRef.current === 'project' && projectSelectionRef.current?.projectId === projectId) {
      projectAccessRef.current.ready = false;
      projectAccessRef.current.terminalReady = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      beginNavigation('project', true);
      projectTerminalNavigationRef.current = null;
      roleOpenedRef.current = null;
      navigationRetryRef.current = null;
      setSessionLoading(false);
      history.replaceState(history.state, '', '#');
      return;
    }
    const pending=pendingBoundProjectRef.current;
    if(pending?.projectId!==projectId || pending.request!==projectTargetRequestRef.current)return;
    invalidateProjectTarget();++windowSwitchRef.current;
    pendingBoundProjectRef.current=null;setSessionLoading(false);
  },[beginNavigation,invalidateProjectTarget,invalidateProjectBinding]);

  const unbindSession = useCallback((name: string) => {
    unbinding.dismiss();
    try { setBound(removeBoundSession(name)); }
    catch { unbinding.error(t('app.bindingNotSaved')); return; }
    reportBound();
    const retryOwner=bindingRetryOwnerRef.current;
    const supersededBinding=retryOwner?.name===name && !retryOwner.isOwner();
    if(retryOwner?.name===name){
      bindingRetryOwnerRef.current=null;
      if(retryOwner.isOwner() && navigationRetryRef.current===retryOwner.retry){
        navigationRetryRef.current=null;setNavigationError(null);
      }
    }
    if(pendingDrawerSelectionRef.current?.name===name){
      pendingDrawerSelectionRef.current=null;
      if(!supersededBinding){
        ++sessionSelectionRef.current;++windowSwitchRef.current;pendingWindowPaneRef.current=null;
        setSessionLoading(false);
      }
    }
    // If the open session was the one removed, fall back to the empty state.
    setCurrent((c) => (c && c.session.name === name ? null : c));
    unbinding.success(t('app.sessionUnbound'));
  }, [unbinding]);

  useEffect(()=>{
    if(needToken)return;
    const sync=()=>{if(document.visibilityState==='visible')void reportBound()};
    void reportBound();document.addEventListener('visibilitychange',sync);
    return()=>document.removeEventListener('visibilitychange',sync);
  },[needToken]);

  return {
    unbindProject, unbindSession, openRestoredSession, bindSession, bindExistingSession,
  };
}
