import { WorkspaceTopBar } from '../layout/WorkspaceTopBar.js';
import { DesktopSidebarDivider } from '../components/DesktopSidebarDivider';
import { DesktopToolDivider } from '../components/DesktopToolDivider';
import { t } from '../i18n';
import { terminalSessionLabel } from '../terminalSessions.js';
import Inbox from '../components/Inbox.jsx';
import TerminalSessionName from '../components/TerminalSessionName.js';
import type { useInbox } from '../features/inbox/useInbox.js';
import type { useInboxState } from '../features/inbox/useInboxState.js';
import type { useOpenInboxRow } from '../features/inbox/useOpenInboxRow.js';
import type { useSettings } from './useSettings.js';
import type { useWorkspaceLayout } from '../layout/useWorkspaceLayout.js';
import type { useNavigationState } from '../workspace/useNavigationState.js';
import type { useWindowIdeas } from '../features/ideas/useWindowIdeas.js';
import type { useResources } from './useResources.js';
import type { useProjectSelection } from '../workspace/useProjectSelection.js';
import type { useProjectNavigation } from '../features/project/useProjectNavigation.js';
import type { useSurface } from '../workspace/useSurface.js';
import type { useWindowCommands } from '../features/session/useWindowCommands.js';
import type { useWorkspaceRecoveryDialog } from './useWorkspaceRecoveryDialog.js';
import type { useViewport } from './useViewport.js';

interface Inputs {
  inbox: Pick<ReturnType<typeof useInbox>, 'inboxList' | 'inboxTop' | 'markAllRead' | 'inboxReconnecting'>;
  inboxState: Pick<ReturnType<typeof useInboxState>, 'inboxOpen' | 'setInboxOpen'>;
  inboxNavigation: Pick<ReturnType<typeof useOpenInboxRow>, 'openInboxRow'>;
  settings: Pick<ReturnType<typeof useSettings>, 'hooksStatus' | 'enableHooks' | 'setUsageOpen'>;
  layout: ReturnType<typeof useWorkspaceLayout>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'rootView' | 'current'>;
  windowIdeas: Pick<ReturnType<typeof useWindowIdeas>, 'ideaCount' | 'setIdeaOpen'>;
  toolsHost: Pick<ReturnType<typeof useResources>,
    'browserStatus' | 'activeTool' | 'openTool' | 'toolExpanded' | 'tools'
  >;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'selectedProjectItem' | 'selectedProject'>;
  projectNavigation: Pick<ReturnType<typeof useProjectNavigation>, 'returnToProject'>;
  surface: Pick<ReturnType<typeof useSurface>, 'terminalCapabilities' | 'displayWorkspace'>;
  windowCommands: Pick<ReturnType<typeof useWindowCommands>, 'sessionNameLongPress'>;
  workspaceRecoveryDialog: Pick<ReturnType<typeof useWorkspaceRecoveryDialog>, 'recovery' | 'openRecovery'>;
  viewport: Pick<ReturnType<typeof useViewport>, 'editingWorkspace'>;
}

export function WorkspaceToolbar({ inbox, inboxState, inboxNavigation, settings, layout, workspace, windowIdeas, toolsHost,
  projects, projectNavigation, surface, windowCommands, workspaceRecoveryDialog, viewport }: Inputs) {
  const { inboxList, inboxTop, markAllRead, inboxReconnecting } = inbox;
  const { inboxOpen, setInboxOpen } = inboxState;
  const { openInboxRow } = inboxNavigation;
  const { hooksStatus, enableHooks, setUsageOpen } = settings;
  const { openDrawer, drawerVisible, drawerMenuRef } = layout;
  const { rootView, current } = workspace;
  const { ideaCount, setIdeaOpen } = windowIdeas;
  const { browserStatus, activeTool, openTool, toolExpanded, tools } = toolsHost;
  const { selectedProjectItem, selectedProject } = projects;
  const { returnToProject } = projectNavigation;
  const { terminalCapabilities, displayWorkspace } = surface;
  const { sessionNameLongPress } = windowCommands;
  const { recovery, openRecovery } = workspaceRecoveryDialog;
  const { editingWorkspace } = viewport;

  const inboxControl = (
    <Inbox
      rows={inboxList}
      top={inboxTop}
      open={inboxOpen}
      onToggle={() => setInboxOpen((o) => !o)}
      onClose={() => setInboxOpen(false)}
      onSelectRow={openInboxRow}
      onMarkAllRead={markAllRead}
      reconnecting={inboxReconnecting}
      hooksStatus={hooksStatus}
      onEnableHooks={enableHooks}
    />
  );
  return (<>
      <WorkspaceTopBar layout={layout} inbox={inboxControl} openUsage={() => setUsageOpen(true)}
        ideas={layout.device === 'desktop' && rootView === 'project' && selectedProjectItem?.kind === 'project'
          ? { count: ideaCount, open: () => setIdeaOpen(true) } : null}
        browserStatus={browserStatus} activeTool={activeTool} onTool={kind => openTool(kind, true)}
        title={rootView === 'project' ? (
            <button type="button" className="session-name"
              {...(layout.device === 'desktop' && selectedProjectItem && selectedProjectItem.kind !== 'project'
                ? { onClick: returnToProject, title: t('project.page.back') }
                : { onClick: openDrawer, 'aria-expanded': drawerVisible, 'aria-controls': 'session-drawer' })}>{selectedProject?.name || t('project.root.projects')}</button>
          ) : (
            <button type="button" className="session-name" {...(terminalCapabilities.manage ? sessionNameLongPress : {})}
              onClick={(event) => {
                if (terminalCapabilities.manage) sessionNameLongPress.onClick(event);
                if (!event.defaultPrevented) openDrawer();
              }}
              aria-label={current ? terminalSessionLabel(current.session) : t('drawer.title')} aria-expanded={drawerVisible} aria-controls="session-drawer">
              {current ? <TerminalSessionName session={current.session} /> : '—'}
            </button>
          )}
      />
      {layout.wide && <DesktopSidebarDivider pinned={layout.mode === 'pinned'} />}
      {activeTool && <DesktopToolDivider expanded={toolExpanded} toggle={tools.toggleExpanded} />}
      {recovery.pending && !recovery.operation && !recovery.open && !editingWorkspace && !displayWorkspace && (
        <button type="button" className="workspace-restore-hint" onClick={() => openRecovery(drawerMenuRef.current)}>
          {t('workspace.available')} · {t('workspace.view')}
        </button>
      )}
    </>);
}
