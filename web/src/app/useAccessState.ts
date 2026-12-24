import { useState } from 'react';
import { hasAuthenticatedSession } from '../authSession.js';

export function useAccessState() {
  const [needToken, setNeedToken] = useState(!hasAuthenticatedSession());
  // Token is always the first factor. A saved value still has to be
  // presented to the auth authority before the trusted-device check; never
  // let the pairing screen become an implicit Token-only login path.
  const [authPrompt, setAuthPrompt] = useState<'device' | 'token' | 'origin'>('token');
  const [tokenCheckBusy, setTokenCheckBusy] = useState(false);
  const [tokenCheckError, setTokenCheckError] = useState('');
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  return {
    needToken, setNeedToken, setAuthPrompt, setTokenCheckBusy, setTokenCheckError, setLogoutBusy,
    setLogoutError, setLogoutConfirm, authPrompt, tokenCheckError, tokenCheckBusy, logoutConfirm,
    logoutBusy, logoutError,
  };
}
