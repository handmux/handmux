import { useLayoutEffect, useRef } from 'react';
import { t } from '../../i18n';
import { joinPath } from '../../docPath.js';
import type { ProjectInboxStatus } from '../../inbox.js';
import { HomeIcon, TerminalMark } from '../../components/icons.jsx';
import type { WorkspaceLens } from '../../components/LensSwitch.jsx';
import WindowBar from '../../components/WindowBar.jsx';
import type { Project, ProjectItemSelection } from '../../projectTask/contracts.js';
import type { ProjectItem } from '../../projectTask/projectItems.js';
import ProjectPage from '../../projectTask/ProjectPage.js';
import { PROJECT_GUIDELINE_FILES, ProjectSettingsSheet } from '../../projectTask/ProjectSettings.js';
import { useProjectPagePreferences } from '../../workspace/useProjectPagePreferences.js';
import type { ProjectTabs, SelectProjectItem } from './management.js';
import type { ProjectManagement } from './useProjectManagement.js';

interface WorkspaceProps {
  tabs: ProjectTabs;
  management: ProjectManagement;
  selectProjectItem: SelectProjectItem;
}

function manageItem(project: Project, item: ProjectItem, tabs: ProjectTabs, management: ProjectManagement) {
  if (item.kind === 'agent') {
    management.agent.openProjectRoleMenu(project, item.role, tabs.projectTabRoles, tabs.projectTabTerminals);
  } else {
    management.terminal.openProjectTerminalMenu(project, item.snapshot, tabs.projectTabItems);
  }
}

export function ProjectWindowBar({
  tabs,
  management,
  selectProjectItem,
  selectedProject,
  selectedProjectItem,
  returnToProject,
  selectPane,
  desktop,
  currentPaneId,
  lens,
  chatLensEnabled,
  onLensChange,
}: WorkspaceProps & {
  selectedProject: Project | null;
  selectedProjectItem: ProjectItemSelection;
  returnToProject(): void;
  selectPane(paneId: string): void;
  desktop: boolean;
  currentPaneId: string;
  lens: WorkspaceLens;
  chatLensEnabled: boolean;
  onLensChange(value: WorkspaceLens): void;
}) {
  const { projectWindowsLoading, projectWindows, projectTabRoles, projectTabTerminals, projectTabItems } = tabs;
  const {
    agent: { projectRoleMenu },
    terminal: { projectTerminalMenu },
    forms: { openProjectAddMenu },
  } = management;
  const selectedProjectId = selectedProjectItem.projectId;
  return (
    <WindowBar
      desktop={desktop}
      projectHome={{active: selectedProjectItem.kind === 'project', select: returnToProject}}
      windows={projectWindowsLoading ? [] : projectWindows}
      windowsLoading={projectWindowsLoading}
      leading={
        <button
          type="button"
          className="win-tab project-home-tab"
          aria-label={t('project.page.back')}
          title={t('project.page.back')}
          onClick={returnToProject}
        >
          <HomeIcon />
        </button>
      }
      trackWindowId={
        projectRoleMenu && projectRoleMenu.project.id === selectedProjectId
          ? projectRoleMenu.role.id
          : projectTerminalMenu && projectTerminalMenu.project.id === selectedProjectId
            ? projectTerminalMenu.snapshot.terminal.id
            : null
      }
      windowAgents={Object.fromEntries(projectTabRoles.map((role) => [role.id, role.agentId]))}
      windowIcons={Object.fromEntries(projectTabTerminals.map((row) => [row.terminal.id, <TerminalMark />]))}
      currentWindowId={
        selectedProjectItem.kind === 'agent'
          ? selectedProjectItem.roleId
          : selectedProjectItem.kind === 'terminal'
            ? selectedProjectItem.terminalId
            : ''
      }
      panes={[]}
      currentPaneId={currentPaneId}
      onSelectWindow={(tab) => {
        const item = projectTabItems.find((row) => row.id === tab.id);
        if (selectedProject && item) void selectProjectItem(selectedProject, item);
      }}
      onSelectPane={selectPane}
      onNewWindow={() => {
        if (selectedProject) openProjectAddMenu(selectedProject);
      }}
      newWindowLabel={t('project.item.add')}
      newWindowDisabled={!selectedProject}
      onManageWindow={(tab) => {
        const item = projectTabItems.find((row) => row.id === tab.id);
        if (selectedProject && item) manageItem(selectedProject, item, tabs, management);
      }}
      lens={lens}
      chatLensEnabled={chatLensEnabled}
      onLensChange={onLensChange}
    />
  );
}

export function useProjectHome(
  visibleProjectPageId: string | null,
  projectSettingsId: string | null,
  setProjectSettingsId: (value: string | null) => void,
) {
  const attentionProjects = useRef(new Set<string>());
  const projectSettingsButtonRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (projectSettingsId && projectSettingsId !== visibleProjectPageId) setProjectSettingsId(null);
  }, [visibleProjectPageId, projectSettingsId, setProjectSettingsId]);
  const { projectPagePreferences, rememberProjectScroll, rememberProjectDescriptionExpansion } =
    useProjectPagePreferences(visibleProjectPageId);
  return {
    attentionProjects,
    projectSettingsButtonRef,
    projectSettingsId,
    setProjectSettingsId,
    projectPagePreferences,
    rememberProjectScroll,
    rememberProjectDescriptionExpansion,
  };
}

export function ProjectHome({
  desktop,
  selectedProject,
  tabs,
  management,
  selectProjectItem,
  home,
  projectResourceRefresh,
  inboxStatus,
  inboxReconnecting,
  onOpenGit,
  agentsNeedRecovery,
  terminalsNeedRecovery,
  retryAgentList,
  retryTerminalList,
  covered,
  onOpenGuideline,
  onSaved,
  onNotice,
}: WorkspaceProps & {
  selectedProject: Project;
  desktop: boolean;
  home: ReturnType<typeof useProjectHome>;
  projectResourceRefresh: number;
  inboxReconnecting: boolean;
  inboxStatus: ProjectInboxStatus | undefined;
  onOpenGit(): void;
  agentsNeedRecovery: boolean;
  terminalsNeedRecovery: boolean;
  retryAgentList(): void;
  retryTerminalList(): void;
  covered: boolean;
  onOpenGuideline(path: string, readOnlyPaths: string[]): Promise<void>;
  onSaved(project: Project): void;
  onNotice(text: string): void;
}) {
  const {
    projectSettingsButtonRef,
    projectSettingsId,
    setProjectSettingsId,
    projectPagePreferences,
    rememberProjectScroll,
    rememberProjectDescriptionExpansion,
  } = home;
  const { projectRoleState, terminalListState, projectTabItems } = tabs;
  const { openProjectAddMenu } = management.forms;
  return (
    <>
      <ProjectPage
        desktop={desktop}
        projectId={selectedProject.id}
        description={selectedProject.description}
        statusRefresh={projectResourceRefresh}
        items={projectTabItems}
        repositoryRoot={selectedProject.repositoryRoot}
        onOpenGit={onOpenGit}
        inboxStatus={inboxStatus}
        inboxReconnecting={inboxReconnecting}
        initialAttentionOnly={home.attentionProjects.current.has(selectedProject.id)}
        onAttentionOnlyChange={value => {
          if (value) home.attentionProjects.current.add(selectedProject.id);
          else home.attentionProjects.current.delete(selectedProject.id);
        }}
        descriptionExpanded={projectPagePreferences[selectedProject.id]?.descriptionExpanded ?? false}
        onDescriptionExpandedChange={(expanded) => rememberProjectDescriptionExpansion(selectedProject.id, expanded)}
        scrollTop={projectPagePreferences[selectedProject.id]?.scrollPositions.resources ?? 0}
        onScrollChange={(top) => rememberProjectScroll(selectedProject.id, top)}
        settingsButtonRef={projectSettingsButtonRef}
        onOpenSettings={() => setProjectSettingsId(selectedProject.id)}
        agentsState={projectRoleState}
        terminalsState={terminalListState}
        resourceRecovery={
          agentsNeedRecovery || terminalsNeedRecovery
            ? {
                message: t(
                  agentsNeedRecovery && terminalsNeedRecovery
                    ? 'project.page.resourcesReadFailed'
                    : agentsNeedRecovery
                      ? 'project.page.agentsReadFailed'
                      : 'project.page.terminalsReadFailed',
                ),
                retry: () => {
                  if (agentsNeedRecovery) void retryAgentList();
                  if (terminalsNeedRecovery) void retryTerminalList();
                },
              }
            : null
        }
        onSelectItem={(item) => {
          void selectProjectItem(selectedProject, item);
        }}
        onManageItem={(item) => manageItem(selectedProject, item, tabs, management)}
        onAddAgent={() => openProjectAddMenu(selectedProject, 'agent')}
        onAddTerminal={() => openProjectAddMenu(selectedProject, 'terminal')}
      />
      <ProjectSettingsSheet
        project={selectedProject}
        open={projectSettingsId === selectedProject.id}
        covered={covered}
        returnFocusRef={projectSettingsButtonRef}
        onClose={() => setProjectSettingsId(null)}
        onOpenDoc={(path) =>
          onOpenGuideline(
            path,
            PROJECT_GUIDELINE_FILES.map((name) => joinPath(selectedProject.rootPath, name)),
          )
        }
        onSaved={onSaved}
        onNotice={onNotice}
      />
    </>
  );
}
