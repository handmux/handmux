import { ApiError } from '../../api.js';
import { createRequestId } from '../../requestId.js';
import { getBoundProjects } from '../../storage.js';
import { renameProjectTerminal, getProjectTerminal } from '../../projectTask/api.js';
import type { Project, ProjectAgentRole, ProjectTerminalSnapshot } from '../../projectTask/contracts.js';
import type { ProjectManagementOptions } from './management.js';
import type { AgentHistoryRef } from '../../agentHistory.js';
import { canOpenCreatedItem, type ProjectCreationTarget, type ProjectAdoptionTarget } from './useProjectForms.js';
import type { useProjectAgentMenu } from './useProjectAgentMenu.js';

export function projectAdoptionActions(
  options: ProjectManagementOptions,
  { recordProjectRole, setProjectRoleSheet }: ReturnType<typeof useProjectAgentMenu>,
) {
  const {
    projectSelectionRef,
    perspectiveRef,
    projectAgent,
    tabs: { projectTerminals },
    sessionSelectionRef,
    enterProjectAgent,
    enterProjectTerminal,
    forms: {
      projectBindingGenerationRef,
      projectAdoptionContextRef,
      setProjectAdoption,
      projectAdoptionRef,
      closeProjectAdoption,
      setProjectNewTerminal,
      setProjectAddTarget,
    },
  } = options;
  const projectCreationTarget = (project: Project): ProjectCreationTarget => ({
    project, navigationEpoch: sessionSelectionRef.current,
    bindingGeneration: projectBindingGenerationRef.current.get(project.id) ?? 0,
    requireBound: perspectiveRef.current !== 'project' || projectSelectionRef.current?.projectId !== project.id,
  });
  const openCreatedAgent = (target: ProjectCreationTarget, role: ProjectAgentRole, restore?: AgentHistoryRef) => {
    if (canOpenCreatedItem(target, options)) {
      void enterProjectAgent(target.project, role, { requireBound: target.requireBound, ...(restore ? {restore} : {}) });
    }
  };
  const openNewProjectAgent = (project: Project): void => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setProjectRoleSheet({ ...projectCreationTarget(project), role: null });
    setProjectAddTarget(null);
  };
  const openProjectAdoption = (project: Project, kind: 'agent' | 'terminal'): void => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const target = {
      id: createRequestId('adoption'),
      kind,
      project,
      navigationEpoch: sessionSelectionRef.current,
      bindingGeneration: projectBindingGenerationRef.current.get(project.id) ?? 0,
      account: projectAdoptionContextRef.current.account,
    };
    projectAdoptionRef.current = target;
    setProjectAdoption(target);
    setProjectAddTarget(null);
  };
  const canRecordProjectAdoption = (target: ProjectAdoptionTarget): boolean =>
    projectAdoptionContextRef.current.live &&
    target.account === projectAdoptionContextRef.current.account &&
    target.bindingGeneration === (projectBindingGenerationRef.current.get(target.project.id) ?? 0) &&
    getBoundProjects().includes(target.project.id);
  const ownsProjectAdoption = (target: ProjectAdoptionTarget): boolean =>
    projectAdoptionRef.current?.id === target.id &&
    target.navigationEpoch === sessionSelectionRef.current &&
    canRecordProjectAdoption(target);
  const recordAdoptedProjectAgent = (target: ProjectAdoptionTarget, role: ProjectAgentRole): void => {
    if (
      !projectAdoptionContextRef.current.live ||
      target.account !== projectAdoptionContextRef.current.account ||
      role.projectId !== target.project.id ||
      projectAgent.isRemoved(role.projectId, role.id) ||
      target.bindingGeneration !== (projectBindingGenerationRef.current.get(target.project.id) ?? 0) ||
      !getBoundProjects().includes(target.project.id)
    )
      return;
    recordProjectRole(role);
  };
  const recordAdoptedProjectTerminal = (target: ProjectAdoptionTarget, snapshot: ProjectTerminalSnapshot): void => {
    if (
      !canRecordProjectAdoption(target) ||
      snapshot.terminal.projectId !== target.project.id ||
      projectTerminals.isRemoved(snapshot.terminal.id)
    )
      return;
    projectTerminals.record(snapshot);
  };
  const editAdoptedProjectAgent = (id: string, role: ProjectAgentRole): void => {
    const target = projectAdoptionRef.current;
    if (
      !target ||
      target.id !== id ||
      target.kind !== 'agent' ||
      !ownsProjectAdoption(target) ||
      role.projectId !== target.project.id ||
      projectAgent.isRemoved(role.projectId, role.id)
    )
      return;
    const next: ProjectAdoptionTarget = { ...target, edit: { kind: 'agent', role } };
    projectAdoptionRef.current = next;
    setProjectAdoption(next);
  };
  const finishAdoptedProjectAgent = (target: ProjectAdoptionTarget, role: ProjectAgentRole): void => {
    recordAdoptedProjectAgent(target, role);
    if (
      !ownsProjectAdoption(target) ||
      role.projectId !== target.project.id ||
      projectAgent.isRemoved(role.projectId, role.id)
    )
      return;
    closeProjectAdoption();
    void enterProjectAgent(target.project, role, { requireBound: true });
  };
  const editAdoptedProjectTerminal = (id: string, snapshot: ProjectTerminalSnapshot): void => {
    const target = projectAdoptionRef.current;
    if (
      !target ||
      target.id !== id ||
      target.kind !== 'terminal' ||
      !ownsProjectAdoption(target) ||
      snapshot.terminal.projectId !== target.project.id ||
      projectTerminals.isRemoved(snapshot.terminal.id)
    )
      return;
    const next: ProjectAdoptionTarget = {
      ...target,
      edit: {
        kind: 'terminal',
        snapshot,
        initialName: snapshot.terminal.name,
        initialDescription: snapshot.terminal.description ?? '',
      },
    };
    projectAdoptionRef.current = next;
    setProjectAdoption(next);
  };
  const saveAdoptedProjectTerminal = async (
    target: ProjectAdoptionTarget,
    name: string,
    description = '',
  ): Promise<void> => {
    const edit = target.edit;
    if (edit?.kind !== 'terminal' || !ownsProjectAdoption(target)) return;
    if (projectTerminals.isRemoved(edit.snapshot.terminal.id)) {
      closeProjectAdoption();
      return;
    }
    try {
      const terminal = await renameProjectTerminal(
        target.project.id,
        edit.snapshot.terminal.id,
        name,
        edit.snapshot.terminal.version,
        description,
      );
      if (canRecordProjectAdoption(target) && !projectTerminals.isRemoved(terminal.id))
        projectTerminals.recordMetadata(terminal);
      if (!ownsProjectAdoption(target)) return;
      if (projectTerminals.isRemoved(terminal.id)) {
        closeProjectAdoption();
        return;
      }
      closeProjectAdoption();
      void enterProjectTerminal(target.project, { ...edit.snapshot, terminal }, { requireBound: true });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'VERSION_CONFLICT' && ownsProjectAdoption(target)) {
        try {
          const snapshot = await getProjectTerminal(target.project.id, edit.snapshot.terminal.id, 'fresh');
          if (ownsProjectAdoption(target) && !projectTerminals.isRemoved(snapshot.terminal.id)) {
            projectTerminals.recordMetadata(snapshot.terminal);
            const next: ProjectAdoptionTarget = { ...target, edit: { ...edit, snapshot } };
            projectAdoptionRef.current = next;
            setProjectAdoption(next);
          }
        } catch {
          /* Preserve the draft and original conflict when version refresh fails. */
        }
      }
      throw error;
    }
  };
  const openNewProjectTerminal = (project: Project): void => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    options.forms.newWindowGenerationRef.current++;
    setProjectNewTerminal({ ...projectCreationTarget(project), requestId: createRequestId('terminal') });
    setProjectAddTarget(null);
  };
  return {
    openCreatedAgent,
    openNewProjectAgent,
    openNewProjectTerminal,
    openProjectAdoption,
    recordAdoptedProjectAgent,
    recordAdoptedProjectTerminal,
    editAdoptedProjectAgent,
    finishAdoptedProjectAgent,
    editAdoptedProjectTerminal,
    saveAdoptedProjectTerminal,
  };
}
