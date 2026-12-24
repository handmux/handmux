import { useState, useCallback, useRef } from 'react';
import { t } from '../i18n';
import { terminalSessionCapabilities } from '../terminalSessions.js';
import type { CurrentWorkspace } from './types.js';
import type { WorkspaceLens } from '../components/LensSwitch.jsx';
import type { AgentConversationIdentity } from '../hooks/useAgentConversation.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useDiscoveryState } from './useDiscoveryState.js';
import type { useAccessState } from '../app/useAccessState.js';

interface Inputs {
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'projectAgent' | 'projectTerminal' | 'selectedProjectItem' | 'projectSelection'
    | 'projectSelectionRef'
  >;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'current' | 'navigationRevision' | 'rootView' | 'currentRef' | 'perspectiveRef'
  >;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>,
    'projectSelectionOwnerKey' | 'projectTopologyHealthy' | 'projectDiscoveryHealthy'
    | 'agentDiscovery'
  >;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function useSurface({ projects, workspace, discoveryState, access }: Inputs) {
  const { projectAgent, projectTerminal, selectedProjectItem, projectSelection, projectSelectionRef } = projects;
  const { current, navigationRevision, rootView, currentRef, perspectiveRef } = workspace;
  const { projectSelectionOwnerKey, projectTopologyHealthy, projectDiscoveryHealthy, agentDiscovery } = discoveryState;
  const { needToken } = access;

  const liveProjectTarget = projectAgent.runtime?.target;
  const liveProjectRun = projectAgent.runtime?.run;
  const currentPaneIdentityPending = current?.panes.find(pane => pane.id === current.paneId)?.agentIdentityPending === true;
  // Runtime owns the carrier independently of whether a provider session/run is ready.
  // Only a fresh target and real opened topology can authorize terminal access.
  const terminalTarget=projectTerminal.snapshot?.runtime.target;
  const openingTarget = projectTerminal.selection ? terminalTarget : liveProjectTarget;
  const openingOperation = projectTerminal.selection ? projectTerminal.snapshot?.runtime.operationId : projectAgent.runtime?.operationId;
  const projectOpeningOwner = JSON.stringify(['opening', projectSelectionOwnerKey, openingOperation,
    openingTarget?.sessionId, openingTarget?.sessionName, openingTarget?.windowId, openingTarget?.paneId]);
  const projectOpeningOwnerRef = useRef(projectOpeningOwner);
  projectOpeningOwnerRef.current = projectOpeningOwner;
  const selectedTerminalReady=!!projectTerminal.selection&&projectTerminal.verified&&!projectTerminal.error&&projectTopologyHealthy&&!!terminalTarget&&!!current&&['running','dead'].includes(projectTerminal.snapshot?.runtime.status??'')
    &&current.session.id===terminalTarget.sessionId&&current.session.name===terminalTarget.sessionName&&current.window.id===terminalTarget.windowId&&current.paneId===terminalTarget.paneId;
  const projectCarrierReady = !needToken && ((!projectAgent.selection&&!projectTerminal.selection) || selectedTerminalReady || (projectAgent.verified && !projectAgent.error
    && projectTopologyHealthy && !!current && !!liveProjectTarget
    && (['running', 'starting', 'interrupted'].includes(projectAgent.runtime?.status ?? '')
      || projectAgent.runtime?.error === 'launch-unsupported')
    && current.session.id === liveProjectTarget.sessionId && current.session.name === liveProjectTarget.sessionName
    && current.window.id === liveProjectTarget.windowId && current.paneId === liveProjectTarget.paneId));
  const projectDocumentPane = selectedProjectItem && selectedProjectItem.kind !== 'project' && projectCarrierReady ? current : null;
  // An owned dead carrier still supplies real output, but cannot accept terminal input.
  const projectCarrierEnded = projectCarrierReady && ((!!projectAgent.selection && projectAgent.runtime?.carrierDead === true)|| (!!projectTerminal.selection&&projectTerminal.snapshot?.runtime.status==='dead'));
  const terminalCapabilities = terminalSessionCapabilities(current?.session);
  const currentPaneIsPlaceholder = current?.panes.find(pane => pane.id === current.paneId)?.renderable === false;
  const projectCarrierWritable = projectCarrierReady && !projectCarrierEnded && terminalCapabilities.input && !currentPaneIsPlaceholder;
  const projectConversationDisplayIdentity:AgentConversationIdentity|null = projectAgent.selection && projectCarrierReady
    && projectDiscoveryHealthy && liveProjectRun?.sessionId
    && ['running','starting'].includes(projectAgent.runtime?.status??'')
    && agentDiscovery?.runs.some(run=>run.agentId===liveProjectRun.agentId && run.runId===liveProjectRun.runId
      && run.paneId===liveProjectTarget?.paneId && run.sessionId===liveProjectRun.sessionId)
    ? {agentId:liveProjectRun.agentId,paneId:liveProjectRun.paneId,sessionId:liveProjectRun.sessionId} : null;
  const projectLiveReady = projectCarrierWritable && !currentPaneIdentityPending && (!projectAgent.selection || (projectDiscoveryHealthy && !!liveProjectRun
    && ['running', 'starting'].includes(projectAgent.runtime?.status ?? '')
    && agentDiscovery?.runs.some(run => run.agentId === liveProjectRun.agentId && run.runId === liveProjectRun.runId
      && run.paneId === liveProjectRun.paneId && run.sessionId === liveProjectRun.sessionId) === true));
  const projectConversationAccessKey = JSON.stringify([
    projectAgent.selection?.projectId, projectAgent.selection?.roleId, navigationRevision,
    projectAgent.runtime?.operationId, liveProjectRun?.agentId, liveProjectRun?.runId, liveProjectRun?.sessionId,
    liveProjectTarget?.sessionId, liveProjectTarget?.sessionName, liveProjectTarget?.windowId, liveProjectTarget?.paneId,
  ]);
  const projectConversationDisplayKey = JSON.stringify([projectAgent.selection?.projectId,
    projectAgent.selection?.roleId,navigationRevision,projectAgent.runtime?.operationId]);
  // Discovery UI follows the selected role/operation/carrier, not polling or live run generations.
  const projectPendingOwnerKey = JSON.stringify([
    projectAgent.selection?.projectId, projectAgent.selection?.roleId, navigationRevision,
    projectAgent.runtime?.operationId, liveProjectTarget?.sessionId, liveProjectTarget?.sessionName,
    liveProjectTarget?.windowId, liveProjectTarget?.paneId,
  ]);
  // The two existing startup-guide locations share one current navigation deadline. Moving into
  // PaneSurfaceHost after topology resolves must not restart an already elapsed discovery wait.
  const projectPendingWaitRef = useRef<{ownerKey: string; deadline: number} | null>(null);
  if (!needToken && rootView === 'project' && projectAgent.selection?.roleId) {
    if (projectPendingWaitRef.current?.ownerKey !== projectPendingOwnerKey) {
      projectPendingWaitRef.current = {ownerKey: projectPendingOwnerKey, deadline: Date.now() + 15_000};
    }
  } else projectPendingWaitRef.current = null;
  const projectPendingDeadline = projectPendingWaitRef.current?.deadline ?? 0;
  const projectEndedOwnerRef = useRef<string | null>(null);
  projectEndedOwnerRef.current = projectCarrierEnded ? projectConversationAccessKey : null;
  const pendingProjectLensRef = useRef<WorkspaceLens>('chat');
  const [lensSelection, setLensSelection] = useState<{
    paneId: string | null;
    value: WorkspaceLens;
  }>({ paneId: null, value: 'terminal' });
  // Keep only the mounted Surface display identity through uncertain revalidation.
  // This ref never supplies current/currentRef or authorizes transport/input.
  const projectSurfaceNavigationKey = projectAgent.selection?.roleId
    ? JSON.stringify([projectAgent.selection.projectId, projectAgent.selection.roleId, navigationRevision]) : null;
  const projectDisplayRef = useRef<{
    owner: string; workspace: CurrentWorkspace; operationId: string | undefined; lens: WorkspaceLens; nativeSessionId?: string; nativeAgentId?: string;
  } | null>(null);
  const previousDisplay = projectDisplayRef.current;
  if (previousDisplay && (needToken || previousDisplay.owner !== projectSurfaceNavigationKey
    || (projectAgent.runtime?.operationId && projectAgent.runtime.operationId !== previousDisplay.operationId)
    || (liveProjectRun?.sessionId && previousDisplay.nativeSessionId && liveProjectRun.sessionId !== previousDisplay.nativeSessionId)
    || (liveProjectTarget && (liveProjectTarget.sessionId !== previousDisplay.workspace.session.id
      || liveProjectTarget.sessionName !== previousDisplay.workspace.session.name
      || liveProjectTarget.windowId !== previousDisplay.workspace.window.id
      || liveProjectTarget.paneId !== previousDisplay.workspace.paneId))
    || (projectAgent.verified && ((previousDisplay.lens === 'chat' && projectAgent.runtime?.carrierDead === true)
      || projectAgent.runtime?.status === 'stopped'
      || projectAgent.runtime?.error === 'identity-mismatch'
      || (!liveProjectTarget && projectAgent.runtime?.error !== 'launch-unknown'))))) {
    projectDisplayRef.current = null;
  }
  const surfaceDisplay = projectDisplayRef.current;
  const retainedProjectTerminal = surfaceDisplay && (lensSelection.paneId === surfaceDisplay.workspace.paneId
    ? lensSelection.value === 'terminal'
    : localStorage.getItem('tw_lens_' + surfaceDisplay.workspace.paneId) !== 'chat')
    ? surfaceDisplay : null;
  const retainedProjectConversation = surfaceDisplay?.lens === 'chat' && surfaceDisplay.nativeSessionId && surfaceDisplay.nativeAgentId
    && (lensSelection.paneId !== surfaceDisplay.workspace.paneId || lensSelection.value === 'chat') ? surfaceDisplay : null;
  const displayWorkspace: CurrentWorkspace | null = projectAgent.selection
    ? (current && liveProjectTarget?.paneId === current.paneId ? current
      : retainedProjectTerminal?.workspace ?? retainedProjectConversation?.workspace ?? null) : current;
  const displayPaneId = displayWorkspace?.paneId ?? null;
  const displayedPane = displayWorkspace?.panes.find(pane => pane.id === displayPaneId);
  const placeholderPane = displayedPane?.renderable === false ? displayedPane : null;
  const projectAccessRef = useRef({ ready: projectLiveReady, terminalReady: projectCarrierWritable, selection: projectSelection, paneId: current?.paneId });
  projectAccessRef.current = { ready: projectLiveReady, terminalReady: projectCarrierWritable, selection: projectSelection, paneId: current?.paneId };
  const currentPaneId = current?.paneId ?? null;
  // Resolve a pane's saved lens during render. Waiting for an effect would commit the previous pane's
  // lens once, briefly mounting the wrong Terminal/Conversation consumer and issuing avoidable requests.
  const projectLensPaneId = liveProjectTarget?.paneId ?? surfaceDisplay?.workspace.paneId ?? null;
  const savedProjectLens = projectLensPaneId ? localStorage.getItem('tw_lens_' + projectLensPaneId) : null;
  const projectLens: WorkspaceLens = projectLensPaneId
    ? lensSelection.paneId === projectLensPaneId ? lensSelection.value
      : savedProjectLens === 'terminal' || savedProjectLens === 'chat' ? savedProjectLens
        : 'chat'
    : pendingProjectLensRef.current;
  const lens: WorkspaceLens = projectAgent.selection ? projectLens
    : lensSelection.paneId === displayPaneId ? lensSelection.value
      : localStorage.getItem('tw_lens_' + currentPaneId) === 'chat' ? 'chat' : 'terminal';
  if (projectAgent.selection && projectLensPaneId) pendingProjectLensRef.current = projectLens;
  if (projectCarrierReady && projectSurfaceNavigationKey && current
    && (lens === 'terminal' || projectConversationDisplayIdentity)) {
    projectDisplayRef.current = { owner: projectSurfaceNavigationKey, workspace: current,
      operationId: projectAgent.runtime?.operationId, lens,
      ...(liveProjectRun?.sessionId ? {nativeSessionId:liveProjectRun.sessionId,nativeAgentId:liveProjectRun.agentId} : {}) };
  } else if (surfaceDisplay && lens !== surfaceDisplay.lens) {
    projectDisplayRef.current = null;
  }
  const setLens = useCallback((value: WorkspaceLens): void => {
    setLensSelection({ paneId: displayPaneId, value });
  }, [displayPaneId]);
  const projectStoppedAction = projectCarrierEnded && projectAgent.selection ? {
    label: t('project.agent.stopped'), actionLabel: t('project.agent.goToStart'), onAction: () => {
      const selected = projectSelectionRef.current, workspace = currentRef.current;
      if (perspectiveRef.current !== 'project' || projectEndedOwnerRef.current !== projectConversationAccessKey
        || projectSurfaceNavigationKey !== JSON.stringify([selected?.projectId, selected?.roleId, navigationRevision])
        || !liveProjectTarget || workspace?.session.id !== liveProjectTarget.sessionId
        || workspace.session.name !== liveProjectTarget.sessionName || workspace.window.id !== liveProjectTarget.windowId
        || workspace.paneId !== liveProjectTarget.paneId) return;
      setLens('chat'); localStorage.setItem('tw_lens_' + liveProjectTarget.paneId, 'chat');
    },
  } : projectCarrierEnded&&projectTerminal.selection?{label:t('project.agent.stopped')}:undefined;

  return {
    currentPaneId, lens, projectAccessRef, projectCarrierWritable, currentPaneIsPlaceholder,
    projectDocumentPane, projectOpeningOwnerRef, projectSurfaceNavigationKey, setLensSelection,
    terminalCapabilities, pendingProjectLensRef, projectLiveReady, projectConversationDisplayIdentity,
    displayWorkspace, currentPaneIdentityPending, retainedProjectConversation, setLens,
    projectConversationDisplayKey, liveProjectRun, projectConversationAccessKey, terminalTarget,
    retainedProjectTerminal, displayPaneId, openingTarget, projectOpeningOwner, liveProjectTarget,
    projectCarrierReady, projectPendingOwnerKey, projectPendingDeadline, projectStoppedAction,
    placeholderPane,
  };
}
