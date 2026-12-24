import { useCallback } from 'react';
import { t } from '../i18n';
import { authHandled, authPromptAfterFailure } from '../authGuard.js';
import { applyAuthStatus, authRequest, AuthRequestError } from '../authSession.js';
import type { useProjectForms } from '../features/project/useProjectForms.js';
import type { useSurface } from '../workspace/useSurface.js';
import type { useProjectSelection } from '../workspace/useProjectSelection.js';
import type { useNavigationState } from '../workspace/useNavigationState.js';
import type { usePaneRequests } from '../workspace/usePaneRequests.js';
import type { useAccessState } from './useAccessState.js';

interface Inputs {
  forms: Pick<ReturnType<typeof useProjectForms>, 'invalidateAdoptionAccount'>;
  surface: Pick<ReturnType<typeof useSurface>, 'projectAccessRef'>;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent'>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'currentRef' | 'setCurrent' | 'sessionSelectionRef' | 'windowSwitchRef' | 'navigationRetryRef'
    | 'setNavigationError' | 'setProjectOpeningError' | 'setBooting'
  >;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>, 'navigationCanonicalRef'>;
  access: Pick<ReturnType<typeof useAccessState>,
    'setNeedToken' | 'setAuthPrompt' | 'setTokenCheckBusy' | 'setTokenCheckError'
  >;
}

export function useAuthentication({ forms, surface, projects, workspace, paneRequests, access }: Inputs) {
  const { invalidateAdoptionAccount } = forms;
  const { projectAccessRef } = surface;
  const { projectAgent } = projects;
  const { currentRef, setCurrent, sessionSelectionRef, windowSwitchRef, navigationRetryRef,
    setNavigationError, setProjectOpeningError, setBooting } = workspace;
  const { navigationCanonicalRef } = paneRequests;
  const { setNeedToken, setAuthPrompt, setTokenCheckBusy, setTokenCheckError } = access;

  const onAuthFail = useCallback((error?: unknown) => {
    invalidateAdoptionAccount();
    projectAccessRef.current.ready = false;projectAccessRef.current.terminalReady = false;
    projectAgent.clear();currentRef.current=null;setCurrent(null);
    ++sessionSelectionRef.current;++windowSwitchRef.current;
    navigationRetryRef.current=null;setNavigationError(null);setProjectOpeningError(null);
    navigationCanonicalRef.current = null;
    setNeedToken(true);
    setAuthPrompt((current) => authPromptAfterFailure(current, error));
  }, [invalidateAdoptionAccount]);
  const retryOrigin = useCallback(() => {
    // /api/auth/status is intentionally available as a bootstrap endpoint even for an untrusted
    // origin. Reload so the first business request re-checks the origin after the user registers it.
    window.location.reload();
  }, []);
  const validateToken = useCallback(() => {
    setTokenCheckBusy(true);
    setTokenCheckError('');
    void authRequest().then((status) => {
      applyAuthStatus(status);
      // A valid Token may complete both factors when this browser already has a
      // live device cookie. Skip mounting the pairing screen in that case; doing
      // so avoids a transient auth view while the business requests resume.
      if (status.authenticated) {
        // The explicit pairing flow is complete. Future auth failures must start at the
        // Token factor; reopening DevicePairingPrompt here would see this same live session
        // and immediately sign back in, causing a business-page ↔ auth-page loop.
        setAuthPrompt('token');
        setNeedToken(false);
        setBooting(true);
      } else if (status.tokenAuthenticated === true || status.mode === 'token') setAuthPrompt('device');
      else setTokenCheckError(t('auth.tokenInvalid'));
    }).catch((error: unknown) => {
      setTokenCheckError(error instanceof AuthRequestError && error.code === 'AUTH_ORIGIN_REJECTED'
        ? t('auth.originRejected') : t('auth.connectionError'));
    }).finally(() => setTokenCheckBusy(false));
  }, []);
  // Shared catch prelude: bounce to the token prompt on an auth failure, and report whether it WAS one so
  // each handler keeps its own non-auth control flow (swallow / return / rethrow). See authGuard.js.
  const handledAuth = useCallback((error: unknown) => authHandled(error, onAuthFail), [onAuthFail]);

  return {
    handledAuth, onAuthFail, retryOrigin, validateToken,
  };
}
