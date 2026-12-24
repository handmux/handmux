import { useWorkspaceResources } from '../layout/useWorkspaceResources.js';
import { t } from '../i18n';
import { type WorkspaceFailure } from '../hooks/useWorkspaceNotice.js';
import { projectReadOwner } from '../workspace/projectReadOwner.js';
import type { useAccessState } from './useAccessState.js';
import type { useNavigationState } from '../workspace/useNavigationState.js';
import type { useProjectSelection } from '../workspace/useProjectSelection.js';
import type { useDiscoveryState } from '../workspace/useDiscoveryState.js';
import type { useSurface } from '../workspace/useSurface.js';
import type { useAuthentication } from './useAuthentication.js';
import type { useSettings } from './useSettings.js';
import type { useWorkspaceLayout } from '../layout/useWorkspaceLayout.js';

interface Inputs {
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'rootView' | 'perspectiveRef' | 'sessionSelectionRef' | 'current' | 'currentRef'
    | 'windowSwitchRef' | 'navigationRevision'
  >;
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'selectedProjectItem' | 'projectSelectionRef' | 'selectedProjectId' | 'selectedProject'
    | 'projectTerminal' | 'projectAgent' | 'projectSettingsId'
  >;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>, 'projectSelectionOwnerKey'>;
  surface: Pick<ReturnType<typeof useSurface>, 'currentPaneIsPlaceholder' | 'projectDocumentPane'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
  settings: Pick<ReturnType<typeof useSettings>, 'serverConfig' | 'settingsOpen'>;
  layout: ReturnType<typeof useWorkspaceLayout>;
}

export function useResources({ access, workspace, projects, discoveryState, surface, authentication, settings, layout }: Inputs) {
  const { needToken } = access;
  const { rootView, perspectiveRef, sessionSelectionRef, current, currentRef, windowSwitchRef,
    navigationRevision } = workspace;
  const { selectedProjectItem, projectSelectionRef, selectedProjectId, selectedProject, projectTerminal,
    projectAgent, projectSettingsId } = projects;
  const { projectSelectionOwnerKey } = discoveryState;
  const { currentPaneIsPlaceholder, projectDocumentPane } = surface;
  const { handledAuth } = authentication;
  const { serverConfig, settingsOpen } = settings;

  const visibleProjectPageId = !needToken && rootView === 'project' && selectedProjectItem?.kind === 'project'
    ? selectedProjectItem.projectId : null;
  const ownedProjectRetry = (retry: () => void | Promise<unknown>) => () => {
    if (perspectiveRef.current !== 'project'
      || projectReadOwner(projectSelectionRef.current, sessionSelectionRef.current) !== projectSelectionOwnerKey) return;
    return retry();
  };
  const toolbarOwner = !needToken && rootView === 'project'
    ? JSON.stringify(['project', selectedProjectId]) : null;
  const toolbarProjectPath = selectedProject && selectedProject.id === selectedProjectId ? selectedProject.rootPath || null : null;
  let toolbarMessage: string | null = null;
  let retryToolbarDirectory: WorkspaceFailure['retry'] = null;
  if (toolbarOwner && !toolbarProjectPath) {
    if (!selectedProjectItem) {
      toolbarMessage = t('project.tools.selectProject');
    } else if (projectTerminal.selection ? projectTerminal.error : projectAgent.readFailed) {
      toolbarMessage = t('project.restoreFailed');
      retryToolbarDirectory = ownedProjectRetry(projectTerminal.selection ? projectTerminal.refresh : projectAgent.refresh);
    }
  }
  // The current pane's cwd (from /panes), used as the default base when resolving a relative doc path.
  const currentPaneCwd = current?.panes?.find((p) => p.id === current.paneId)?.cwd || null;
  const resources = useWorkspaceResources({
    current, currentRef, windowSwitchRef, currentPaneIsPlaceholder, currentPaneCwd, projectDocumentPane,
    rootView, retryToolbarDirectory, handledAuth, browserProxy: !!serverConfig?.browserProxy,
    host: {
      enabled: !needToken, desktop: layout.device === 'desktop', docked: layout.tools, settingsOpen, visibleProjectPageId,
      projectSettingsOpen: !!projectSettingsId && projectSettingsId === visibleProjectPageId,
      owner: toolbarOwner, rootPath: toolbarProjectPath, message: toolbarMessage,
      navigation: JSON.stringify([selectedProjectItem, navigationRevision]),
    },
  });
  const { tools, onOpenDoc, onDocLinkTap, browserStatus } = resources;
  const { activeTool, openTool, toolExpanded, projectGit } = tools;

  return {
    toolExpanded, resources, visibleProjectPageId, ownedProjectRetry, tools, currentPaneCwd,
    onDocLinkTap, browserStatus, activeTool, openTool, projectGit, retryToolbarDirectory, onOpenDoc,
  };
}
