import { useToastVisible } from '../overlays/Toast.js';
import { useLayoutEffect } from 'react';
import { t } from '../i18n';
import { useWorkspaceNotice, type WorkspaceFailure } from '../hooks/useWorkspaceNotice.js';
import type { useSurface } from './useSurface.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useResources } from '../app/useResources.js';
import type { useDiscoveryState } from './useDiscoveryState.js';
import type { usePaneRequests } from './usePaneRequests.js';
import type { useConversationAccess } from '../features/conversation/useConversationAccess.js';
import type { useRecovery } from '../features/conversation/useRecovery.js';
import type { useConversationControls } from '../features/conversation/useConversationControls.js';
import type { useDiscovery } from './useDiscovery.js';
import type { useViewport } from '../app/useViewport.js';
import type { useRestartNotice } from '../features/conversation/useRestartNotice.js';
import type { useAccessState } from '../app/useAccessState.js';

interface Inputs {
  surface: Pick<ReturnType<typeof useSurface>,
    'openingTarget' | 'projectOpeningOwner' | 'displayWorkspace' | 'lens'
  >;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'projectOpeningError' | 'navigationError' | 'rootView' | 'navigationRevision' | 'current'
  >;
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'selectedProjectItem' | 'projectTerminal' | 'projectTabItems' | 'projectRoleState'
    | 'terminalListState' | 'selectedProjectId' | 'projectRoles' | 'projectTerminals'
    | 'projectAgent'
  >;
  toolsHost: Pick<ReturnType<typeof useResources>,
    'visibleProjectPageId' | 'ownedProjectRetry' | 'tools'
  >;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>,
    'setProjectReadIssues' | 'projectSelectionOwnerKey' | 'projectReadIssues' | 'projectReadOwnerKey'
  >;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>, 'setTopologyRetryRevision'>;
  conversationAccess: Pick<ReturnType<typeof useConversationAccess>,
    'normalizedConversationIdentity' | 'chatLens' | 'conversationAccessReady'
  >;
  chatRecovery: Pick<ReturnType<typeof useRecovery>,
    'durableConversationRecovery' | 'conversationRestartInProgress'
  >;
  conversationControls: Pick<ReturnType<typeof useConversationControls>, 'genericConversation'>;
  discovery: Pick<ReturnType<typeof useDiscovery>, 'retryProjectDiscovery'>;
  viewport: Pick<ReturnType<typeof useViewport>, 'editingWorkspace'>;
  restartNotice: Pick<ReturnType<typeof useRestartNotice>, 'restartToast'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function useWorkspaceStatus({ surface, workspace, projects, toolsHost, discoveryState, paneRequests, conversationAccess,
  chatRecovery, conversationControls, discovery, viewport, restartNotice, access }: Inputs) {
  const { openingTarget, projectOpeningOwner, displayWorkspace, lens } = surface;
  const { projectOpeningError, navigationError, rootView, navigationRevision, current } = workspace;
  const { selectedProjectItem, projectTerminal, projectTabItems, projectRoleState, terminalListState,
    selectedProjectId, projectRoles, projectTerminals, projectAgent } = projects;
  const { visibleProjectPageId, ownedProjectRetry, tools } = toolsHost;
  const { setProjectReadIssues, projectSelectionOwnerKey, projectReadIssues, projectReadOwnerKey } = discoveryState;
  const { setTopologyRetryRevision } = paneRequests;
  const { normalizedConversationIdentity, chatLens, conversationAccessReady } = conversationAccess;
  const { durableConversationRecovery, conversationRestartInProgress } = chatRecovery;
  const { genericConversation } = conversationControls;
  const { retryProjectDiscovery } = discovery;
  const { editingWorkspace } = viewport;
  const { restartToast } = restartNotice;
  const { needToken } = access;

  const openingFailure = openingTarget && projectOpeningError?.key === projectOpeningOwner ? projectOpeningError : null;
  const openingRecovery = !displayWorkspace ? openingFailure : null;
  const navigationRecovery = !selectedProjectItem && !displayWorkspace ? navigationError : null;
  const terminalRuntime = projectTerminal.snapshot?.runtime;
  const terminalCommandUnconfirmed = terminalRuntime?.commandUnconfirmed && !projectTerminal.error;
  const terminalRuntimeMessage = t(terminalCommandUnconfirmed
    ? 'project.terminal.commandUnconfirmed' : 'project.terminal.unavailable');
  const showResourceRecovery = !!visibleProjectPageId && !projectTabItems.length;
  const agentsNeedRecovery = showResourceRecovery && !!projectRoleState?.error && !projectRoleState.loaded;
  const terminalsNeedRecovery = showResourceRecovery && !!terminalListState?.error && !terminalListState.loaded;
  const projectNoticeScope = JSON.stringify([rootView, navigationRevision, selectedProjectItem,
    current?.session.id, current?.window.id, current?.paneId]);
  const retryAgentList = ownedProjectRetry(() => selectedProjectId ? projectRoles.refresh(selectedProjectId) : undefined);
  const retryTerminalList = ownedProjectRetry(() => selectedProjectId ? projectTerminals.refresh(selectedProjectId) : undefined);
  const retryOpeningAgent = (projectAgent.verified && openingFailure?.retry) || ownedProjectRetry(projectAgent.refresh);
  const retryOpeningTerminal = (projectTerminal.verified && openingFailure?.retry
    && ['running', 'dead'].includes(projectTerminal.snapshot?.runtime.status ?? '') && openingFailure.retry)
    || ownedProjectRetry(projectTerminal.refresh);
  const retryProjectTopology = ownedProjectRetry(() => {
    setProjectReadIssues(issues => issues.topology?.owner === projectSelectionOwnerKey ? {...issues, topology:null} : issues);
    setTopologyRetryRevision(value => value + 1);
  });
  const workKey = JSON.stringify([rootView, selectedProjectItem, navigationRevision, displayWorkspace?.session.id,
    displayWorkspace?.window.id, displayWorkspace?.paneId, lens, normalizedConversationIdentity?.sessionId]);
  useLayoutEffect(tools.collapse, [workKey, tools.collapse]);
  const showingConversation = chatLens && !!displayWorkspace && !!normalizedConversationIdentity
    && !durableConversationRecovery && !conversationRestartInProgress;
  const conversationShowsConnectionFailure = showingConversation
    && (genericConversation.status === 'error' || (genericConversation.canonicalReady
      && (!conversationAccessReady || genericConversation.status === 'reconnecting')));
  const workspaceFailures: WorkspaceFailure[] = [];
  if (navigationError && !navigationRecovery) workspaceFailures.push(navigationError);
  if (openingFailure && !openingRecovery && !conversationShowsConnectionFailure) workspaceFailures.push({...openingFailure,
    retry: projectTerminal.selection ? retryOpeningTerminal : retryOpeningAgent});
  const addProjectFailure = (kind: string, message: string, retry: WorkspaceFailure['retry'], pending = false): void => {
    workspaceFailures.push({key: `${projectNoticeScope}:${kind}`, message, retry, pending});
  };
  if (rootView === 'project' && displayWorkspace && projectTerminal.selection
    && (terminalCommandUnconfirmed
      || terminalRuntime?.error === 'identity-mismatch'
      || (!showingConversation && (projectTerminal.error || terminalRuntime?.status === 'unavailable')))) {
    addProjectFailure('terminal', terminalRuntimeMessage, ownedProjectRetry(projectTerminal.refresh));
  }
  if (rootView === 'project' && selectedProjectItem && !showingConversation) {
    if (projectAgent.readFailed && (displayWorkspace || selectedProjectItem.kind === 'project')) {
      addProjectFailure('agent', t(selectedProjectItem.kind === 'project' ? 'project.restoreFailed' : 'project.agent.runtimeReadFailed'),
        ownedProjectRetry(projectAgent.refresh));
    }
    if (displayWorkspace && projectReadIssues.discovery && projectReadIssues.discovery.owner === projectReadOwnerKey) {
      addProjectFailure('discovery', projectReadIssues.discovery.message, ownedProjectRetry(retryProjectDiscovery));
    }
    if (displayWorkspace && projectReadIssues.topology && projectReadIssues.topology.owner === projectSelectionOwnerKey) {
      addProjectFailure('topology', projectReadIssues.topology.message, retryProjectTopology);
    }
    if (!agentsNeedRecovery && (projectRoleState?.error || projectRoleState?.loading)) {
      addProjectFailure('agent-list', t('project.page.agentsReadFailed'), retryAgentList, !projectRoleState.error);
    }
    if (!terminalsNeedRecovery && (terminalListState?.error || terminalListState?.loading)) {
      addProjectFailure('terminal-list', t('project.page.terminalsReadFailed'), retryTerminalList, !terminalListState.error);
    }
  }
  // Keep the bottom toast away from the input until focus and the keyboard's closing animation settle.
  const toastVisible = useToastVisible();
  const workspaceNoticeBlocked = editingWorkspace || toastVisible || !!restartToast;
  const workspaceNotice = useWorkspaceNotice(needToken ? [] : workspaceFailures, workspaceNoticeBlocked);

  return {
    workspaceNoticeBlocked, workspaceNotice, agentsNeedRecovery, terminalsNeedRecovery,
    retryAgentList, retryTerminalList, navigationRecovery, openingRecovery, terminalRuntimeMessage,
    retryOpeningTerminal, retryOpeningAgent,
  };
}
