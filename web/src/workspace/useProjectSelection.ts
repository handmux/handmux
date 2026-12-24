import { useProjectTabs } from './useProjectTabs.js';
import { useProjectTerminalRuntime } from '../projectTask/useProjectTerminalRuntime.js';
import type { ProjectItemSelection } from '../projectTask/contracts.js';
import type { Project } from '../projectTask/contracts.js';
import { useProjectAgentRuntime } from '../projectTask/useProjectAgentRuntime.js';
import { useState, useRef } from 'react';
import type { useAccessState } from '../app/useAccessState.js';
import type { useWorkspaceLayout } from '../layout/useWorkspaceLayout.js';

interface Inputs {
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
  layout: ReturnType<typeof useWorkspaceLayout>;
}

export function useProjectSelection({ access, layout }: Inputs) {
  const { needToken } = access;
  const { open: drawerOpen } = layout;

  const [projectResourceRefresh, setProjectResourceRefresh] = useState(0);
  const [savedProject,setSavedProject]=useState<Project|null>(null);
  const projectAgent = useProjectAgentRuntime();
  const projectTerminal=useProjectTerminalRuntime();
  const selectedProject=projectTerminal.selection?projectTerminal.project:projectAgent.project;
  const selectedProjectId=projectTerminal.selection?.projectId??projectAgent.selection?.projectId;
  const selectedProjectItem:ProjectItemSelection|null=projectTerminal.selection?{kind:'terminal',...projectTerminal.selection}:projectAgent.selection?.roleId?{kind:'agent',projectId:projectAgent.selection.projectId,roleId:projectAgent.selection.roleId}:projectAgent.selection?{kind:'project',projectId:projectAgent.selection.projectId}:null;
  const projectTabs = useProjectTabs({
    projectAgent, projectTerminal, selectedProjectId, enabled: !needToken,
    drawerBlocking: drawerOpen && !layout.wide,
  });
  const {projectRoles, projectTerminals, projectRoleState, terminalListState, setOpeningProjectId, projectTabItems} = projectTabs;
  const projectSelection=projectTerminal.selection?{projectId:projectTerminal.selection.projectId,roleId:null,terminalId:projectTerminal.selection.terminalId}:projectAgent.selection;
  const projectSelectionRef = useRef<{projectId:string;roleId:string|null;terminalId?:string}|null>(projectSelection);
  projectSelectionRef.current = projectSelection;
  const projectTerminalNavigationRef = useRef<{id: string; epoch: number} | null>(null);

  const [projectSettingsId, setProjectSettingsId] = useState<string | null>(null);

  return {
    setOpeningProjectId, projectSelectionRef, projectAgent, projectTerminal, projectSelection,
    selectedProjectItem, selectedProjectId, selectedProject, projectSettingsId,
    setProjectResourceRefresh, projectRoles, projectTerminals, projectTerminalNavigationRef,
    setProjectSettingsId, projectTabItems, projectTabs, projectRoleState, terminalListState,
    savedProject, projectResourceRefresh, setSavedProject,
  };
}
