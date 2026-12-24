import { useProjectManagement } from './useProjectManagement.js';
import { useProjectHome } from './ProjectWorkspace.js';
import type { useResources } from '../../app/useResources.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useProjectForms } from './useProjectForms.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useProjectEntry } from './useProjectEntry.js';
import type { useProjectNavigation } from './useProjectNavigation.js';
import type { useAccessState } from '../../app/useAccessState.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useManagementState } from '../terminal/useManagementState.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useProjectOpening } from './useProjectOpening.js';

interface Inputs {
  toolsHost: Pick<ReturnType<typeof useResources>, 'visibleProjectPageId'>;
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'projectSettingsId' | 'setProjectSettingsId' | 'projectTabs' | 'projectAgent' | 'projectTerminal'
    | 'projectSelectionRef' | 'setProjectResourceRefresh'
  >;
  forms: ReturnType<typeof useProjectForms>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'sessionSelectionRef' | 'perspectiveRef' | 'windowSwitchRef' | 'currentRef' | 'setCurrent'
  >;
  projectEntry: Pick<ReturnType<typeof useProjectEntry>, 'enterProjectAgent' | 'enterProjectTerminal'>;
  projectNavigation: Pick<ReturnType<typeof useProjectNavigation>,
    'selectProjectItem' | 'leaveProjectTerminal'
  >;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
  management: Pick<ReturnType<typeof useManagementState>, 'windowInManagement' | 'setManageWindow'>;
  surface: Pick<ReturnType<typeof useSurface>, 'projectAccessRef'>;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'roleOpenedRef'>;
}

export function useProjectActions({ toolsHost, projects, forms, workspace, projectEntry, projectNavigation, access, authentication,
  management, surface, projectOpening }: Inputs) {
  const { visibleProjectPageId } = toolsHost;
  const { projectSettingsId, setProjectSettingsId, projectTabs, projectAgent, projectTerminal,
    projectSelectionRef, setProjectResourceRefresh } = projects;
  const { sessionSelectionRef, perspectiveRef, windowSwitchRef, currentRef, setCurrent } = workspace;
  const { enterProjectAgent, enterProjectTerminal } = projectEntry;
  const { selectProjectItem, leaveProjectTerminal } = projectNavigation;
  const { needToken } = access;
  const { handledAuth } = authentication;
  const { windowInManagement, setManageWindow } = management;
  const { projectAccessRef } = surface;
  const { roleOpenedRef } = projectOpening;

  const projectHome = useProjectHome(visibleProjectPageId, projectSettingsId, setProjectSettingsId);

  const projectManagement = useProjectManagement({
    forms, tabs: projectTabs, projectAgent, projectTerminal, sessionSelectionRef, perspectiveRef,
    projectSelectionRef, enterProjectAgent, enterProjectTerminal, selectProjectItem, leaveProjectTerminal,
    needToken, handledAuth, windowInManagement, setManageWindow,
    blockInput() {
      projectAccessRef.current.ready = false;
      projectAccessRef.current.terminalReady = false;
    },
    refreshResources: () => setProjectResourceRefresh(value => value + 1),
    onSelectedRoleStopped() {
      ++windowSwitchRef.current;
      roleOpenedRef.current = null;
      currentRef.current = null;
      setCurrent(null);
    },
    onProjectEmptied(project) {
      ++sessionSelectionRef.current;
      ++windowSwitchRef.current;
      projectSelectionRef.current = {projectId: project.id, roleId: null};
      currentRef.current = null;
      setCurrent(null);
      projectAgent.selectProject(project);
      history.replaceState(history.state, '', '#');
    },
  });
  const {agent: {recordProjectRole, openProjectRoleMenu}, terminal: {openProjectTerminalMenu},
    adoption: {openNewProjectTerminal, openNewProjectAgent, openProjectAdoption}} = projectManagement;

  return {
    openProjectAddMenu: forms.openProjectAddMenu, openNewProjectAgent, openNewProjectTerminal, openProjectAdoption, openProjectTerminalMenu,
    recordProjectRole, openProjectRoleMenu, projectManagement, projectHome,
  };
}
