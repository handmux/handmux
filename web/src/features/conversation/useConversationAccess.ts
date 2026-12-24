import { useEffect, useCallback, useRef } from 'react';
import { getAgentConversationEnabled, setAgentConversationEnabled } from '../../storage.js';
import { getAgentDiscovery } from '../../api.js';
import type { AgentRunRef } from '../../agentCatalog.js';
import { useAgentConversationActivation } from '../../hooks/useAgentConversationActivation.js';
import type { AgentConversationIdentity } from '../../hooks/useAgentConversation.js';
import { activationRunFor, activationTargetMatches, conversationIdentityForActivation,
  invalidateRememberedConversationOnTakeover } from '../../conversationActivationTarget.js';
import { rememberRecent } from './rememberRecent.js';
import type { useDiscovery } from '../../workspace/useDiscovery.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useDiscoveryState } from '../../workspace/useDiscoveryState.js';
import type { useRecovery } from './useRecovery.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useConversationTarget } from './useConversationTarget.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { usePreferences } from '../../app/usePreferences.js';
import type { useProjectOpening } from '../project/useProjectOpening.js';
import type { useInboxState } from '../inbox/useInboxState.js';
import type { useAccessState } from '../../app/useAccessState.js';
import type { useAuthentication } from '../../app/useAuthentication.js';

interface Inputs {
  suspended?: boolean;
  discovery: Pick<ReturnType<typeof useDiscovery>, 'fetchDiscoverySnapshot' | 'applyDiscoverySnapshot'>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'sessionSelectionRef' | 'current' | 'controlsRevision'
  >;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>,
    'discoveryReadSequence' | 'setAgentDiscovery' | 'agentDiscovery'
  >;
  chatRecovery: Pick<ReturnType<typeof useRecovery>,
    'chatAgent' | 'canonicalCurrentAgent' | 'currentAgent' | 'recoveryLookupUncertain'
    | 'durableConversationRecovery' | 'conversationRestart' | 'durableRestartRecovery'
    | 'authoritativePaneSession' | 'conversationRestartInProgress'
  >;
  surface: Pick<ReturnType<typeof useSurface>,
    'projectLiveReady' | 'currentPaneId' | 'lens' | 'displayWorkspace' | 'currentPaneIsPlaceholder'
    | 'currentPaneIdentityPending' | 'projectCarrierWritable'
    | 'projectConversationDisplayIdentity' | 'retainedProjectConversation' | 'setLens'
  >;
  conversationTarget: Pick<ReturnType<typeof useConversationTarget>,
    'conversationActivationTarget' | 'conversationActivationDisplayTarget'
    | 'conversationIdentityByPaneRef'
  >;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectTerminal' | 'projectAgent'>;
  preferences: Pick<ReturnType<typeof usePreferences>,
    'isAgentConversationEnabled' | 'conversationEnabledByAgent' | 'setConversationEnabledByAgent'
  >;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'roleTarget'>;
  inboxState: Pick<ReturnType<typeof useInboxState>, 'terminalActivityOwnerRef'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'onAuthFail'>;
}

export function useConversationAccess({ suspended, discovery, workspace, discoveryState, chatRecovery, surface, conversationTarget, projects,
  preferences, projectOpening, inboxState, access, authentication }: Inputs) {
  const { fetchDiscoverySnapshot, applyDiscoverySnapshot } = discovery;
  const { sessionSelectionRef, current, controlsRevision } = workspace;
  const { discoveryReadSequence, setAgentDiscovery, agentDiscovery } = discoveryState;
  const { chatAgent, canonicalCurrentAgent, currentAgent, recoveryLookupUncertain,
    durableConversationRecovery, conversationRestart, durableRestartRecovery,
    authoritativePaneSession, conversationRestartInProgress } = chatRecovery;
  const { projectLiveReady, currentPaneId, lens, displayWorkspace, currentPaneIsPlaceholder,
    currentPaneIdentityPending, projectCarrierWritable, projectConversationDisplayIdentity,
    retainedProjectConversation, setLens } = surface;
  const { conversationActivationTarget, conversationActivationDisplayTarget, conversationIdentityByPaneRef } = conversationTarget;
  const { projectTerminal, projectAgent } = projects;
  const { isAgentConversationEnabled, conversationEnabledByAgent, setConversationEnabledByAgent } = preferences;
  const { roleTarget } = projectOpening;
  const { terminalActivityOwnerRef } = inboxState;
  const { needToken } = access;
  const { onAuthFail } = authentication;

  const refreshAgentRun = useCallback(async (stale: AgentRunRef, isCurrent?: () => boolean): Promise<AgentRunRef | null> => {
    const result = await fetchDiscoverySnapshot();
    if (isCurrent?.() === false || result.epoch !== sessionSelectionRef.current
      || result.sequence !== discoveryReadSequence.current) return null;
    if (!result.snapshot) throw result.error;
    applyDiscoverySnapshot(result);
    return result.snapshot.runs.find((candidate) => (
      candidate.agentId === stale.agentId && candidate.paneId === stale.paneId
      && candidate.sessionId === stale.sessionId
    )) ?? null;
  }, [fetchDiscoverySnapshot, applyDiscoverySnapshot]);
  const discoverActivatedRun = useCallback(async (stale: AgentRunRef, signal?: AbortSignal): Promise<AgentRunRef | null> => {
    const next = await getAgentDiscovery(signal);
    if (signal?.aborted) return null;
    setAgentDiscovery(next);
    return next.runs.find((candidate) => (
      candidate.paneId === stale.paneId
      && (candidate.sessionId !== undefined || candidate.agentId !== stale.agentId)
    )) ?? null;
  }, []);

  const discoveredAgentRun: AgentRunRef | null = agentDiscovery?.runs.find((run) => (
    run.paneId === current?.paneId && run.agentId === chatAgent
  )) ?? null;
  // Run leases are process-local and revoked authoritatively. Keeping the previous lease across a missing
  // discovery snapshot creates an infinite stale-run loop after exit/restart; the selected chat lens stays
  // mounted without it and reconnects as soon as Runtime publishes the replacement.
  const currentAgentRun = !projectLiveReady ? null : canonicalCurrentAgent && !currentAgent ? null : discoveredAgentRun;
  const activationPending = activationTargetMatches(
    conversationActivationTarget, currentPaneId, chatAgent,
  );
  // Keep the confirmed source lease stable while Runtime moves through raw process → shell → managed
  // process. A replacement sessionless run is not ready yet and must not abort/restart activation.
  const activationRun = projectLiveReady ? activationRunFor(
    conversationActivationDisplayTarget, currentPaneId, currentAgentRun,
  ) : null;
  const currentAgentDescriptor = agentDiscovery?.descriptors.find((descriptor) => (
    descriptor.id === chatAgent
  )) ?? null;
  // A missing descriptor is still unknown. An explicit false cannot own a
  // saved chat lens in an otherwise usable ordinary project terminal.
  const projectTerminalChatUnsupported = !!projectTerminal.selection
    && currentAgentDescriptor?.capabilities.conversation === false;
  const conversationEnabled = chatAgent
    ? isAgentConversationEnabled(chatAgent) : false;
  const composerSurfaceKey = current?.session?.id && current?.window?.id
    ? `${current.session.id}\0${current.window.id}` : null;
  const lastComposerIdentityRef = useRef<{
    surfaceKey: string;
    revision: number;
    identity: AgentConversationIdentity;
  } | null>(null);
  const composerRetainedForSurface = lastComposerIdentityRef.current?.surfaceKey === composerSurfaceKey
    && lastComposerIdentityRef.current?.revision === controlsRevision;
  // A chat window switch clears panes before the replacement Agent is known. Keep the existing Composer
  // alive through that short topology gap so opening the keyboard immediately cannot fall back to the
  // terminal dock and then remount a second input when /panes returns.
  const composerSurfaceTransitionPending = lens === 'chat'
    && lastComposerIdentityRef.current !== null
    && (current?.panes.length === 0 || (chatAgent !== null && conversationEnabled));
  const projectConversationAgent = projectAgent.runtime?.agentId ?? projectAgent.role?.agentId;
  const projectConversationDescriptor = agentDiscovery?.descriptors.find(descriptor => descriptor.id === projectConversationAgent);
  const projectConversationEnabled = !!projectConversationAgent && isAgentConversationEnabled(projectConversationAgent);
  // Navigation availability is independent of session readiness and grants no read/write/activation
  // authority. A stopped carrier keeps its role startup entry even when Conversation is disabled.
  const projectStartupAvailable = !!projectAgent.selection && (projectAgent.runtime?.carrierDead === true
    || projectAgent.runtime?.canStart === true || projectAgent.runtime?.canResume === true
    || projectAgent.runtime?.error === 'launch-unsupported');
  const projectChatAllowed = projectStartupAvailable || (projectConversationEnabled
    && (projectConversationDescriptor?.capabilities.conversation === true
      || (!projectConversationDescriptor && lens === 'chat')));
  const projectChatLensEnabled = !!projectAgent.selection && projectChatAllowed && !!roleTarget
    && displayWorkspace?.session.id === roleTarget.sessionId && displayWorkspace.session.name === roleTarget.sessionName
    && displayWorkspace.window.id === roleTarget.windowId && displayWorkspace.paneId === roleTarget.paneId;
  const chatLens = lens === 'chat' && !currentPaneIsPlaceholder && !projectTerminalChatUnsupported
    && (projectAgent.selection ? projectChatAllowed
      : (currentPaneIdentityPending || conversationEnabled || recoveryLookupUncertain || !!durableConversationRecovery
        || composerRetainedForSurface || composerSurfaceTransitionPending));
  terminalActivityOwnerRef.current = {paneId:current?.paneId ?? null,
    allowed:!needToken && projectCarrierWritable && !chatLens};
  const conversationActivation = useAgentConversationActivation(
    !suspended && chatLens && (!projectTerminal.selection||projectLiveReady) && currentAgentDescriptor?.capabilities.conversationActivation === true
      ? activationRun : null,
    !suspended && chatLens && (!projectTerminal.selection||projectLiveReady) && currentAgentDescriptor?.capabilities.conversationActivation === true,
    discoverActivatedRun,
    onAuthFail,
  );
  // A failed capability GET is not an operation. The server's session fence remains authoritative
  // for uncertain writes; locally pause only an actual operation or recovery receipt.
  const restartDeliveryPaused = ['restarting', 'recovering'].includes(
    conversationRestart.status,
  ) || durableRestartRecovery !== null || (conversationRestart.status !== 'ready'
    && conversationRestart.receipt !== null && authoritativePaneSession !== null
    && conversationRestart.receipt.agentId === authoritativePaneSession.agentId
    && conversationRestart.receipt.paneId === authoritativePaneSession.paneId
    && conversationRestart.receipt.recovery.sessionId === authoritativePaneSession.sessionId);
  const conversationIdentityKey = current?.paneId && chatAgent
    ? `${current.paneId}\0${chatAgent}` : null;
  if (conversationIdentityKey && currentAgentRun?.sessionId
    && currentAgentDescriptor?.capabilities.conversation === true) {
    rememberRecent(conversationIdentityByPaneRef.current, conversationIdentityKey, {
      agentId: currentAgentRun.agentId,
      paneId: currentAgentRun.paneId,
      sessionId: currentAgentRun.sessionId,
    });
  }
  const activationOwner = conversationActivation.owner;
  const takeoverAvailable = !!currentAgentRun && !!activationOwner
    && conversationActivation.status === 'ready'
    && conversationActivation.descriptor !== null
    && activationOwner.agentId === currentAgentRun.agentId
    && activationOwner.paneId === currentAgentRun.paneId
    && activationOwner.runId === currentAgentRun.runId;
  invalidateRememberedConversationOnTakeover(
    conversationIdentityByPaneRef.current,
    conversationIdentityKey,
    currentAgentRun,
    takeoverAvailable,
  );
  const rememberedConversationIdentity = conversationIdentityKey
    ? conversationIdentityByPaneRef.current.get(conversationIdentityKey) ?? null : null;
  // A sessionless process is only authoritatively native/unmanaged after its activation descriptor is
  // available. While the managed App Server restarts, show explicit restart progress instead of
  // reclassifying the temporarily sessionless process as an unmanaged takeover.
  const currentConversationIdentity = durableConversationRecovery || conversationRestartInProgress
    ? null
    : activationPending && !currentAgentRun?.sessionId
    ? null
    : conversationIdentityForActivation(
      currentAgentRun,
      rememberedConversationIdentity,
      takeoverAvailable,
    );
  // Conversation capability owns one normalized Web Surface for every Agent. Provider identity stops at
  // Runtime discovery; Timeline and Composer never select a provider-specific implementation.
  const normalizedConversationRun = currentAgentDescriptor?.capabilities.conversation === true
    && currentAgentRun?.sessionId
    ? currentAgentRun : null;
  const conversationAccessReady = projectLiveReady && (!projectAgent.selection || normalizedConversationRun !== null);
  // Descriptor availability gates live operations, not the last verified history. Empty discovery during
  // restart must leave the identity intact so useAgentConversation can retain its projection and reconnect.
  const normalizedConversationIdentity = projectAgent.selection
    ? projectConversationDisplayIdentity ?? (retainedProjectConversation ? currentConversationIdentity ?? {
      agentId:retainedProjectConversation.nativeAgentId!,paneId:retainedProjectConversation.workspace.paneId,
      sessionId:retainedProjectConversation.nativeSessionId!,
    } : null)
    : currentConversationIdentity;
  // Keep the composer mounted while a selected conversation is temporarily
  // unresolved (for example during the first content fetch). Replacing it with
  // null would destroy the focused textarea and dismiss the soft keyboard.
  //
  // The pane's Agent (probed from /panes) and Runtime's run are published on separate cadences, so a
  // re-identification leaves a window where the two disagree and this pane has no resolved identity — while
  // the composer the user is typing in is still on screen. That window must not tear the composer down
  // either: unmounting the focused textarea dismisses the phone's keyboard mid-typing (measured: the pane
  // probe settles on another Agent one poll before its run is published, and the composer vanishes). Holding
  // it costs nothing — with the identity gone the descriptor is gone too, so the send button is already
  // disabled and the draft cannot reach the wrong conversation. A takeover/activation guide is the one case
  // that owns the page instead, so the composer still stands down for it.
  if (composerSurfaceKey && normalizedConversationIdentity) {
    lastComposerIdentityRef.current = {
      surfaceKey: composerSurfaceKey,
      revision: controlsRevision,
      identity: normalizedConversationIdentity,
    };
  }
  const heldByGuide = !!durableConversationRecovery || conversationRestartInProgress || activationPending
    || takeoverAvailable;
  const retainedComposerIdentity = !heldByGuide
    && lastComposerIdentityRef.current?.surfaceKey === composerSurfaceKey
    && lastComposerIdentityRef.current?.revision === controlsRevision
    ? lastComposerIdentityRef.current.identity : null;
  const retainedComposerIdentityAcrossSurface = !heldByGuide && composerSurfaceTransitionPending
    ? lastComposerIdentityRef.current?.identity ?? null : null;
  const composerIdentity = projectAgent.selection ? normalizedConversationIdentity : normalizedConversationIdentity ?? (chatLens
    ? (recoveryLookupUncertain ? rememberedConversationIdentity : null)
      ?? retainedComposerIdentityAcrossSurface ?? retainedComposerIdentity
    : null);
  const chatLensAvailable = !currentPaneIsPlaceholder && currentAgentDescriptor?.capabilities.conversation === true
    && conversationEnabled
    && (!!normalizedConversationRun || !!normalizedConversationIdentity
      || !!durableConversationRecovery
      || (currentAgentDescriptor.capabilities.conversationActivation === true && !!activationRun));
  // `lens` is the sole view owner. Availability controls only whether a terminal pane can opt into chat;
  // it must never evict an already selected chat view during a transient discovery or connection outage.
  useEffect(() => {
    if (
      suspended || lens !== 'chat'
      || (!projectTerminalChatUnsupported && (projectAgent.selection ? projectChatAllowed
        : (conversationEnabled || currentPaneIdentityPending || recoveryLookupUncertain
          || composerRetainedForSurface || composerSurfaceTransitionPending)))
      || !current?.paneId
    ) return;
    setLens('terminal');
    localStorage.setItem(`tw_lens_${current.paneId}`, 'terminal');
  }, [suspended, composerRetainedForSurface, composerSurfaceTransitionPending, conversationEnabled,
    current?.paneId, lens, recoveryLookupUncertain, projectAgent.selection, projectChatAllowed, projectTerminalChatUnsupported, currentPaneIdentityPending, setLens]);
  const conversationAgents = (agentDiscovery?.descriptors ?? [])
    .filter((descriptor) => descriptor.capabilities.conversation)
    .map((descriptor) => ({
      id: descriptor.id,
      label: descriptor.label,
      enabled: conversationEnabledByAgent[descriptor.id]
        ?? getAgentConversationEnabled(descriptor.id),
      experimental: descriptor.capabilityMetadata?.conversation?.experimental === true,
    }));
  const toggleAgentConversation = useCallback((agentId: string, enabled: boolean): void => {
    setAgentConversationEnabled(agentId, enabled);
    setConversationEnabledByAgent((currentValue) => ({ ...currentValue, [agentId]: enabled }));
    if (!enabled && agentId === chatAgent && current?.paneId
      && !projectStartupAvailable) {
      setLens('terminal');
      localStorage.setItem(`tw_lens_${current.paneId}`, 'terminal');
    }
  }, [chatAgent, current?.paneId, projectStartupAvailable, setLens]);

  return {
    chatLens, normalizedConversationIdentity, currentAgentDescriptor, conversationAccessReady,
    normalizedConversationRun, currentAgentRun, refreshAgentRun, activationRun, composerSurfaceKey,
    conversationActivation, composerIdentity, restartDeliveryPaused, chatLensAvailable,
    conversationAgents, toggleAgentConversation, conversationEnabled, projectChatLensEnabled,
  };
}
