import { useCallback } from 'react';
import { t } from '../i18n';
import { clearToken } from '../storage.js';
import { clearConversationDraftSends } from '../conversationDraftStore.js';
import { hasDeviceSession, logoutDevice } from '../authSession.js';
import type { useAccessState } from './useAccessState.js';
import type { useNavigationState } from '../workspace/useNavigationState.js';
import type { useSurface } from '../workspace/useSurface.js';
import type { useProjectSelection } from '../workspace/useProjectSelection.js';
import type { useProjectForms } from '../features/project/useProjectForms.js';
import type { useWorkspaceRecoveryDialog } from './useWorkspaceRecoveryDialog.js';
import type { useSettings } from './useSettings.js';
import type { useWorkspaceLayout } from '../layout/useWorkspaceLayout.js';
import type { usePaneRequests } from '../workspace/usePaneRequests.js';

interface Inputs {
  access: Pick<ReturnType<typeof useAccessState>,
    'setLogoutBusy' | 'setLogoutError' | 'setLogoutConfirm' | 'setNeedToken'
  >;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'sessionSelectionRef' | 'windowSwitchRef' | 'currentRef' | 'setCurrent' | 'setBooting'
  >;
  surface: Pick<ReturnType<typeof useSurface>, 'projectAccessRef'>;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent'>;
  forms: Pick<ReturnType<typeof useProjectForms>, 'invalidateAdoptionAccount'>;
  workspaceRecoveryDialog: Pick<ReturnType<typeof useWorkspaceRecoveryDialog>, 'clearRecoveryOperation'>;
  settings: Pick<ReturnType<typeof useSettings>, 'setSettingsOpen' | 'setBindOpen'>;
  layout: Pick<ReturnType<typeof useWorkspaceLayout>, 'setOpen'>;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>, 'navigationCanonicalRef'>;
}

export function useLogout({ access, workspace, surface, projects, forms, workspaceRecoveryDialog, settings, layout,
  paneRequests }: Inputs) {
  const { setLogoutBusy, setLogoutError, setLogoutConfirm, setNeedToken } = access;
  const { sessionSelectionRef, windowSwitchRef, currentRef, setCurrent, setBooting } = workspace;
  const { projectAccessRef } = surface;
  const { projectAgent } = projects;
  const { invalidateAdoptionAccount } = forms;
  const { clearRecoveryOperation } = workspaceRecoveryDialog;
  const { setSettingsOpen, setBindOpen } = settings;
  const { setOpen: setDrawerOpen } = layout;
  const { navigationCanonicalRef } = paneRequests;

  // Device logout is an actual server revocation; a network failure must not look like unbinding.
  const logout = useCallback(async () => {
    if (hasDeviceSession()) {
      setLogoutBusy(true);
      setLogoutError('');
      try { await logoutDevice(); }
      catch { setLogoutError(t('auth.logoutError')); setLogoutBusy(false); return; }
      setLogoutBusy(false);
      setLogoutConfirm(false);
    }
    ++sessionSelectionRef.current;++windowSwitchRef.current;
    projectAccessRef.current.ready = false;projectAccessRef.current.terminalReady = false;
    projectAgent.clear();currentRef.current=null;setCurrent(null);
    clearToken();
    clearConversationDraftSends();
    invalidateAdoptionAccount();
    clearRecoveryOperation();
    setSettingsOpen(false);
    setBindOpen(false);
    setDrawerOpen(false);
    setCurrent(null);
    setBooting(true);
    navigationCanonicalRef.current = null;
    setNeedToken(true);
  }, [clearRecoveryOperation, invalidateAdoptionAccount]);

  return {
    logout,
  };
}
