import { useCallback } from 'react';
import { isRexPaneAddress } from '../../terminalSessions.js';
import { useTerminalInput } from '../../hooks/useDesktopTerminalInput.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useWorkspaceRefs } from '../../app/useWorkspaceRefs.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useInboxState } from '../inbox/useInboxState.js';

interface Inputs {
  strictPane?: boolean;
  surface: Pick<ReturnType<typeof useSurface>, 'projectCarrierWritable' | 'projectAccessRef'>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current'>;
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'termRef'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'onAuthFail'>;
  inboxState: Pick<ReturnType<typeof useInboxState>, 'noteActivity'>;
}

export function useTerminalInputQueue({ strictPane, surface, workspace, handles, authentication, inboxState }: Inputs) {
  const { projectCarrierWritable, projectAccessRef } = surface;
  const { current } = workspace;
  const { termRef } = handles;
  const { onAuthFail } = authentication;
  const { noteActivity } = inboxState;

  const {
    enqueueInput: enqueueTerminalInput,
    enqueueKeys: enqueueTerminalKeys,
  } = useTerminalInput({
    enabled: projectCarrierWritable,
    owner: current?.session.backend ? current.paneId : 'tmux',
    canInput: pane => {
      const live = projectAccessRef.current;
      const requiresCurrentPane = strictPane || live.selection || isRexPaneAddress(pane) || isRexPaneAddress(live.paneId);
      return live.terminalReady && (!requiresCurrentPane || live.paneId === pane);
    },
    currentPane: current?.paneId ?? null,
    terminalRef: termRef,
    onAuthFail,
    onSubmitted: noteActivity,
  });
  const sendKey = useCallback((name: string) => {
    const paneId = current?.paneId;
    if (!paneId) return;
    enqueueTerminalKeys(paneId, [name]);
  }, [current?.paneId, enqueueTerminalKeys]);

  // Live command-mode typing (including one committed IME word) is terminal input, not a paste.
  // Keep it on the same queue as named keys so Left/Right cannot overtake adjacent text.
  const sendLiveText = useCallback((text: string) => {
    const paneId = current?.paneId;
    if (!paneId) return;
    enqueueTerminalInput(paneId, text);
  }, [current?.paneId, enqueueTerminalInput]);

  return {
    sendKey, sendLiveText, enqueueTerminalInput, enqueueTerminalKeys,
  };
}
