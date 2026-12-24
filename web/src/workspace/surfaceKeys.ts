import type { useConversationAccess } from '../features/conversation/useConversationAccess.js';
import type { useRecovery } from '../features/conversation/useRecovery.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useSurface } from './useSurface.js';
import type { useNavigationState } from './useNavigationState.js';

interface Inputs {
  conversationAccess: Pick<ReturnType<typeof useConversationAccess>,
    'chatLens' | 'normalizedConversationIdentity' | 'activationRun' | 'currentAgentDescriptor'
    | 'composerSurfaceKey'
  >;
  chatRecovery: Pick<ReturnType<typeof useRecovery>, 'durableConversationRecovery'>;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent' | 'projectTerminal'>;
  surface: Pick<ReturnType<typeof useSurface>,
    'projectSurfaceNavigationKey' | 'retainedProjectTerminal' | 'displayWorkspace' | 'displayPaneId'
  >;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'navigationRevision' | 'controlsRevision'>;
}

export function surfaceKeys({ conversationAccess, chatRecovery, projects, surface, workspace }: Inputs) {
  const { chatLens, normalizedConversationIdentity, activationRun, currentAgentDescriptor,
    composerSurfaceKey } = conversationAccess;
  const { durableConversationRecovery } = chatRecovery;
  const { projectAgent, projectTerminal } = projects;
  const { projectSurfaceNavigationKey, retainedProjectTerminal, displayWorkspace, displayPaneId } = surface;
  const { navigationRevision, controlsRevision } = workspace;

  const paneSurfaceIdentity = !chatLens
    ? 'terminal'
    : durableConversationRecovery
      ? `conversation-recovery\0${durableConversationRecovery.operationId}`
      : normalizedConversationIdentity
      ? `conversation\0${normalizedConversationIdentity.agentId}\0${normalizedConversationIdentity.sessionId}`
      : activationRun && currentAgentDescriptor?.capabilities.conversationActivation === true
        ? `conversation-activation\0${activationRun.runId}` : 'chat-unavailable';
  const projectTerminalSurfaceKey = projectAgent.selection && !chatLens
    ? JSON.stringify([projectSurfaceNavigationKey, projectAgent.runtime?.operationId ?? retainedProjectTerminal?.operationId,
      displayWorkspace?.session.id, displayWorkspace?.session.name, displayWorkspace?.window.id, displayPaneId]) : projectTerminal.selection&&!chatLens?JSON.stringify(['terminal',projectTerminal.selection.projectId,projectTerminal.selection.terminalId,navigationRevision,projectTerminal.snapshot?.runtime.operationId,displayPaneId]):null;
  const paneSurfaceOwnerKey = projectTerminalSurfaceKey ?? `${displayPaneId ?? 'none'}\0${paneSurfaceIdentity}`;
  // Conversation controls own the focused textarea. Keep one controls fragment mounted while a chat
  // window changes so its async pane/Agent hydration can update props without replacing the Composer DOM;
  // the Composer refreshes its draft and identity when the session changes. Terminal controls still reset
  // on an intentional pane navigation.
  const paneSurfaceControlsKey = chatLens
    ? 'conversation-controls'
    : projectTerminalSurfaceKey ?? `${composerSurfaceKey ?? 'none'}\0${controlsRevision}`;

  return {
    projectTerminalSurfaceKey, paneSurfaceOwnerKey, paneSurfaceControlsKey,
  };
}
