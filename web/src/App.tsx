import { TerminalToneContext } from './terminalTheme.js';
import { ShareDestination } from './features/files/ShareDestination.js';
import { useDesktopGridMode } from './features/panes/DesktopGrid.js';
import { IdeaEntry } from './features/ideas/IdeaButton.js';
import './overlays/desktopPanels.css';
import { useDesktopMenuAnchor } from './overlays/desktopMenu.js';
import { ToastProvider } from './overlays/Toast.js';
import { OverlayProvider, workspaceStyle } from './overlays/OverlayHost.js';
import AddToHome from './components/AddToHome.jsx';
import UploadOverlay from './components/UploadOverlay.jsx';
import { AgentCatalogProvider } from './agentCatalog.js';
import type { AgentCatalogDescriptor } from './agentCatalog.js';
import { useAccessState } from './app/useAccessState.js';
import { useExitGuard } from './app/useExitGuard.js';
import { usePreferences } from './app/usePreferences.js';
import { useSettings } from './app/useSettings.js';
import { useInboxState } from './features/inbox/useInboxState.js';
import { useWorkspaceRefs } from './app/useWorkspaceRefs.js';
import { useProjectForms } from './features/project/useProjectForms.js';
import { useWindowDialogs } from './features/session/useWindowDialogs.js';
import { useManagementState } from './features/terminal/useManagementState.js';
import { useRestartNotice } from './features/conversation/useRestartNotice.js';
import { useWorkspaceLayout } from './layout/useWorkspaceLayout.js';
import { useProjectSelection } from './workspace/useProjectSelection.js';
import { usePaneRequests } from './workspace/usePaneRequests.js';
import { useBoundSessions } from './features/session/useBoundSessions.js';
import { useNavigationState } from './workspace/useNavigationState.js';
import { useDiscoveryState } from './workspace/useDiscoveryState.js';
import { useSurface } from './workspace/useSurface.js';
import { useConversationTarget } from './features/conversation/useConversationTarget.js';
import { useEntryRequests } from './features/conversation/useEntryRequests.js';
import { useSessionLoader } from './features/session/useSessionLoader.js';
import { useCommandHistory } from './features/terminal/useCommandHistory.js';
import { useWindowIdeas } from './features/ideas/useWindowIdeas.js';
import { useTopologyUpdates } from './workspace/useTopologyUpdates.js';
import { useAuthentication } from './app/useAuthentication.js';
import { useNavigation } from './workspace/useNavigation.js';
import { useDiscovery } from './workspace/useDiscovery.js';
import { useWindowSelection } from './features/session/useWindowSelection.js';
import { useWindowCommands } from './features/session/useWindowCommands.js';
import { useTerminalInputQueue } from './features/terminal/useTerminalInputQueue.js';
import { useProjectOpening } from './features/project/useProjectOpening.js';
import { useSessionSelection } from './features/session/useSessionSelection.js';
import { useTakeover } from './features/session/useTakeover.js';
import { useProjectEntry } from './features/project/useProjectEntry.js';
import { useTerminalOpening } from './features/project/useTerminalOpening.js';
import { useProjectNavigation } from './features/project/useProjectNavigation.js';
import { useRestorePerspective } from './workspace/useRestorePerspective.js';
import { useTopologyRecovery } from './workspace/useTopologyRecovery.js';
import { useRecovery } from './features/conversation/useRecovery.js';
import { useConversationAccess } from './features/conversation/useConversationAccess.js';
import { useRoster } from './features/inbox/useRoster.js';
import { useConversationControls } from './features/conversation/useConversationControls.js';
import { useConversationCommands } from './features/conversation/useConversationCommands.js';
import { surfaceKeys } from './workspace/surfaceKeys.js';
import { useWorkspaceRecoveryDialog } from './app/useWorkspaceRecoveryDialog.js';
import { useBindings } from './features/session/useBindings.js';
import { useResources } from './app/useResources.js';
import { useInput } from './app/useInput.js';
import { useInbox } from './features/inbox/useInbox.js';
import { useProjectTargets } from './features/project/useProjectTargets.js';
import { useOpenInboxRow } from './features/inbox/useOpenInboxRow.js';
import { useViewport } from './app/useViewport.js';
import { useWorkspaceStatus } from './workspace/useWorkspaceStatus.js';
import { navigationMarks } from './workspace/navigationMarks.js';
import { useLogout } from './app/useLogout.js';
import { useTerminalManagement } from './features/terminal/useTerminalManagement.js';
import { useOverlayNavigation } from './app/useOverlayNavigation.js';
import { usePushInbox } from './features/inbox/usePushInbox.js';
import { useDeepLinks } from './workspace/useDeepLinks.js';
import { useTopologyPolling } from './workspace/useTopologyPolling.js';
import { useProjectActions } from './features/project/useProjectActions.js';
import { ConversationPane } from './features/conversation/ConversationPane.js';
import { TerminalPane } from './features/terminal/TerminalPane.js';
import { ConversationDock } from './features/conversation/ConversationDock.js';
import { SessionWindowBar } from './features/session/SessionWindowBar.js';
import { TerminalDock } from './features/terminal/TerminalDock.js';
import { WorkspaceToolbar } from './app/WorkspaceToolbar.js';
import { SettingsLayers } from './app/SettingsLayers.js';
import { NotificationPage } from './features/inbox/NotificationPage.js';
import { WorkspaceDrawer } from './workspace/WorkspaceDrawer.js';
import { AccountDialogs } from './app/AccountDialogs.js';
import { SessionDialogs } from './features/session/SessionDialogs.js';
import { WorkspaceSheets } from './app/WorkspaceSheets.js';
import { WorkspaceNotices } from './app/WorkspaceNotices.js';
import { WindowIdeas } from './features/ideas/WindowIdeas.js';
import { WorkspaceContent } from './workspace/WorkspaceContent.js';
import { AccessPrompt } from './app/AccessPrompt.js';

export const EMPTY_AGENT_CATALOG: readonly AgentCatalogDescriptor[] = [];

export default function App() {
  return <ToastProvider><AppContent /></ToastProvider>;
}

function AppContent() {
  const access = useAccessState();
  const exitGuard = useExitGuard({ access });
  const preferences = usePreferences();
  useDesktopMenuAnchor(preferences.device === 'desktop');
  const settings = useSettings({ access });
  const inboxState = useInboxState();
  const handles = useWorkspaceRefs();
  const forms = useProjectForms();
  const windowDialogs = useWindowDialogs({ forms });
  const management = useManagementState();
  const restartNotice = useRestartNotice();
  const layout = useWorkspaceLayout(preferences.device);

  // Project and session selection share a single navigation epoch.
  const projects = useProjectSelection({ access, layout });
  const paneRequests = usePaneRequests();
  const boundSessions = useBoundSessions();
  const workspace = useNavigationState({ projects, boundSessions });
  const discoveryState = useDiscoveryState({ projects, workspace });
  const surface = useSurface({ projects, workspace, discoveryState, access });
  const conversationTarget = useConversationTarget({ surface, discoveryState, preferences });
  const entryRequests = useEntryRequests({ workspace });
  const sessionLoader = useSessionLoader({ workspace, paneRequests });
  const commandHistory = useCommandHistory({ workspace, handles, inboxState });
  const windowIdeas = useWindowIdeas({ workspace, projects });
  const topologyUpdates = useTopologyUpdates({ workspace, paneRequests });

  // Commands and recovery use the same access checks.
  const authentication = useAuthentication({ forms, surface, projects, workspace, paneRequests, access });
  const navigation = useNavigation({ workspace, forms, paneRequests, authentication });
  const windowSelection = useWindowSelection({ navigation, workspace, management, paneRequests, authentication });
  const windowCommands = useWindowCommands({ windowDialogs, workspace, forms, boundSessions, handles, authentication, surface });
  const terminalInputQueue = useTerminalInputQueue({ surface, workspace, handles, authentication, inboxState });
  const projectOpening = useProjectOpening({ projects, workspace, access, surface, sessionLoader, discoveryState, conversationTarget,
    authentication });
  const sessionSelection = useSessionSelection({ workspace, navigation, paneRequests, boundSessions, layout, projectOpening, sessionLoader });
  const takeover = useTakeover({ navigation, boundSessions, inboxState, workspace, layout, sessionLoader, authentication,
    projectOpening, access });
  const projectEntry = useProjectEntry({ workspace, projects, navigation, projectOpening, layout, sessionLoader, discoveryState,
    surface });
  useTerminalOpening({ projects, workspace, surface, sessionLoader, discoveryState, authentication });
  const projectNavigation = useProjectNavigation({ projectEntry, projects, workspace, navigation, surface, projectOpening, access });
  const restoration = useRestorePerspective({ workspace, navigation, projects, projectEntry, boundSessions, sessionLoader });
  const topologyRecovery = useTopologyRecovery({ paneRequests, authentication, workspace, discoveryState, projects, sessionLoader, management });
  const workspaceRecoveryDialog = useWorkspaceRecoveryDialog({ access, authentication, boundSessions });
  const bindings = useBindings({ workspace, sessionLoader, boundSessions, navigation, layout, settings,
    workspaceRecoveryDialog, authentication, sessionSelection, forms, projects, surface,
    projectOpening, paneRequests, access });

  // Tools, input, and back navigation share overlay ownership.
  const toolsHost = useResources({ access, workspace, projects, discoveryState, surface, authentication, settings, layout });
  const input = useInput({ toolsHost, preferences, surface, workspace, layout, handles });
  const inbox = useInbox({ inboxState, projects, authentication, input, workspace, discoveryState });
  const projectTargets = useProjectTargets({ projects, navigation, workspace, projectEntry, inbox, projectOpening });
  const inboxNavigation = useOpenInboxRow({ inboxState, projectTargets, navigation, workspace, entryRequests, inbox, layout,
    sessionSelection, projectOpening });
  const viewport = useViewport({ input, settings, desktop: preferences.device === 'desktop' });
  const account = useLogout({ access, workspace, surface, projects, forms, workspaceRecoveryDialog, settings, layout,
    paneRequests });
  const terminalManagement = useTerminalManagement({ management, workspace, boundSessions, authentication, topologyUpdates, windowSelection,
    sessionSelection, sessionLoader, paneRequests, layout, conversationTarget, handles });
  useOverlayNavigation({ layout, inboxState, settings, windowDialogs, forms, windowIdeas, takeover, toolsHost,
    workspaceRecoveryDialog, viewport, management });
  const pushInbox = usePushInbox({ authentication, access });

  useDeepLinks({ access, sessionSelection, projectTargets, pushInbox, workspace, restoration });

  // Initial navigation establishes the epoch used to reject stale discovery and topology reads.
  const discovery = useDiscovery({ workspace, projects, discoveryState, authentication, access });
  const tiled = useDesktopGridMode(workspace.current, preferences.device === 'desktop' && workspace.rootView === 'session');
  const chatRecovery = useRecovery({ discoveryState, surface, suspended: tiled, preferences, authentication, workspace, inboxState, conversationTarget,
    projects, restartNotice });
  const conversationAccess = useConversationAccess({ suspended:tiled, discovery, workspace, discoveryState, chatRecovery, surface, conversationTarget, projects,
    preferences, projectOpening, inboxState, access, authentication });
  useRoster({ projects, boundSessions, inboxState, conversationAccess, access });
  const conversationControls = useConversationControls({ projects, surface, workspace, access,
    conversationAccess: tiled ? {...conversationAccess,chatLens:false} : conversationAccess, chatRecovery, conversationTarget,
    projectOpening, authentication, restartNotice });
  const conversationCommands = useConversationCommands({ conversationAccess, conversationControls });
  useTopologyPolling({ paneRequests, workspace, discoveryState, management, projects, topologyUpdates,
    topologyRecovery, access });
  const workspaceStatus = useWorkspaceStatus({ surface, workspace, projects, toolsHost, discoveryState, paneRequests, conversationAccess,
    chatRecovery, conversationControls, discovery, viewport, restartNotice, access });
  const projectActions = useProjectActions({ toolsHost, projects, forms, workspace, projectEntry, projectNavigation, access, authentication,
    management, surface, projectOpening });

  if (access.needToken) return <AccessPrompt {...{ access, authentication, workspace }} />;

  const keys = surfaceKeys({ conversationAccess, chatRecovery, projects, surface, workspace });
  const marks = navigationMarks({ workspace, inboxState });
  const { agentDiscovery } = discoveryState;
  const { inset } = viewport;
  const { chatTone, device } = preferences;
  const terminalTone = preferences.terminalClassic ? 'classic' : chatTone;
  const { rootView } = workspace;
  const { activeTool, toolExpanded, resources } = toolsHost;
  const { inputHandlers } = input;
  const { selectedProjectItem } = projects;

  return (
    // Project home keeps its toolbar visible by shrinking to the keyboard's
    // available height. Terminal/Agent workspaces still lift as one unit so the keys + input and
    // terminal bottom meet above the keyboard; transform prevents iOS from undoing that lift.
    <AgentCatalogProvider descriptors={agentDiscovery?.descriptors ?? EMPTY_AGENT_CATALOG}
      runs={agentDiscovery?.runs ?? []} loaded={agentDiscovery !== null}>
    <TerminalToneContext.Provider value={terminalTone}>
    <OverlayProvider device={device} keyboardInset={inset} chatTone={chatTone} className={rootView === 'project' ? 'project-ui' : ''}>
      <div className={`app${layout.wide ? ' desktop-layout' : ''}${rootView === 'project' ? ' project-ui' : ''}`} data-chat-tone={chatTone}
        data-terminal-tone={terminalTone} data-device={device} data-split={layout.tools || undefined}
        data-sidebar={layout.mode}
        data-tool={activeTool} data-tool-expanded={toolExpanded || undefined}
        {...inputHandlers}
        style={workspaceStyle(inset, rootView === 'project' && selectedProjectItem?.kind === 'project')}>
      <WorkspaceToolbar {...{ inbox, inboxState, inboxNavigation, settings, layout, workspace, windowIdeas, toolsHost,
        projects, projectNavigation, surface, windowCommands, workspaceRecoveryDialog, viewport }} />
      <SettingsLayers {...{ settings, authentication, access, account, workspaceRecoveryDialog, preferences,
        conversationAccess, input, handles, pushInbox, viewport }} />
      <NotificationPage {...{ pushInbox }} />
      <WorkspaceDrawer {...{ input, layout, workspace, surface, projects, marks, boundSessions, settings, projectNavigation,
        projectEntry, projectActions, bindings, sessionSelection, takeover, windowCommands,
        terminalManagement, inbox, discoveryState, access, paneRequests }} />
      <AccountDialogs {...{ access, account, workspaceRecoveryDialog, boundSessions, bindings }} />
      <SessionDialogs desktop={device === 'desktop'} {...{ settings, boundSessions, bindings, authentication, viewport, windowDialogs, forms, windowCommands,
        takeover }} />
      <WorkspaceSheets {...{ projectActions, viewport, windowDialogs, terminalManagement, workspace, management,
        toolsHost, surface, projects }} />
      {/* Keep the active desktop pane usable while a transfer is in progress. */}
      <UploadOverlay desktop={device === 'desktop'} />
      {/* One-time "Add to Home Screen" coach — self-gates (standalone / dismissed / desktop → nothing). */}
      <AddToHome />
      {resources.browserSheet}
      <WorkspaceNotices {...{ restartNotice, workspaceStatus, boundSessions, exitGuard }} />
      {resources.docLinkPrompt}
      {resources.webLinkPrompt}
      <ShareDestination current={surface.currentPaneIsPlaceholder ? null : workspace.current}
        handles={handles} ideas={windowIdeas} directory={resources.shareToDirectory}
        openDrawer={layout.openDrawer} onAuthFail={authentication.onAuthFail} />
      <WindowIdeas {...{ windowIdeas, workspace, settings, surface, handles }} />
      {resources.directoryPicker()}
      <IdeaEntry.Provider value={windowIdeas.ideaWin ? () => windowIdeas.setIdeaOpen(true) : null}>
      <WorkspaceContent tiled={tiled}
        desktopContext={{ discovery, discoveryState, access, authentication, restartNotice, preferences, entryRequests,
          settings, handles, viewport, input, inboxState, terminalManagement, commandHistory, terminalInputQueue,
          workspace, projects, surface, toolsHost, chatRecovery, projectOpening, management, topologyUpdates, windowSelection, keys }}
        conversationPane={<ConversationPane {...{ chatRecovery, conversationTarget, surface, conversationAccess, conversationControls,
        authentication, input, toolsHost, entryRequests, preferences, handles, projects, projectOpening }} />}
        terminalPane={<TerminalPane {...{ handles, surface, preferences, input, projects, viewport, authentication, toolsHost,
        terminalInputQueue }} />}
        conversationDock={<ConversationDock {...{ conversationAccess, conversationControls, surface, handles, preferences, chatRecovery,
        entryRequests, toolsHost, settings, authentication, conversationCommands, viewport }} />}
        sessionBar={<SessionWindowBar {...{ projects, layout, surface, marks, inbox, chatRecovery, workspace, windowSelection,
        windowCommands, terminalManagement, management, conversationAccess }} />}
        terminalDock={<TerminalDock {...{ projects, surface, handles, keys, authentication, terminalInputQueue, toolsHost, chatRecovery,
        workspace, commandHistory, viewport, settings, preferences, input }} />}
        {...{ workspace, projects, projectActions, projectNavigation, layout, windowSelection, surface,
        conversationAccess, projectOpening, inbox, toolsHost, workspaceStatus, boundSessions, keys }} />
      </IdeaEntry.Provider>
      </div>
    </OverlayProvider>
    </TerminalToneContext.Provider>
    </AgentCatalogProvider>
  );
}
