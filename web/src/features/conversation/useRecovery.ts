import { useEffect, useCallback } from 'react';
import { t } from '../../i18n';
import { getAgentDiscovery } from '../../api.js';
import { clearPaneConversationIdentities, currentPaneAgent, hasCanonicalCurrentPaneAgent } from '../../paneAgents.js';
import { activationRecoveryAgentId } from '../../agents/activationRecovery.js';
import type { AgentRunRef } from '../../agentCatalog.js';
import { useConversationActivationRecovery } from '../../hooks/useConversationActivationRecovery.js';
import { useConversationRestart } from '../../hooks/useConversationRestart.js';
import { conversationRecoveryForSessionlessPane, conversationRestartRecoveryForPane } from '../../conversationActivationTarget.js';
import { rememberRecent } from './rememberRecent.js';
import type { useDiscoveryState } from '../../workspace/useDiscoveryState.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { usePreferences } from '../../app/usePreferences.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useInboxState } from '../inbox/useInboxState.js';
import type { useConversationTarget } from './useConversationTarget.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useRestartNotice } from './useRestartNotice.js';

interface Inputs {
  suspended?: boolean;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>, 'setAgentDiscovery' | 'agentDiscovery'>;
  surface: Pick<ReturnType<typeof useSurface>,
    'projectLiveReady' | 'currentPaneId' | 'lens' | 'projectConversationDisplayIdentity'
  >;
  preferences: Pick<ReturnType<typeof usePreferences>, 'isAgentConversationEnabled'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'onAuthFail'>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current'>;
  inboxState: Pick<ReturnType<typeof useInboxState>, 'states'>;
  conversationTarget: Pick<ReturnType<typeof useConversationTarget>,
    'conversationActivationOwnershipPin' | 'chatAgentByPaneRef' | 'conversationIdentityByPaneRef'
    | 'forgetPaneAgent' | 'conversationActivationDisplayTarget'
  >;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent'>;
  restartNotice: Pick<ReturnType<typeof useRestartNotice>, 'setRestartToast'>;
}

export function useRecovery({ suspended, discoveryState, surface, preferences, authentication, workspace, inboxState, conversationTarget,
  projects, restartNotice }: Inputs) {
  const { setAgentDiscovery, agentDiscovery } = discoveryState;
  const { projectLiveReady, currentPaneId, lens, projectConversationDisplayIdentity } = surface;
  const { isAgentConversationEnabled } = preferences;
  const { onAuthFail } = authentication;
  const { current } = workspace;
  const { states } = inboxState;
  const { conversationActivationOwnershipPin, chatAgentByPaneRef, conversationIdentityByPaneRef,
    forgetPaneAgent, conversationActivationDisplayTarget } = conversationTarget;
  const { projectAgent } = projects;
  const { setRestartToast } = restartNotice;

  const discoverRecoveredRun = useCallback(async (
    paneId: string,
    sessionId: string,
    agentId: string,
  ): Promise<AgentRunRef | null> => {
    const next = await getAgentDiscovery();
    setAgentDiscovery(next);
    return next.runs.find((candidate) => candidate.agentId === agentId
      && candidate.paneId === paneId && candidate.sessionId === sessionId) ?? null;
  }, []);
  const conversationRecovery = useConversationActivationRecovery(
    projectLiveReady ? currentPaneId : null,
    !suspended && projectLiveReady && lens === 'chat' && agentDiscovery?.descriptors.some(descriptor =>
      descriptor.capabilities.conversationActivation === true && isAgentConversationEnabled(descriptor.id)) === true,
    discoverRecoveredRun,
    onAuthFail,
  );
  const authoritativePaneSession = (projectLiveReady ? agentDiscovery : null)?.runs.find((candidate) => (
    candidate.paneId === currentPaneId && !!candidate.sessionId
  )) ?? null;
  const authoritativePaneRun = authoritativePaneSession ?? (projectLiveReady ? agentDiscovery : null)?.runs.find((candidate) => (
    candidate.paneId === currentPaneId
  )) ?? null;
  const currentAgent = currentPaneAgent(current, states, conversationActivationOwnershipPin);
  const rememberedRestartAgent = currentPaneId
    ? chatAgentByPaneRef.current.get(currentPaneId)
      ?? localStorage.getItem(`tw_chat_agent_${currentPaneId}`) : null;
  const restartPaneAgent = currentAgent ?? authoritativePaneSession?.agentId ?? rememberedRestartAgent;
  const verifiedRestartAgent = currentAgent ?? authoritativePaneSession?.agentId ?? null;
  const restartLookupEnabled = !suspended && !projectAgent.selection && !suspended && projectLiveReady && lens === 'chat' && (verifiedRestartAgent
    ? agentDiscovery?.descriptors.some((descriptor) => descriptor.id === verifiedRestartAgent
      && descriptor.capabilities.conversationRestart === true) === true
    : agentDiscovery?.descriptors.some((descriptor) => (
      descriptor.capabilities.conversationRestart === true
    )) === true);
  const conversationRestart = useConversationRestart(
    authoritativePaneSession?.agentId === restartPaneAgent ? authoritativePaneSession : null,
    restartLookupEnabled,
    onAuthFail,
    projectLiveReady ? currentPaneId : null,
    verifiedRestartAgent,
  );
  const conversationRestartInProgress = projectLiveReady && conversationRestart.status === 'restarting';
  useEffect(() => {
    if (conversationRestart.error) {
      setRestartToast(`${t('chat.restart.notStarted')} ${conversationRestart.error}`);
    }
  }, [conversationRestart.error]);
  const durableRestartRecovery = projectLiveReady && conversationRestart.status !== 'restarting'
    ? conversationRestartRecoveryForPane(conversationRestart.receipt, authoritativePaneRun) : null;
  const previousChatAgent = current?.paneId ? chatAgentByPaneRef.current.get(current.paneId) : null;
  const retainSelectedConversation = lens === 'chat' && !!current?.paneId && !!previousChatAgent
    && conversationIdentityByPaneRef.current.has(`${current.paneId}\0${previousChatAgent}`);
  // A receipt only bridges the shell gap where Runtime has no verified current run. Any discovered run,
  // including a native sessionless Codex, wins without mutating the durable recovery record. An already
  // selected, verified conversation likewise keeps its history when discovery temporarily loses the run.
  const durableActivationRecovery = !projectLiveReady || retainSelectedConversation ? null : conversationRecoveryForSessionlessPane(
    conversationRecovery.receipt,
    authoritativePaneRun,
  );
  const durableConversationRecovery = durableRestartRecovery ?? durableActivationRecovery;
  const restartRecoveryGuideVisible = Boolean(durableRestartRecovery) || conversationRestartInProgress;
  const recoveryLookupUncertain = conversationRecovery.status === 'loading'
    || conversationRecovery.status === 'unknown'
    || conversationRestart.status === 'loading' || conversationRestart.status === 'unknown';

  // A controlled takeover briefly replaces the old Codex with a shell before the managed Codex child is
  // visible. Pin that pane's identity through the gap so the chat page and its App Server poll do not
  // disappear halfway through startup.
  const canonicalCurrentAgent = hasCanonicalCurrentPaneAgent(current);
  // The pane's last verified Agent owns an explicitly selected chat view until the user leaves it. Runtime
  // and tmux discovery are asynchronous health signals: a transient null must not replace the Conversation Surface with a
  // freshly mounted Terminal and then switch back on the next poll.
  if (current?.paneId && currentAgent) {
    if (chatAgentByPaneRef.current.get(current.paneId) !== currentAgent) {
      clearPaneConversationIdentities(conversationIdentityByPaneRef.current, current.paneId);
      rememberRecent(chatAgentByPaneRef.current, current.paneId, currentAgent);
      localStorage.setItem(`tw_chat_agent_${current.paneId}`, currentAgent);
    }
  } else if (current?.paneId && canonicalCurrentAgent
    && !retainSelectedConversation
    && !(lens === 'chat' && (durableConversationRecovery || recoveryLookupUncertain))) {
    // A shell must not resurrect an old conversation after the user leaves chat. While chat is selected,
    // its verified identity owns the readable history, independently of the current process/run lease.
    forgetPaneAgent(current.paneId);
  }
  const persistedChatAgent = current?.paneId
    ? localStorage.getItem(`tw_chat_agent_${current.paneId}`) : null;
  const chatAgent = current?.paneId
    ? currentAgent ?? projectConversationDisplayIdentity?.agentId ?? authoritativePaneSession?.agentId
      ?? durableRestartRecovery?.agentId
      ?? conversationActivationDisplayTarget?.agentId
      ?? (durableActivationRecovery
        ? activationRecoveryAgentId(durableActivationRecovery.recovery) : null)
      ?? (canonicalCurrentAgent && !retainSelectedConversation
        && !(lens === 'chat' && recoveryLookupUncertain)
        ? null : chatAgentByPaneRef.current.get(current.paneId)
        ?? (persistedChatAgent && persistedChatAgent.length <= 64 ? persistedChatAgent : null))
    : null;
  const rawCurrentKind = current?.paneId ? states[current.paneId]?.kind : null;
  const currentKind = rawCurrentKind === 'working' || rawCurrentKind === 'permission'
    || rawCurrentKind === 'compacting' || rawCurrentKind === 'error' ? rawCurrentKind : null;

  return {
    chatAgent, canonicalCurrentAgent, currentAgent, recoveryLookupUncertain,
    durableConversationRecovery, conversationRestart, durableRestartRecovery,
    authoritativePaneSession, conversationRestartInProgress, currentKind, restartRecoveryGuideVisible,
    conversationRecovery,
  };
}
