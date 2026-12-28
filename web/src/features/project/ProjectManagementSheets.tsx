import { projectResumeLabel } from '../../projectTask/ProjectAgentStartupGuide.js';
import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { moveTarget } from '../../windowOrder.js';
import type { HostWindow } from '../../workspace/types.js';
import ProjectAgentSheet from '../../components/ProjectAgentSheet.js';
import AdoptProjectItemSheet from '../../components/AdoptProjectItemSheet.js';
import NewWindowModal from '../../components/NewWindowModal.jsx';
import RenameModal from '../../components/RenameModal.jsx';
import ActionSheet from '../../components/ActionSheet.jsx';
import {
  AgentMark,
  TerminalMark,
  CommandIcon,
  ArrowUpIcon,
  PencilIcon,
  PlayIcon,
  StopIcon,
  XIcon,
} from '../../components/icons.jsx';
import type { ProjectManagement } from './useProjectManagement.js';

const validProjectResourceName = (name: string): boolean => name.length > 0 && name.length <= 120;

export function ProjectManagementSheets({
  management,
  closeNewWindow,
  windowSizeControls,
}: {
  management: ProjectManagement;
  inset: number;
  closeNewWindow(): void;
  windowSizeControls(win: HostWindow | null): ReactNode;
}) {
  const { forms, agent, terminal, adoption, projectSizeMenu, projectSizeWindow, projectSizeEpoch } = management;
  const { projectNewTerminal } = forms;
  const { projectRoleSheet, setProjectRoleSheet, recordProjectRole } = agent;
  const sizeControls = windowSizeControls(projectSizeWindow);
  return (
    <>
      {projectNewTerminal && (
        <NewWindowModal
          className="project-management-dialog"
          key={projectNewTerminal.requestId}
          open
          onClose={closeNewWindow}
          onCreate={terminal.createProjectWindow}
          projectCwd={projectNewTerminal.project.rootPath}
          paneId={null}
        />
      )}
      <ProjectAddSheet forms={forms} adoption={adoption} />
      <ProjectTerminalSheets
        terminal={terminal}
        sizeControls={projectSizeMenu === terminal.projectTerminalMenu && sizeControls}
      />
      {projectRoleSheet && (
        <ProjectAgentSheet
          key={`${projectRoleSheet.project.id}:${projectRoleSheet.role?.id ?? 'new'}`}
          project={projectRoleSheet.project}
          role={projectRoleSheet.role}
          onClose={() => setProjectRoleSheet(null)}
          onSaved={(role, restore) => {
            recordProjectRole(role);
            setProjectRoleSheet(null);
            if (projectRoleSheet.role === null) adoption.openCreatedAgent(projectRoleSheet, role, restore);
          }}
        />
      )}
      <ProjectAdoptionSheets forms={forms} adoption={adoption} />
      <ProjectRoleMenu
        agent={agent}
        projectSizeEpoch={projectSizeEpoch}
        sizeControls={projectSizeMenu === agent.projectRoleMenu && sizeControls}
      />
    </>
  );
}

type AddProps = Pick<ProjectManagement, 'forms' | 'adoption'>;

function ProjectAddSheet({ forms, adoption }: AddProps) {
  const { projectAddTarget, setProjectAddTarget } = forms;
  const { openNewProjectAgent, openNewProjectTerminal, openProjectAdoption } = adoption;
  const project = projectAddTarget?.project;
  const agents = projectAddTarget?.kind !== 'terminal';
  const terminals = projectAddTarget?.kind !== 'agent';
  return (
    <ActionSheet
      className={projectAddTarget?.kind === 'all' ? 'project-management-dialog project-add-all' : 'project-management-dialog'}
      open={!!projectAddTarget}
      title={t(!terminals ? 'project.agent.add' : !agents ? 'project.terminal.add' : 'project.item.add')}
      subtitle={project?.name ?? ''}
      onClose={() => setProjectAddTarget(null)}
      actions={project ? [
        ...(agents ? [{key: 'add-agent', icon: <AgentMark agent={null} />, label: t('project.agent.create'),
          onClick: () => openNewProjectAgent(project)}] : []),
        ...(terminals ? [{key: 'add-terminal', icon: <CommandIcon />, label: t('project.terminal.add'),
          onClick: () => openNewProjectTerminal(project)}] : []),
        ...(agents ? [{key: 'adopt-agent', icon: <AgentMark agent={null} />, label: t('project.agent.adopt'),
          onClick: () => openProjectAdoption(project, 'agent')}] : []),
        ...(terminals ? [{key: 'adopt-terminal', icon: <TerminalMark />, label: t('project.terminal.adopt'),
          onClick: () => openProjectAdoption(project, 'terminal')}] : []),
      ] : []}
    />
  );
}

function ProjectAdoptionSheets({ forms, adoption }: AddProps) {
  const { projectAdoption, closeProjectAdoption } = forms;
  const {
    recordAdoptedProjectAgent,
    recordAdoptedProjectTerminal,
    editAdoptedProjectAgent,
    finishAdoptedProjectAgent,
    editAdoptedProjectTerminal,
    saveAdoptedProjectTerminal,
  } = adoption;
  return (
    <>
      {projectAdoption &&
        !projectAdoption.edit &&
        (projectAdoption.kind === 'agent' ? (
          <AdoptProjectItemSheet
            key={projectAdoption.id}
            project={projectAdoption.project}
            kind="agent"
            onClose={closeProjectAdoption}
            onRecorded={(role) => recordAdoptedProjectAgent(projectAdoption, role)}
            onAdopted={(role) => editAdoptedProjectAgent(projectAdoption.id, role)}
          />
        ) : (
          <AdoptProjectItemSheet
            key={projectAdoption.id}
            project={projectAdoption.project}
            kind="terminal"
            onClose={closeProjectAdoption}
            onRecorded={(snapshot) => recordAdoptedProjectTerminal(projectAdoption, snapshot)}
            onAdopted={(snapshot) => editAdoptedProjectTerminal(projectAdoption.id, snapshot)}
          />
        ))}
      {projectAdoption?.edit?.kind === 'agent' && (
        <ProjectAgentSheet
          key={`${projectAdoption.id}:edit`}
          project={projectAdoption.project}
          role={projectAdoption.edit.role}
          confirmAdoption
          responsibilitiesLabel={t('project.description')}
          onClose={closeProjectAdoption}
          onSaved={(role) => finishAdoptedProjectAgent(projectAdoption, role)}
        />
      )}
      {projectAdoption?.edit?.kind === 'terminal' && (
        <RenameModal
          className="project-management-dialog"
          closeIcon={<XIcon />}
          key={`${projectAdoption.id}:edit`}
          open
          title={t('project.terminal.edit')}
          currentName={projectAdoption.edit.initialName}
          currentDescription={projectAdoption.edit.initialDescription}
          nameLabel={t('project.name')}
          validateName={validProjectResourceName}
          nameRule={t('project.resource.nameRule')}
          footer={
            <div className="settings-hint sheet-meta">
              <div>{t('project.directory')}</div>
              <div>{projectAdoption.edit.snapshot.terminal.cwd}</div>
            </div>
          }
          onClose={closeProjectAdoption}
          onSubmit={(name, description) => saveAdoptedProjectTerminal(projectAdoption, name, description)}
        />
      )}
    </>
  );
}

function ProjectTerminalSheets({
  terminal,
  sizeControls,
}: Pick<ProjectManagement, 'terminal'> & { sizeControls: ReactNode }) {
  const {
    projectTerminalMenu,
    projectTerminalRename,
    projectTerminalBusy,
    projectTerminalError,
    closeProjectTerminalMenu,
    moveManagedProjectTerminal,
    closeManagedProjectTerminal,
    openProjectTerminalRename,
    closeProjectTerminalRename,
    submitProjectTerminalRename,
  } = terminal;
  return (
    <>
      <ActionSheet management
        className="project-management-dialog"
        key={projectTerminalMenu?.snapshot.terminal.id ?? 'no-project-terminal'}
        open={!!projectTerminalMenu}
        title={projectTerminalMenu?.snapshot.terminal.name ?? ''}
        onClose={closeProjectTerminalMenu}
        actions={
          projectTerminalMenu
            ? [
                ...(projectTerminalMenu.items.length > 1
                  ? [
                      [
                        {
                          key: 'move-left',
                          icon: <ArrowUpIcon />,
                          label: t('app.moveLeft'),
                          disabled:
                            projectTerminalBusy ||
                            !moveTarget(projectTerminalMenu.items, projectTerminalMenu.snapshot.terminal.id, 'left'),
                          onClick: () => moveManagedProjectTerminal('left'),
                        },
                        {
                          key: 'move-right',
                          icon: (
                            <span className="drawer-order-icon-down">
                              <ArrowUpIcon />
                            </span>
                          ),
                          label: t('app.moveRight'),
                          disabled:
                            projectTerminalBusy ||
                            !moveTarget(projectTerminalMenu.items, projectTerminalMenu.snapshot.terminal.id, 'right'),
                          onClick: () => moveManagedProjectTerminal('right'),
                        },
                      ],
                    ]
                  : []),
                {
                  key: 'rename',
                  icon: <PencilIcon />,
                  label: t('project.terminal.edit'),
                  disabled: projectTerminalBusy,
                  onClick: openProjectTerminalRename,
                },
                {
                  key: 'close',
                  icon: <XIcon />,
                  label: t('common.close'),
                  danger: true,
                  confirm: true,
                  confirmLabel: t('project.terminal.closeConfirm'),
                  disabled: projectTerminalBusy,
                  onClick: closeManagedProjectTerminal,
                },
              ]
            : []
        }
      >
        {sizeControls}
        {projectTerminalError && (
          <p className="sheet-error" role="alert">
            {projectTerminalError}
          </p>
        )}
      </ActionSheet>
      {projectTerminalRename && (
        <RenameModal
          className="project-management-dialog"
          closeIcon={<XIcon />}
          key={projectTerminalRename.formId}
          open
          title={t('project.terminal.edit')}
          currentName={projectTerminalRename.initialName}
          currentDescription={projectTerminalRename.initialDescription}
          nameLabel={t('project.name')}
          validateName={validProjectResourceName}
          nameRule={t('project.resource.nameRule')}
          footer={
            <div className="settings-hint sheet-meta">
              <div>{t('project.directory')}</div>
              <div>{projectTerminalRename.terminal.cwd}</div>
            </div>
          }
          onClose={closeProjectTerminalRename}
          onSubmit={submitProjectTerminalRename}
        />
      )}
    </>
  );
}

function ProjectRoleMenu({
  agent,
  projectSizeEpoch,
  sizeControls,
}: Pick<ProjectManagement, 'agent' | 'projectSizeEpoch'> & { sizeControls: ReactNode }) {
  const {
    projectRoleMenu,
    projectDeleteError,
    projectMenuRoles,
    projectRoleMutation,
    projectDeleteBusy,
    canRemoveConfig,
    closeProjectRoleMenu,
    editProjectRole,
    moveProjectRole,
    launchManagedProjectRole,
    stopManagedProjectRole,
    deleteManagedProjectRole,
  } = agent;
  return (
    <ActionSheet management
      className="project-management-dialog"
      key={projectRoleMenu ? `${projectRoleMenu.project.id}:${projectRoleMenu.role.id}` : 'no-project-role'}
      open={!!projectRoleMenu}
      title={projectRoleMenu?.role.name || ''}
      onClose={closeProjectRoleMenu}
      actions={
        projectRoleMenu
          ? [
              ...(projectRoleMenu.launchChoice?.epoch === projectSizeEpoch
                ? [
                    {
                      key: 'launch-agent',
                      icon: <PlayIcon />,
                      label: projectRoleMenu.launchChoice.mode === 'resume'
                        ? projectResumeLabel(projectRoleMenu.launchChoice.runtime) : t('project.agent.launchRun'),
                      disabled: projectDeleteBusy,
                      onClick: launchManagedProjectRole,
                    },
                  ]
                : []),
              ...(projectMenuRoles.length > 1
                ? [
                    [
                      {
                        key: 'move-left',
                        icon: <ArrowUpIcon />,
                        label: t('app.moveLeft'),
                        disabled: projectDeleteBusy || !moveTarget(projectMenuRoles, projectRoleMenu.role.id, 'left'),
                        onClick: () => moveProjectRole('left'),
                      },
                      {
                        key: 'move-right',
                        icon: (
                          <span className="drawer-order-icon-down">
                            <ArrowUpIcon />
                          </span>
                        ),
                        label: t('app.moveRight'),
                        disabled: projectDeleteBusy || !moveTarget(projectMenuRoles, projectRoleMenu.role.id, 'right'),
                        onClick: () => moveProjectRole('right'),
                      },
                    ],
                  ]
                : []),
              {
                key: 'edit-agent',
                icon: <PencilIcon />,
                label: t('project.agent.edit'),
                disabled: projectDeleteBusy,
                onClick: editProjectRole,
              },
              ...(projectRoleMenu.stopChoice && projectRoleMenu.stopEpoch === projectSizeEpoch
                ? [
                    {
                      key: `stop-agent-${projectRoleMenu.stopChoice.expectedOperationId}-${projectRoleMenu.stopChoice.expectedRunId}`,
                      icon: <StopIcon />,
                      label: t(projectRoleMutation === 'stop' ? 'project.agent.stopping' : 'project.agent.stop'),
                      danger: true,
                      confirm: true,
                      confirmLabel: t('project.agent.stopConfirm'),
                      disabled: projectDeleteBusy,
                      onClick: stopManagedProjectRole,
                    },
                  ]
                : []),
              {
                key: 'delete-agent',
                icon: <XIcon />,
                label: t(projectRoleMutation === 'delete' ? 'project.agent.deleting' : 'project.agent.delete'),
                danger: true,
                confirm: true,
                confirmLabel: t('project.agent.deleteConfirm'),
                disabled: projectDeleteBusy,
                onClick: () => deleteManagedProjectRole(),
              },
              ...(canRemoveConfig
                ? [
                    {
                      key: 'remove-agent-config',
                      icon: <XIcon />,
                      label: t('project.agent.deleteConfigOnly'),
                      danger: true,
                      confirm: true,
                      confirmLabel: t('project.agent.deleteConfigConfirm'),
                      disabled: projectDeleteBusy,
                      onClick: () => deleteManagedProjectRole({ configOnly: true }),
                    },
                  ]
                : []),
            ]
          : []
      }
    >
      {sizeControls}
      {projectDeleteError &&
        projectDeleteError.projectId === projectRoleMenu?.project.id &&
        projectDeleteError.roleId === projectRoleMenu.role.id && (
          <p className="sheet-error" role="alert">
            {projectDeleteError.message}
          </p>
        )}
    </ActionSheet>
  );
}
