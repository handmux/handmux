import { useRef } from 'react';
import { useWorkspaceRecovery } from '../hooks/useWorkspaceRecovery.js';
import type { useAccessState } from './useAccessState.js';
import type { useAuthentication } from './useAuthentication.js';
import type { useBoundSessions } from '../features/session/useBoundSessions.js';

interface Inputs {
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>, 'setBound'>;
}

export function useWorkspaceRecoveryDialog({ access, authentication, boundSessions }: Inputs) {
  const { needToken } = access;
  const { handledAuth } = authentication;
  const { setBound } = boundSessions;

  const recoveryTriggerRef = useRef<HTMLButtonElement | null>(null);
  const recovery = useWorkspaceRecovery(!needToken, handledAuth, setBound);
  const { close: closeRecovery, reset: clearRecoveryOperation, open: recoveryDialogOpen } = recovery;
  const openRecovery = (trigger: HTMLButtonElement | null) => {
    recoveryTriggerRef.current = trigger;
    void recovery.show();
  };

  return {
    clearRecoveryOperation, recoveryDialogOpen, closeRecovery, recovery, openRecovery,
    recoveryTriggerRef,
  };
}
