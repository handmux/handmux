import type { ProjectItem } from '../../projectTask/projectItems.js';
import type { Project } from '../../projectTask/contracts.js';
import { useEffect, useCallback } from 'react';
import { useBackButton } from '../../hooks/useBackButton.js';
import type { useProjectEntry } from './useProjectEntry.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useNavigation } from '../../workspace/useNavigation.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useProjectOpening } from './useProjectOpening.js';
import type { useAccessState } from '../../app/useAccessState.js';

interface Inputs {
  projectEntry: Pick<ReturnType<typeof useProjectEntry>, 'enterProjectAgent' | 'enterProjectTerminal'>;
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'projectSelectionRef' | 'projectTerminalNavigationRef' | 'projectAgent' | 'selectedProject'
    | 'selectedProjectItem' | 'projectTerminals' | 'projectTerminal' | 'projectTabItems'
  >;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'perspectiveRef' | 'currentRef' | 'navigationRetryRef' | 'setSessionLoading' | 'rootView'
    | 'sessionSelectionRef' | 'setCurrent'
  >;
  navigation: Pick<ReturnType<typeof useNavigation>, 'beginNavigation'>;
  surface: Pick<ReturnType<typeof useSurface>, 'projectAccessRef'>;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'roleOpenedRef'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function useProjectNavigation({ projectEntry, projects, workspace, navigation, surface, projectOpening, access }: Inputs) {
  const { enterProjectAgent, enterProjectTerminal } = projectEntry;
  const { projectSelectionRef, projectTerminalNavigationRef, projectAgent, selectedProject,
    selectedProjectItem, projectTerminals, projectTerminal, projectTabItems } = projects;
  const { perspectiveRef, currentRef, navigationRetryRef, setSessionLoading, rootView, sessionSelectionRef,
    setCurrent } = workspace;
  const { beginNavigation } = navigation;
  const { projectAccessRef } = surface;
  const { roleOpenedRef } = projectOpening;
  const { needToken } = access;

  const selectProjectItem = useCallback((project: Project, item: ProjectItem) => item.kind === 'agent'
    ? enterProjectAgent(project, item.role) : enterProjectTerminal(project, item.snapshot), [enterProjectAgent, enterProjectTerminal]);

  const enterProjectPage = useCallback((project: Project): void => {
    const selected = projectSelectionRef.current;
    if (perspectiveRef.current === 'project' && selected?.projectId === project.id
      && !selected.roleId && !selected.terminalId && !currentRef.current) {
      // A stable root click still supersedes an in-flight runtime selection.
      beginNavigation(undefined, false, true);
    } else {
      projectAccessRef.current.ready = false;
      projectAccessRef.current.terminalReady = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      beginNavigation('project', true);
      projectTerminalNavigationRef.current = null;
      roleOpenedRef.current = null;
      projectSelectionRef.current = {projectId: project.id, roleId: null};
      projectAgent.selectProject(project);
    }
    navigationRetryRef.current = null;
    setSessionLoading(false);
    history.replaceState(history.state, '', '#');
  }, [beginNavigation, projectAgent.selectProject]);

  const returnToProject = useCallback((): void => {
    if (perspectiveRef.current === 'project' && selectedProject
      && projectSelectionRef.current?.projectId === selectedProject.id) enterProjectPage(selectedProject);
  }, [selectedProject, enterProjectPage]);
  // All sibling Agents/terminals share one level. The logical parent is available for direct entries,
  // too, while the existing coordinator keeps Sheets/Drawer above this page during asynchronous cleanup.
  useBackButton(!needToken && rootView === 'project' && !!selectedProjectItem
    && selectedProjectItem.kind !== 'project', returnToProject, true);

  const leaveProjectTerminal = useCallback((project: Project, id: string, items: ProjectItem[], navigationEpoch: number) => {
    projectTerminals.remove(project.id, id);
    if (projectSelectionRef.current?.projectId !== project.id || projectSelectionRef.current.terminalId !== id) return;
    const ownsNavigation = navigationEpoch === sessionSelectionRef.current;
    // Closing is already authoritative. Clear the old workspace even if a newer intent is still
    // preparing, without cancelling that intent or making its success necessary for convergence.
    projectAccessRef.current.terminalReady = false;
    projectAccessRef.current.ready = false;
    projectTerminal.clear();
    projectTerminalNavigationRef.current = null;
    projectSelectionRef.current = {projectId: project.id, roleId: null};
    currentRef.current = null;
    setCurrent(null);
    projectAgent.selectProject(project);
    if (!ownsNavigation) return;
    setSessionLoading(false);
    const index = items.findIndex(item => item.id === id);
    const remaining = items.filter(item => item.id !== id && (item.kind === 'terminal'
      ? !projectTerminals.isRemoved(item.id) : !projectAgent.isRemoved(project.id, item.id)));
    const next = remaining[Math.min(Math.max(index, 0), remaining.length - 1)];
    if (next) void selectProjectItem(project, next);
  }, [projectTerminals.remove, projectTerminals.isRemoved, selectProjectItem, projectTerminal.clear,
    projectAgent.selectProject, projectAgent.isRemoved]);

  useEffect(() => {
    const selected = projectTerminal.selection;
    if (selected && projectTerminal.project && projectTerminal.snapshot?.runtime.status === 'exited') {
      leaveProjectTerminal(projectTerminal.project, selected.terminalId, projectTabItems,
        projectTerminalNavigationRef.current?.epoch ?? sessionSelectionRef.current);
    }
  }, [projectTerminal.selection, projectTerminal.snapshot, projectTerminal.project, leaveProjectTerminal]);

  return {
    selectProjectItem, leaveProjectTerminal, returnToProject, enterProjectPage,
  };
}
