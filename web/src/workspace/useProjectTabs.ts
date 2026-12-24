import { useMemo, useState } from 'react';
import { t } from '../i18n';
import { projectItems } from '../projectTask/projectItems.js';
import { useProjectAgents, orderedProjectAgents } from '../projectTask/useProjectAgents.js';
import { useProjectTerminals } from '../projectTask/useProjectTerminals.js';
import type { useProjectAgentRuntime } from '../projectTask/useProjectAgentRuntime.js';
import type { useProjectTerminalRuntime } from '../projectTask/useProjectTerminalRuntime.js';

interface ProjectTabsOptions {
  projectAgent: ReturnType<typeof useProjectAgentRuntime>;
  projectTerminal: ReturnType<typeof useProjectTerminalRuntime>;
  selectedProjectId: string | undefined;
  enabled: boolean;
  drawerBlocking: boolean;
}

export function useProjectTabs({
  projectAgent, projectTerminal, selectedProjectId, enabled, drawerBlocking,
}: ProjectTabsOptions) {
  // Load the destination's tabs alongside workspace preparation. Publishing the selection
  // keeps the same list key, so neither list restarts after the terminal is ready.
  const [openingProjectId, setOpeningProjectId] = useState<string | null>(null);
  const listProjectId = openingProjectId ?? selectedProjectId;
  const listProjects = listProjectId ? [listProjectId] : [];
  const loadProjectLists = enabled && (!drawerBlocking || !!openingProjectId);
  const projectTerminals = useProjectTerminals(listProjects, loadProjectLists);
  const projectRoles = useProjectAgents(listProjects, loadProjectLists);
  const projectRoleState = selectedProjectId ? projectRoles.states[selectedProjectId] : undefined;
  const projectTabRoles = useMemo(() => {
    const roles = new Map((projectRoleState?.roles ?? []).map(role => [role.id, role]));
    const selected = projectAgent.role;
    if (selected && !projectAgent.isRemoved(selected.projectId,selected.id) && selected.projectId === projectAgent.selection?.projectId && selected.id === projectAgent.selection?.roleId
      && selected.version >= (roles.get(selected.id)?.version ?? 0)) roles.set(selected.id, selected);
    return orderedProjectAgents(selectedProjectId ?? '', [...roles.values()]);
  }, [projectRoleState?.roles, projectAgent.role, projectAgent.selection, projectAgent.isRemoved,selectedProjectId]);
  const projectTabTerminals = useMemo(() => {
    const rows = new Map((selectedProjectId ? projectTerminals.states[selectedProjectId]?.snapshots ?? [] : [])
      .map(row => [row.terminal.id, row]));
    const active = projectTerminal.snapshot;
    if (active && projectTerminal.selection?.projectId === selectedProjectId
      && active.runtime.status !== 'exited' && !projectTerminals.isRemoved(active.terminal.id)) {
      rows.set(active.terminal.id, active);
    }
    return [...rows.values()];
  }, [selectedProjectId, projectTerminals.states, projectTerminals.isRemoved, projectTerminal.snapshot, projectTerminal.selection]);
  const projectTabItems=projectItems(selectedProjectId??'',projectTabRoles,projectTabTerminals);
  const projectWindows = projectTabItems.map(item => ({id:item.id,name:item.name,panes:0}));
  if (projectAgent.selection?.roleId && !projectAgent.isRemoved(projectAgent.selection.projectId,projectAgent.selection.roleId) && !projectWindows.some(tab => tab.id === projectAgent.selection?.roleId)) {
    projectWindows.push({id: projectAgent.selection.roleId, name: t('common.loading'), panes: 0});
  }
  const terminalListState = selectedProjectId ? projectTerminals.states[selectedProjectId] : undefined;
  // The selected snapshot can be ready before either list. Reveal the ordered strip
  // once, with whatever succeeded, without blocking the workspace or hiding warm tabs.
  const projectWindowsLoading = !projectRoleState?.initialReadSettled || !terminalListState?.initialReadSettled;
  return {
    projectRoles, projectTerminals, projectRoleState, terminalListState, setOpeningProjectId,
    projectTabRoles, projectTabTerminals, projectTabItems, projectWindows, projectWindowsLoading,
  };
}
