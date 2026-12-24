import TokenPrompt from '../components/TokenPrompt.jsx';
import DevicePairingPrompt from '../components/DevicePairingPrompt.js';
import OriginRejectedPrompt from '../components/OriginRejectedPrompt.js';
import { isTokenEnabled } from '../authSession.js';
import type { useAccessState } from './useAccessState.js';
import type { useAuthentication } from './useAuthentication.js';
import type { useNavigationState } from '../workspace/useNavigationState.js';

interface Inputs {
  access: Pick<ReturnType<typeof useAccessState>,
    'authPrompt' | 'setAuthPrompt' | 'tokenCheckError' | 'tokenCheckBusy' | 'setNeedToken'
  >;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'retryOrigin' | 'validateToken'>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'setBooting'>;
}

export function AccessPrompt({ access, authentication, workspace }: Inputs) {
  const { authPrompt, setAuthPrompt, tokenCheckError, tokenCheckBusy, setNeedToken } = access;
  const { retryOrigin, validateToken } = authentication;
  const { setBooting } = workspace;

  if (authPrompt === 'origin') return <OriginRejectedPrompt onRetry={retryOrigin} onAuthorize={() => setAuthPrompt('device')} />;
  if (authPrompt === 'token' && isTokenEnabled()) {
    return <TokenPrompt onSaved={validateToken} error={tokenCheckError} busy={tokenCheckBusy} />;
  }
  return <DevicePairingPrompt onSaved={() => {
    // The explicit pairing flow is complete. Keep future recovery on the Token-first entry point.
    setAuthPrompt('token');
    setNeedToken(false);
    setBooting(true);
  }} />;
}
