import { projectAgentMenuAction } from './projectAgentMenuAction.js';
import { useEffect } from 'react';
import { getWindows } from '../../api.js';
import { getProjectAgentRuntime, getProjectTerminal } from '../../projectTask/api.js';
import { hostWindow, managedWindow } from '../../workspace/navigation.js';
import type { ProjectManagementOptions } from './management.js';
import { useProjectAgentMenu } from './useProjectAgentMenu.js';
import { useProjectTerminalMenu } from './useProjectTerminalMenu.js';
import { projectAdoptionActions } from './projectAdoptionActions.js';

export function useProjectManagement(options: ProjectManagementOptions) {
  const agent = useProjectAgentMenu(options);
  const terminal = useProjectTerminalMenu(options);
  const adoption = projectAdoptionActions(options, agent);
  const { forms, sessionSelectionRef, windowInManagement, setManageWindow, needToken, handledAuth } = options;
  const { projectTerminalMenu } = terminal;
  const { projectRoleMenu, setProjectRoleMenu } = agent;
  const projectSizeMenu = projectTerminalMenu ?? projectRoleMenu;
  const projectSizeMenuId = projectSizeMenu?.sizeMenu;
  const projectSizeProjectId = projectSizeMenu?.project.id;
  const projectSizeIsTerminal = !!projectTerminalMenu && projectSizeMenu === projectTerminalMenu;
  const projectSizeResourceId = projectSizeIsTerminal
    ? projectTerminalMenu.snapshot.terminal.id
    : projectRoleMenu?.role.id;
  const projectSizeEpoch = sessionSelectionRef.current;
  const projectSizeWindow =
    projectSizeMenuId &&
    windowInManagement?.projectSizeOwner?.menu === projectSizeMenuId &&
    windowInManagement.projectSizeOwner.epoch === projectSizeEpoch
      ? windowInManagement
      : null;
  useEffect(() => {
    if (needToken || !projectSizeMenuId || !projectSizeProjectId || !projectSizeResourceId) return;
    const epoch = projectSizeEpoch;
    let cancelled = false;
    const ownsRead = () => !cancelled && sessionSelectionRef.current === epoch;
    // A project tab ID is a resource ID. Resolve its owned tmux window even when another tab is selected.
    const runtime = projectSizeIsTerminal
      ? getProjectTerminal(projectSizeProjectId, projectSizeResourceId, 'fresh').then((snapshot) => snapshot.runtime)
      : getProjectAgentRuntime(projectSizeProjectId, projectSizeResourceId, 'fresh').then((state) => {
          if (ownsRead())
            setProjectRoleMenu((menu) => {
              if (menu?.sizeMenu !== projectSizeMenuId) return menu;
              const action = projectAgentMenuAction(menu, state, epoch);
              return action ? { ...menu, ...action } : menu;
            });
          return state;
        });
    void runtime
      .then(async ({ target }) => {
        if (!target || !ownsRead()) return;
        const windows = (await getWindows(target.sessionId, { fresh: true })).map(hostWindow);
        const window = windows.find((candidate) => candidate.id === target.windowId);
        if (!window || !ownsRead()) return;
        setManageWindow({
          ...managedWindow(window, { id: target.sessionId, name: target.sessionName }, windows),
          projectSizeOwner: { menu: projectSizeMenuId, epoch },
        });
      })
      .catch((error) => {
        if (ownsRead()) handledAuth(error);
      });
    return () => {
      cancelled = true;
    };
  }, [
    needToken,
    projectSizeMenuId,
    projectSizeProjectId,
    projectSizeResourceId,
    projectSizeIsTerminal,
    projectSizeEpoch,
    handledAuth,
    sessionSelectionRef,
    setManageWindow,
    setProjectRoleMenu,
  ]);
  return { agent, terminal, adoption, forms, projectSizeMenu, projectSizeWindow, projectSizeEpoch };
}

export type ProjectManagement = ReturnType<typeof useProjectManagement>;
