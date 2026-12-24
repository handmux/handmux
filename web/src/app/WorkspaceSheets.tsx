import { ProjectManagementSheets } from '../features/project/ProjectManagementSheets.js';
import { ManagementSheets } from '../features/terminal/ManagementSheets.js';
import GitPanel from '../components/GitPanel.jsx';
import type { useProjectActions } from '../features/project/useProjectActions.js';
import type { useViewport } from './useViewport.js';
import type { useWindowDialogs } from '../features/session/useWindowDialogs.js';
import type { useTerminalManagement } from '../features/terminal/useTerminalManagement.js';
import type { useNavigationState } from '../workspace/useNavigationState.js';
import type { useManagementState } from '../features/terminal/useManagementState.js';
import type { useResources } from './useResources.js';
import type { useSurface } from '../workspace/useSurface.js';
import type { useProjectSelection } from '../workspace/useProjectSelection.js';

interface Inputs {
  projectActions: Pick<ReturnType<typeof useProjectActions>, 'projectManagement'>;
  viewport: Pick<ReturnType<typeof useViewport>, 'inset'>;
  windowDialogs: Pick<ReturnType<typeof useWindowDialogs>, 'closeNewWindow' | 'setRenameTarget'>;
  terminalManagement: Pick<ReturnType<typeof useTerminalManagement>,
    'windowSizeControls' | 'windowManagement' | 'paneManagement' | 'gridResize'
  >;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current' | 'rootView'>;
  management: ReturnType<typeof useManagementState>;
  toolsHost: Pick<ReturnType<typeof useResources>,
    'resources' | 'tools' | 'projectGit' | 'retryToolbarDirectory'
  >;
  surface: Pick<ReturnType<typeof useSurface>, 'currentPaneIsPlaceholder'>;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'selectedProjectId'>;
}

export function WorkspaceSheets({ projectActions, viewport, windowDialogs, terminalManagement, workspace, management,
  toolsHost, surface, projects }: Inputs) {
  const { projectManagement } = projectActions;
  const { inset } = viewport;
  const { closeNewWindow, setRenameTarget } = windowDialogs;
  const { windowSizeControls, windowManagement, paneManagement, gridResize } = terminalManagement;
  const { current, rootView } = workspace;
  const { resources, tools, projectGit, retryToolbarDirectory } = toolsHost;
  const { currentPaneIsPlaceholder } = surface;
  const { selectedProjectId } = projects;

  return (<>
      <ProjectManagementSheets management={projectManagement} inset={inset}
        closeNewWindow={closeNewWindow} windowSizeControls={windowSizeControls} />
      <ManagementSheets current={current} management={management} windows={windowManagement}
        panes={paneManagement} resize={gridResize} setRenameTarget={setRenameTarget} />
      {resources.fileManager}
      <GitPanel desktop={tools.desktop} docked={tools.git.docked} open={tools.git.open} projectDirectory={projectGit} onRetryProjectDirectory={retryToolbarDirectory}
        pane={rootView === 'session' ? (currentPaneIsPlaceholder ? null : current?.paneId ?? null) : null}
        windowId={rootView === 'session' ? current?.window.id ?? null
          : projectGit?.path ? JSON.stringify([selectedProjectId, projectGit.path]) : null}
        onClose={tools.closeGit} />
    </>);
}
