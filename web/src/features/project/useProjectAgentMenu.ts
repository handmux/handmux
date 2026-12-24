import { useEffect, useState, useRef } from 'react';
import type { ProjectCreationTarget } from './useProjectForms.js';
import { ApiError } from '../../api.js';
import { t } from '../../i18n';
import { useBackButton } from '../../hooks/useBackButton.js';
import { projectItems } from '../../projectTask/projectItems.js';
import { moveProjectItem } from '../../projectTask/useProjectAgents.js';
import { deleteProjectAgent, getProjectAgent, stopProjectAgent } from '../../projectTask/api.js';
import type {
  Project,
  ProjectAgentRole,
  ProjectAgentRuntimeState,
  ProjectTerminalSnapshot,
} from '../../projectTask/contracts.js';
import type { ProjectManagementOptions } from './management.js';

export function projectStopFailure(
  error: unknown,
  fallback: 'project.agent.stopUnconfirmed' | 'project.agent.restartUnconfirmed',
) {
  const code = error instanceof ApiError ? error.code : null;
  return t(
    code === 'PROJECT_AGENT_RECOVERY_UNVERIFIED'
      ? 'project.agent.stopRecoveryUnverified'
      : code === 'TASK_TRANSITION_INVALID'
        ? 'project.agent.stopPendingTask'
        : code === 'VERSION_CONFLICT' || code === 'PROJECT_AGENT_IDENTITY_MISMATCH'
          ? 'project.agent.stopChanged'
          : fallback,
  );
}

export function useProjectAgentMenu({
  forms: { projectRemoval },
  projectAgent,
  tabs: { projectRoles, projectTabTerminals },
  sessionSelectionRef,
  perspectiveRef,
  projectSelectionRef,
  enterProjectAgent,
  selectProjectItem,
  handledAuth,
  blockInput,
  onSelectedRoleStopped,
  onProjectEmptied,
  refreshResources,
}: ProjectManagementOptions) {
  const [projectRoleMenu, setProjectRoleMenu] = useState<{
    project: Project;
    role: ProjectAgentRole;
    roles: ProjectAgentRole[];
    terminals?: ProjectTerminalSnapshot[];
    sizeMenu: symbol;
    openedEpoch: number;
    stopChoice?: { expectedOperationId: string; expectedRunId: string };
    stopEpoch?: number;
    launchChoice?: { mode: 'new' | 'resume'; runtime: ProjectAgentRuntimeState; epoch: number };
  } | null>(null);
  const projectDeleteBusyRef = useRef(false);
  const [projectRoleMutation, setProjectRoleMutation] = useState<'stop' | 'delete' | null>(null);
  const projectDeleteBusy = projectRoleMutation !== null;
  const [projectDeleteError, setProjectDeleteError] = useState<{
    projectId: string;
    roleId: string;
    message: string;
    configOnlyVersion?: number;
  } | null>(null);
  const projectMenuRoles = projectRoleMenu
    ? projectItems(projectRoleMenu.project.id, projectRoleMenu.roles, projectRoleMenu.terminals ?? [])
    : [];
  const openProjectRoleMenu = (
    project: Project,
    role: ProjectAgentRole,
    roles: ProjectAgentRole[],
    terminals: ProjectTerminalSnapshot[] = projectTabTerminals,
  ): void => {
    if (projectDeleteBusyRef.current) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setProjectDeleteError(null);
    setProjectRoleMenu({
      project,
      role,
      roles,
      terminals,
      sizeMenu: Symbol(),
      openedEpoch: sessionSelectionRef.current,
    });
  };
  const [projectRoleSheet, setProjectRoleSheet] = useState<(ProjectCreationTarget & {role: null}) | {project: Project; role: ProjectAgentRole} | null>(
    null,
  );
  const restoringProjectRoleHistory = useRef(false);
  useBackButton(!!projectRoleMenu, () => {
    if (restoringProjectRoleHistory.current) {
      restoringProjectRoleHistory.current = false;
      return;
    }
    if (projectDeleteBusyRef.current) {
      restoringProjectRoleHistory.current = true;
      window.history.forward();
      return;
    }
    setProjectRoleMenu(null);
    setProjectDeleteError(null);
  });
  const moveProjectRole = (direction: 'left' | 'right'): void => {
    if (!projectRoleMenu || projectDeleteBusyRef.current) return;
    const { project, role } = projectRoleMenu;
    setProjectDeleteError(
      moveProjectItem(project.id, projectMenuRoles, role.id, direction)
        ? null
        : { projectId: project.id, roleId: role.id, message: t('project.agent.orderFailed') },
    );
  };
  useEffect(() => {
    if (!projectDeleteBusyRef.current) setProjectRoleMenu(null);
    setProjectRoleSheet(null);
  }, [projectAgent.selection?.projectId, projectAgent.selection?.roleId]);
  const recordProjectRole = (role: ProjectAgentRole): void => {
    projectRoles.record(role);
    if (projectAgent.selection?.projectId === role.projectId && projectAgent.selection.roleId === role.id)
      void projectAgent.refresh();
  };
  const launchManagedProjectRole = (): void => {
    const menu = projectRoleMenu;
    const choice = menu?.launchChoice;
    if (!menu || !choice || choice.epoch !== sessionSelectionRef.current || projectDeleteBusyRef.current) return;
    const { project, role } = menu;
    setProjectRoleMenu(null);
    setProjectDeleteError(null);
    void enterProjectAgent(project, role, {
      preparedRuntime: {
        navigationEpoch: choice.epoch,
        projectId: project.id,
        roleId: role.id,
        value: choice.runtime,
        launchMode: choice.mode,
      },
    });
  };

  const stopManagedProjectRole = async (): Promise<void> => {
    const menu = projectRoleMenu;
    if (!menu?.stopChoice || menu.stopEpoch !== sessionSelectionRef.current || projectDeleteBusyRef.current) return;
    projectDeleteBusyRef.current = true;
    setProjectRoleMutation('stop');
    setProjectDeleteError(null);
    const { project, role, stopChoice } = menu;
    const epoch = sessionSelectionRef.current;
    const stillSelected = () =>
      epoch === sessionSelectionRef.current &&
      perspectiveRef.current === 'project' &&
      projectSelectionRef.current?.projectId === project.id &&
      projectSelectionRef.current.roleId === role.id;
    const release = projectAgent.hold(project.id, role.id, true);
    if (stillSelected()) blockInput();
    try {
      const state = await stopProjectAgent(project.id, role.id, { expectedVersion: role.version, ...stopChoice });
      release(state);
      if (projectSelectionRef.current?.projectId === project.id) refreshResources();
      if (stillSelected()) onSelectedRoleStopped();
      setProjectRoleMenu((current) => (current?.sizeMenu === menu.sizeMenu ? null : current));
    } catch (error) {
      release();
      if (stillSelected()) void projectAgent.refresh();
      if (!handledAuth(error)) {
        setProjectDeleteError({
          projectId: project.id,
          roleId: role.id,
          message: projectStopFailure(error, 'project.agent.stopUnconfirmed'),
        });
        setProjectRoleMenu((current) => {
          if (current?.sizeMenu !== menu.sizeMenu) return current;
          const { stopChoice: _, ...rest } = current;
          return rest;
        });
      }
    } finally {
      projectDeleteBusyRef.current = false;
      setProjectRoleMutation(null);
    }
  };
  const canRemoveConfig =
    !!projectRoleMenu &&
    projectDeleteError?.projectId === projectRoleMenu.project.id &&
    projectDeleteError.roleId === projectRoleMenu.role.id &&
    projectDeleteError.configOnlyVersion === projectRoleMenu.role.version;
  const deleteManagedProjectRole = async (options?: { configOnly: true }): Promise<void> => {
    if (options && !canRemoveConfig) return;
    const target = projectRoleMenu;
    if (!target || projectDeleteBusyRef.current) return;
    projectDeleteBusyRef.current = true;
    setProjectRoleMutation('delete');
    setProjectDeleteError(null);
    const navigationEpoch = sessionSelectionRef.current;
    const release = projectAgent.hold(target.project.id, target.role.id);
    try {
      try {
        await deleteProjectAgent(target.project.id, target.role.id, target.role.version, options);
      } catch (error) {
        if (!(error instanceof ApiError && error.code === 'PROJECT_AGENT_NOT_FOUND')) throw error;
      }
      if (navigationEpoch === sessionSelectionRef.current)
        projectRemoval.success(t(options?.configOnly ? 'project.agent.configDeleted' : 'project.agent.deleted'));
      const all = projectItems(target.project.id, target.roles, target.terminals ?? []);
      const remaining = all.filter(
        (item) =>
          item.id !== target.role.id &&
          (item.kind === 'terminal' || !projectAgent.isRemoved(target.project.id, item.id)),
      );
      if (
        navigationEpoch === sessionSelectionRef.current &&
        perspectiveRef.current === 'project' &&
        projectSelectionRef.current?.projectId === target.project.id &&
        projectSelectionRef.current.roleId === target.role.id
      ) {
        const index = all.findIndex((item) => item.id === target.role.id);
        const next = remaining[Math.min(Math.max(index, 0), remaining.length - 1)];
        if (next) void selectProjectItem(target.project, next);
        else onProjectEmptied(target.project);
      }
      projectRoles.remove(target.project.id, target.role.id);
      void projectRoles.refresh(target.project.id);
      setProjectRoleMenu((current) =>
        current?.role.id === target.role.id && current.project.id === target.project.id ? null : current,
      );
    } catch (error) {
      if (!handledAuth(error)) {
        const code = error instanceof ApiError ? error.code : null;
        const key =
          code === 'VERSION_CONFLICT'
            ? 'project.agent.deleteConflict'
            : code === 'PROJECT_AGENT_IDENTITY_MISMATCH'
              ? 'project.agent.deleteIdentity'
              : code === 'TASK_TRANSITION_INVALID'
                ? 'project.agent.stopPendingTask'
                : code === 'PROJECT_AGENT_LAUNCH_UNCONFIRMED'
                  ? 'project.agent.deleteLaunchUnknown'
                  : code === 'PROJECT_AGENT_STOP_UNCONFIRMED'
                    ? 'project.agent.deleteStopUnknown'
                    : code === 'PROJECT_AGENT_ADOPTION_PENDING'
                      ? 'project.agent.deleteAdoptionPending'
                      : code === 'PROJECT_AGENT_RUNTIME_UNAVAILABLE'
                        ? 'project.agent.deleteRuntimeUnavailable'
                        : 'project.agent.deleteUnconfirmed';
        const allowConfigOnly =
          code === 'PROJECT_AGENT_LAUNCH_UNCONFIRMED' ||
          code === 'PROJECT_AGENT_STOP_UNCONFIRMED' ||
          code === 'PROJECT_AGENT_IDENTITY_MISMATCH';
        setProjectDeleteError({
          projectId: target.project.id,
          roleId: target.role.id,
          message: t(key),
          ...(allowConfigOnly ? { configOnlyVersion: target.role.version } : {}),
        });
        void getProjectAgent(target.project.id, target.role.id)
          .then((role) => {
            projectRoles.record(role);
            setProjectRoleMenu((current) =>
              current?.role.id === target.role.id && current.project.id === target.project.id
                ? { ...current, role, roles: current.roles.map((row) => (row.id === role.id ? role : row)) }
                : current,
            );
          })
          .catch(() => {
            /* retain retryable target */
          });
      }
    } finally {
      release();
      projectDeleteBusyRef.current = false;
      setProjectRoleMutation(null);
    }
  };
  const closeProjectRoleMenu = () => {
    if (projectDeleteBusyRef.current) return;
    setProjectRoleMenu(null);
    setProjectDeleteError(null);
  };
  const editProjectRole = () => {
    if (!projectRoleMenu) return;
    setProjectRoleSheet({ project: projectRoleMenu.project, role: projectRoleMenu.role });
    setProjectRoleMenu(null);
  };
  return {
    projectRoleMenu,
    setProjectRoleMenu,
    projectRoleSheet,
    setProjectRoleSheet,
    projectDeleteError,
    projectMenuRoles,
    projectRoleMutation,
    projectDeleteBusy,
    canRemoveConfig,
    recordProjectRole,
    openProjectRoleMenu,
    closeProjectRoleMenu,
    editProjectRole,
    moveProjectRole,
    launchManagedProjectRole,
    stopManagedProjectRole,
    deleteManagedProjectRole,
  };
}
