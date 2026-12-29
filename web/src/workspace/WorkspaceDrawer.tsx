import { useDrawerFocus } from '../interaction/useDrawerFocus.js';
import type { useInput } from '../app/useInput.js';
import Drawer from '../components/Drawer.jsx';
import type { useWorkspaceLayout } from '../layout/useWorkspaceLayout.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useSurface } from './useSurface.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { navigationMarks } from './navigationMarks.js';
import type { useBoundSessions } from '../features/session/useBoundSessions.js';
import type { useSettings } from '../app/useSettings.js';
import type { useProjectNavigation } from '../features/project/useProjectNavigation.js';
import type { useProjectEntry } from '../features/project/useProjectEntry.js';
import type { useProjectActions } from '../features/project/useProjectActions.js';
import type { useBindings } from '../features/session/useBindings.js';
import type { useSessionSelection } from '../features/session/useSessionSelection.js';
import type { useTakeover } from '../features/session/useTakeover.js';
import type { useWindowCommands } from '../features/session/useWindowCommands.js';
import type { useTerminalManagement } from '../features/terminal/useTerminalManagement.js';
import type { useInbox } from '../features/inbox/useInbox.js';
import type { useDiscoveryState } from './useDiscoveryState.js';
import type { useAccessState } from '../app/useAccessState.js';
import type { usePaneRequests } from './usePaneRequests.js';

interface Inputs {
  input: Pick<ReturnType<typeof useInput>, 'focusTerminal' | 'terminalOverlayOpen'>;
  layout: ReturnType<typeof useWorkspaceLayout>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'rootView' | 'current' | 'sessionSelectionRef' | 'drawerCloseTimerRef' | 'perspectiveRef'
  >;
  surface: Pick<ReturnType<typeof useSurface>, 'displayWorkspace' | 'projectCarrierWritable'>;
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'savedProject' | 'selectedProjectId' | 'projectTerminal' | 'projectAgent'
  >;
  marks: Pick<ReturnType<typeof navigationMarks>, 'navigationPanes' | 'windowAgents'>;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>,
    'bound' | 'reorderSessions' | 'drawerRevealRevision' | 'drawerBoundRevealRevision' | 'drawerWindowOrderVersion'
  >;
  settings: Pick<ReturnType<typeof useSettings>, 'serverReloadRequired' | 'setBindOpen' | 'openSettings'>;
  projectNavigation: Pick<ReturnType<typeof useProjectNavigation>, 'enterProjectPage'>;
  projectEntry: Pick<ReturnType<typeof useProjectEntry>, 'enterProjectAgent' | 'enterProjectTerminal'>;
  projectActions: Pick<ReturnType<typeof useProjectActions>,
    'openProjectAddMenu' | 'openNewProjectAgent' | 'openNewProjectTerminal' | 'openProjectAdoption'
    | 'openProjectTerminalMenu' | 'recordProjectRole' | 'openProjectRoleMenu'
  >;
  bindings: Pick<ReturnType<typeof useBindings>, 'unbindProject' | 'unbindSession'>;
  sessionSelection: Pick<ReturnType<typeof useSessionSelection>, 'selectCachedSession'>;
  takeover: Pick<ReturnType<typeof useTakeover>, 'orphans' | 'setTakeoverTarget'>;
  windowCommands: Pick<ReturnType<typeof useWindowCommands>,
    'openNewWindowForSession' | 'renameSessionFromDrawer' | 'deleteSessionFromDrawer'
    | 'moveSessionFromDrawer'
  >;
  terminalManagement: Pick<ReturnType<typeof useTerminalManagement>, 'windowManagement'>;
  inbox: Pick<ReturnType<typeof useInbox>, 'sessionInbox' | 'projectInbox' | 'paneInbox'>;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>, 'agentDiscovery'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>,
    'navigationIdentitySourceRevision' | 'navigationIdentitySourceReadyRef'
    | 'navigationCanonicalRef'
  >;
}

export function WorkspaceDrawer({ input, layout, workspace, surface, projects, marks, boundSessions, settings, projectNavigation,
  projectEntry, projectActions, bindings, sessionSelection, takeover, windowCommands,
  terminalManagement, inbox, discoveryState, access, paneRequests }: Inputs) {
  const { drawerVisible, openDrawer, setOpen: setDrawerOpen } = layout;
  const { rootView, current, sessionSelectionRef, drawerCloseTimerRef, perspectiveRef } = workspace;
  const { displayWorkspace } = surface;
  const focusAfterSelection = useDrawerFocus({
    desktop: layout.device === 'desktop', drawerOpen: layout.open, blocked: input.terminalOverlayOpen,
    paneId: displayWorkspace?.paneId, writable: surface.projectCarrierWritable, focusTerminal: input.focusTerminal,
  });
  const { savedProject, selectedProjectId, projectTerminal, projectAgent } = projects;
  const { navigationPanes, windowAgents } = marks;
  const { bound, drawerRevealRevision, drawerBoundRevealRevision, drawerWindowOrderVersion } = boundSessions;
  const { serverReloadRequired, setBindOpen, openSettings } = settings;
  const { enterProjectPage } = projectNavigation;
  const { enterProjectAgent, enterProjectTerminal } = projectEntry;
  const { openNewProjectAgent, openNewProjectTerminal, openProjectAdoption, openProjectTerminalMenu,
    recordProjectRole, openProjectRoleMenu } = projectActions;
  const { unbindProject, unbindSession } = bindings;
  const { selectCachedSession } = sessionSelection;
  const { orphans, setTakeoverTarget } = takeover;
  const { openNewWindowForSession, renameSessionFromDrawer, deleteSessionFromDrawer, moveSessionFromDrawer } = windowCommands;
  const { windowManagement } = terminalManagement;
  const { sessionInbox, projectInbox, paneInbox } = inbox;
  const { agentDiscovery } = discoveryState;
  const { needToken } = access;
  const { navigationIdentitySourceRevision, navigationIdentitySourceReadyRef, navigationCanonicalRef } = paneRequests;

  return (<>
      <Drawer
        desktopMode={layout.mode}
        desktopNavigation={layout.device === 'desktop'}
        onReorderSession={boundSessions.reorderSessions}
        onReorderWindow={windowManagement.reorderDrawerWindow}
        onTransferWindow={windowManagement.transferDrawerWindow}
        transferredTo={windowManagement.transferredTo}
        onDesktopPointerEnter={layout.enter}
        onDesktopPointerLeave={layout.leave}
        open={drawerVisible}
        onOpen={openDrawer}
        currentWindows={rootView === 'session' ? displayWorkspace?.windows : undefined}
        currentSessionId={current?.session?.id ?? null}
        currentSessionName={current?.session?.name ?? null}
        savedProject={savedProject}
        currentProjectId={selectedProjectId ?? null}
        currentProjectTerminalId={projectTerminal.selection?.terminalId??null}
        currentProjectRoleId={projectAgent.selection?.roleId ?? null}
        currentWindowId={current?.window?.id ?? null}
        currentPaneId={current?.paneId ?? null}
        {...(current ? { currentPanes: navigationPanes } : {})}
        bound={bound}
        reloadRequired={serverReloadRequired}
        revealRevision={drawerRevealRevision}
        boundRevealRevision={drawerBoundRevealRevision}
        onSelectProject={project=>{enterProjectPage(project);setDrawerOpen(false);}}
        onSelectProjectAgent={(project,role)=>{void focusAfterSelection(enterProjectAgent(project,role,{requireBound:true}));}}
        onAddProjectItem={projectActions.openProjectAddMenu}
        onCreateProjectAgent={openNewProjectAgent}
        onCreateProjectTerminal={openNewProjectTerminal}
        onAdoptProjectItem={openProjectAdoption}
        onSelectProjectTerminal={(project,snapshot)=>{void focusAfterSelection(enterProjectTerminal(project,snapshot,{requireBound:true}));}}
        onManageProjectTerminal={openProjectTerminalMenu}
        onUnbindProject={unbindProject}
        onProjectAgentSaved={recordProjectRole}
        onManageProjectAgent={openProjectRoleMenu}
        onSelectSession={(selection) => {
          // Let the drawer paint the selected row once before its close transition starts.
          const selected=selectCachedSession(selection,true);
          const epoch=sessionSelectionRef.current;
          drawerCloseTimerRef.current=window.setTimeout(() => {
            drawerCloseTimerRef.current=null;
            if(epoch===sessionSelectionRef.current && perspectiveRef.current==='session')setDrawerOpen(false);
          }, 140);
          return focusAfterSelection(selected);
        }}
        onUnbind={unbindSession}
        onBind={() => setBindOpen(true)}
        onClose={() => setDrawerOpen(false)}
        onReloadApp={() => window.location.reload()}
        orphans={orphans}
        onTakeoverRequest={(orphan) => {
          if (orphan.cwd) setTakeoverTarget({ ...orphan });
        }}
        onOpenSettings={openSettings}
        onNewWindow={openNewWindowForSession}
        onManageWindow={windowManagement.openDrawerWindow}
        onRenameSession={renameSessionFromDrawer}
        onDeleteSession={deleteSessionFromDrawer}
        onMoveSession={moveSessionFromDrawer}
        windowOrderVersion={drawerWindowOrderVersion}
        rootView={rootView}
        sessionInboxViews={sessionInbox}
        projectInboxViews={projectInbox}
        paneInboxViews={paneInbox}
        windowAgents={windowAgents}
        navigationRuns={agentDiscovery?.runs ?? []}
        navigationRunsLoaded={agentDiscovery !== null}
        navigationConfirmationScope={JSON.stringify([needToken,navigationIdentitySourceRevision])}
        navigationIdentityReady={!needToken && navigationIdentitySourceReadyRef.current}
        currentIdentityConfirmation={current && navigationIdentitySourceReadyRef.current && navigationCanonicalRef.current?.sessionId === current.session.id
          && navigationCanonicalRef.current.window.id === current.window.id ? navigationCanonicalRef.current : undefined}
      />
    </>);
}
