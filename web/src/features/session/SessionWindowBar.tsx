import WindowBar from '../../components/WindowBar.jsx';
import { terminalSessionCapabilities } from '../../terminalSessions.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useWorkspaceLayout } from '../../layout/useWorkspaceLayout.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { navigationMarks } from '../../workspace/navigationMarks.js';
import type { useInbox } from '../inbox/useInbox.js';
import type { useRecovery } from '../conversation/useRecovery.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useWindowSelection } from './useWindowSelection.js';
import type { useWindowCommands } from './useWindowCommands.js';
import type { useTerminalManagement } from '../terminal/useTerminalManagement.js';
import type { useManagementState } from '../terminal/useManagementState.js';
import type { useConversationAccess } from '../conversation/useConversationAccess.js';

interface Inputs {
  projects: Pick<ReturnType<typeof useProjectSelection>, 'selectedProjectItem'>;
  layout: ReturnType<typeof useWorkspaceLayout>;
  surface: Pick<ReturnType<typeof useSurface>, 'displayWorkspace' | 'lens' | 'setLens'>;
  marks: Pick<ReturnType<typeof navigationMarks>, 'windowAgents' | 'paneAgents' | 'navigationPanes'>;
  inbox: Pick<ReturnType<typeof useInbox>, 'paneInbox'>;
  chatRecovery: Pick<ReturnType<typeof useRecovery>, 'currentAgent'>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current'>;
  windowSelection: Pick<ReturnType<typeof useWindowSelection>, 'selectWindow' | 'selectPane'>;
  windowCommands: Pick<ReturnType<typeof useWindowCommands>, 'openNewWindowForCurrentSession'>;
  terminalManagement: Pick<ReturnType<typeof useTerminalManagement>, 'windowManagement' | 'paneManagement'>;
  management: ReturnType<typeof useManagementState>;
  conversationAccess: Pick<ReturnType<typeof useConversationAccess>, 'chatLensAvailable' | 'chatLens'>;
}

export function SessionWindowBar({ projects, layout, surface, marks, inbox, chatRecovery, workspace, windowSelection,
  windowCommands, terminalManagement, management, conversationAccess }: Inputs) {
  const { selectedProjectItem } = projects;
  const { displayWorkspace, lens, setLens } = surface;
  const { windowAgents, paneAgents, navigationPanes } = marks;
  const { paneInbox } = inbox;
  const { currentAgent } = chatRecovery;
  const { current } = workspace;
  const { selectWindow, selectPane } = windowSelection;
  const { openNewWindowForCurrentSession } = windowCommands;
  const { windowManagement, paneManagement } = terminalManagement;
  const { chatLensAvailable, chatLens } = conversationAccess;

  if (!displayWorkspace || selectedProjectItem) return null;
  return <WindowBar desktop={layout.device === 'desktop'}
    windows={displayWorkspace.windows}
    windowAgents={windowAgents}
    paneAgents={paneAgents}
    paneInboxViews={paneInbox}
    currentAgent={currentAgent}
    currentWindowId={displayWorkspace.window.id}
    panes={displayWorkspace === current ? navigationPanes : displayWorkspace.panes}
    currentPaneId={displayWorkspace.paneId}
    onSelectWindow={selectWindow}
    onSelectPane={selectPane}
    managementEnabled={terminalSessionCapabilities(displayWorkspace.session).manage}
    onNewWindow={openNewWindowForCurrentSession}
    onManageWindow={windowManagement.openWindowManagement}
    {...(terminalSessionCapabilities(displayWorkspace.session).manage ? { onManagePane: paneManagement.openPaneManagement } : {})}
    onBeforePaneMapOpen={paneManagement.refreshPaneMap}
    paneSheetOpen={!!management.managePane}
    openMapFor={management.openMapFor}
    onMapOpened={() => management.setOpenMapFor(null)}
    onPaneMapOpenChange={management.setPaneMapOpen}
    trackWindowId={management.manageWindow?.id ?? null}
    lens={lens}
    chatLensEnabled={chatLensAvailable || chatLens}
    onLensChange={(v) => { setLens(v); localStorage.setItem('tw_lens_' + displayWorkspace.paneId, v); }}
  />;
}
