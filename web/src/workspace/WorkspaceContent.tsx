import {PaneToolHosts} from '../features/panes/PaneToolHosts.js';
import {useDesktopScale} from '../features/panes/useDesktopScale.js';
import {DesktopGrid, type DesktopContext} from '../features/panes/DesktopGrid.js';
import {usePaneTools} from '../features/panes/PaneTools.js';
import { ProjectWindowBar, ProjectHome } from '../features/project/ProjectWorkspace.js';
import ProjectAgentStartupGuide from '../projectTask/ProjectAgentStartupGuide.js';
import { t } from '../i18n';
import { terminalPaneLabel, terminalPaneTypeLabel, terminalWindowScope } from '../terminalSessions.js';
import LensBoot from '../components/LensBoot.jsx';
import PaneSurfaceHost from '../components/PaneSurfaceHost.jsx';
import type { useNavigationState } from './useNavigationState.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useProjectActions } from '../features/project/useProjectActions.js';
import type { useProjectNavigation } from '../features/project/useProjectNavigation.js';
import type { useWorkspaceLayout } from '../layout/useWorkspaceLayout.js';
import type { useWindowSelection } from '../features/session/useWindowSelection.js';
import type { useSurface } from './useSurface.js';
import type { useConversationAccess } from '../features/conversation/useConversationAccess.js';
import type { useProjectOpening } from '../features/project/useProjectOpening.js';
import type { useInbox } from '../features/inbox/useInbox.js';
import type { useResources } from '../app/useResources.js';
import type { useWorkspaceStatus } from './useWorkspaceStatus.js';
import type { useBoundSessions } from '../features/session/useBoundSessions.js';
import type { surfaceKeys } from './surfaceKeys.js';

interface Inputs {
  desktopContext: DesktopContext;
  tiled: boolean;
  conversationPane: React.ReactNode;
  terminalPane: React.ReactNode;
  conversationDock: React.ReactNode;
  sessionBar: React.ReactNode;
  terminalDock: React.ReactNode;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'rootView' | 'current' | 'sessionLoading' | 'booting'>;
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'selectedProjectItem' | 'projectTabs' | 'selectedProject' | 'projectTerminal'
    | 'projectResourceRefresh' | 'projectAgent' | 'setSavedProject'
  >;
  projectActions: Pick<ReturnType<typeof useProjectActions>, 'projectManagement' | 'projectHome'>;
  projectNavigation: Pick<ReturnType<typeof useProjectNavigation>, 'selectProjectItem' | 'returnToProject'>;
  layout: ReturnType<typeof useWorkspaceLayout>;
  windowSelection: Pick<ReturnType<typeof useWindowSelection>, 'selectPane'>;
  surface: Pick<ReturnType<typeof useSurface>,
    'lens' | 'terminalTarget' | 'displayWorkspace' | 'setLens' | 'retainedProjectTerminal'
    | 'retainedProjectConversation' | 'projectPendingOwnerKey' | 'projectPendingDeadline'
    | 'placeholderPane'
  >;
  conversationAccess: Pick<ReturnType<typeof useConversationAccess>,
    'conversationEnabled' | 'currentAgentDescriptor' | 'projectChatLensEnabled' | 'chatLens' | 'chatLensAvailable'
  >;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'roleTarget'>;
  inbox: Pick<ReturnType<typeof useInbox>, 'projectInbox' | 'inboxReconnecting'>;
  toolsHost: Pick<ReturnType<typeof useResources>, 'openTool' | 'tools' | 'onOpenDoc'>;
  workspaceStatus: Pick<ReturnType<typeof useWorkspaceStatus>,
    'agentsNeedRecovery' | 'terminalsNeedRecovery' | 'retryAgentList' | 'retryTerminalList'
    | 'navigationRecovery' | 'openingRecovery' | 'terminalRuntimeMessage'
    | 'retryOpeningTerminal' | 'retryOpeningAgent'
  >;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>, 'setBindToast'>;
  keys: Pick<ReturnType<typeof surfaceKeys>, 'paneSurfaceOwnerKey' | 'paneSurfaceControlsKey'>;
}

export function WorkspaceContent({ desktopContext, tiled, conversationPane, terminalPane, conversationDock, sessionBar, terminalDock, workspace, projects,
  projectActions, projectNavigation, layout, windowSelection, surface, conversationAccess,
  projectOpening, inbox, toolsHost, workspaceStatus, boundSessions, keys }: Inputs) {
  const { rootView, current, sessionLoading, booting } = workspace;
  const { selectedProjectItem, projectTabs, selectedProject, projectTerminal, projectResourceRefresh,
    projectAgent, setSavedProject } = projects;
  const { projectManagement, projectHome } = projectActions;
  const { selectProjectItem, returnToProject } = projectNavigation;
  const { openDrawer } = layout;
  const { selectPane } = windowSelection;
  const { lens, terminalTarget, displayWorkspace, setLens, retainedProjectTerminal,
    retainedProjectConversation, projectPendingOwnerKey, projectPendingDeadline, placeholderPane } = surface;
  const { conversationEnabled, currentAgentDescriptor, projectChatLensEnabled, chatLens } = conversationAccess;
  const { roleTarget } = projectOpening;
  const { projectInbox } = inbox;
  const { openTool, tools, onOpenDoc } = toolsHost;
  const { agentsNeedRecovery, terminalsNeedRecovery, retryAgentList, retryTerminalList, navigationRecovery,
    openingRecovery, terminalRuntimeMessage, retryOpeningTerminal, retryOpeningAgent } = workspaceStatus;
  const { setBindToast } = boundSessions;
  const { paneSurfaceOwnerKey, paneSurfaceControlsKey } = keys;

  const standalone = desktopContext.preferences.desktopInput && !tiled && displayWorkspace;
  const solo = useDesktopScale(!!standalone && !chatLens,displayWorkspace?.paneId ?? "");
  const paneTools = usePaneTools({
    id:displayWorkspace?.paneId ?? '',label:t('pane.manage'),chat:chatLens,
    canChange:chatLens || projectChatLensEnabled || conversationAccess.chatLensAvailable,
    change:value => {
      setLens(value);
      if (displayWorkspace) localStorage.setItem('tw_lens_' + displayWorkspace.paneId,value);
    },
    actions:rootView === 'session' && desktopContext.surface.terminalCapabilities.manage
      ? desktopContext.terminalManagement.paneManagement : undefined,
  });
  return (<>
      {rootView === 'project' && selectedProjectItem && (layout.device === 'desktop' || selectedProjectItem.kind !== 'project') &&
        <ProjectWindowBar tabs={projectTabs} management={projectManagement} selectProjectItem={selectProjectItem}
          selectedProject={selectedProject} selectedProjectItem={selectedProjectItem} returnToProject={returnToProject}
          desktop={layout.device === 'desktop'} currentPaneId={current?.paneId ?? ''} selectPane={selectPane} lens={lens}
          chatLensEnabled={projectTerminal.selection ? conversationEnabled && currentAgentDescriptor?.capabilities.conversation === true : projectChatLensEnabled}
          onLensChange={value => {
            const target = projectTerminal.selection ? terminalTarget : roleTarget;
            if (!target || displayWorkspace?.paneId !== target.paneId) return;
            setLens(value);
            localStorage.setItem('tw_lens_' + target.paneId, value);
          }} />}
      {rootView === 'project' && selectedProjectItem?.kind === 'project' ? (
        selectedProject?.id === selectedProjectItem.projectId && <ProjectHome key={selectedProject.id} desktop={layout.device === 'desktop'}
          selectedProject={selectedProject} tabs={projectTabs} management={projectManagement} selectProjectItem={selectProjectItem}
          home={projectHome} projectResourceRefresh={projectResourceRefresh} inboxStatus={projectInbox[selectedProject.id]}
          inboxReconnecting={inbox.inboxReconnecting}
          onOpenGit={() => openTool('git')} agentsNeedRecovery={agentsNeedRecovery} terminalsNeedRecovery={terminalsNeedRecovery}
          retryAgentList={retryAgentList} retryTerminalList={retryTerminalList} covered={tools.files.ownsHistory}
          onOpenGuideline={(path, paths) => { tools.beginGuideline(); return onOpenDoc(path, undefined, paths); }}
          onSaved={project => { projectAgent.recordProject(project); projectTerminal.recordProject(project); setSavedProject(project); }}
          onNotice={text => setBindToast({text, perspective: 'project'})} />
      ) : !selectedProjectItem && !displayWorkspace && (sessionLoading || booting) ? (
        <LensBoot hint={t('boot.loading')} />
      ) : rootView==='project' && !selectedProjectItem ? (
        <div className="chat-view"><div className="agent-conversation-state project-agent-empty" role="status">
          <p>{navigationRecovery?.message ?? t('project.noBoundProjects')}</p>
          {navigationRecovery?.retry && <button type="button" className="fontbtn" onClick={navigationRecovery.retry}>{t('common.retry')}</button>}
        </div></div>
      ) : projectTerminal.selection&&!displayWorkspace ? (
        <div className="chat-view"><div className="agent-conversation-state" role="status">
          <p>{openingRecovery?.message ?? terminalRuntimeMessage}</p>
          <button type="button" className="fontbtn"
            onClick={retryOpeningTerminal}>{t('common.retry')}</button>
        </div></div>
      ) : projectAgent.selection && !(retainedProjectTerminal && lens === 'terminal') && !(retainedProjectConversation && lens === 'chat') && (!displayWorkspace || !roleTarget || displayWorkspace.paneId !== roleTarget.paneId || ((projectAgent.runtime?.canStart || projectAgent.runtime?.canResume || projectAgent.runtime?.error==='launch-unsupported') && lens === 'chat')) ? (
        <div className="chat-view">
          {!projectAgent.selection.roleId ? <div className="agent-conversation-state project-agent-empty" role="status">
            <p>{projectAgent.error || t('project.agent.empty')}</p>
            {projectAgent.error && <button type="button" className="fontbtn" onClick={() => void projectAgent.refresh()}>{t('common.retry')}</button>}
          </div> : <ProjectAgentStartupGuide ownerKey={projectPendingOwnerKey} deadline={projectPendingDeadline} runtime={projectAgent.runtime} loading={projectAgent.loading}
            starting={projectAgent.starting} launchStartedAt={projectAgent.launchStartedAt} error={openingRecovery?.message ?? projectAgent.error}
            onStart={() => void projectAgent.start()} onRetry={retryOpeningAgent}
            onResume={() => void projectAgent.start('resume')}
            onTerminal={roleTarget && displayWorkspace?.paneId===roleTarget.paneId ? () => {setLens('terminal');localStorage.setItem('tw_lens_' + roleTarget.paneId,'terminal');} : undefined} />}
        </div>
      ) : displayWorkspace ? (
        <>
          {sessionBar}
          {tiled ? <DesktopGrid key={terminalWindowScope(displayWorkspace.session,displayWorkspace.window.id)}
            ctx={desktopContext} current={displayWorkspace}/> : <>
          {/* The host replaces the primary Surface and its matching controls as one keyed bundle. */}
          <div ref={solo} onMouseDown={standalone ? paneTools.onMouseDown : undefined}
            onContextMenu={standalone ? paneTools.onContextMenu : undefined} className={`pane-surface-page ${chatLens ? 'conversation-page' : 'terminal-page'}`}>
            <PaneToolHosts.Provider value={paneTools.hosts}>
            <PaneSurfaceHost
              ownerKey={paneSurfaceOwnerKey}
              controlsKey={paneSurfaceControlsKey}
              primary={displayWorkspace.paneId && (
            placeholderPane ? (
              <div className="pane-placeholder" role="status" aria-label={t('pane.unavailable')}>
                <strong>{terminalPaneLabel(placeholderPane)}</strong>
                <span>{terminalPaneTypeLabel(placeholderPane.paneType)}</span>
                <span>{t('pane.unavailable')}</span>
              </div>
            ) : chatLens ? (
              conversationPane
            ) : (
              terminalPane
            )
          )}
              controls={placeholderPane ? null : chatLens ? (
              conversationDock
          ) : standalone || !projectAgent.selection ? terminalDock : null} />
            </PaneToolHosts.Provider>
            {standalone && !placeholderPane && paneTools.toolbar}
          </div></>}
        </>
      ) : navigationRecovery ? (
        <div className="chat-view"><div className="agent-conversation-state" role="status">
          <p>{navigationRecovery.message}</p>
          {navigationRecovery.retry && <button type="button" className="fontbtn" onClick={navigationRecovery.retry}>{t('common.retry')}</button>}
        </div></div>
      ) : (
        <button className="empty-cta" onClick={openDrawer}>{t('app.selectSessionHint')}</button>
      )}
      {!desktopContext.preferences.desktopInput && rootView === 'project' && projectAgent.selection?.roleId && lens === 'terminal' && terminalDock}
    </>);
}
