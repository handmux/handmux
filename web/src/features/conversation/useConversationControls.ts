import { projectStopFailure } from '../project/useProjectAgentMenu.js';
import { useCallback, useMemo, useRef } from 'react';
import { t } from '../../i18n';
import type { AgentRunRef } from '../../agentCatalog.js';
import { canSendConversation, useAgentConversation } from '../../hooks/useAgentConversation.js';
import { useAgentInteraction } from '../../hooks/useAgentInteraction.js';
import { useAgentSessionControl } from '../../hooks/useAgentSessionControl.js';
import { useAgentConversationControls } from '../../hooks/useAgentConversationControls.js';
import { projectConversationActivity, projectConversationSubmissions, projectConversationTimeline } from '../../conversationSubmissionProjection.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useAccessState } from '../../app/useAccessState.js';
import type { useConversationAccess } from './useConversationAccess.js';
import type { useRecovery } from './useRecovery.js';
import type { useConversationTarget } from './useConversationTarget.js';
import type { useProjectOpening } from '../project/useProjectOpening.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useRestartNotice } from './useRestartNotice.js';

import type { ObservationMode } from '../../hooks/useStreamEpoch.js';

interface Inputs {
  observation?: ObservationMode;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent' | 'projectTerminal'>;
  surface: Pick<ReturnType<typeof useSurface>,
    'projectConversationDisplayKey' | 'displayWorkspace' | 'projectConversationDisplayIdentity'
    | 'liveProjectRun' | 'projectConversationAccessKey' | 'projectSurfaceNavigationKey'
    | 'projectLiveReady' | 'terminalTarget'
  >;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'navigationRevision'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
  conversationAccess: Pick<ReturnType<typeof useConversationAccess>,
    'chatLens' | 'normalizedConversationIdentity' | 'currentAgentDescriptor'
    | 'conversationAccessReady' | 'normalizedConversationRun' | 'currentAgentRun'
    | 'refreshAgentRun'
  >;
  chatRecovery: Pick<ReturnType<typeof useRecovery>, 'conversationRestart' | 'currentKind'>;
  conversationTarget: Pick<ReturnType<typeof useConversationTarget>, 'restartChatOwner'>;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'roleOpenedRef'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth' | 'onAuthFail'>;
  restartNotice: Pick<ReturnType<typeof useRestartNotice>, 'setRestartToast'>;
}

export function useConversationControls({ observation, projects, surface, workspace, access, conversationAccess, chatRecovery, conversationTarget,
  projectOpening, authentication, restartNotice }: Inputs) {
  const { projectAgent, projectTerminal } = projects;
  const { projectConversationDisplayKey, displayWorkspace, projectConversationDisplayIdentity,
    liveProjectRun, projectConversationAccessKey, projectSurfaceNavigationKey, projectLiveReady,
    terminalTarget } = surface;
  const { navigationRevision } = workspace;
  const { needToken } = access;
  const { chatLens, normalizedConversationIdentity, currentAgentDescriptor, conversationAccessReady,
    normalizedConversationRun, currentAgentRun, refreshAgentRun } = conversationAccess;
  const { conversationRestart, currentKind } = chatRecovery;
  const { restartChatOwner } = conversationTarget;
  const { roleOpenedRef } = projectOpening;
  const { handledAuth, onAuthFail } = authentication;
  const { setRestartToast } = restartNotice;

  const controlsReadbackRef = useRef<{ run: AgentRunRef | null; refresh: () => Promise<void> } | null>(null);
  const captureControlsReadback = useCallback((target: AgentRunRef) => {
    const active = controlsReadbackRef.current;
    if (!active?.run || active.run.agentId !== target.agentId || active.run.paneId !== target.paneId
      || active.run.runId !== target.runId || active.run.sessionId !== target.sessionId) return null;
    return active.refresh;
  }, []);
  const conversationDisplayKey = projectAgent.selection ? projectConversationDisplayKey
    : JSON.stringify([projectTerminal.selection, navigationRevision, projectTerminal.snapshot?.runtime.operationId, displayWorkspace?.paneId]);
  const conversationDisplayIdentity = !needToken && chatLens ? normalizedConversationIdentity : null;
  const conversationControlCapabilities = currentAgentDescriptor?.capabilities;
  // Project roles own their launch and recovery. A replacement pane cannot use the shell restart receipt.
  const restartAction = projectAgent.selection ? {
    ...conversationRestart,
    canRestart: conversationAccessReady && !!projectAgent.role && !!projectAgent.runtime?.canStop
      && !!projectAgent.runtime.operationId && !!projectConversationDisplayIdentity && !projectAgent.starting
      && normalizedConversationRun?.runId === liveProjectRun?.runId
      && normalizedConversationRun?.sessionId === liveProjectRun?.sessionId,
    confirmationKey: JSON.stringify([projectConversationAccessKey, projectAgent.role?.version]),
    confirmHint: t('project.agent.restartConfirmHint'),
    restart: async () => {
      if (!projectAgent.role || !projectAgent.runtime) return;
      restartChatOwner.current = projectSurfaceNavigationKey;
      roleOpenedRef.current = null;
      try {
        await projectAgent.launch(projectAgent.role, projectAgent.runtime, 'restart');
      } catch (error) {
        if (handledAuth(error)) return;
        setRestartToast(projectStopFailure(error, 'project.agent.restartUnconfirmed'));
        void projectAgent.refresh();
      }
    },
  } : conversationRestart;
  const agentInteraction = useAgentInteraction(
    chatLens && (!projectTerminal.selection||projectLiveReady) && normalizedConversationRun ? normalizedConversationRun : null,
    projectLiveReady && conversationControlCapabilities?.interaction === true,
    onAuthFail,
    currentAgentDescriptor && conversationControlCapabilities?.interaction !== true ? null : conversationDisplayIdentity,
    observation,
  );
  const sessionControlRun = chatLens && currentAgentDescriptor?.capabilities.sessionControl === true
    && !!currentAgentRun?.sessionId && currentAgentRun.agentId === normalizedConversationIdentity?.agentId
    && currentAgentRun.paneId === normalizedConversationIdentity.paneId
    && currentAgentRun.sessionId === normalizedConversationIdentity.sessionId ? currentAgentRun : null;
  const modelDisplayIdentity = !currentAgentDescriptor || conversationControlCapabilities?.sessionControl === true
    ? conversationDisplayIdentity : null;
  const agentSessionControl = useAgentSessionControl(sessionControlRun, onAuthFail, modelDisplayIdentity);
  const genericConversation = useAgentConversation(
    chatLens && !needToken ? normalizedConversationRun : null,
    onAuthFail,
    refreshAgentRun,
    chatLens && !needToken ? normalizedConversationIdentity : null,
    !!displayWorkspace && chatLens && !needToken,
    { key: projectAgent.selection ? projectConversationAccessKey : JSON.stringify([conversationDisplayKey, terminalTarget,
      currentAgentRun?.runId, currentAgentRun?.sessionId]), displayKey: conversationDisplayKey, allowed: conversationAccessReady },
    captureControlsReadback,
    agentSessionControl.onModelChanged,
    observation,
  );
  const conversationSendable = canSendConversation((genericConversation.displayDescriptor ?? genericConversation.descriptor)?.capabilities);
  const conversationControlsEnabled = !!conversationControlCapabilities && [
    conversationControlCapabilities.conversationGoal,
    conversationControlCapabilities.conversationPlan,
    conversationControlCapabilities.conversationContext,
    conversationControlCapabilities.conversationPermission,
    conversationControlCapabilities.conversationCommands,
  ].some(Boolean) || conversationSendable;
  const controlsRun = conversationDisplayIdentity && projectLiveReady && conversationControlsEnabled ? normalizedConversationRun : null;
  const agentConversationControls = useAgentConversationControls(controlsRun, !!controlsRun && observation !== 'paused', onAuthFail,
    conversationControlsEnabled || !currentAgentDescriptor ? conversationDisplayIdentity : null);
  const showConversationMilestones = conversationControlCapabilities?.conversationGoal === true
    || conversationControlCapabilities?.conversationPlan === true || !!agentConversationControls.snapshot?.goal
    || !!agentConversationControls.snapshot?.plan || !!agentConversationControls.snapshot?.goalActions?.length;
  controlsReadbackRef.current = { run: controlsRun, refresh: agentConversationControls.refresh };
  const serverConversationActivity = agentConversationControls.snapshot?.activity
    ?? agentConversationControls.snapshot?.context?.activity
    ?? (genericConversation.status === 'loading' || genericConversation.status === 'reconnecting'
      ? 'unknown'
      : currentKind === 'compacting' ? 'compacting'
        : currentKind === 'permission' ? 'waiting'
          : currentKind === 'working' ? 'working' : 'idle');
  const canonicalConversationItems = genericConversation.canonicalItems ?? genericConversation.items;
  const conversationSubmissionProjection = useMemo(() => projectConversationSubmissions(
    canonicalConversationItems,
    genericConversation.localSubmissions ?? [],
    agentConversationControls.snapshot?.queue?.items ?? [],
    genericConversation.submissionReceipts ?? [],
  ), [canonicalConversationItems, genericConversation.localSubmissions,
    agentConversationControls.snapshot?.queue?.items, genericConversation.submissionReceipts]);
  const conversationActivity = projectConversationActivity(
    serverConversationActivity,
    conversationSubmissionProjection.timeline,
  );
  const projectedConversation = useMemo(() => ({
    ...genericConversation,
    items: projectConversationTimeline(
      canonicalConversationItems,
      conversationSubmissionProjection.timeline,
    ),
  }), [canonicalConversationItems, conversationSubmissionProjection.timeline, genericConversation]);

  return {
    conversationControlCapabilities, agentSessionControl, agentConversationControls,
    genericConversation, projectedConversation, conversationActivity, agentInteraction,
    conversationDisplayKey, showConversationMilestones, conversationSendable,
    conversationSubmissionProjection, serverConversationActivity, restartAction, sessionControlRun,
  };
}
