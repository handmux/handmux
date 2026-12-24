import { useState, useCallback, useRef } from 'react';
import { ApiError } from '../../api.js';
import { t } from '../../i18n';
import { useBackButton } from '../../hooks/useBackButton.js';
import type { ProjectItem } from '../../projectTask/projectItems.js';
import { moveProjectItem, orderedProjectAgents } from '../../projectTask/useProjectAgents.js';
import {
  createProjectTerminal,
  closeProjectTerminal,
  renameProjectTerminal,
  getProjectTerminal,
} from '../../projectTask/api.js';
import type { Project, ProjectTerminal, ProjectTerminalSnapshot } from '../../projectTask/contracts.js';
import type { ProjectManagementOptions } from './management.js';

import { startupFields, type Startup } from '../../agentHistory.js';
import { canOpenCreatedItem } from './useProjectForms.js';

export function useProjectTerminalMenu(options: ProjectManagementOptions) {
  const {
    projectTerminal,
    tabs: { projectTerminals },
    sessionSelectionRef,
    projectSelectionRef,
    enterProjectTerminal,
    leaveProjectTerminal,
    handledAuth,
    blockInput,
    forms: { projectRemoval, projectNewTerminal, closeProjectNewTerminal, projectNewTerminalRef },
  } = options;
  const [projectTerminalMenu, setProjectTerminalMenu] = useState<{
    project: Project;
    snapshot: ProjectTerminalSnapshot;
    items: ProjectItem[];
    sizeMenu: symbol;
  } | null>(null);
  const [projectTerminalRename, setProjectTerminalRename] = useState<{
    project: Project;
    terminal: ProjectTerminal;
    formId: number;
    initialName: string;
    initialDescription: string;
  } | null>(null);
  const projectTerminalRenameOwnerRef = useRef<number | null>(null);
  const projectTerminalRenameSequenceRef = useRef(0);
  const closeProjectTerminalRename = useCallback(() => {
    projectTerminalRenameOwnerRef.current = null;
    setProjectTerminalRename(null);
  }, []);
  const [projectTerminalBusy, setProjectTerminalBusy] = useState(false);
  const [projectTerminalError, setProjectTerminalError] = useState<string | null>(null);
  const projectTerminalBusyRef = useRef(false);
  const closeProjectTerminalMenu = () => {
    if (!projectTerminalBusyRef.current) {
      setProjectTerminalMenu(null);
      setProjectTerminalError(null);
    }
  };
  useBackButton(!!projectTerminalMenu, closeProjectTerminalMenu);
  useBackButton(!!projectTerminalRename, closeProjectTerminalRename);
  const createProjectWindow = async (name: string, cwd?: string, cmd?: Startup): Promise<void> => {
    const target = projectNewTerminal;
    if (!target) return;
    const snapshot = await createProjectTerminal(target.project.id, {
      name,
      ...(cwd ? { cwd } : {}),
      ...startupFields(cmd),
      requestId: target.requestId,
    });
    projectTerminals.record(snapshot);
    if (projectNewTerminalRef.current?.requestId !== target.requestId) return;
    closeProjectNewTerminal();
    if (snapshot.runtime.status !== 'exited' && canOpenCreatedItem(target, options)) {
      await enterProjectTerminal(target.project, snapshot, { requireBound: target.requireBound });
    }
  };

  const openProjectTerminalMenu = (project: Project, snapshot: ProjectTerminalSnapshot, items: ProjectItem[]) => {
    if (projectTerminalBusyRef.current) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setProjectTerminalError(null);
    setProjectTerminalMenu({ project, snapshot, items, sizeMenu: Symbol() });
  };

  const moveManagedProjectTerminal = (direction: 'left' | 'right'): void => {
    if (!projectTerminalMenu || projectTerminalBusyRef.current) return;
    const { project, snapshot, items } = projectTerminalMenu;
    if (!moveProjectItem(project.id, items, snapshot.terminal.id, direction)) {
      setProjectTerminalError(t('project.agent.orderFailed'));
      return;
    }
    setProjectTerminalError(null);
    setProjectTerminalMenu((current) =>
      current ? { ...current, items: orderedProjectAgents(current.project.id, current.items) } : null,
    );
  };

  const openProjectTerminalRename = (): void => {
    if (!projectTerminalMenu) return;
    const { project, snapshot } = projectTerminalMenu;
    const formId = ++projectTerminalRenameSequenceRef.current;
    projectTerminalRenameOwnerRef.current = formId;
    setProjectTerminalRename({
      project,
      terminal: snapshot.terminal,
      initialName: snapshot.terminal.name,
      initialDescription: snapshot.terminal.description ?? '',
      formId,
    });
    setProjectTerminalMenu(null);
  };

  const submitProjectTerminalRename = async (name: string, description = ''): Promise<void> => {
    const target = projectTerminalRename;
    if (!target) return;
    try {
      const terminal = await renameProjectTerminal(
        target.project.id,
        target.terminal.id,
        name,
        target.terminal.version,
        description,
      );
      projectTerminals.recordMetadata(terminal);
      void projectTerminals.refresh(target.project.id);
      if (projectTerminalRenameOwnerRef.current === target.formId) closeProjectTerminalRename();
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === 'VERSION_CONFLICT' &&
        projectTerminalRenameOwnerRef.current === target.formId
      ) {
        try {
          const snapshot = await getProjectTerminal(target.project.id, target.terminal.id, 'fresh');
          projectTerminals.recordMetadata(snapshot.terminal);
          if (projectTerminalRenameOwnerRef.current === target.formId) {
            setProjectTerminalRename((current) =>
              current?.formId === target.formId ? { ...current, terminal: snapshot.terminal } : current,
            );
          }
        } catch {
          /* Keep the original conflict visible; a failed read must not discard the draft. */
        }
      }
      throw error;
    }
  };

  const closeManagedProjectTerminal = async () => {
    const target = projectTerminalMenu;
    if (!target || projectTerminalBusyRef.current) return;
    projectTerminalBusyRef.current = true;
    setProjectTerminalBusy(true);
    setProjectTerminalError(null);
    const epoch = sessionSelectionRef.current;
    const release = projectTerminal.hold(target.snapshot.terminal.id);
    let closed = false;
    if (projectSelectionRef.current?.terminalId === target.snapshot.terminal.id) blockInput();
    try {
      await closeProjectTerminal(target.project.id, target.snapshot.terminal.id, target.snapshot.terminal.version);
      closed = true;
      if (epoch === sessionSelectionRef.current) projectRemoval.success(t('project.terminal.closed'));
      leaveProjectTerminal(target.project, target.snapshot.terminal.id, target.items, epoch);
      setProjectTerminalMenu((current) =>
        current?.snapshot.terminal.id === target.snapshot.terminal.id ? null : current,
      );
    } catch (error) {
      if (!handledAuth(error))
        setProjectTerminalError(error instanceof Error ? error.message : t('project.terminal.closeFailed'));
    } finally {
      if (!closed) release();
      projectTerminalBusyRef.current = false;
      setProjectTerminalBusy(false);
    }
  };
  return {
    projectTerminalMenu,
    projectTerminalRename,
    projectTerminalBusy,
    projectTerminalError,
    openProjectTerminalMenu,
    closeProjectTerminalMenu,
    createProjectWindow,
    moveManagedProjectTerminal,
    closeManagedProjectTerminal,
    openProjectTerminalRename,
    closeProjectTerminalRename,
    submitProjectTerminalRename,
  };
}
