import { useCallback, useRef } from 'react';
import { clearPaneConversationIdentities } from '../../paneAgents.js';
import type { AgentConversationIdentity } from '../../hooks/useAgentConversation.js';
import { useConversationActivationTarget } from '../../conversationActivationTarget.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useDiscoveryState } from '../../workspace/useDiscoveryState.js';
import type { usePreferences } from '../../app/usePreferences.js';

interface Inputs {
  surface: Pick<ReturnType<typeof useSurface>, 'currentPaneId' | 'lens'>;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>, 'agentDiscovery'>;
  preferences: Pick<ReturnType<typeof usePreferences>, 'isAgentConversationEnabled'>;
}

export function useConversationTarget({ surface, discoveryState, preferences }: Inputs) {
  const { currentPaneId, lens } = surface;
  const { agentDiscovery } = discoveryState;
  const { isAgentConversationEnabled } = preferences;

  const conversationIdentityByPaneRef = useRef(new Map<string, AgentConversationIdentity>());
  const chatAgentByPaneRef = useRef(new Map<string, string>());
  const forgetPaneAgent = useCallback((paneId: string) => {
    chatAgentByPaneRef.current.delete(paneId);
    clearPaneConversationIdentities(conversationIdentityByPaneRef.current, paneId);
    try { localStorage.removeItem(`tw_chat_agent_${paneId}`); } catch { /* storage unavailable */ }
  }, []);
  const {
    target: conversationActivationTarget,
    displayTarget: conversationActivationDisplayTarget,
    ownershipPin: conversationActivationOwnershipPin,
    setPending: setConversationActivationPending,
    clear: clearConversationActivation,
  } = useConversationActivationTarget({
    paneId: currentPaneId,
    rootView: 'session', // Both perspectives use the same visible workspace Surface.
    lens,
    runs: agentDiscovery?.runs ?? [],
    isConversationEnabled: isAgentConversationEnabled,
  });
  const restartChatOwner = useRef<string | null>(null);

  return {
    restartChatOwner, forgetPaneAgent, conversationActivationOwnershipPin, chatAgentByPaneRef,
    conversationIdentityByPaneRef, conversationActivationDisplayTarget, conversationActivationTarget,
    clearConversationActivation, setConversationActivationPending,
  };
}
