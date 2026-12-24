import { useCallback } from 'react';
import { t } from '../i18n';
import type { RootView } from '../storage.js';
import { workspaceNavigationMessage } from './navigationMessage.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useProjectForms } from '../features/project/useProjectForms.js';
import type { usePaneRequests } from './usePaneRequests.js';
import type { useAuthentication } from '../app/useAuthentication.js';

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'drawerCloseTimerRef' | 'sessionSelectionRef' | 'windowSwitchRef' | 'invalidateProjectTarget'
    | 'pendingDrawerSelectionRef' | 'pendingBoundProjectRef' | 'bindingRetryOwnerRef'
    | 'navigationRetryRef' | 'boundProjectRetryRef' | 'setNavigationRevision'
    | 'setNavigationError' | 'setProjectOpeningError' | 'setBooting' | 'activatePerspective'
  >;
  forms: Pick<ReturnType<typeof useProjectForms>, 'closeProjectAdoption' | 'projectRemoval'>;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>, 'pendingWindowPaneRef'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
}

export function useNavigation({ workspace, forms, paneRequests, authentication }: Inputs) {
  const { drawerCloseTimerRef, sessionSelectionRef, windowSwitchRef, invalidateProjectTarget,
    pendingDrawerSelectionRef, pendingBoundProjectRef, bindingRetryOwnerRef, navigationRetryRef,
    boundProjectRetryRef, setNavigationRevision, setNavigationError, setProjectOpeningError,
    setBooting, activatePerspective } = workspace;
  const { closeProjectAdoption, projectRemoval } = forms;
  const { pendingWindowPaneRef } = paneRequests;
  const { handledAuth } = authentication;

  const beginNavigation=useCallback((view?:RootView,reset=false,preserveSurface=false):number=>{
    if(drawerCloseTimerRef.current!==null){clearTimeout(drawerCloseTimerRef.current);drawerCloseTimerRef.current=null;}
    const epoch=++sessionSelectionRef.current;++windowSwitchRef.current;invalidateProjectTarget();
    closeProjectAdoption();
    pendingDrawerSelectionRef.current=null;pendingBoundProjectRef.current=null;bindingRetryOwnerRef.current=null;
    navigationRetryRef.current=null;boundProjectRetryRef.current=null;
    if(!preserveSurface)setNavigationRevision(epoch);
    pendingWindowPaneRef.current=null;setNavigationError(null);setProjectOpeningError(null);setBooting(false);
    if(view)activatePerspective(view,reset);
    return epoch;
  },[activatePerspective,invalidateProjectTarget,closeProjectAdoption]);
  const reportNavigationError = useCallback((error: unknown, fallback = t('app.workspaceOpenFailed')) => {
    if (handledAuth(error)) return;
    projectRemoval.dismiss();
    const epoch = sessionSelectionRef.current;
    const retry = navigationRetryRef.current;
    setNavigationError({
      key: `navigation:${epoch}`,
      message: workspaceNavigationMessage(error, fallback),
      retry: retry ? () => {
        if (epoch === sessionSelectionRef.current && navigationRetryRef.current === retry) retry();
      } : null,
    });
  }, [handledAuth, projectRemoval]);

  return {
    beginNavigation, reportNavigationError,
  };
}
