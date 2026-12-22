import { backoffDelay } from './backoff.js';
import type { ScheduledClock } from './scheduledMessagesPresentation.js';
import { createRequestId } from './requestId.js';
import { useProjectDirectoryTool } from './projectTask/useProjectDirectoryTool.js';
import {useProjectTerminals} from './projectTask/useProjectTerminals.js';
import {useProjectTerminalRuntime} from './projectTask/useProjectTerminalRuntime.js';
import {projectItems,type ProjectItem} from './projectTask/projectItems.js';
import {moveProjectItem} from './projectTask/useProjectAgents.js';
import {listProjectTerminals,getProjectTerminal,createProjectTerminal,renameProjectTerminal,closeProjectTerminal} from './projectTask/api.js';
import type {ProjectTerminalSnapshot,ProjectTerminal,ProjectItemSelection} from './projectTask/contracts.js';
import type {Project,ProjectAgentRole,ProjectAgentRuntimeState} from './projectTask/contracts.js';
import {getProject, getProjectAgent, getProjectAgentRuntime, stopProjectAgent, deleteProjectAgent, listProjectAgents} from './projectTask/api.js';
import {useProjectAgentRuntime, getLastProjectAgentSelection} from './projectTask/useProjectAgentRuntime.js';
import {useProjectAgents, orderedProjectAgents} from './projectTask/useProjectAgents.js';
import ProjectAgentSheet from './components/ProjectAgentSheet.js';
import AdoptProjectItemSheet from './components/AdoptProjectItemSheet.js';
import ProjectAgentStartupGuide, { projectResumeLabel } from './projectTask/ProjectAgentStartupGuide.js';
import ProjectPage from './projectTask/ProjectPage.js';
import { PROJECT_GUIDELINE_FILES, ProjectSettingsSheet } from './projectTask/ProjectSettings.js';
import { Fragment, useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef } from 'react';
import { getLangCode, t } from './i18n';
import {
  getToken, getLastSession, getLastSessionName, getLastWindow, getLastPane, remember, clearToken,
  getBoundProjects, getBoundSessions, addBoundSession, removeBoundSession, renameBoundSession, moveBoundSession as moveBoundSessionInStorage,
  getFavorites, addFavorite, removeFavorite, getRecent, pushRecent, removeRecent,
  pushRecentDoc, getPaneBase, setPaneBase,
  getInboxSeen, markInboxSeen, getInboxReadTs, setInboxReadTs,
  renameWindowIdeas, getChangelogSeen, setChangelogSeen,
  getVersionSeen, setVersionSeen,
  getSecuritySeen, setSecuritySeen,
  getReadInboxIds, addReadInboxId, pruneReadInboxIds, getNotifSeenTs, setNotifSeenTs,
  getIdeas, setIdeas, getChatTone, setChatTone, getConversationFontSize, setConversationFontSize,
  getAgentConversationEnabled, setAgentConversationEnabled,
  getRootView, setRootView,
} from './storage.js';
import type { ChatTone, ConversationFontSize, RootView } from './storage.js';
import type { EditableDoc } from './api.js';
import type { PaneGridResize, PaneGridRestore, PaneResizeAxis, PaneSplitRestore, PaneSplitSizeOwner } from '../../server/src/terminalBackendProtocol.js';
import { LATEST_RELEASE } from './changelog.js';
import {
  getSessions, getSessionTopology, getWindows, getPanes, resizeWindow, resizePane, resizeRexGrid, getWindowLayout,
  applyWindowLayout, restoreWindowSize, sendText, createWindow,
  renameSession, deleteSession, renameWindow, deleteWindow, swapWindows, fetchDoc, fetchImageUrl, fetchPaneCwd,
  getStates, getOrphans, takeoverOrphan, getAgentDiscovery, markAgentTerminalNotificationsRead,
  getServerVersion,
  ApiError,
  splitPane as apiSplitPane, closePane as apiClosePane,
} from './api.js';
import { runSplitPane, runClosePane } from './paneActions.js';
import BrowserSheet from './components/BrowserSheet.jsx';
import { applyTerminalReads, inboxRows, topView, sessionInboxViews, projectInboxViews, paneInboxViews, maxTs, visibleCurrentPaneState } from './inbox.js';
import type { PaneInboxState } from './inbox.js';
import { moveTarget } from './windowOrder.js';
import { reportBound, clearPaneNotification, getNotifications, deleteNotification } from './push.js';
import type { PushInboxItem } from './push.js';
import InboxPage from './components/InboxPage.jsx';
import { guessDocType, isAbsolute, joinPath } from './docPath.js';
import { isImageName } from './mime.js';
import { useDocTabs } from './hooks/useDocTabs.js';
import { usePreviews } from './hooks/usePreviews.js';
import { useBrowser } from './hooks/useBrowser.js';
import { browserEntryStatus } from './browserState.js';
import {useNavigationIdentityRefresh, navigationStructure, mergeNavigationIdentity, navigationIdentitySignal} from './hooks/useNavigationIdentityRefresh.js';
import { usePollingLoop } from './hooks/usePollingLoop.js';
import { useWorkspaceNotice, type WorkspaceFailure } from './hooks/useWorkspaceNotice.js';
import { useServerConfig } from './hooks/useServerConfig.js';
import { authHandled, authPromptAfterFailure } from './authGuard.js';
import {
  clearPaneConversationIdentities,
  currentPaneAgent,
  hasCanonicalCurrentPaneAgent,
  mergePaneAgents,
  navigationAgentMaps,
} from './paneAgents.js';
import { OverlayPortal, OverlayProvider, workspaceStyle } from './overlays/OverlayHost.js';
import { ToastProvider, useToast, useToastVisible } from './overlays/Toast.js';
import { useOverlayActivity } from './hooks/useOverlayActivity.js';

import Drawer from './components/Drawer.jsx';
import type { DrawerOrphan, DrawerSelection } from './components/Drawer.jsx';
import WindowBar from './components/WindowBar.jsx';
import type { WorkspacePane, WorkspaceWindow } from './components/WindowBar.jsx';
import Terminal from './components/Terminal.jsx';
import { isRexPaneAddress, isRexWindowAddress, terminalPaneLabel, terminalPaneTypeLabel, terminalSessionBackend, terminalSessionCapabilities, terminalSessionLabel, terminalSessionNameParts, terminalWindowEditableName } from './terminalSessions.js';
import type { TerminalSessionIdentity } from './terminalSessions.js';
import type { TerminalHandle } from './components/Terminal.jsx';
import type { TerminalOutputLink } from './terminalXterm.js';
import BottomDock from './components/BottomDock.jsx';
import type { BottomDockHandle } from './components/BottomDock.jsx';
import type { WorkspaceLens } from './components/LensSwitch.jsx';
import AgentConversationView from './components/AgentConversationView.jsx';
import LensBoot from './components/LensBoot.jsx';
import AgentConversationComposer from './components/AgentConversationComposer.jsx';
import type { AgentConversationComposerHandle } from './components/AgentConversationComposer.jsx';
import { clearConversationDraftSends } from './conversationDraftStore.js';
import AgentInteractionLayer from './components/AgentInteractionLayer.jsx';
import AgentConversationActivationGuide from './components/AgentConversationActivationGuide.jsx';
import ConversationRecoveryGuide from './components/ConversationRecoveryGuide.jsx';
import { activationRecoveryAgentId } from './agents/activationRecovery.js';
import AgentModelControl from './components/AgentModelControl.jsx';
import {
  AgentConversationActionControls,
  AgentConversationMilestoneControls,
  AgentConversationQueueControl,
} from './components/AgentConversationCapabilityControls.js';
import PaneSurfaceHost from './components/PaneSurfaceHost.jsx';
import TokenPrompt from './components/TokenPrompt.jsx';
import DevicePairingPrompt from './components/DevicePairingPrompt.js';
import OriginRejectedPrompt from './components/OriginRejectedPrompt.js';
import DeviceLogoutDialog from './components/DeviceLogoutDialog.js';
import { applyAuthStatus, authRequest, AuthRequestError, hasAuthenticatedSession, hasDeviceSession, isDeviceAuth, isTokenEnabled, isTrustedDeviceEnabled, isTrustedOriginEnabled, logoutDevice } from './authSession.js';
import Settings from './components/Settings.jsx';
import WorkspaceRestoreDialog from './components/WorkspaceRestoreDialog.jsx';
import UsagePage from './components/UsagePage.jsx';
import Inbox from './components/Inbox.jsx';
import OrphanTakeoverSheet from './components/OrphanTakeoverSheet.jsx';
import type { OrphanSession, OrphanTakeoverRequest } from './components/OrphanTakeoverSheet.jsx';
import AddToHome from './components/AddToHome.jsx';
import { useClaudeHooks } from './useClaudeHooks.js';
import BindSession from './components/BindSession.jsx';
import TerminalSessionName from './components/TerminalSessionName.js';
import NewWindowModal from './components/NewWindowModal.jsx';
import RenameModal from './components/RenameModal.jsx';
import ActionSheet from './components/ActionSheet.jsx';
import ColumnStepper, { SizeRestoreButton } from './components/ColumnStepper.jsx';
import FileManager from './components/FileManager.jsx';
import GitPanel from './components/GitPanel.jsx';
import UploadOverlay from './components/UploadOverlay.jsx';
import DirPicker from './components/DirPicker.jsx';
import DocLinkPopover from './components/DocLinkPopover.jsx';
import IdeaPanel from './components/IdeaPanel.jsx';
import Changelog from './components/Changelog.jsx';
import { FolderIcon, HomeIcon, CommandIcon, TerminalMark, AgentMark, BulbIcon, MonitorIcon, GlobeIcon, GitIcon, GaugeIcon, ArrowUpIcon, PencilIcon, SplitHIcon, SplitVIcon, PaneMapIcon, PlayIcon, StopIcon, XIcon } from './components/icons.jsx';
import { useKeyboardInset } from './hooks/useKeyboardInset.js';
import { useWorkspaceViewport } from './hooks/useWorkspaceViewport.js';
import { useAsrAvailable } from './voice/useAsrAvailable.js';
import { usePageScrollLock } from './hooks/usePageScrollLock.js';
import { useLongPress } from './hooks/useLongPress.js';
import { useBrowserBackStack } from './hooks/useBrowserBackStack.js';
import { useBackButton, useHistoryLayer } from './hooks/useBackButton.js';
import { useExitConfirm } from './hooks/useExitConfirm.js';
import { readRoute, writeSessionHash } from './hashRoute.js';
import { hasShareFlag, takeSharedFile, clearShareFlag } from './shareIntake.js';
import { windowManageSubtitle, paneManageSubtitle } from './manageLabels.js';
import { DEFAULT_SERVER_SHORTCUTS } from './shortcutMerge.js';
import { useWorkspaceRecovery } from './hooks/useWorkspaceRecovery.js';
import { canResizePaneHeight, canResizePaneWidth, hasGeometry } from './paneLayout.js';
import { startupFields, type AgentHistoryRef, type Startup } from './agentHistory.js';
import { AgentCatalogProvider, inboxReconnectNeeded } from './agentCatalog.js';
import type { AgentCatalogDescriptor, AgentDiscoverySnapshot, AgentRunRef } from './agentCatalog.js';
import { SERVER_VERSION_EVENT, serverReloadRequired as isServerReloadRequired } from './serverVersion.js';
import { canSendConversation, useAgentConversation } from './hooks/useAgentConversation.js';
import { useAgentInteraction } from './hooks/useAgentInteraction.js';
import { useAgentSessionControl } from './hooks/useAgentSessionControl.js';
import { useAgentIntegrations } from './hooks/useAgentIntegrations.js';
import { useAgentConversationControls } from './hooks/useAgentConversationControls.js';
import {
  projectConversationActivity,
  projectConversationSubmissions,
  projectConversationTimeline,
} from './conversationSubmissionProjection.js';
import { useAgentConversationActivation } from './hooks/useAgentConversationActivation.js';
import { useConversationActivationRecovery } from './hooks/useConversationActivationRecovery.js';
import { useConversationRestart } from './hooks/useConversationRestart.js';
import type { AgentConversationIdentity } from './hooks/useAgentConversation.js';
import {
  activationRunFor,
  activationTargetMatches,
  conversationRecoveryForSessionlessPane,
  conversationRestartRecoveryForPane,
  conversationIdentityForActivation,
  invalidateRememberedConversationOnTakeover,
  useConversationActivationTarget,
} from './conversationActivationTarget.js';
import {
  desktopInputEnvironment,
  getKeyboardMode,
  keyboardModeUsesDesktop,
  setKeyboardMode,
} from './desktopInput.js';
import { useTerminalInput } from './hooks/useDesktopTerminalInput.js';
import type { ShortcutItem } from './shortcutMerge.js';
import type { BrowserMode } from './browserState.js';
import { isDraftShortcut, shouldRouteTerminalPageKey } from './terminalPageKeyboard.js';
import {
  getSnapshotInterval,
  getTerminalTransport,
  setSnapshotInterval,
  setTerminalTransport,
  terminalStreamEnabled,
} from './terminalTransport.js';

interface HostSession extends TerminalSessionIdentity {
  projectOwned?: boolean;
  id: string;
  name: string;
}

// The display roster is just an ID hint. Confirm misses before treating a
// newly created session as absent. prepareSession verifies the selected name.
async function sessionCandidates(names: readonly string[]) {
  const sessions = await getSessions();
  if (sessions.some(row => !row.projectOwned && names.includes(row.name))) return sessions;
  return (await getSessionTopology([], { fresh: true })).map(row => row.session);
}

const EMPTY_AGENT_CATALOG: readonly AgentCatalogDescriptor[] = [];

interface HostWindow extends WorkspaceWindow {
  name: string;
  width?: number;
  height?: number;
  activePaneId?: string;
  paneList?: HostPane[];
  manageSession?: HostSession;
  manageSessionWindows?: HostWindow[];
  manageError?: string;
  managementOwner?: symbol;
  projectSizeOwner?: { menu: symbol; epoch: number };
}

interface HostPane extends WorkspacePane {
  id: string;
  agentIdentityPending?: boolean;
  cwd?: string | null;
  splitSizeOwner?: PaneSplitSizeOwner;
}

interface RexPaneResizeFlow {
  windowId: string;
  selection: symbol;
  pending: Promise<void>;
  restore: PaneGridRestore | null;
}

interface CurrentWorkspace {
  session: HostSession;
  windows: HostWindow[];
  window: HostWindow;
  panes: HostPane[];
  paneId: string;
  // Only the explicit structural selection may borrow paneList identity for navigation.
  navigationIdentityFromStructure?: boolean;
}

interface NewWindowTarget {
  session: HostSession;
  paneId?: string;
  cwdPaneId?: string;
}

interface ProjectCreationTarget {
  project: Project;
  navigationEpoch: number;
  bindingGeneration: number;
  requireBound: boolean;
}

interface ProjectAdoptionTarget {
  id: string; kind: 'agent'|'terminal'; project: Project; navigationEpoch: number; bindingGeneration: number; account: number;
  edit?: {kind:'agent';role:ProjectAgentRole}|{kind:'terminal';snapshot:ProjectTerminalSnapshot;initialName:string;initialDescription:string};
}
const validProjectResourceName=(name:string):boolean=>name.length>0&&name.length<=120;

interface RenameTarget {
  expected?: HostSession;
  kind: 'session' | 'window';
  id: string;
  name: string;
  sessionId?: string;
  sessionName?: string;
  backend?: 'rex';
}

function sessionRenameTarget(session: HostSession): RenameTarget {
  return { kind: 'session', id: session.id, name: terminalSessionNameParts(session).name,
    ...(session.backend ? { backend: session.backend } : { expected: session }) };
}

interface CompletedChatEntryRequest {
  paneId: string;
  session: string;
  window: string;
  request: number;
}

interface UpdateInfo {
  current?: string | null;
  latest?: string | null;
  updateAvailable?: boolean;
  whatsNew?: { version: string; zh?: string; en?: string }[];
}

interface WorkspaceTarget {
  window?: string | null;
  pane?: string | null;
}

interface OpenSessionOptions {
  selection?: 'first';
  isCancelled?: () => boolean;
  privateTarget?: boolean;
  freshTopology?: { sessionId: string; navigationEpoch: number; rows: Awaited<ReturnType<typeof getSessionTopology>> };
}

interface DocLinkPrompt { path: string; anchor?: string; x: number; y: number }
interface LocalUrlPrompt { raw: string; x: number; y: number }
interface OutputLink {
  kind: 'url' | 'doc';
  path?: string;
  raw?: string;
  protocol?: string;
  port?: string | number;
  urlPath?: string;
}
interface BasePrompt { rawPath: string; anchor?: string; paneId: string | null; seedCwd: string | null }
type FocusOwner = 'terminal' | 'composer';

const recordOf = (value: unknown): Record<string, unknown> | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null
);

interface ProjectPagePreference {
  tab: string;
  scrollPositions: {tasks: number; resources: number; settings: number};
  descriptionExpanded?: boolean;
}
const PROJECT_PAGE_UI_KEY = 'handmux.project-page-ui.v1';
const DEFAULT_PROJECT_PAGE_UI: ProjectPagePreference = {
  tab: 'resources', scrollPositions: {tasks: 0, resources: 0, settings: 0},
};
function readProjectPagePreferences(): Record<string, ProjectPagePreference> {
  try {
    const stored = recordOf(JSON.parse(localStorage.getItem(PROJECT_PAGE_UI_KEY) || '{}'));
    const result: Record<string, ProjectPagePreference> = {};
    for (const [id, value] of Object.entries(stored ?? {})) {
      const entry = recordOf(value);
      if (!entry) continue;
      const positions = recordOf(entry.scrollPositions);
      const top = (tab: keyof ProjectPagePreference['scrollPositions']): number => typeof positions?.[tab] === 'number'
        && Number.isFinite(positions[tab]) ? Math.max(0, positions[tab]) : 0;
      // Preserve the legacy slots. Home restores the resources position and optional expansion.
      result[id] = {tab: typeof entry.tab === 'string' ? entry.tab : DEFAULT_PROJECT_PAGE_UI.tab,
        scrollPositions: {tasks: top('tasks'), resources: top('resources'), settings: top('settings')},
        ...(entry.descriptionExpanded === true ? {descriptionExpanded: true} : {})};
    }
    return result;
  } catch { return {}; }
}

const hostWindow = (
  window: WorkspaceWindow & Partial<Pick<HostWindow, 'width' | 'height' | 'activePaneId'>>,
): HostWindow => ({
  ...window,
  name: window.name || (isRexWindowAddress(window.id) ? '' : window.id),
});

function windowIdeaKey(window: Pick<HostWindow, 'id' | 'name'> | null | undefined): string {
  if (!window) return '';
  return isRexWindowAddress(window.id) ? `rex:window:${window.id.split(':').at(-1)}` : window.name || window.id;
}

function legacyRexWindowIdeaName(window: Pick<HostWindow, 'name'>): string {
  // Earlier API parsing supplied this label for unnamed Rex windows.
  return window.name || t('settings.group_terminal');
}

function migrateRexWindowIdeas(sessionName: string, windows: readonly Pick<HostWindow, 'id' | 'name'>[], oldName: string): void {
  const legacy = getIdeas(sessionName, oldName);
  if (!legacy.length) return;
  const matching = windows.filter(window => isRexWindowAddress(window.id) && legacyRexWindowIdeaName(window) === oldName);
  if (!matching.length) return;
  for (const window of matching) {
    const key = windowIdeaKey(window);
    if (key === oldName) return;
    if (!getIdeas(sessionName, key).length) setIdeas(sessionName, key, legacy);
  }
  setIdeas(sessionName, oldName, []);
}

function workspaceNavigationMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return t('app.workspaceTargetUnavailable');
    if (error.status >= 500) return t('app.workspaceServiceUnavailable');
  }
  return fallback;
}

function projectStopFailure(error: unknown, fallback: 'project.agent.stopUnconfirmed' | 'project.agent.restartUnconfirmed') {
  const code = error instanceof ApiError ? error.code : null;
  return t(code === 'PROJECT_AGENT_RECOVERY_UNVERIFIED' ? 'project.agent.stopRecoveryUnverified'
    : code === 'TASK_TRANSITION_INVALID' ? 'project.agent.stopPendingTask'
    : code === 'VERSION_CONFLICT' || code === 'PROJECT_AGENT_IDENTITY_MISMATCH' ? 'project.agent.stopChanged'
    : fallback);
}

function projectReadOwner(
  selection: {projectId: string; roleId: string | null; terminalId?: string} | null,
  epoch: number,
): string {
  return JSON.stringify([selection?.projectId, selection?.roleId, selection?.terminalId, epoch]);
}

const managedWindow = (
  window: HostWindow,
  session: HostSession,
  windows: readonly HostWindow[],
  managementOwner = Symbol(),
): HostWindow => ({
  ...window,
  managementOwner,
  manageSession: session,
  manageSessionWindows: [...windows],
});

const clampCols = (cols: number): number => Math.max(20, Math.min(500, cols));
const clampRows = (rows: number): number => Math.max(5, Math.min(500, rows));
const MAX_REMEMBERED_PANES = 128;

function rememberRecent<K, V>(cache: Map<K, V>, key: K, value: V): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_REMEMBERED_PANES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

// Pick the remembered id if it still exists, else the first. We deliberately don't fall back
// to tmux's "active" — the local last-opened choice wins, first is the fallback.
const pickId = <T extends { id: string }>(items: readonly T[], prefer?: string | null): string => {
  if (prefer && items.some((item) => item.id === prefer)) return prefer;
  const first = items[0];
  if (!first) throw new Error('Cannot pick from an empty item list');
  return first.id;
};

function pickSelectionPane(panes: readonly HostPane[], rememberedPaneId: string | null, requestedPaneId?: string | null): string {
  return requestedPaneId && panes.some(pane => pane.id === requestedPaneId)
    ? requestedPaneId : pickId(panes, rememberedPaneId);
}

function rememberRexGrid(previous: PaneGridRestore | null, change: PaneGridRestore): PaneGridRestore | null {
  const oldDividers = new Map(previous?.dividers.map(divider => [divider.id, divider]));
  const sizeKey = (size: PaneGridRestore['sizes'][number]) => size.block + ':' + size.axis;
  const oldSizes = new Map(previous?.sizes.map(size => [sizeKey(size), size]));
  const oldLayout = new Map(previous?.layout.map(divider => [divider.id, divider]));
  const previousRatios = new Map(change.dividers.map(divider => [divider.id, divider.ratio]));
  const layoutChanged = change.layout.some(divider => {
    const prior = oldLayout.get(divider.id);
    return prior && (prior.signature !== divider.signature
      || Math.abs(prior.ratio - (previousRatios.get(divider.id) ?? divider.ratio)) >= 1e-9);
  }) || change.sizes.some(size => {
    const prior = oldSizes.get(sizeKey(size));
    return prior && prior.expectedSize !== size.size;
  });
  if (layoutChanged) {
    oldDividers.clear();
    oldSizes.clear();
    oldLayout.clear();
  }
  for (const divider of change.layout) oldLayout.set(divider.id, divider);
  for (const divider of change.dividers) {
    oldDividers.set(divider.id, { ...divider, ratio: oldDividers.get(divider.id)?.ratio ?? divider.ratio });
  }
  for (const size of change.sizes) {
    const key = sizeKey(size);
    oldSizes.set(key, { ...size, size: oldSizes.get(key)?.size ?? size.size });
  }
  const dividers = [...oldDividers.values()];
  const sizes = [...oldSizes.values()];
  return dividers.some(divider => Math.abs(divider.expectedRatio - divider.ratio) >= 1e-9)
    || sizes.some(size => size.expectedSize !== size.size) ? { dividers, sizes, layout: [...oldLayout.values()] } : null;
}

function rexGridRestoreChanged(restore: PaneGridRestore, panes: readonly HostPane[]) {
  const ratios = new Map<string, number>();
  const dimensions = new Map(panes.map(pane => ['block:' + pane.id.split(':').at(-1), pane]));
  for (const pane of panes) {
    for (const split of Object.values(pane.splitRatios ?? {})) {
      if (split) ratios.set(split.id, split.beforeRatio);
    }
  }
  return restore.dividers.some(divider => {
    const ratio = ratios.get(divider.id);
    return ratio === undefined || Math.abs(ratio - divider.expectedRatio) >= 1e-9;
  }) || restore.sizes.some(size => {
    const pane = dimensions.get(size.block);
    return !pane || (pane[size.axis] !== undefined && pane[size.axis] !== size.expectedSize);
  });
}

const paneSizeAxes = ['width', 'height'] as const;

function rexGridSplit(pane: HostPane | undefined, axis: PaneResizeAxis) {
  const size = pane?.[axis];
  return typeof size === 'number' && Number.isFinite(size) ? pane?.splitRatios?.[axis] : undefined;
}

function rexPaneSizeOwners(panes: readonly HostPane[], pane: HostPane | undefined, restore: readonly PaneSplitRestore[] = []) {
  const dividers = new Set(restore.map(change => change.id));
  for (const axis of paneSizeAxes) {
    const split = rexGridSplit(pane, axis);
    if (split) dividers.add(split.id);
  }
  const owners = new Set<string | undefined>();
  for (const candidate of panes) {
    const owner = candidate.splitSizeOwner;
    if (owner?.dividerIds.some(id => dividers.has(id))) owners.add(owner.label);
  }
  return owners;
}

// Explicit terminal switches can publish fresh structure before optional identity probes.
// The identity preflight and commit use the same explicit → remembered → first selection.
async function getSelectionPanes(windowId: string, rememberedPaneId: string | null, hintedPaneId: string, requestedPaneId?: string | null): Promise<{ panes: HostPane[]; structural: boolean }> {
  const structural = !!hintedPaneId && localStorage.getItem(`tw_lens_${hintedPaneId}`) !== 'chat';
  const panes = await getPanes(windowId, { fresh: true, identity: !structural });
  if (structural && panes.length && localStorage.getItem(`tw_lens_${pickSelectionPane(panes, rememberedPaneId, requestedPaneId)}`) === 'chat') {
    return { panes: await getPanes(windowId, { fresh: true }), structural: false };
  }
  return { panes, structural };
}

function selectionNavigationPanes(previous: readonly HostPane[] | undefined, panes: HostPane[]): HostPane[] {
  const confirmed = (previous ?? []).filter(old => !old.agentIdentityPending && Object.hasOwn(old, 'agent')
    && panes.some(pane => pane.id === old.id && pane.command === old.command));
  // Only identity:false's generated pending may borrow a confirmed navigation mark. Explicit identity
  // fields still win, and unmatched pending keeps blocking the compatibility roster.
  return mergePaneAgents(confirmed, panes.map(pane => pane.agentIdentityPending && !Object.hasOwn(pane, 'agent')
    && confirmed.some(old => old.id === pane.id) ? { ...pane, agentIdentityPending: false } : pane));
}

// Window-only reads carry no identity verdict. Retain the existing pane outline, while any supplied
// paneList can replace explicit identity/pending and cannot inherit a different pane command.
function withNavigationWindows(current: CurrentWorkspace, windows: HostWindow[]): CurrentWorkspace {
  const nextWindows = windows.map(window => {
    const previous = current.windows.find(old => old.id === window.id)?.paneList;
    if (!previous) return window;
    if (!window.paneList) return { ...window, paneList: previous };
    const sameCommand = previous.filter(old => window.paneList!.some(pane => pane.id === old.id && pane.command === old.command));
    return { ...window, paneList: mergePaneAgents(sameCommand, window.paneList) };
  });
  return { ...current, windows: nextWindows,
    window: nextWindows.find(window => window.id === current.window.id) || current.window,
    navigationIdentityFromStructure: !!current.navigationIdentityFromStructure && !windows.find(window => window.id === current.window.id)
      ?.paneList?.some(pane => pane.agentIdentityPending || Object.hasOwn(pane, 'agent')) };
}

export default function App() {
  return <ToastProvider><AppContent /></ToastProvider>;
}

function WorkspaceFeedback({ failures, editing, exitHint }: {
  failures: WorkspaceFailure[]; editing: boolean; exitHint: boolean;
}) {
  const toastVisible = useToastVisible();
  const workspaceNoticeBlocked = editing || toastVisible || exitHint;
  const workspaceNotice = useWorkspaceNotice(failures, workspaceNoticeBlocked);
  return (
    <>
      {!workspaceNoticeBlocked && workspaceNotice.notice && (
        <div className="doc-toast workspace-toast" role="alert">
          <span>{workspaceNotice.notice.message}</span>
          {workspaceNotice.notice.retry && <button type="button"
            onClick={() => { if (workspaceNotice.notice) void workspaceNotice.retry(workspaceNotice.notice); }}>
            {t('common.retry')}
          </button>}
        </div>
      )}
      {exitHint && (
        <div className={toastVisible ? 'exit-toast alongside-action' : 'exit-toast'} role="status">{t('app.backToExit')}</div>
      )}
    </>
  );
}

function AppContent() {
  const toast = useToast();
  const detectedDesktopInput = useMemo(() => desktopInputEnvironment(), []);
  const [keyboardMode, setKeyboardModeState] = useState(getKeyboardMode);
  const desktopInput = keyboardModeUsesDesktop(keyboardMode, detectedDesktopInput);
  const [terminalTransport, setTerminalTransportState] = useState(getTerminalTransport);
  const [snapshotInterval, setSnapshotIntervalState] = useState(getSnapshotInterval);
  const terminalStream = typeof window !== 'undefined'
    && terminalStreamEnabled(window.location, terminalTransport);
  const [needToken, setNeedToken] = useState(!hasAuthenticatedSession());
  // Token is always the first factor. A saved value still has to be
  // presented to the auth authority before the trusted-device check; never
  // let the pairing screen become an implicit Token-only login path.
  const [authPrompt, setAuthPrompt] = useState<'device' | 'token' | 'origin'>('token');
  const [tokenCheckBusy, setTokenCheckBusy] = useState(false);
  const [tokenCheckError, setTokenCheckError] = useState('');
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const [bindOpen, setBindOpen] = useState(false);
  const serverConfig = useServerConfig({ enabled: !needToken, refreshOnOpen: bindOpen });
  const serverShortcuts = serverConfig?.shortcuts || DEFAULT_SERVER_SHORTCUTS;
  const micAvailable = useAsrAvailable(serverConfig);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [securitySeen, setSecuritySeenState] = useState(() => getSecuritySeen());
  // The first Project root slice is read-only: it organizes real Project/Task records without
  // starting Agent runtime. Keep the root choice persistent so returning users land where they left off.
  const projectTaskBeta = true;
  const projectPagePreferencesRef = useRef<Record<string, ProjectPagePreference> | null>(null);
  const projectPagePreferences = projectPagePreferencesRef.current ??= readProjectPagePreferences();
  const [projectResourceRefresh, setProjectResourceRefresh] = useState(0);
  const projectPagePreferencesDirty = useRef(false);
  const persistProjectPagePreferences = useCallback((): void => {
    if (!projectPagePreferencesDirty.current) return;
    try {
      localStorage.setItem(PROJECT_PAGE_UI_KEY, JSON.stringify(projectPagePreferences));
      projectPagePreferencesDirty.current = false;
    } catch { /* UI preferences remain available for this visit when device storage is unavailable. */ }
  }, [projectPagePreferences]);
  useEffect(() => {
    const onHide = (): void => {
      if (document.visibilityState === 'hidden') persistProjectPagePreferences();
    };
    window.addEventListener('pagehide', persistProjectPagePreferences);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', persistProjectPagePreferences);
      document.removeEventListener('visibilitychange', onHide);
      persistProjectPagePreferences();
    };
  }, [persistProjectPagePreferences]);
  const [savedProject,setSavedProject]=useState<Project|null>(null);
  const projectAgent = useProjectAgentRuntime();
  const projectTerminal=useProjectTerminalRuntime();
  const selectedProject=projectTerminal.selection?projectTerminal.project:projectAgent.project;
  const selectedProjectId=projectTerminal.selection?.projectId??projectAgent.selection?.projectId;
  const selectedProjectItem:ProjectItemSelection|null=projectTerminal.selection?{kind:'terminal',...projectTerminal.selection}:projectAgent.selection?.roleId?{kind:'agent',projectId:projectAgent.selection.projectId,roleId:projectAgent.selection.roleId}:projectAgent.selection?{kind:'project',projectId:projectAgent.selection.projectId}:null;
  // Load the destination's tabs alongside workspace preparation. Publishing the selection
  // keeps the same list key, so neither list restarts after the terminal is ready.
  const [openingProjectId, setOpeningProjectId] = useState<string | null>(null);
  const listProjectId = openingProjectId ?? selectedProjectId;
  const listProjects = listProjectId ? [listProjectId] : [];
  const loadProjectLists = !needToken && (!drawerOpen || !!openingProjectId);
  const projectTerminals = useProjectTerminals(listProjects, loadProjectLists);
  const projectRoles = useProjectAgents(listProjects, loadProjectLists);
  const projectRoleState = selectedProjectId ? projectRoles.states[selectedProjectId] : undefined;
  const projectTabRoles = useMemo(() => {
    const roles = new Map((projectRoleState?.roles ?? []).map(role => [role.id, role]));
    const selected = projectAgent.role;
    if (selected && !projectAgent.isRemoved(selected.projectId,selected.id) && selected.projectId === projectAgent.selection?.projectId && selected.id === projectAgent.selection?.roleId
      && selected.version >= (roles.get(selected.id)?.version ?? 0)) roles.set(selected.id, selected);
    return orderedProjectAgents(selectedProjectId ?? '', [...roles.values()]);
  }, [projectRoleState?.roles, projectAgent.role, projectAgent.selection, projectAgent.isRemoved,selectedProjectId]);
  const projectTabTerminals = useMemo(() => {
    const rows = new Map((selectedProjectId ? projectTerminals.states[selectedProjectId]?.snapshots ?? [] : [])
      .map(row => [row.terminal.id, row]));
    const active = projectTerminal.snapshot;
    if (active && projectTerminal.selection?.projectId === selectedProjectId
      && active.runtime.status !== 'exited' && !projectTerminals.isRemoved(active.terminal.id)) {
      rows.set(active.terminal.id, active);
    }
    return [...rows.values()];
  }, [selectedProjectId, projectTerminals.states, projectTerminals.isRemoved, projectTerminal.snapshot, projectTerminal.selection]);
  const projectTabItems=projectItems(selectedProjectId??'',projectTabRoles,projectTabTerminals);
  const projectWindows = projectTabItems.map(item => ({id:item.id,name:item.name,panes:0}));
  if (projectAgent.selection?.roleId && !projectAgent.isRemoved(projectAgent.selection.projectId,projectAgent.selection.roleId) && !projectWindows.some(tab => tab.id === projectAgent.selection?.roleId)) {
    projectWindows.push({id: projectAgent.selection.roleId, name: t('common.loading'), panes: 0});
  }
  const [projectRoleMenu, setProjectRoleMenu] = useState<{
    project:Project;role:ProjectAgentRole;roles:ProjectAgentRole[];terminals?:ProjectTerminalSnapshot[];sizeMenu:symbol;openedEpoch:number;
    stopChoice?:{expectedOperationId:string;expectedRunId:string};stopEpoch?:number;
    launchChoice?:{mode:'new'|'resume';runtime:ProjectAgentRuntimeState;epoch:number};
  } | null>(null);
  const projectDeleteBusyRef = useRef(false);
  const [projectRoleMutation,setProjectRoleMutation] = useState<'stop'|'delete'|null>(null);
  const projectDeleteBusy=projectRoleMutation!==null;
  const [projectDeleteError,setProjectDeleteError] = useState<{projectId:string;roleId:string;message:string;configOnlyVersion?:number}|null>(null);
  const projectMenuRoles = projectRoleMenu ? projectItems(projectRoleMenu.project.id,projectRoleMenu.roles,projectRoleMenu.terminals??[]) : [];
  const openProjectRoleMenu = (project:Project,role:ProjectAgentRole,roles:ProjectAgentRole[],terminals:ProjectTerminalSnapshot[]=projectTabTerminals):void => {
    if(projectDeleteBusyRef.current)return;
    if(document.activeElement instanceof HTMLElement)document.activeElement.blur();
    setProjectDeleteError(null);setProjectRoleMenu({project,role,roles,terminals,sizeMenu:Symbol(),openedEpoch:sessionSelectionRef.current});
  };
  const [projectRoleSheet, setProjectRoleSheet] = useState<
    (ProjectCreationTarget & {role: null}) | {project: Project; role: ProjectAgentRole} | null
  >(null);
  const restoringProjectRoleHistory=useRef(false);
  useBackButton(!!projectRoleMenu, () => {
    if(restoringProjectRoleHistory.current){restoringProjectRoleHistory.current=false;return;}
    if(projectDeleteBusyRef.current){restoringProjectRoleHistory.current=true;window.history.forward();return;}
    setProjectRoleMenu(null);setProjectDeleteError(null);
  });
  const moveProjectRole=(direction:'left'|'right'):void=>{
    if(!projectRoleMenu || projectDeleteBusyRef.current)return;
    const {project,role}=projectRoleMenu;
    setProjectDeleteError(moveProjectItem(project.id,projectMenuRoles,role.id,direction)?null:{projectId:project.id,roleId:role.id,message:t('project.agent.orderFailed')});
  };
  useEffect(() => {
    if(!projectDeleteBusyRef.current)setProjectRoleMenu(null);
    setProjectRoleSheet(null);
  }, [projectAgent.selection?.projectId, projectAgent.selection?.roleId]);
  const recordProjectRole = (role: ProjectAgentRole): void => {
    projectRoles.record(role);
    if (projectAgent.selection?.projectId === role.projectId && projectAgent.selection.roleId === role.id) void projectAgent.refresh();
  };
  const projectSelection=projectTerminal.selection?{projectId:projectTerminal.selection.projectId,roleId:null,terminalId:projectTerminal.selection.terminalId}:projectAgent.selection;
  const projectSelectionRef = useRef<{projectId:string;roleId:string|null;terminalId?:string}|null>(projectSelection);
  projectSelectionRef.current = projectSelection;
  const [rootView, setRootViewState] = useState<RootView>(()=>{
    const route=readRoute();return route.projectId?'project':route.session?'session':getRootView();
  });
  const perspectiveRef=useRef(rootView);perspectiveRef.current=rootView;
  const [navigationError,setNavigationError]=useState<WorkspaceFailure|null>(null);
  const [projectOpeningError, setProjectOpeningError] = useState<WorkspaceFailure | null>(null);
  const navigationRetryRef=useRef<(()=>void)|null>(null);
  const bindingRetryOwnerRef=useRef<{name:string;retry:()=>void;isOwner:()=>boolean}|null>(null);
  const boundProjectRetryRef = useRef<{projectId:string;retry:()=>void} | null>(null);
  const openDrawer = (): void => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setDrawerOpen(true);
  };
  const [chatTone, setChatToneState] = useState(getChatTone); // 对话-lens colour tone (persisted); default 深墨
  const pickChatTone = (tone: ChatTone) => { setChatTone(tone); setChatToneState(tone); };
  const [conversationFontSize, setConversationFontSizeState] = useState(getConversationFontSize);
  const pickConversationFontSize = (size: ConversationFontSize): void => {
    setConversationFontSize(size);
    setConversationFontSizeState(size);
  };
  const [conversationEnabledByAgent, setConversationEnabledByAgent] = useState<Record<string, boolean>>({});
  const [usageOpen, setUsageOpen] = useState(false);
  const [newWinOpen, setNewWinOpen] = useState(false);
  const [projectAddTarget, setProjectAddTarget] = useState<{project: Project; kind: 'agent'|'terminal'|'all'} | null>(null);
  const openProjectAddMenu = (project: Project, kind:'agent'|'terminal'|'all' = 'all'): void => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setProjectAddTarget({project, kind});
  };
  const projectBindingGenerationRef = useRef(new Map<string, number>());
  const projectAdoptionContextRef = useRef({account: 0, live: true});
  useEffect(() => {
    projectAdoptionContextRef.current.live = true;
    return () => { projectAdoptionContextRef.current.live = false; };
  }, []);
  const [projectAdoption, setProjectAdoption] = useState<ProjectAdoptionTarget | null>(null);
  const projectAdoptionRef = useRef(projectAdoption);
  projectAdoptionRef.current = projectAdoption;
  const closeProjectAdoption = (): void => { projectAdoptionRef.current = null; setProjectAdoption(null); };
  const projectTerminalNavigationRef = useRef<{id: string; epoch: number} | null>(null);
  const [projectNewTerminal, setProjectNewTerminal] = useState<(ProjectCreationTarget & {requestId: string}) | null>(null);
  const projectNewTerminalRef = useRef(projectNewTerminal);
  projectNewTerminalRef.current = projectNewTerminal;
  const [projectTerminalMenu, setProjectTerminalMenu] = useState<{
    project: Project; snapshot: ProjectTerminalSnapshot; items: ProjectItem[]; sizeMenu: symbol;
  } | null>(null);
  const [projectTerminalRename, setProjectTerminalRename] = useState<{
    project: Project; terminal: ProjectTerminal; formId: number; initialName: string; initialDescription: string;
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

  const [newWindowTarget, setNewWindowTarget] = useState<NewWindowTarget | null>(null);
  const newWindowTargetRef = useRef<NewWindowTarget | null>(null);
  // A completed create closes the form before readback. A later form supersedes that readback even after it closes.
  const newWindowGenerationRef = useRef(0);
  const openNewWindowTarget = useCallback((target: NewWindowTarget) => {
    newWindowGenerationRef.current++;
    newWindowTargetRef.current = target;
    setNewWindowTarget(target);
    setNewWinOpen(true);
  }, []);
  const closeNewWindow = useCallback(() => {
    newWindowTargetRef.current = null;
    setNewWinOpen(false);
    setNewWindowTarget(null);
    setProjectNewTerminal(null);
    projectNewTerminalRef.current = null;
  }, []);
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null); // { kind:'session'|'window', id, name } | null
  const [windowInManagement, setManageWindow] = useState<HostWindow | null>(null);
  const manageWindow = windowInManagement?.projectSizeOwner ? null : windowInManagement;
  const [managePane, setManagePane] = useState<string | null>(null); // pane id long-pressed in the map
  const [managedPaneWidth, setManagedPaneWidth] = useState<number | null>(null);
  const [managedPaneHeight, setManagedPaneHeight] = useState<number | null>(null);
  const [paneLayoutRestoreReady, setPaneLayoutRestoreReady] = useState(false);
  const [paneSplitError, setPaneSplitError] = useState<string | null>(null);
  const [windowSizeUnconfirmed, setWindowSizeUnconfirmed] = useState(false);
  const sizeRequest = useRef(0);
  useEffect(() => {
    sizeRequest.current++;
    setWindowSizeUnconfirmed(false);
    setPaneSplitError(null);
  }, [windowInManagement?.id, windowInManagement?.projectSizeOwner?.menu, managePane]);
  const [windowResizePending, setWindowResizePending] = useState(0);
  const [paneResizePending, setPaneResizePending] = useState(0);
  const [openMapFor, setOpenMapFor] = useState<string | null>(null); // window id whose split map "管理分屏" asked to open
  const [paneMapOpen, setPaneMapOpen] = useState(false);
  const [directFilesOpen, setFileManagerOpen] = useState(false); // ordinary viewer entries (document links, share, Session toolbar)
  const projectGuidelineViewerOwner = useRef<string | null>(null);
  const [gitOpen, setGitOpen] = useState(false);
  const [pendingShare, setPendingShare] = useState<File | null>(null); // a File shared in via Web Share Target, awaiting a destination
  const [basePrompt, setBasePrompt] = useState<BasePrompt | null>(null); // { rawPath } while asking for a relative path's base dir
  const [chatFollowLatest, setChatFollowLatest] = useState({ paneId: '', request: 0 });
  const [completedChatEntry, setCompletedChatEntry] = useState<CompletedChatEntryRequest | null>(null);
  const completedChatEntrySeqRef = useRef(0);
  const conversationIdentityByPaneRef = useRef(new Map<string, AgentConversationIdentity>());
  const chatAgentByPaneRef = useRef(new Map<string, string>());
  const forgetPaneAgent = useCallback((paneId: string) => {
    chatAgentByPaneRef.current.delete(paneId);
    clearPaneConversationIdentities(conversationIdentityByPaneRef.current, paneId);
    try { localStorage.removeItem(`tw_chat_agent_${paneId}`); } catch { /* storage unavailable */ }
  }, []);
  const binding = useToast();
  const noticePerspective = useRef<RootView>();
  const setBindToast = useCallback((notice: { text: string; perspective?: RootView } | null) => {
    noticePerspective.current = notice?.perspective;
    if (!notice) binding.dismiss();
    else if (notice.perspective) binding.info(notice.text);
    else binding.success(notice.text);
  }, [binding]);
  const [exitHint, setExitHint] = useState(false); // "press Back again to exit" hint (double-back guard)
  // Install root protection before the page/overlay history levels, including cold direct entries.
  useExitConfirm(!needToken, setExitHint);
  const [docLinkPrompt, setDocLinkPrompt] = useState<DocLinkPrompt | null>(null); // { path, x, y } confirm popover for a tapped terminal path
  const [localUrlPrompt, setLocalUrlPrompt] = useState<LocalUrlPrompt | null>(null); // { raw, x, y } for a tapped web URL
  const docTabs = useDocTabs(); // file-viewer tab state, kept across sheet open/close
  const docSavedVersions = useRef(new Map<string, string>());
  // Failure recovery belongs to the current reader intent; bytes belong to the latest read per path.
  const docOpenSequenceRef = useRef(0);
  const pendingDocReadsRef = useRef(new Map<string, symbol>());
  const browser = useBrowser({ enabled: !needToken, browserProxy: !!serverConfig?.browserProxy });
  const [bound, setBound] = useState(getBoundSessions); // session names pinned on this device
  const [drawerWindowOrderVersion, setDrawerWindowOrderVersion] = useState(0);
  const [drawerRevealRevision, setDrawerRevealRevision] = useState(0);
  const [drawerBoundRevealRevision, setDrawerBoundRevealRevision] = useState(0);
  const [favorites, setFavorites] = useState(getFavorites); // global favorite commands
  const [recent, setRecent] = useState<string[]>([]); // current session's recent commands (keyed by session name)
  const [current, setCurrent] = useState<CurrentWorkspace | null>(null); // { session, windows, window, panes, paneId }
  // Controls reset for an intentional pane navigation, while a background topology poll may only
  // replace a cached pane id with the authoritative id for the same selected window. Keeping that
  // distinction prevents the drawer's fast path from remounting a focused composer.
  const [controlsRevision, setControlsRevision] = useState(0);
  const [sessionLoading, setSessionLoading] = useState(false);
  const currentRef = useRef<CurrentWorkspace | null>(null); currentRef.current = current;
  const windowSwitchRef = useRef(0); // only the newest async pane lookup may finish a window switch
  const sessionSelectionRef = useRef(0);
  const [navigationRevision, setNavigationRevision] = useState(0);
  const projectTargetRequestRef = useRef(0);
  const invalidateProjectTarget = useCallback(() => {
    setOpeningProjectId(null);
    ++projectTargetRequestRef.current;
  }, []);
  const drawerCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDrawerSelectionRef = useRef<{name:string;epoch:number} | null>(null);
  const pendingBoundProjectRef = useRef<{projectId:string;request:number}|null>(null);
  useEffect(() => {
    try { localStorage.removeItem('handmux.project-agent-display.v1'); } catch { /* device storage unavailable */ }
  }, []);
  // Only the exact pane array published by a switch can satisfy its first topology read.
  // An abandoned switch must not keep panes alive or supply a later foreground refresh.
  const prefetchedPanesRef = useRef(new WeakSet<HostPane[]>());
  // WindowBar switches and the topology poll can start together. Share the same pane request so the
  // switch has one authoritative result instead of racing two fetches for the same window.
  const paneRequestsRef = useRef(new Map<string, Promise<HostPane[]>>());
  // Keep a remembered pane from being overwritten by the temporary active-pane hint while its lookup
  // is in flight. The ref is cleared when the lookup confirms or replaces that pane.
  const pendingWindowPaneRef = useRef<{ windowId: string; initialPaneId: string; rememberedPaneId: string | null; request: Promise<HostPane[]> } | null>(null);
  const topologyPollKeyRef = useRef<string | null>(null);
  const [topologyRefreshRevision, setTopologyRefreshRevision] = useState(0);
  const [topologyRetryRevision, setTopologyRetryRevision] = useState(0);
  const [navigationIdentityRevision, setNavigationIdentityRevision] = useState(0);
  const [navigationIdentitySourceRevision, setNavigationIdentitySourceRevision] = useState(0);
  const navigationIdentitySourceReadyRef = useRef(true);
  const navigationCanonicalRef = useRef<{sessionId:string;window:HostWindow;signal:string}|null>(null);
  const windowGeometryRevisionRef = useRef(new Map<string, number>());
  const topologyRecoveryRef = useRef<Promise<void> | null>(null);
  const [booting, setBooting] = useState(true);
  const activatePerspective=useCallback((view:RootView,reset=false):void=>{
    if(reset || perspectiveRef.current!==view){
      currentRef.current=null;setCurrent(null);
      projectSelectionRef.current=null;projectAgent.clear();projectTerminal.clear();
    }
    // Binding confirmations survive mode changes; a superseded mode confirmation does not.
    if (noticePerspective.current && noticePerspective.current !== view) setBindToast(null);
    perspectiveRef.current=view;setRootViewState(view);setRootView(view);
  },[projectAgent.clear,projectTerminal.clear]);
  const beginNavigation=useCallback((view?:RootView,reset=false,preserveSurface=false):number=>{
    if(drawerCloseTimerRef.current!==null){clearTimeout(drawerCloseTimerRef.current);drawerCloseTimerRef.current=null;}
    const epoch=++sessionSelectionRef.current;++windowSwitchRef.current;invalidateProjectTarget();
    projectAdoptionRef.current=null;setProjectAdoption(null);
    pendingDrawerSelectionRef.current=null;pendingBoundProjectRef.current=null;bindingRetryOwnerRef.current=null;
    navigationRetryRef.current=null;boundProjectRetryRef.current=null;
    if(!preserveSurface)setNavigationRevision(epoch);
    pendingWindowPaneRef.current=null;setNavigationError(null);setProjectOpeningError(null);setBooting(false);
    if(view)activatePerspective(view,reset);
    return epoch;
  },[activatePerspective,invalidateProjectTarget]);
  const [states, setStates] = useState<Record<string, PaneInboxState>>({}); // pane → {session,window,kind,…} from /api/states
  const [activityTick, setActivityTick] = useState(0);
  const terminalActivityOwnerRef = useRef<{paneId: string | null; allowed: boolean}>({paneId:null,allowed:false});
  const noteActivity = useCallback((paneId: string) => {
    const owner = terminalActivityOwnerRef.current;
    if (owner.allowed && owner.paneId === paneId) setActivityTick(tick => tick + 1);
  }, []);
  // Only successful terminal submit/stop operations request bounded roster follow-ups.
  const [agentDiscovery, setAgentDiscovery] = useState<AgentDiscoverySnapshot | null>(null);
  const navigationDiscoveryRef = useRef(agentDiscovery);
  navigationDiscoveryRef.current = agentDiscovery;
  const [projectDiscoveryHealthy, setProjectDiscoveryHealthy] = useState(false);
  const [projectTopologyHealthy, setProjectTopologyHealthy] = useState(true);
  const [projectReadIssues, setProjectReadIssues] = useState<Record<'discovery' | 'topology', {owner: string; message: string} | null>>({discovery:null,topology:null});
  const projectSelectionOwnerKey = projectReadOwner(projectSelection, sessionSelectionRef.current);
  const projectReadOwnerKey = projectSelection?.roleId ? projectSelectionOwnerKey : null;
  const discoveryReadSequence = useRef(0);
  const liveProjectTarget = projectAgent.runtime?.target;
  const liveProjectRun = projectAgent.runtime?.run;
  const currentPaneIdentityPending = current?.panes.find(pane => pane.id === current.paneId)?.agentIdentityPending === true;
  // Runtime owns the carrier independently of whether a provider session/run is ready.
  // Only a fresh target and real opened topology can authorize terminal access.
  const terminalTarget=projectTerminal.snapshot?.runtime.target;
  const openingTarget = projectTerminal.selection ? terminalTarget : liveProjectTarget;
  const openingOperation = projectTerminal.selection ? projectTerminal.snapshot?.runtime.operationId : projectAgent.runtime?.operationId;
  const projectOpeningOwner = JSON.stringify(['opening', projectSelectionOwnerKey, openingOperation,
    openingTarget?.sessionId, openingTarget?.sessionName, openingTarget?.windowId, openingTarget?.paneId]);
  const projectOpeningOwnerRef = useRef(projectOpeningOwner);
  projectOpeningOwnerRef.current = projectOpeningOwner;
  const selectedTerminalReady=!!projectTerminal.selection&&projectTerminal.verified&&!projectTerminal.error&&projectTopologyHealthy&&!!terminalTarget&&!!current&&['running','dead'].includes(projectTerminal.snapshot?.runtime.status??'')
    &&current.session.id===terminalTarget.sessionId&&current.session.name===terminalTarget.sessionName&&current.window.id===terminalTarget.windowId&&current.paneId===terminalTarget.paneId;
  const projectCarrierReady = !needToken && ((!projectAgent.selection&&!projectTerminal.selection) || selectedTerminalReady || (projectAgent.verified && !projectAgent.error
    && projectTopologyHealthy && !!current && !!liveProjectTarget
    && (['running', 'starting', 'interrupted'].includes(projectAgent.runtime?.status ?? '')
      || projectAgent.runtime?.error === 'launch-unsupported')
    && current.session.id === liveProjectTarget.sessionId && current.session.name === liveProjectTarget.sessionName
    && current.window.id === liveProjectTarget.windowId && current.paneId === liveProjectTarget.paneId));
  const projectDocumentPane = selectedProjectItem && selectedProjectItem.kind !== 'project' && projectCarrierReady ? current : null;
  // An owned dead carrier still supplies real output, but cannot accept terminal input.
  const projectCarrierEnded = projectCarrierReady && ((!!projectAgent.selection && projectAgent.runtime?.carrierDead === true)|| (!!projectTerminal.selection&&projectTerminal.snapshot?.runtime.status==='dead'));
  const terminalCapabilities = terminalSessionCapabilities(current?.session);
  const currentPaneIsPlaceholder = current?.panes.find(pane => pane.id === current.paneId)?.renderable === false;
  const projectCarrierWritable = projectCarrierReady && !projectCarrierEnded && terminalCapabilities.input && !currentPaneIsPlaceholder;
  const projectConversationDisplayIdentity:AgentConversationIdentity|null = projectAgent.selection && projectCarrierReady
    && projectDiscoveryHealthy && liveProjectRun?.sessionId
    && ['running','starting'].includes(projectAgent.runtime?.status??'')
    && agentDiscovery?.runs.some(run=>run.agentId===liveProjectRun.agentId && run.runId===liveProjectRun.runId
      && run.paneId===liveProjectTarget?.paneId && run.sessionId===liveProjectRun.sessionId)
    ? {agentId:liveProjectRun.agentId,paneId:liveProjectRun.paneId,sessionId:liveProjectRun.sessionId} : null;
  const projectLiveReady = projectCarrierWritable && !currentPaneIdentityPending && (!projectAgent.selection || (projectDiscoveryHealthy && !!liveProjectRun
    && ['running', 'starting'].includes(projectAgent.runtime?.status ?? '')
    && agentDiscovery?.runs.some(run => run.agentId === liveProjectRun.agentId && run.runId === liveProjectRun.runId
      && run.paneId === liveProjectRun.paneId && run.sessionId === liveProjectRun.sessionId) === true));
  const projectConversationAccessKey = JSON.stringify([
    projectAgent.selection?.projectId, projectAgent.selection?.roleId, navigationRevision,
    projectAgent.runtime?.operationId, liveProjectRun?.agentId, liveProjectRun?.runId, liveProjectRun?.sessionId,
    liveProjectTarget?.sessionId, liveProjectTarget?.sessionName, liveProjectTarget?.windowId, liveProjectTarget?.paneId,
  ]);
  const projectConversationDisplayKey = JSON.stringify([projectAgent.selection?.projectId,
    projectAgent.selection?.roleId,navigationRevision,projectAgent.runtime?.operationId]);
  // Discovery UI follows the selected role/operation/carrier, not polling or live run generations.
  const projectPendingOwnerKey = JSON.stringify([
    projectAgent.selection?.projectId, projectAgent.selection?.roleId, navigationRevision,
    projectAgent.runtime?.operationId, liveProjectTarget?.sessionId, liveProjectTarget?.sessionName,
    liveProjectTarget?.windowId, liveProjectTarget?.paneId,
  ]);
  // The two existing startup-guide locations share one current navigation deadline. Moving into
  // PaneSurfaceHost after topology resolves must not restart an already elapsed discovery wait.
  const projectPendingWaitRef = useRef<{ownerKey: string; deadline: number} | null>(null);
  if (!needToken && rootView === 'project' && projectAgent.selection?.roleId) {
    if (projectPendingWaitRef.current?.ownerKey !== projectPendingOwnerKey) {
      projectPendingWaitRef.current = {ownerKey: projectPendingOwnerKey, deadline: Date.now() + 15_000};
    }
  } else projectPendingWaitRef.current = null;
  const projectPendingDeadline = projectPendingWaitRef.current?.deadline ?? 0;
  const projectEndedOwnerRef = useRef<string | null>(null);
  projectEndedOwnerRef.current = projectCarrierEnded ? projectConversationAccessKey : null;
  const pendingProjectLensRef = useRef<WorkspaceLens>('chat');
  const [lensSelection, setLensSelection] = useState<{
    paneId: string | null;
    value: WorkspaceLens;
  }>({ paneId: null, value: 'terminal' });
  // Keep only the mounted Surface display identity through uncertain revalidation.
  // This ref never supplies current/currentRef or authorizes transport/input.
  const projectSurfaceNavigationKey = projectAgent.selection?.roleId
    ? JSON.stringify([projectAgent.selection.projectId, projectAgent.selection.roleId, navigationRevision]) : null;
  const projectDisplayRef = useRef<{
    owner: string; workspace: CurrentWorkspace; operationId: string | undefined; lens: WorkspaceLens; nativeSessionId?: string; nativeAgentId?: string;
  } | null>(null);
  const previousDisplay = projectDisplayRef.current;
  if (previousDisplay && (needToken || previousDisplay.owner !== projectSurfaceNavigationKey
    || (projectAgent.runtime?.operationId && projectAgent.runtime.operationId !== previousDisplay.operationId)
    || (liveProjectRun?.sessionId && previousDisplay.nativeSessionId && liveProjectRun.sessionId !== previousDisplay.nativeSessionId)
    || (liveProjectTarget && (liveProjectTarget.sessionId !== previousDisplay.workspace.session.id
      || liveProjectTarget.sessionName !== previousDisplay.workspace.session.name
      || liveProjectTarget.windowId !== previousDisplay.workspace.window.id
      || liveProjectTarget.paneId !== previousDisplay.workspace.paneId))
    || (projectAgent.verified && ((previousDisplay.lens === 'chat' && projectAgent.runtime?.carrierDead === true)
      || projectAgent.runtime?.status === 'stopped'
      || projectAgent.runtime?.error === 'identity-mismatch'
      || (!liveProjectTarget && projectAgent.runtime?.error !== 'launch-unknown'))))) {
    projectDisplayRef.current = null;
  }
  const surfaceDisplay = projectDisplayRef.current;
  const retainedProjectTerminal = surfaceDisplay && (lensSelection.paneId === surfaceDisplay.workspace.paneId
    ? lensSelection.value === 'terminal'
    : localStorage.getItem('tw_lens_' + surfaceDisplay.workspace.paneId) !== 'chat')
    ? surfaceDisplay : null;
  const retainedProjectConversation = surfaceDisplay?.lens === 'chat' && surfaceDisplay.nativeSessionId && surfaceDisplay.nativeAgentId
    && (lensSelection.paneId !== surfaceDisplay.workspace.paneId || lensSelection.value === 'chat') ? surfaceDisplay : null;
  const displayWorkspace: CurrentWorkspace | null = projectAgent.selection
    ? (current && liveProjectTarget?.paneId === current.paneId ? current
      : retainedProjectTerminal?.workspace ?? retainedProjectConversation?.workspace ?? null) : current;
  const displayPaneId = displayWorkspace?.paneId ?? null;
  const displayedPane = displayWorkspace?.panes.find(pane => pane.id === displayPaneId);
  const placeholderPane = displayedPane?.renderable === false ? displayedPane : null;
  const projectAccessRef = useRef({ ready: projectLiveReady, terminalReady: projectCarrierWritable, selection: projectSelection, paneId: current?.paneId });
  projectAccessRef.current = { ready: projectLiveReady, terminalReady: projectCarrierWritable, selection: projectSelection, paneId: current?.paneId };
  const currentPaneId = current?.paneId ?? null;
  // Resolve a pane's saved lens during render. Waiting for an effect would commit the previous pane's
  // lens once, briefly mounting the wrong Terminal/Conversation consumer and issuing avoidable requests.
  const projectLensPaneId = liveProjectTarget?.paneId ?? surfaceDisplay?.workspace.paneId ?? null;
  const savedProjectLens = projectLensPaneId ? localStorage.getItem('tw_lens_' + projectLensPaneId) : null;
  const projectLens: WorkspaceLens = projectLensPaneId
    ? lensSelection.paneId === projectLensPaneId ? lensSelection.value
      : savedProjectLens === 'terminal' || savedProjectLens === 'chat' ? savedProjectLens
        : 'chat'
    : pendingProjectLensRef.current;
  const lens: WorkspaceLens = projectAgent.selection ? projectLens
    : lensSelection.paneId === displayPaneId ? lensSelection.value
      : localStorage.getItem('tw_lens_' + currentPaneId) === 'chat' ? 'chat' : 'terminal';
  if (projectAgent.selection && projectLensPaneId) pendingProjectLensRef.current = projectLens;
  if (projectCarrierReady && projectSurfaceNavigationKey && current
    && (lens === 'terminal' || projectConversationDisplayIdentity)) {
    projectDisplayRef.current = { owner: projectSurfaceNavigationKey, workspace: current,
      operationId: projectAgent.runtime?.operationId, lens,
      ...(liveProjectRun?.sessionId ? {nativeSessionId:liveProjectRun.sessionId,nativeAgentId:liveProjectRun.agentId} : {}) };
  } else if (surfaceDisplay && lens !== surfaceDisplay.lens) {
    projectDisplayRef.current = null;
  }
  const setLens = useCallback((value: WorkspaceLens): void => {
    setLensSelection({ paneId: displayPaneId, value });
  }, [displayPaneId]);
  const projectStoppedAction = projectCarrierEnded && projectAgent.selection ? {
    label: t('project.agent.stopped'), actionLabel: t('project.agent.goToStart'), onAction: () => {
      const selected = projectSelectionRef.current, workspace = currentRef.current;
      if (perspectiveRef.current !== 'project' || projectEndedOwnerRef.current !== projectConversationAccessKey
        || projectSurfaceNavigationKey !== JSON.stringify([selected?.projectId, selected?.roleId, navigationRevision])
        || !liveProjectTarget || workspace?.session.id !== liveProjectTarget.sessionId
        || workspace.session.name !== liveProjectTarget.sessionName || workspace.window.id !== liveProjectTarget.windowId
        || workspace.paneId !== liveProjectTarget.paneId) return;
      setLens('chat'); localStorage.setItem('tw_lens_' + liveProjectTarget.paneId, 'chat');
    },
  } : projectCarrierEnded&&projectTerminal.selection?{label:t('project.agent.stopped')}:undefined;
  const isAgentConversationEnabled = useCallback((agentId: string): boolean => (
    conversationEnabledByAgent[agentId] ?? getAgentConversationEnabled(agentId)
  ), [conversationEnabledByAgent]);
  const {
    target: conversationActivationTarget,
    displayTarget: conversationActivationDisplayTarget,
    ownershipPin: conversationActivationOwnershipPin,
    setPending: setConversationActivationPending,
    clear: clearConversationActivation,
  } = useConversationActivationTarget({
    paneId: currentPaneId,
    rootView: 'session', // Both perspectives use the same visible workspace Surface.
    lens,
    runs: agentDiscovery?.runs ?? [],
    isConversationEnabled: isAgentConversationEnabled,
  });
  const [orphans, setOrphans] = useState<DrawerOrphan[]>([]); // claude sessions running outside tmux (/api/orphans)
  const [takeoverTarget, setTakeoverTarget] = useState<OrphanSession | null>(null); // orphan being taken over (opens the sheet)
  const takeoverTargetRef = useRef(takeoverTarget);
  takeoverTargetRef.current = takeoverTarget;
  const [inboxOpen, setInboxOpen] = useState(false); // inbox dropdown open
  const { status: hooksStatus, enable: enableHooks } = useClaudeHooks(serverConfig);
  const agentIntegrations = useAgentIntegrations({ enabled: settingsOpen });
  const [ideaOpen, setIdeaOpen] = useState(false); // per-window idea sheet open
  const [ideaCount, setIdeaCount] = useState(0);   // idea count for the current window (badge)
  const [changelogOpen, setChangelogOpen] = useState(false); // "what's new" sheet open
  const [clSeen, setClSeen] = useState(getChangelogSeen); // latest changelog id the user has opened
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null); // { current, latest, updateAvailable } — npm update hint (checked once per launch)
  const [serverReloadRequired, setServerReloadRequired] = useState(isServerReloadRequired);
  const [serverReloadDialogDismissed, setServerReloadDialogDismissed] = useState(false);
  const [verSeen, setVerSeen] = useState(getVersionSeen); // npm "latest" already acknowledged by opening Settings
  const [seen, setSeen] = useState(getInboxSeen); // pane → last-viewed ts (inbox read state)
  const [readTs, setReadTs] = useState(getInboxReadTs); // server-ts high-water mark for done history (null=unset)
  const [notifItems, setNotifItems] = useState<PushInboxItem[]>([]);            // manual-push inbox records (newest-first)
  const [notifError, setNotifError] = useState('');            // Load failure. Last good items stay visible.
  const [notifRetrySeq, setNotifRetrySeq] = useState(0);       // explicit retry trigger for the non-polling inbox
  const [notifDeletingId, setNotifDeletingId] = useState<string | null>(null);// server-confirmed delete in flight
  const notifDeleteRef = useRef(false);                        // synchronous double-tap guard (state updates lag)
  const notifMutationRef = useRef(0);                          // stale loads cannot undo a confirmed delete
  const [readIds, setReadIds] = useState(getReadInboxIds);      // ids already opened (per-device)
  const [notifInboxOpen, setNotifInboxOpen] = useState(false);  // full-screen inbox list page
  const [notifDetailId, setNotifDetailId] = useState<string | null>(null);     // open message detail (null = list only)
  const [pendingNotifDetail, setPendingNotifDetail] = useState<string | null>(null); // deep-link: drill here once the list is open
  const [notifSeenTs, setNotifSeenTsState] = useState(getNotifSeenTs); // newest ts seen by opening the inbox (top-dot high-water)
  // Manual-push inbox open/close/detail/delete — declared this early (ahead of the SW-message and
  // boot deep-link effects further down) so nothing references them before their const initializer runs.
  // Settings remains mounted underneath: the inbox is a real child history layer, not a swap to root.
  const openNotifInbox = () => setNotifInboxOpen(true);
  // Multi-level Back for the inbox, mirroring GitPanel/FileManager (see the comment on their useBackButton
  // group): we MIRROR the nav depth into browser history — one entry for the open list, one more for a drill
  // into a message detail. Back pops one entry → the popstate handler (below) pops one level; at the base
  // (list) Back closes the panel. CRITICAL: the popstate handler only READS state + decrements the counter —
  // it NEVER pushState()s, because some Android WebViews DROP a pushState made inside a popstate handler,
  // unbalancing history so the next Back exits the app (the exact bug the naive re-push approach hit). Every
  // level change (row tap drills, on-screen ‹, hardware Back) flows through history push/back → the one handler.
  const notifDepthRef = useRef(0);
  const notifDetailRef = useRef<string | null>(null); notifDetailRef.current = notifDetailId;
  const pushNotifHist = () => { notificationHistory.push(() => window.history.pushState({ overlay: true }, '')); notifDepthRef.current += 1; };
  const openNotifDetail = (id: string) => {
    pushNotifHist();                 // drill entry (a click handler — safe to pushState here)
    setNotifDetailId(id);
    addReadInboxId(id);
    setReadIds(getReadInboxIds());
  };
  const closeNotifDetail = () => window.history.back(); // route the ‹ through Back → the popstate handler
  const closeNotifInbox = () => { setNotifDetailId(null); setNotifInboxOpen(false); }; // ⌄ collapse → cleanup unwinds
  const markAllNotifRead = () => { notifItems.forEach((n) => addReadInboxId(n.id)); setReadIds(getReadInboxIds()); };
  const notifDeletion = useToast();
  const deleteNotifItem = async (id: string): Promise<boolean> => {
    if (notifDeleteRef.current) return false;
    notifDeletion.dismiss();
    notifDeleteRef.current = true;
    notifMutationRef.current += 1;
    setNotifDeletingId(id); setNotifError('');
    try {
      await deleteNotification(id);
      notifDeletion.success(t('pushInbox.deleted'));
      setNotifItems((cur) => cur.filter((n) => n.id !== id));
      return true;
    } catch (e) {
      if (!handledAuth(e)) notifDeletion.error(t('pushInbox.deleteFailed'));
      return false;
    } finally {
      // Also invalidate refreshes that started WHILE the DELETE was in flight; an early GET response must
      // not re-add a record after the server has confirmed its deletion.
      notifMutationRef.current += 1;
      notifDeleteRef.current = false;
      setNotifDeletingId(null);
    }
  };
  const termRef = useRef<TerminalHandle | null>(null);
  const dockRef = useRef<BottomDockHandle | null>(null); // imperative handle into BottomDock — idea panel fills its input box
  const [scheduledClock, setScheduledClock] = useState<ScheduledClock | null>(null);
  const agentComposerRef = useRef<AgentConversationComposerHandle | null>(null);
  const [terminalFocused, setTerminalFocused] = useState(false);
  const terminalFocusedRef = useRef(false);
  terminalFocusedRef.current = terminalFocused;
  const focusTerminal = useCallback(() => termRef.current?.focusInput?.(), []);
  const focusDraft = useCallback(() => {
    termRef.current?.blurInput?.();
    dockRef.current?.focusComposer?.();
  }, []);
  const dismissChatKeyboard = useCallback(() => {
    const input = document.querySelector<HTMLTextAreaElement>('.chat-composer textarea.cc-text');
    if (document.activeElement === input) input?.blur();
  }, []);
  const focusOwnerAtPointerRef = useRef<{ owner: FocusOwner | null; at: number }>({ owner: null, at: 0 });
  const captureTerminalOwner = useCallback(() => {
    if (!desktopInput) return;
    focusOwnerAtPointerRef.current = {
      owner: terminalFocusedRef.current
        ? 'terminal'
        : (dockRef.current?.composerFocused?.() ? 'composer' : null),
      at: Date.now(),
    };
  }, [desktopInput]);
  // Pane-width undo is scoped to one open management flow. Map values may briefly be the in-flight
  // layout request so rapid taps share one pre-resize snapshot instead of racing to capture later ratios.
  const savedLayoutsRef = useRef<Map<string, unknown | Promise<unknown>>>(new Map());
  const managePaneWindowRef = useRef<string | null>(null);
  const rexPaneResizeRef = useRef<RexPaneResizeFlow | null>(null);
  const rexPaneManagementReadRef = useRef<symbol | null>(null);
  const closePaneManagement = useCallback(() => {
    if (managePaneWindowRef.current) savedLayoutsRef.current.delete(managePaneWindowRef.current);
    managePaneWindowRef.current = null;
    rexPaneResizeRef.current = null;
    rexPaneManagementReadRef.current = null;
    setManagedPaneWidth(null);
    setManagedPaneHeight(null);
    setPaneLayoutRestoreReady(false);
    setPaneSplitError(null);
    setManagePane(null);
  }, []);

  const onAuthFail = useCallback((error?: unknown) => {
    ++projectAdoptionContextRef.current.account;
    projectAdoptionRef.current = null; setProjectAdoption(null);
    projectAccessRef.current.ready = false;projectAccessRef.current.terminalReady = false;
    projectAgent.clear();currentRef.current=null;setCurrent(null);
    ++sessionSelectionRef.current;++windowSwitchRef.current;
    navigationRetryRef.current=null;setNavigationError(null);setProjectOpeningError(null);
    navigationCanonicalRef.current = null;
    setNeedToken(true);
    setAuthPrompt((current) => authPromptAfterFailure(current, error));
  }, []);
  const retryOrigin = useCallback(() => {
    // /api/auth/status is intentionally available as a bootstrap endpoint even for an untrusted
    // origin. Reload so the first business request re-checks the origin after the user registers it.
    window.location.reload();
  }, []);
  const validateToken = useCallback(() => {
    setTokenCheckBusy(true);
    setTokenCheckError('');
    void authRequest().then((status) => {
      applyAuthStatus(status);
      // A valid Token may complete both factors when this browser already has a
      // live device cookie. Skip mounting the pairing screen in that case; doing
      // so avoids a transient auth view while the business requests resume.
      if (status.authenticated) {
        // The explicit pairing flow is complete. Future auth failures must start at the
        // Token factor; reopening DevicePairingPrompt here would see this same live session
        // and immediately sign back in, causing a business-page ↔ auth-page loop.
        setAuthPrompt('token');
        setNeedToken(false);
        setBooting(true);
      } else if (status.tokenAuthenticated === true || status.mode === 'token') setAuthPrompt('device');
      else setTokenCheckError(t('auth.tokenInvalid'));
    }).catch((error: unknown) => {
      setTokenCheckError(error instanceof AuthRequestError && error.code === 'AUTH_ORIGIN_REJECTED'
        ? t('auth.originRejected') : t('auth.connectionError'));
    }).finally(() => setTokenCheckBusy(false));
  }, []);
  const {
    enqueueInput: enqueueTerminalInput,
    enqueueKeys: enqueueTerminalKeys,
  } = useTerminalInput({
    enabled: projectCarrierWritable,
    owner: current?.session.backend ? current.paneId : 'tmux',
    canInput: pane => {
      const live = projectAccessRef.current;
      const requiresCurrentPane = live.selection || isRexPaneAddress(pane) || isRexPaneAddress(live.paneId);
      return live.terminalReady && (!requiresCurrentPane || live.paneId === pane);
    },
    currentPane: current?.paneId ?? null,
    terminalRef: termRef,
    onAuthFail,
    onSubmitted: noteActivity,
  });
  // Shared catch prelude: bounce to the token prompt on an auth failure, and report whether it WAS one so
  // each handler keeps its own non-auth control flow (swallow / return / rethrow). See authGuard.js.
  const handledAuth = useCallback((error: unknown) => authHandled(error, onAuthFail), [onAuthFail]);
  const projectRemoval = useToast();
  const reportNavigationError = useCallback((error: unknown, fallback = t('app.workspaceOpenFailed')) => {
    if (handledAuth(error)) return;
    projectRemoval.dismiss();
    const epoch = sessionSelectionRef.current;
    const retry = navigationRetryRef.current;
    setNavigationError({
      key: `navigation:${epoch}`,
      message: workspaceNavigationMessage(error, fallback),
      retry: retry ? () => {
        if (epoch === sessionSelectionRef.current && navigationRetryRef.current === retry) retry();
      } : null,
    });
  }, [handledAuth, projectRemoval]);
  const fetchDiscoverySnapshot = useCallback(async () => {
    const epoch = sessionSelectionRef.current, selected = projectSelectionRef.current;
    const owner = selected?.roleId ? projectReadOwner(selected, epoch) : null;
    const sequence = ++discoveryReadSequence.current;
    try { return {snapshot: await getAgentDiscovery(), error: null, owner, epoch, sequence}; }
    catch (error: unknown) { return {snapshot: null, error, owner, epoch, sequence}; }
  }, []);
  const applyDiscoverySnapshot = useCallback((result: Awaited<ReturnType<typeof fetchDiscoverySnapshot>>): void => {
    if (result.epoch !== sessionSelectionRef.current || result.sequence !== discoveryReadSequence.current) return;
    if (result.snapshot) {
      setAgentDiscovery(result.snapshot); setProjectDiscoveryHealthy(true);
      setProjectReadIssues(issues => issues.discovery?.owner === result.owner ? {...issues, discovery:null} : issues);
    } else {
      if (handledAuth(result.error)) return;
      setProjectDiscoveryHealthy(false);
      if (result.owner) setProjectReadIssues(issues => ({...issues, discovery:{owner:result.owner!,
        message:t('project.agent.discoveryReadFailed')}}));
    }
  }, [fetchDiscoverySnapshot, handledAuth]);
  const retryProjectDiscovery = useCallback(() => fetchDiscoverySnapshot().then(applyDiscoverySnapshot),
    [fetchDiscoverySnapshot, applyDiscoverySnapshot]);
  const drawerMenuRef = useRef<HTMLButtonElement | null>(null);
  const recoveryTriggerRef = useRef<HTMLButtonElement | null>(null);
  const recovery = useWorkspaceRecovery(!needToken, handledAuth, setBound);
  const { close: closeRecovery, reset: clearRecoveryOperation, open: recoveryDialogOpen } = recovery;
  const openRecovery = (trigger: HTMLButtonElement | null) => {
    recoveryTriggerRef.current = trigger;
    void recovery.show();
  };

  const staticPreview = usePreviews(current && currentPaneIsPlaceholder ? { ...current, paneId: null } : current);
  const browserStatus = browserEntryStatus([
    ...browser.tabs,
    ...staticPreview.tabs.map((tab) => ({ ...tab, mode: 'static' })),
  ]);
  // Every visible layer registers with the shared Overlay Stack. That stack is the single focus/keyboard
  // ownership signal, so a component-internal Overlay cannot be forgotten in a hand-maintained App list.
  const terminalOverlayOpen = useOverlayActivity();
  const terminalOverlayWasOpenRef = useRef(false);
  const restoreFocusAfterOverlayRef = useRef<FocusOwner | null>(null);
  const chooseKeyboardMode = useCallback((mode: ReturnType<typeof getKeyboardMode>) => {
    setKeyboardMode(mode);
    if (mode === 'desktop' && terminalOverlayOpen) restoreFocusAfterOverlayRef.current = 'terminal';
    setKeyboardModeState(mode);
  }, [terminalOverlayOpen]);
  const chooseTerminalTransport = useCallback((mode: ReturnType<typeof getTerminalTransport>) => {
    setTerminalTransportState(setTerminalTransport(mode));
  }, []);
  const chooseSnapshotInterval = useCallback((intervalMs: ReturnType<typeof getSnapshotInterval>) => {
    setSnapshotIntervalState(setSnapshotInterval(intervalMs));
  }, []);
  useEffect(() => {
    const wasOpen = terminalOverlayWasOpenRef.current;
    if (desktopInput && terminalOverlayOpen) {
      if (!wasOpen) {
        const pointerOwner = focusOwnerAtPointerRef.current;
        const liveOwner = terminalFocusedRef.current
          ? 'terminal'
          : (dockRef.current?.composerFocused?.() ? 'composer' : null);
        restoreFocusAfterOverlayRef.current = liveOwner
          || (Date.now() - pointerOwner.at < 1000 ? pointerOwner.owner : null);
        focusOwnerAtPointerRef.current = { owner: null, at: 0 };
      }
      termRef.current?.blurInput?.();
      dockRef.current?.hideKeyboard?.();
    } else if (desktopInput && wasOpen && restoreFocusAfterOverlayRef.current) {
      const owner = restoreFocusAfterOverlayRef.current;
      restoreFocusAfterOverlayRef.current = null;
      const raf = requestAnimationFrame(() => {
        if (lens !== 'terminal') return;
        if (owner === 'terminal') focusTerminal();
        else dockRef.current?.focusComposer?.();
      });
      terminalOverlayWasOpenRef.current = terminalOverlayOpen;
      return () => cancelAnimationFrame(raf);
    }
    terminalOverlayWasOpenRef.current = terminalOverlayOpen;
    return undefined;
  }, [desktopInput, terminalOverlayOpen, current?.paneId, lens, focusTerminal]);
  useEffect(() => {
    if (!desktopInput || terminalOverlayOpen || lens !== 'terminal' || !current?.paneId) return undefined;
    const onPageKeyDown = (event: KeyboardEvent) => {
      if (!shouldRouteTerminalPageKey(event)) return;
      if (isDraftShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        focusDraft();
        return;
      }
      if (termRef.current?.forwardPageKey?.(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onPageKeyDown, true);
    return () => window.removeEventListener('keydown', onPageKeyDown, true);
  }, [desktopInput, terminalOverlayOpen, lens, current?.paneId, focusDraft]);
  useEffect(() => {
    if (!desktopInput || terminalOverlayOpen || lens !== 'chat' || !current?.paneId) return undefined;
    const onPageKeyDown = (event: KeyboardEvent): void => {
      // Outside an editor, Shift+Enter is the one page-wide way into the chat composer. Once focused,
      // shouldRouteTerminalPageKey returns false and the textarea keeps native Shift+Enter newlines.
      if (!isDraftShortcut(event) || !shouldRouteTerminalPageKey(event)) return;
      const input = document.querySelector<HTMLTextAreaElement>('.chat-composer textarea.cc-text');
      if (!input) return;
      event.preventDefault();
      event.stopPropagation();
      input.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onPageKeyDown, true);
    return () => window.removeEventListener('keydown', onPageKeyDown, true);
  }, [desktopInput, terminalOverlayOpen, lens, current?.paneId]);

  useEffect(() => {
    const onServerVersion = (): void => setServerReloadRequired(true);
    window.addEventListener(SERVER_VERSION_EVENT, onServerVersion);
    return () => window.removeEventListener(SERVER_VERSION_EVENT, onServerVersion);
  }, []);

  // The server version is also checked here for the existing Settings update notice. The response header is
  // observed by the shared request layer, so this request needs no special reload polling.
  useEffect(() => {
    if (needToken) return;
    getServerVersion().then(setUpdateInfo).catch(() => { /* best-effort; no hint on failure */ });
  }, [needToken]);

  // Device logout is an actual server revocation; a network failure must not look like unbinding.
  const logout = useCallback(async () => {
    if (hasDeviceSession()) {
      setLogoutBusy(true);
      setLogoutError('');
      try { await logoutDevice(); }
      catch { setLogoutError(t('auth.logoutError')); setLogoutBusy(false); return; }
      setLogoutBusy(false);
      setLogoutConfirm(false);
    }
    ++sessionSelectionRef.current;++windowSwitchRef.current;
    projectAccessRef.current.ready = false;projectAccessRef.current.terminalReady = false;
    projectAgent.clear();currentRef.current=null;setCurrent(null);
    clearToken();
    clearConversationDraftSends();
    ++projectAdoptionContextRef.current.account;
    projectAdoptionRef.current = null; setProjectAdoption(null);
    clearRecoveryOperation();
    setSettingsOpen(false);
    setBindOpen(false);
    setDrawerOpen(false);
    setCurrent(null);
    setBooting(true);
    navigationCanonicalRef.current = null;
    setNeedToken(true);
  }, [clearRecoveryOperation]);

  usePageScrollLock(); // keyboard-up: stop the browser panning the whole page (see hook) — also keeps inset honest
  const [softKeyboardVisible, setSoftKeyboardVisible] = useState(false);
  const inset = useKeyboardInset(setSoftKeyboardVisible);
  const [workspaceEditor, setWorkspaceEditor] = useState<HTMLElement | null>(null);
  useWorkspaceViewport(workspaceEditor, inset);
  const editingWorkspace = softKeyboardVisible || (workspaceEditor !== null && workspaceEditor === document.activeElement);
  const showServerReloadDialog = serverReloadRequired && !serverReloadDialogDismissed && !editingWorkspace;

  // Hardware Back closes the open overlay (→ one level up) instead of exiting the app.
  // Multi-level tools pop one level at a time instead of closing mid-navigation. FileManager and GitPanel
  // own their stacks; Browser mirrors History→page through the dedicated hook below.
  useBrowserBackStack({
    open: browser.open,
    historyActive: browser.historyActive && !staticPreview.selected,
    switchTab: () => {
      staticPreview.deactivate();
      browser.switchTab('history');
    },
    setOpen: browser.setOpen,
  });
  useBackButton(drawerOpen, () => setDrawerOpen(false));
  useBackButton(inboxOpen, () => setInboxOpen(false));
  useBackButton(usageOpen, () => setUsageOpen(false));
  useBackButton(bindOpen, () => setBindOpen(false));
  useBackButton(newWinOpen||!!projectNewTerminal, closeNewWindow);
  useBackButton(!!projectAddTarget,()=>setProjectAddTarget(null));
  useBackButton(!!projectTerminalMenu, () => {
    if (!projectTerminalBusyRef.current) {
      setProjectTerminalMenu(null);
      setProjectTerminalError(null);
    }
  });
  useBackButton(!!projectTerminalRename, closeProjectTerminalRename);
  useBackButton(!!projectAdoption?.edit&&projectAdoption.edit.kind==='terminal',closeProjectAdoption);
  useBackButton(ideaOpen, () => setIdeaOpen(false));
  useBackButton(!!takeoverTarget, () => setTakeoverTarget(null));
  useBackButton(!!docLinkPrompt || !!localUrlPrompt, () => {
    if (localUrlPrompt) closeLocalUrl(); else setDocLinkPrompt(null);
  });
  useBackButton(settingsOpen, () => setSettingsOpen(false));
  useBackButton(recoveryDialogOpen, closeRecovery);
  useBackButton(showServerReloadDialog,
    () => setServerReloadDialogDismissed(true));
  useBackButton(changelogOpen, () => setChangelogOpen(false));
  // Same for 长按窗口管理 → 重命名 (and the topbar long-press rename, which opens the modal alone).
  useBackButton(!!manageWindow || !!renameTarget, () => {
    if (renameTarget) setRenameTarget(null); else setManageWindow(null);
  });
  useBackButton(!!managePane, closePaneManagement);
  // This page owns a multi-level history stack. Register it in the shared layer order so it can sit
  // above Settings and consume Back/Escape before the parent.
  const notificationHistory = useHistoryLayer(notifInboxOpen, () => {
    notifDepthRef.current = Math.max(0, notifDepthRef.current - 1);
    if (notifDetailRef.current) { setNotifDetailId(null); return; }
    setNotifInboxOpen(false);
  });
  // Inbox multi-level Back (GitPanel pattern — see notifDepthRef above): push the base entry on open, pop one
  // level per Back, close at the base. The handler NEVER pushState()s (Android-WebView-safe). Close-by-button
  // (⌄) sets notifInboxOpen=false → the cleanup unwinds any entries we still own so history stays balanced.
  useEffect(() => {
    if (!notifInboxOpen) return undefined;
    pushNotifHist();                          // base entry for the open list
    return () => {
      if (notifDepthRef.current > 0) { notificationHistory.unwind(notifDepthRef.current); notifDepthRef.current = 0; }
    };
  }, [notifInboxOpen]); // eslint-disable-line react-hooks/exhaustive-deps -- refs/handlers are stable-by-ref
  // Deep-link (SW postMessage / cold boot) targets a specific message: once the list is open (base entry
  // pushed above), drill into it — so history is base-then-drill in order (Back: detail→list→close).
  useEffect(() => {
    if (notifInboxOpen && pendingNotifDetail) {
      openNotifDetail(pendingNotifDetail);
      setPendingNotifDetail(null);
    }
  }, [notifInboxOpen, pendingNotifDetail]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opening the inbox = "seen": advance the top-dot high-water to the newest ts present (covers items that
  // load right after open). Clears the gear / 通知记录 dot even if some messages inside stay unread.
  useEffect(() => {
    const newest = notifItems[0];
    if (notifInboxOpen && newest && newest.ts > notifSeenTs) {
      setNotifSeenTs(newest.ts); setNotifSeenTsState(newest.ts);
    }
  }, [notifInboxOpen, notifItems, notifSeenTs]);
  const sendKey = useCallback((name: string) => {
    const paneId = current?.paneId;
    if (!paneId) return;
    enqueueTerminalKeys(paneId, [name]);
  }, [current?.paneId, enqueueTerminalKeys]);

  // Live command-mode typing (including one committed IME word) is terminal input, not a paste.
  // Keep it on the same queue as named keys so Left/Right cannot overtake adjacent text.
  const sendLiveText = useCallback((text: string) => {
    const paneId = current?.paneId;
    if (!paneId) return;
    enqueueTerminalInput(paneId, text);
  }, [current?.paneId, enqueueTerminalInput]);

  // Open a session: load its windows (prefer remembered → active → first), then that window's
  // panes (prefer remembered → active → first). Writes the session name into the URL hash so
  // the location deep-links back here. Returns false if the session has no windows/panes.
  const prepareSession = useCallback(async (
    session: HostSession,
    target: WorkspaceTarget | null = null,
    { isCancelled = () => false, privateTarget = false, freshTopology, selection }: OpenSessionOptions = {},
  ): Promise<{workspace:CurrentWorkspace;switchEpoch:number} | null> => {
    if (isCancelled() || (!privateTarget && session.projectOwned)) return null;
    const switchEpoch = ++windowSwitchRef.current;
    if (freshTopology && freshTopology.navigationEpoch !== sessionSelectionRef.current) return null;
    let topology = freshTopology?.sessionId === session.id ? freshTopology.rows : await getSessionTopology([session.id], { fresh: true });
    let row = topology.find(candidate => candidate.session.name === session.name);
    if (isCancelled() || switchEpoch !== windowSwitchRef.current) return null;
    // A restarted session can keep its name while receiving a new tmux ID. The
    // scoped response has its roster row but not its windows: resolve it once.
    // Private carriers never accept a replacement under the same name.
    if (row && row.session.id !== session.id) {
      if (privateTarget || row.session.projectOwned) return null;
      session = row.session;
      topology = await getSessionTopology([session.id], { fresh: true });
      row = topology.find(candidate => candidate.session.id === session.id && candidate.session.name === session.name);
    }
    if (!privateTarget && row?.session.projectOwned) return null;
    if (!privateTarget && row) session = row.session;
    const windows = row?.windows.map(hostWindow) || [];
    if (isCancelled() || switchEpoch !== windowSwitchRef.current) return null;
    if (!windows.length || (privateTarget && !windows.some(w => w.id === target?.window))) return null;
    const selectableWindows = session.backend === 'rex' ? windows.filter(window => window.panes > 0) : windows;
    const rememberedWindowId = selection === 'first' ? null : getLastWindow(session.id);
    const selectedWindow = (target?.window && windows.find(window => window.id === target.window))
      || selectableWindows.find(window => window.id === rememberedWindowId) || selectableWindows[0];
    if (!selectedWindow) return null;
    const structuralPanes = selectedWindow.paneList?.map(pane => ({ ...pane }));
    const structuralComplete = !!structuralPanes?.length
      && (!Number.isFinite(selectedWindow.panes) || structuralPanes.length >= selectedWindow.panes);
    let panes = structuralComplete ? structuralPanes! : [];
    if (!panes.length) {
      panes = await getPanes(selectedWindow.id, { fresh: true });
      if (isCancelled() || switchEpoch !== windowSwitchRef.current) return null;
    }
    if (!panes.length || (privateTarget && !panes.some(p => p.id === target?.pane))) return null;
    const paneId = (target?.pane && panes.some((p) => p.id === target.pane))
      ? target.pane
      : selection === 'first' ? panes[0]!.id : pickId(panes, getLastPane(selectedWindow.id));
    const hydratedWindow = { ...selectedWindow, panes: panes.length, paneList: panes.map((pane) => ({ ...pane })) };
    const hydratedWindows = windows.map((window) => window.id === hydratedWindow.id ? hydratedWindow : window);
    return {workspace:{ session: {...session,...(privateTarget?{projectOwned:true}:{})}, windows: hydratedWindows,
      window: hydratedWindow, panes, paneId },switchEpoch};
  }, []);
  const publishSession = useCallback((workspace:CurrentWorkspace,privateTarget=false):void=>{
    const {session,window,panes,paneId}=workspace;
    if(panes.every(pane=>Object.hasOwn(pane,'agent')))prefetchedPanesRef.current.add(panes);
    const previous = currentRef.current;
    if (previous?.session.id !== session.id || previous.window.id !== window.id || previous.paneId !== paneId) {
      setControlsRevision(revision => revision + 1);
    }
    currentRef.current=workspace;setCurrent(workspace);
    if(!privateTarget){
      remember({sessionId:session.id,sessionName:session.name,windowId:window.id,paneId});
      writeSessionHash(session.name);
    }
  },[]);
  const openSession = useCallback(async (session:HostSession,target:WorkspaceTarget|null=null,
    options:OpenSessionOptions={}):Promise<boolean>=>{
    const prepared=await prepareSession(session,target,options);
    if(!prepared || prepared.switchEpoch!==windowSwitchRef.current || options.isCancelled?.())return false;
    publishSession(prepared.workspace,options.privateTarget);
    return true;
  },[prepareSession,publishSession]);

  const roleTarget = projectAgent.runtime?.target;
  const roleSelectionKey = projectAgent.selection?.roleId ? `${projectAgent.selection.projectId}:${projectAgent.selection.roleId}` : null;
  const roleOpenedRef = useRef<string | null>(null);
  const restartChatOwner = useRef<string | null>(null);
  const roleOpenFailures = useRef({ key: '', count: 0 });
  const [roleOpenRetry, setRoleOpenRetry] = useState(0);
  // A rejected explicit terminal target leaves the original project selected. Restart only that
  // still-current role's cancelled opening; a late failure must not interrupt a newer navigation.
  const resumeProjectOpening=useCallback((epoch:number):void=>{
    if(epoch===sessionSelectionRef.current && perspectiveRef.current==='project' && projectSelectionRef.current?.roleId)
      setRoleOpenRetry(value=>value+1);
  },[]);
  useEffect(()=>{
    const opened=roleTarget ? `${roleSelectionKey}:${projectAgent.runtime?.operationId}:${roleTarget.paneId}` : null;
    // A prepared role/workspace is published in one batch. Do not tear that fresh Surface down again.
    if(opened && roleOpenedRef.current===opened)return;
    roleOpenedRef.current=null;
    if(projectAgent.selection){++windowSwitchRef.current;currentRef.current=null;setCurrent(null);}
  },[projectAgent.selection?.projectId,projectAgent.selection?.roleId]);
  useEffect(() => {
    if (needToken || !roleSelectionKey || perspectiveRef.current!=='project') { roleOpenedRef.current = null; return; }
    setBooting(false);
    const navigationEpoch=sessionSelectionRef.current;
    if (!roleTarget) return;
    const openingOwner = projectOpeningOwnerRef.current;
    const key = `${roleSelectionKey}:${projectAgent.runtime?.operationId}:${roleTarget.paneId}`;
    if (roleOpenedRef.current === key) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const retry = () => {
      if (cancelled || navigationEpoch !== sessionSelectionRef.current || perspectiveRef.current !== 'project') return;
      if (document.hidden) {
        document.addEventListener('visibilitychange', retry, { once: true });
      } else setRoleOpenRetry(value => value + 1);
    };
    const cleanup = () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', retry);
    };
    if (document.hidden) { retry(); return cleanup; }
    const scheduleRetry = () => {
      if (cancelled) return;
      if (roleOpenFailures.current.key !== key) roleOpenFailures.current = { key, count: 0 };
      const failures = ++roleOpenFailures.current.count;
      timer = setTimeout(retry, failures === 1 ? 2000 : backoffDelay(failures, { base: 2000 }));
    };
    void openSession({id:roleTarget.sessionId,name:roleTarget.sessionName},
      {window:roleTarget.windowId,pane:roleTarget.paneId}, {privateTarget: true, isCancelled: () => cancelled || navigationEpoch!==sessionSelectionRef.current || perspectiveRef.current!=='project' || !projectSelectionRef.current})
      .then(opened => { if(opened && !cancelled && navigationEpoch===sessionSelectionRef.current) {
        roleOpenFailures.current.count = 0;
        roleOpenedRef.current=key;setProjectTopologyHealthy(true);
        const selected = projectSelectionRef.current;
        const owner = selected?.roleId ? projectReadOwner(selected, navigationEpoch) : null;
        setProjectReadIssues(issues => issues.topology?.owner === owner ? {...issues,topology:null} : issues);
        setProjectOpeningError(previous => previous?.key === openingOwner ? null : previous);
        const saved = localStorage.getItem('tw_lens_' + roleTarget.paneId);
        // A replacement can reuse a pane ID with an unrelated saved terminal preference.
        const returningToChat = restartChatOwner.current === projectSurfaceNavigationKey;
        restartChatOwner.current = null;
        const value = !returningToChat && saved === 'terminal' ? 'terminal' : 'chat';
        setLensSelection(previous => !returningToChat && previous.paneId === roleTarget.paneId
          ? previous : {paneId:roleTarget.paneId,value});
        if (saved !== value) localStorage.setItem('tw_lens_' + roleTarget.paneId, value);
      } else scheduleRetry(); })
      .catch(error => {
        if(cancelled || navigationEpoch!==sessionSelectionRef.current || handledAuth(error))return;
        setProjectOpeningError({
          key: openingOwner,
          message: workspaceNavigationMessage(error, t('project.restoreFailed')),
          retry: () => {
            if (navigationEpoch !== sessionSelectionRef.current || projectOpeningOwnerRef.current !== openingOwner) return;
            setProjectOpeningError(null);setRoleOpenRetry(value=>value+1);
          },
        });
        scheduleRetry();
      });
    return cleanup;
  }, [needToken,roleSelectionKey, projectAgent.runtime?.operationId, roleTarget?.sessionId, roleTarget?.sessionName, roleTarget?.windowId, roleTarget?.paneId, roleOpenRetry, openSession, handledAuth]);

  // A phone can keep its React tree alive while the host or tmux restarts. tmux then recreates every
  // session/window/pane id, so retrying the old pane forever can never recover. A precise 404 from the
  // topology routes means the target is gone (not merely offline): resolve the same pinned session by
  // name and reopen it against the new ids. Coalesce the 5s poll and mobile foreground bursts, and cancel
  // if the user navigates elsewhere while discovery is in flight.
  const recoverCurrentTopology = useCallback((error: unknown): void => {
    navigationIdentitySourceReadyRef.current = false;
    navigationCanonicalRef.current = null;
    setNavigationIdentitySourceRevision(revision => revision + 1);
    if (handledAuth(error)) return;
    if (perspectiveRef.current==='project') {
      setProjectTopologyHealthy(false);
      const selected = projectSelectionRef.current;
      if (selected?.roleId || selected?.terminalId) {
        const owner = projectReadOwner(selected, sessionSelectionRef.current);
        setProjectReadIssues(issues => ({...issues, topology:{owner,
          message:t('project.agent.topologyReadFailed')}}));
      }
      // The project runtime loop independently checks its target. A failed
      // layout poll must not also trigger a second, forced runtime read.
      return;
    }
    if (!(error instanceof ApiError) || (error.status !== 404 && error.code !== 'REX_RESTARTED') || topologyRecoveryRef.current) return;
    const expected = currentRef.current;
    if (!expected) return;
    const navigationEpoch=sessionSelectionRef.current;
    const cancelled=()=>navigationEpoch!==sessionSelectionRef.current || perspectiveRef.current!=='session'
      || currentRef.current?.session.id!==expected.session.id || currentRef.current?.window.id!==expected.window.id;
    const recovery = (async () => {
      try {
        const sessions = await sessionCandidates([expected.session.name]);
        if(cancelled())return;
        const replacement = sessions.find((session) => session.name === expected.session.name);
        if (!replacement) {
          // An empty list is normal while tmux/workspace recovery is still starting. Keep the old target
          // so the next poll retries instead of stranding the user on a non-retrying empty screen.
          if (sessions.length) {
            setCurrent((value) => (value?.session.name === expected.session.name
              && value.window.id === expected.window.id ? null : value));
          }
          return;
        }
        await openSession(replacement, null, {
          isCancelled: cancelled,
        });
      } catch (recoveryError) {
        handledAuth(recoveryError);
      }
    })().finally(() => {
      if (topologyRecoveryRef.current === recovery) topologyRecoveryRef.current = null;
    });
    topologyRecoveryRef.current = recovery;
  }, [handledAuth, openSession]);

  // Switch to another window within the current session (its active pane). Session/hash unchanged.
  // Keep the old workspace mounted until the fresh pane snapshot is ready, then publish Window + panes
  // together. A topology gap must never expose a pane-less/one-pane intermediate state to WindowBar.
  const selectWindow = useCallback(async (sourceWindow: WorkspaceWindow): Promise<string | null | undefined> => {
    const window = hostWindow(sourceWindow);
    const currentSession = currentRef.current;
    if (!currentSession) return null;
    if (window.id !== currentSession.window.id) rexPaneManagementReadRef.current = null;
    const bindingOwner=bindingRetryOwnerRef.current;
    if(bindingOwner?.isOwner())setSessionLoading(false);
    navigationRetryRef.current=null;setNavigationError(null);
    invalidateProjectTarget();
    const switchEpoch = ++windowSwitchRef.current;
    const rememberedPaneId = getLastPane(window.id);
    const structuralPanes = window.paneList?.map((pane) => ({ ...pane })) as HostPane[] | undefined;
    // The pane route is intentionally fresh on an explicit WindowBar click. The previous outline only
    // hints at the target; its confirmed identity may survive in navigation after the fresh structure arrives.
    const initialPaneId = (structuralPanes?.find((pane) => pane.id === rememberedPaneId)?.id)
      || structuralPanes?.find((pane) => pane.active)?.id
      || window.activePaneId
      || structuralPanes?.[0]?.id
      || rememberedPaneId
      || '';
    const selectionRequest = getSelectionPanes(window.id, rememberedPaneId, initialPaneId);
    const paneRequest = selectionRequest.then(result => result.panes);
    paneRequestsRef.current.set(window.id, paneRequest);
    pendingWindowPaneRef.current = { windowId: window.id, initialPaneId, rememberedPaneId, request: paneRequest };
    try {
      const panes = await paneRequest;
      const { structural } = await selectionRequest;
      if (switchEpoch !== windowSwitchRef.current) return null;
      // An empty response means the target no longer has a usable pane. Keep the previous complete
      // workspace mounted; a non-empty /panes response is the authoritative snapshot for this window.
      if (!panes.length) {
        reportNavigationError(null, t('app.workspaceTargetUnavailable'));
        return null;
      }
      const paneId = pickSelectionPane(panes, rememberedPaneId);
      if (pendingWindowPaneRef.current?.windowId === window.id
        && pendingWindowPaneRef.current.request === paneRequest) pendingWindowPaneRef.current = null;
      // If the topology poll starts after this request settles, let it consume the same result instead
      // of issuing a second lookup between the switch commit and its first tick.
      const latest = currentRef.current;
      // The WindowBar row can come from a topology snapshot that has not been published into `current`
      // yet. The switch epoch and session identity already reject late work from another navigation; do
      // not discard a valid explicit click merely because the local window list is one poll behind.
      if (!latest || latest.session.id !== currentSession.session.id) return null;
      prefetchedPanesRef.current.add(panes);
      // Wake identity enrichment even when this is a reselect of the current window.
      if (panes.some(pane => pane.agentIdentityPending)) setTopologyRefreshRevision(revision => revision + 1);
      if (latest.window.id !== window.id || latest.paneId !== paneId) setControlsRevision((revision) => revision + 1);
      setCurrent((c) => {
        if (!c || c.session.id !== currentSession.session.id) return c;
        const previous = c.windows.find(item => item.id === window.id)?.paneList ?? window.paneList;
        const hydratedWindow = { ...window, panes: panes.length,
          paneList: structural ? selectionNavigationPanes(previous, panes) : panes };
        const windows = c.windows.map((item) => item.id === window.id ? hydratedWindow : item);
        return { ...c, windows, window: hydratedWindow, panes, paneId, navigationIdentityFromStructure: structural };
      });
      if(!currentSession.session.projectOwned && perspectiveRef.current==='session')
        remember({ sessionId: currentSession.session.id, sessionName: currentSession.session.name, windowId: window.id, paneId });
      return paneId; // callers (管理分屏) need the now-current pane to open its manage sheet
    } catch (e) {
      if (switchEpoch === windowSwitchRef.current && currentRef.current?.session.id === currentSession.session.id)
        reportNavigationError(e);
      return null;
    } finally {
      if (pendingWindowPaneRef.current?.windowId === window.id
        && pendingWindowPaneRef.current.request === paneRequest) pendingWindowPaneRef.current = null;
      if (paneRequestsRef.current.get(window.id) === paneRequest) paneRequestsRef.current.delete(window.id);
    }
  }, [reportNavigationError, invalidateProjectTarget]);

  // Create a new window in the selected Session (in the selected pane's dir, see POST /windows),
  // with an optional name. A Drawer Session plus can target a background Session, so only publish the
  // new workspace when that target is still the visible Session; creating it must not navigate merely
  // because the plus was tapped. Generic errors propagate so the modal re-enables its button.
  const createNewWindow = useCallback(async (name: string, cwd?: string, cmd?: Startup): Promise<void> => {
    const target = newWindowTarget;
    const generation = newWindowGenerationRef.current;
    const navigationEpoch = sessionSelectionRef.current;
    const windowEpoch = windowSwitchRef.current;
    const session = target?.session ?? current?.session;
    const paneId = target ? target.paneId : current?.paneId;
    if (!session || (!paneId && terminalSessionBackend(session) !== 'rex'))
      throw new Error(t('app.workspaceTargetUnavailable'));
    const sessionId = session.id;
    const rex = terminalSessionBackend(session) === 'rex';
    const isCurrentForm = () => newWindowTargetRef.current === target && !projectNewTerminalRef.current;
    let created;
    try {
      created = await createWindow(sessionId, paneId, name || undefined, cwd, cmd);
    } catch (error) {
      if (handledAuth(error) || !isCurrentForm()) return;
      throw error;
    }
    // A successful POST consumes the form. A failed readback must never offer another create.
    const ownsForm = isCurrentForm();
    if (ownsForm) closeNewWindow();
    setDrawerWindowOrderVersion((version) => version + 1);
    const ownsSelection = () => ownsForm && generation === newWindowGenerationRef.current
      && navigationEpoch === sessionSelectionRef.current && windowEpoch === windowSwitchRef.current;
    if (!ownsSelection()) return;
    if (created.startupUnconfirmed) toast.warning(t('app.windowStartupUnconfirmed'));
    try {
      const windows = await getWindows(sessionId, { fresh: true });
      if (!ownsSelection()) return;
      const window = windows.find((w) => w.id === created.id);
      const panes = window ? await getPanes(window.id, { fresh: true }) : [];
      if (!ownsSelection()) return;
      if (!window || !panes.length) {
        toast.warning(t('app.windowCreatedUnavailable'));
        return;
      }
      const newPaneId = pickId(panes, getLastPane(window.id));
      const targetIsCurrent = currentRef.current?.session.id === sessionId;
      if (targetIsCurrent) {
        setCurrent((c) => {
          if (c?.session.id !== sessionId) return c;
          const workspace = rex ? withNavigationWindows(c, windows) : { ...c, windows };
          return { ...workspace, window, panes, paneId: newPaneId, navigationIdentityFromStructure: false };
        });
      }
      if (!session.projectOwned && perspectiveRef.current === 'session')
        remember({ sessionId, sessionName: session.name, windowId: window.id, paneId: newPaneId });
      if (targetIsCurrent) termRef.current?.wake?.();
    } catch (e) {
      if (!handledAuth(e) && ownsSelection()) toast.warning(t('app.windowCreatedUnavailable'));
    }
  }, [current, newWindowTarget, closeNewWindow, handledAuth, toast]);

  // A confirmed mutation is final even when the following refresh fails.
  const windowRefreshFailed = useCallback((error: unknown) => {
    if (!handledAuth(error)) toast.warning(t('app.windowRefreshFailed'));
    return null;
  }, [handledAuth, toast]);
  const unbinding = useToast();
  const sessionDeletion = useToast();
  const windowDeletion = useToast();
  const paneClosure = useToast();
  const forgetDeletedSession = useCallback((name: string, feedback: ReturnType<typeof useToast>, message: string) => {
    try {
      setBound(removeBoundSession(name));
      void reportBound();
    } catch {
      setBound(items => items.filter(item => item !== name));
      feedback.warning(t('app.bindingNotSaved'));
      return;
    }
    feedback.success(message);
  }, []);

  const migrateWindowIdeas = useCallback((move: () => void) => {
    try { move(); }
    catch { toast.warning(t('app.windowIdeasNotMoved')); }
  }, [toast]);

  // Rename the open session or a window. tmux rename is a shared, global change — the PC follows
  // (same family as the opt-in 适配宽度 resize). For a session we also migrate the local name pin +
  // recent history (the session id is unchanged, so tw_win survives) and update the URL hash.
  // onSubmit throws a user-facing message so RenameModal can show it inline and re-enable.
  const submitRename = useCallback(async (newName: string): Promise<void> => {
    const target = renameTarget;
    if (!target) return;
    if (target.kind === 'session') {
      try {
        if (target.expected) await renameSession(target.id, newName, target.expected);
        else await renameSession(target.id, newName);
      } catch (e) {
        if (handledAuth(e)) throw e;
        if (e instanceof ApiError && e.status === 412) throw new Error(t('app.workspaceSessionGone'));
        if (e instanceof ApiError && e.status === 409 && (target.backend !== 'rex' || e.code === 'REX_SESSION_EXISTS' || e.code === 'REX_SESSION_CREATING')) {
          throw new Error(t('app.nameExists'));
        }
        throw new Error(t('app.renameFailed'));
      }
      if (target.backend === 'rex') {
        setCurrent((c) => (c?.session.id === target.id
          ? { ...c, session: { ...c.session, displayName: newName } } : c));
        setDrawerWindowOrderVersion((version) => version + 1);
      } else {
        try { setBound(renameBoundSession(target.name, newName)); void reportBound(); }
        catch {
          setBound(items => items.map(item => item === target.name ? newName : item));
          toast.warning(t('app.bindingNotSaved'));
        }
        if (perspectiveRef.current === 'session' && currentRef.current?.session.id === target.id) writeSessionHash(newName);
        setCurrent((c) => (c?.session.id === target.id ? { ...c, session: { ...c.session, name: newName } } : c));
      }
    } else {
      try {
        await renameWindow(target.id, newName);
      } catch (e) {
        if (handledAuth(e)) throw e;
        throw new Error(t('app.renameFailed'));
      }
      setRenameTarget(current=>current===target?null:current);
      setDrawerWindowOrderVersion((version) => version + 1);
      const sessionId = target.sessionId ?? current?.session?.id;
      const sessionName = target.sessionName ?? current?.session?.name;
      if (!sessionName || !sessionId) return;
      const rex = isRexWindowAddress(target.id);
      if (!rex) migrateWindowIdeas(() => renameWindowIdeas(sessionName, target.name || target.id, newName));
      const windows = await getWindows(sessionId, { fresh: true }).catch(windowRefreshFailed);
      if (!windows) return;
      if (rex) {
        migrateWindowIdeas(() => migrateRexWindowIdeas(sessionName,
          windows.map(window => window.id === target.id ? { ...window, name: target.name } : window), legacyRexWindowIdeaName(target)));
      }
      if (currentRef.current?.session?.id === sessionId) {
        setCurrent((c) => (c && c.session.id === sessionId
          ? withNavigationWindows(c, windows) : c));
      }
      return;
    }
    setRenameTarget(current=>current===target?null:current);
  }, [renameTarget, current, handledAuth, toast, windowRefreshFailed, migrateWindowIdeas]);

  // Delete the long-pressed window. Deleting the session's ONLY window takes the whole session down
  // with it (the menu warns about this first) — so we drop the now-dead device pin and fall back to
  // the empty state, mirroring unbind. Otherwise: if we deleted the OPEN window, jump to tmux's
  // now-active window (else the first); otherwise just drop it from the list.
  const deleteManagedWindow = useCallback(async (lastWindow: boolean) => {
    const w = manageWindow;
    const session = current?.session;
    const expected = w?.manageSession;
    if (!w || !expected) return;
    const { id: sessionId, name: sessionName } = expected;
    windowDeletion.dismiss();
    const rex = isRexWindowAddress(w.id);
    const navigationEpoch = sessionSelectionRef.current;
    const windowEpoch = windowSwitchRef.current;
    const ownsMenu = (existing: HostWindow | null) => existing?.managementOwner === w.managementOwner && existing?.id === w.id;
    try {
      if (rex) await deleteWindow(w.id, lastWindow ? 'session' : 'window');
      else await deleteWindow(w.id, lastWindow ? 'session' : 'window', expected);
    } catch (error) {
      if (handledAuth(error)) return;
      if (rex && error instanceof ApiError && error.code === 'REX_TOPOLOGY_CHANGED') {
        setDrawerWindowOrderVersion(version => version + 1);
        try {
          const windows = (await getWindows(sessionId, { fresh: true })).map(hostWindow);
          const fresh = windows.find(candidate => candidate.id === w.id);
          setCurrent(existing => existing?.session.id === sessionId ? withNavigationWindows(existing, windows) : existing);
          setManageWindow(existing => ownsMenu(existing)
            ? fresh ? { ...managedWindow(fresh, expected, windows, w.managementOwner),
              manageError: t('app.windowScopeChanged') } : null
            : existing);
          return;
        } catch (refreshError) {
          if (handledAuth(refreshError)) return;
        }
      }
      if (error instanceof ApiError && error.code === 'TMUX_TOPOLOGY_CHANGED') {
        setDrawerWindowOrderVersion(version => version + 1);
        windowDeletion.warning(t('app.windowTargetChanged'));
      } else if (error instanceof ApiError && error.code === 'TMUX_WINDOW_LINKED') {
        windowDeletion.warning(t('app.windowLinked'));
      } else windowDeletion.error(t('app.deleteFailed'));
      setManageWindow(existing => ownsMenu(existing) ? null : existing);
      return;
    }
    setManageWindow(existing => ownsMenu(existing) ? null : existing);
    setDrawerWindowOrderVersion(version => version + 1);
    const refreshFailed = (error: unknown) => {
      if (!handledAuth(error)) windowDeletion.warning(t('app.windowRefreshFailed'));
      return null;
    };
    // tmux only confirms kill-window. Recheck the complete roster and this session's
    // windows once, since another client can open a window while the menu is up.
    let remaining;
    if (lastWindow) {
      if (!rex) {
        const rows = await getSessionTopology([sessionId], { fresh: true }).catch(refreshFailed);
        if (!rows) return;
        const row = rows.find(item => item.session.id === sessionId || item.session.name === sessionName);
        if (row) {
          if (row.session.id !== sessionId || row.session.name !== sessionName || row.session.projectOwned) {
            windowDeletion.warning(t('app.windowRefreshFailed'));
            return;
          }
          remaining = row.windows;
        }
      }
      if (!remaining) {
        forgetDeletedSession(sessionName, windowDeletion, t('app.lastWindowDeleted'));
        if (navigationEpoch === sessionSelectionRef.current)
          setCurrent(c => c?.session.id === sessionId ? null : c);
        return;
      }
    }
    const windows = remaining ?? await getWindows(sessionId, { fresh: true }).catch(refreshFailed);
    if (!windows || navigationEpoch !== sessionSelectionRef.current) return;
    if (!windows.length || windows.some(window => window.id === w.id)) {
      windowDeletion.warning(t('app.windowRefreshFailed'));
      return;
    }
    const active = currentRef.current;
    if (active?.session.id === sessionId && w.id === active.window.id) {
      const next = windows.find(x => x.active && (!rex || x.panes > 0)) ?? windows.find(x => !rex || x.panes > 0);
      if (!next) {
        if (rex && windowEpoch === windowSwitchRef.current) {
          setCurrent(existing => existing?.session.id === sessionId && existing.window.id === w.id ? null : existing);
        }
        windowDeletion.success(t('app.windowDeleted'));
        return;
      }
      const panes = next.paneList?.length && next.paneList.length >= next.panes
        ? next.paneList : await getPanes(next.id, { fresh: true }).catch(refreshFailed);
      if (!panes || navigationEpoch !== sessionSelectionRef.current || windowEpoch !== windowSwitchRef.current) return;
      if (!panes.length) {
        windowDeletion.warning(t('app.windowRefreshFailed'));
        return;
      }
      const paneId = pickId(panes, getLastPane(next.id));
      setCurrent((c) => {
        if (c?.session.id !== sessionId) return c;
        const workspace = rex ? withNavigationWindows(c, windows) : { ...c, windows };
        return { ...workspace, window: next, panes, paneId, navigationIdentityFromStructure: false };
      });
      if(!session?.projectOwned && perspectiveRef.current==='session')
        remember({ sessionId, sessionName, windowId: next.id, paneId });
    } else if (session?.id === sessionId) {
      setCurrent((c) => (c && c.session.id === sessionId ? withNavigationWindows(c, windows) : c));
    }
    windowDeletion.success(t('app.windowDeleted'));
  }, [manageWindow, current, handledAuth, windowDeletion, forgetDeletedSession]);

  // Nudge the long-pressed window one slot left/right by swapping it with its neighbour. tmux window
  // index is shared, so the PC's order follows (same opt-in family as 适配宽度). The sheet stays open —
  // manageWindow re-points at the refreshed window so positions can be nudged repeatedly; it closes
  // only if the window vanished (e.g. killed on the PC). The open pane/window is unchanged: swap only
  // reorders, and the active highlight follows the window id.
  const moveManagedWindow = useCallback(async (dir: 'left' | 'right') => {
    const w = manageWindow;
    const sessionId = w?.manageSession?.id ?? current?.session?.id;
    const sessionName = w?.manageSession?.name ?? current?.session?.name;
    const targetWindows = w?.manageSessionWindows
      ?? (current?.session?.id === sessionId ? current?.windows : undefined)
      ?? [];
    if (!w || !sessionId) return;
    const target = moveTarget(targetWindows, w.id, dir);
    if (!target) return; // at the edge — the button is disabled anyway
    try {
      await swapWindows(w.id, target.id);
      const windows = await getWindows(sessionId, { fresh: true }).catch(windowRefreshFailed);
      if (!windows) { setManageWindow(null); return; }
      if (current?.session?.id === sessionId) {
        setCurrent((c) => (c && c.session.id === sessionId
          ? withNavigationWindows(c, windows) : c));
      }
      const fresh = windows.find((x) => x.id === w.id);
      setManageWindow(fresh && sessionName
        ? managedWindow(hostWindow(fresh), w.manageSession ?? { id: sessionId, name: sessionName }, windows.map(hostWindow))
        : null); // refresh in place (or close if gone)
      setDrawerWindowOrderVersion((version) => version + 1);
    } catch (e) {
      if (handledAuth(e)) { setManageWindow(null); return; }
      toast.error(t('app.moveFailed'));
      setManageWindow(null);
    }
  }, [manageWindow, current, handledAuth, toast, windowRefreshFailed]);

  // Short-tap the topbar session name → open the drawer; long-press still renames it. The shared
  // gesture helper swallows the synthetic click after a long-press so the two actions cannot chain.
  const sessionNameLongPress = useLongPress<HTMLButtonElement>(() => {
    if (current?.session && terminalCapabilities.manage) setRenameTarget(sessionRenameTarget(current.session));
  });

  // Drawer rows carry a session/window outline, but their paneList can be a transient topology gap.
  // Resolve the selected Window's fresh pane snapshot first, then publish Session + Window + panes in
  // one state commit. Until that succeeds the previous complete workspace remains on screen.
  const selectCachedSession = useCallback(async (selection: DrawerSelection, requireBound=false): Promise<boolean> => {
    const session = selection.session;
    if(session.projectOwned)return false;
    const selectionEpoch=beginNavigation('session');setSessionLoading(false);
    const pending={name:session.name,epoch:selectionEpoch};
    if(requireBound)pendingDrawerSelectionRef.current=pending;
    const selectable=()=>!requireBound || getBoundSessions().includes(session.name);
    if(!selectable())return false;
    const retry=()=>{if(selectable())void selectCachedSession(selection,requireBound);};
    navigationRetryRef.current=retry;
    if(requireBound)bindingRetryOwnerRef.current={name:session.name,retry,isOwner:()=>selectionEpoch===sessionSelectionRef.current};
    const windows = selection.windows.map(hostWindow);
    const selectedWindow = windows.find((candidate) => candidate.id === selection.window.id);
    if (!selectedWindow || !windows.length) return false;
    // Invalidate a slower name-only selection that may still be resolving getSessions. Its
    // openSession call observes this epoch and must not overwrite the row the user just chose.
    // A cached same-window tap is still a user navigation decision. Invalidate any older WindowBar
    // request before taking the fast path, so a late response cannot jump back to the previous target.
    ++windowSwitchRef.current;
    pendingWindowPaneRef.current = null;
    setDrawerRevealRevision((revision) => revision + 1);

    const loadAndCommit = async (): Promise<boolean> => {
      const switchEpoch = ++windowSwitchRef.current;
      const rememberedPaneId = getLastPane(selectedWindow.id);
      const preferredPaneId = selection.paneId || rememberedPaneId;
      const selectionRequest = getSelectionPanes(selectedWindow.id, rememberedPaneId,
        preferredPaneId || selectedWindow.activePaneId || selectedWindow.paneList?.[0]?.id || '', selection.paneId);
      const paneRequest = selectionRequest.then(result => result.panes);
      paneRequestsRef.current.set(selectedWindow.id, paneRequest);
      pendingWindowPaneRef.current = {
        windowId: selectedWindow.id,
        initialPaneId: preferredPaneId || selectedWindow.activePaneId || '',
        rememberedPaneId,
        request: paneRequest,
      };
      setSessionLoading(true);
      try {
        const panes = await paneRequest;
        const { structural } = await selectionRequest;
        if (switchEpoch !== windowSwitchRef.current || selectionEpoch !== sessionSelectionRef.current || !selectable()) return false;
        // An empty response means the target no longer has a usable pane. Keep the previous complete
        // workspace mounted; a non-empty /panes response is the authoritative snapshot for this window.
        if (!panes.length) return false;
        const paneId = pickSelectionPane(panes, rememberedPaneId, selection.paneId);
        // The request is authoritative for the next topology poll, so consume it instead of issuing a
        // duplicate lookup after the current Window id changes.
        prefetchedPanesRef.current.add(panes);
        // Wake identity enrichment even when this is a reselect of the current window.
        if (panes.some(pane => pane.agentIdentityPending)) setTopologyRefreshRevision(revision => revision + 1);
        setControlsRevision((revision) => revision + 1);
        setCurrent((current) => {
          // A different Session is the intended result of a drawer selection. Only discard this
          // commit when a newer selection/window switch has superseded the request while it awaited panes.
          if (selectionEpoch !== sessionSelectionRef.current || switchEpoch !== windowSwitchRef.current || !selectable()) {
            return current;
          }
          const outline = current?.session.id === session.id
            ? current.windows.find(item => item.id === selectedWindow.id)?.paneList : undefined;
          const cached = selection.panes ?? selectedWindow.paneList;
          // App's explicit identity/pending wins; a structural outline can borrow the Drawer's
          // confirmed fields, but only for the same pane and command.
          const previous = outline ? mergePaneAgents(cached?.filter(old => outline.some(pane =>
            pane.id === old.id && pane.command === old.command)), outline) : cached;
          const hydratedWindow = { ...selectedWindow, panes: panes.length,
            paneList: structural ? selectionNavigationPanes(previous, panes) : panes };
          const hydratedWindows = windows.map(item => item.id === hydratedWindow.id ? hydratedWindow : item);
          return { session, windows: hydratedWindows, window: hydratedWindow, panes, paneId, navigationIdentityFromStructure: structural };
        });
        writeSessionHash(session.name);
        remember({ sessionId: session.id, sessionName: session.name, windowId: selectedWindow.id, paneId });
        return true;
      } catch (error) {
        if(switchEpoch===windowSwitchRef.current && selectionEpoch===sessionSelectionRef.current && selectable())reportNavigationError(error);
        return false;
      } finally {
        if (pendingWindowPaneRef.current?.windowId === selectedWindow.id
          && pendingWindowPaneRef.current.request === paneRequest) pendingWindowPaneRef.current = null;
        if (paneRequestsRef.current.get(selectedWindow.id) === paneRequest) paneRequestsRef.current.delete(selectedWindow.id);
        if(pendingDrawerSelectionRef.current===pending)pendingDrawerSelectionRef.current=null;
        if (selectionEpoch === sessionSelectionRef.current) setSessionLoading(false);
      }
    };

    const existing = currentRef.current;
    if (existing?.session.id === session.id
      && existing.window.id === selectedWindow.id
      && existing.panes.length > 0) {
      // Re-tapping the visible Window is a no-op, unless an Inbox deep-link names another pane in
      // that same window. A stale deep-link is resolved below without clearing the current snapshot.
      const requestedPane = selection.paneId || '';
      if (requestedPane && requestedPane !== existing.paneId) {
        if (existing.panes.some((pane) => pane.id === requestedPane)) {
          setControlsRevision((revision) => revision + 1);
          setCurrent((current) => (current && current.session.id === session.id && current.window.id === selectedWindow.id
            ? { ...current, paneId: requestedPane, navigationIdentityFromStructure: false } : current));
          remember({ sessionId: session.id, sessionName:session.name, windowId: selectedWindow.id, paneId: requestedPane });
        } else {
          // Fall through to one fresh lookup. Do not publish the requested id with an empty pane list:
          // that intermediate state is what caused the WindowBar to render twice.
          return await loadAndCommit();
        }
      }
      if(pendingDrawerSelectionRef.current===pending)pendingDrawerSelectionRef.current=null;
      setSessionLoading(false);
      return true;
    }

    return await loadAndCommit();
  }, [reportNavigationError,beginNavigation]);

  // Explicit targets may name unbound sessions. Resolve the live target without changing device bindings.
  const selectSession = useCallback(async (name: string, windowId?: string, paneId?:string, selection?: 'first'): Promise<boolean> => {
    if(selection === 'first' && !getBoundSessions().includes(name))return false;
    const epoch=beginNavigation();
    let windowEpoch=windowSwitchRef.current;
    const binding = selection === 'first' ? {name,epoch} : null;
    if(binding)pendingDrawerSelectionRef.current=binding;
    const cancelled=()=>epoch!==sessionSelectionRef.current || windowEpoch!==windowSwitchRef.current
      || (binding!==null && (pendingDrawerSelectionRef.current!==binding || !getBoundSessions().includes(name)));
    const retry=()=>{
      if(selection === 'first' && !getBoundSessions().includes(name)){
        if(navigationRetryRef.current===retry && epoch===sessionSelectionRef.current && windowEpoch===windowSwitchRef.current){navigationRetryRef.current=null;setNavigationError(null);}
        return;
      }
      void selectSession(name,windowId,paneId,selection);
    };
    navigationRetryRef.current=retry;
    if (binding || getBoundSessions().includes(name)) {
      bindingRetryOwnerRef.current={name,retry,isOwner:()=>epoch===sessionSelectionRef.current && windowEpoch===windowSwitchRef.current};
    }
    const failed = (error: unknown) => {
      if (binding) setBindToast(null);
      reportNavigationError(error, binding ? t('app.boundOpenFailed') : t('app.workspaceOpenFailed'));
      return false;
    };
    setSessionLoading(true);
    try {
      const session=(await sessionCandidates([name])).find(row=>row.name===name);
      if(cancelled())return false;
      if(!session || session.projectOwned) {
        if (binding) setBindToast(null);
        reportNavigationError(null,t('app.workspaceSessionGone'));
        return false;
      }
      activatePerspective('session');
      const opening=openSession(session,{window:windowId??null,pane:paneId??null},{isCancelled:cancelled,...(selection?{selection}:{})});
      // prepareSession synchronously claims its own switch revision before its first await.
      windowEpoch=windowSwitchRef.current;
      const opened=await opening;
      if(cancelled())return false;
      if(!opened) return failed(null);
      setDrawerOpen(false);return true;
    }catch(error){
      if(!cancelled())return failed(error);
      return false;
    }finally{
      if(binding && pendingDrawerSelectionRef.current===binding)pendingDrawerSelectionRef.current=null;
      if(epoch===sessionSelectionRef.current && (!binding || windowEpoch===windowSwitchRef.current))setSessionLoading(false);
      resumeProjectOpening(epoch);
    }
  }, [beginNavigation,activatePerspective,openSession,reportNavigationError,resumeProjectOpening,setBindToast]);

  const openNewWindowForSession = useCallback(async (name: string): Promise<void> => {
    try {
      const workspace = currentRef.current;
      const session = workspace?.session.name === name
        ? workspace.session
        : (await sessionCandidates([name])).find((candidate) => candidate.name === name);
      if (!session || session.projectOwned) return toast.error(t('app.workspaceTargetUnavailable'));

      let paneId = workspace?.session.id === session.id ? workspace.paneId : undefined;
      let source = workspace?.session.id === session.id ? workspace.panes.find(pane => pane.id === paneId) : undefined;
      if (!paneId) {
        const topology = await getSessionTopology([session.id], { fresh: true });
        const row = topology.find(candidate => candidate.session.id === session.id && candidate.session.name === name);
        if (!row || row.session.projectOwned) return toast.error(t('app.workspaceTargetUnavailable'));
        const targetWindow = row.windows.find(window => window.active && window.panes > 0)
          ?? row.windows.find(window => window.panes > 0);
        if (targetWindow) {
          const structuralPanes = targetWindow.paneList || [];
          const panes = structuralPanes.length >= targetWindow.panes
            ? structuralPanes
            : await getPanes(targetWindow.id, { fresh: true });
          const rememberedPaneId = getLastPane(targetWindow.id);
          source = panes.find(pane => pane.id === rememberedPaneId)
            ?? panes.find(pane => pane.active)
            ?? panes.find(pane => pane.id === targetWindow.activePaneId)
            ?? panes[0];
          paneId = source?.id;
        }
      }
      if (!paneId && terminalSessionBackend(session) !== 'rex') return toast.error(t('app.workspaceTargetUnavailable'));
      openNewWindowTarget({ session, ...(paneId ? { paneId } : {}),
        ...(paneId && source?.renderable !== false ? { cwdPaneId: paneId } : {}) });
    } catch (error) {
      if (!handledAuth(error)) toast.error(workspaceNavigationMessage(error, t('app.workspaceOpenFailed')));
    }
  }, [handledAuth, openNewWindowTarget, toast]);

  const openNewWindowForCurrentSession = useCallback((): void => {
    const workspace = currentRef.current;
    if (!workspace?.session || !workspace.paneId) return toast.error(t('app.workspaceTargetUnavailable'));
    const { session, paneId, panes } = workspace;
    const source = panes.find(pane => pane.id === paneId);
    openNewWindowTarget({ session, paneId, ...(source?.renderable !== false ? { cwdPaneId: paneId } : {}) });
  }, [openNewWindowTarget, toast]);

  const renameSessionFromDrawer = useCallback((session: HostSession): void => {
    if (!session.projectOwned) setRenameTarget(sessionRenameTarget(session));
  }, []);

  const deleteSessionFromDrawer = useCallback(async (session: HostSession): Promise<void> => {
    if (session.projectOwned) return;
    sessionDeletion.dismiss();
    const { name } = session;
    try {
      await deleteSession(session.id, session.backend === 'rex' ? undefined : session);
      forgetDeletedSession(name, sessionDeletion, t('app.sessionDeleted'));
      setCurrent((existing) => (existing?.session.id === session.id ? null : existing));
    } catch (error) {
      if (!handledAuth(error)) sessionDeletion.error(t(error instanceof ApiError && error.status === 412
        ? 'app.workspaceSessionGone' : 'app.closeSessionFailed'));
    }
  }, [handledAuth, sessionDeletion, forgetDeletedSession]);

  const moveSessionFromDrawer = useCallback((name: string, direction: 'up' | 'down', neighbor?: string): void => {
    try { setBound(moveBoundSessionInStorage(name, direction, neighbor)); }
    catch { toast.error(t('app.bindingNotSaved')); return; }
    reportBound();
  }, [toast]);

  const markCanonicalTerminalRead = useCallback(async (notificationIds: readonly string[], manual = false) => {
    // Auto-read while watching a pane stays silent. A manual clear reports any unconfirmed batch.
    try {
      for (let index = 0; index < notificationIds.length; index += 256) {
        const batch = notificationIds.slice(index, index + 256);
        await markAgentTerminalNotificationsRead(batch);
        const ids = new Set(batch);
        setStates((currentStates) => applyTerminalReads(currentStates, ids));
        setProjectResourceRefresh((value) => value + 1);
      }
    } catch (error) {
      if (!handledAuth(error) && manual) toast.error(t('inbox.clearUnconfirmed'));
    }
  }, [handledAuth, toast]);

  const enterProjectAgent = useCallback(async(project:Project,role:ProjectAgentRole,options?:{keepDrawerOpen?:boolean;requireBound?:boolean;
      restore?:AgentHistoryRef; preparedRuntime?:{navigationEpoch:number;projectId:string;roleId:string;value:ProjectAgentRuntimeState;launchMode?:'new'|'resume'}}):Promise<boolean> => {
    const preparedRuntime=options?.preparedRuntime;
    if(preparedRuntime && (preparedRuntime.navigationEpoch!==sessionSelectionRef.current
      || preparedRuntime.projectId!==project.id || preparedRuntime.roleId!==role.id))return false;
    if(projectAgent.isRemoved(project.id,role.id))return false;
    const epoch=beginNavigation(undefined,false,true);
    const request=projectTargetRequestRef.current;
    const ownsRequest=()=>epoch===sessionSelectionRef.current && request===projectTargetRequestRef.current;
    const cancelled=()=>!ownsRequest() || projectAgent.isRemoved(project.id,role.id)
      || (options?.requireBound===true && !getBoundProjects().includes(project.id));
    if(cancelled()){if(ownsRequest())setSessionLoading(false);return false;}
    const sameRole = perspectiveRef.current === 'project'
      && projectSelectionRef.current?.projectId === project.id && projectSelectionRef.current.roleId === role.id;
    if(sameRole && !preparedRuntime?.launchMode){
      void projectAgent.refresh();resumeProjectOpening(epoch);
      if(!options?.keepDrawerOpen)setDrawerOpen(false);
      setSessionLoading(false);history.replaceState(history.state,'','#');return true;
    }
    if(options?.requireBound)pendingBoundProjectRef.current={projectId:project.id,request};
    const retry=()=>{if(!cancelled())void enterProjectAgent(project,role,{keepDrawerOpen:options?.keepDrawerOpen===true,requireBound:options?.requireBound===true});};
    navigationRetryRef.current=retry;
    if(options?.requireBound)boundProjectRetryRef.current={projectId:project.id,retry};
    const sameProject = projectSelectionRef.current?.projectId === project.id;
    if (!sameProject) setOpeningProjectId(project.id);
    try{
      const initial=preparedRuntime?.value ?? await getProjectAgentRuntime(project.id,role.id, 'fresh');
      if(cancelled())return false;
      const {target:_,run:__,...withoutOldTarget}=initial;
      const runtime:ProjectAgentRuntimeState=preparedRuntime?.launchMode?withoutOldTarget:initial;
      const target=runtime.target;
      let workspace:CurrentWorkspace|null=null;
      let discovery:AgentDiscoverySnapshot|null=null;
      if(target){
        const saved=localStorage.getItem('tw_lens_'+target.paneId);
        const needsConversation=saved!=='terminal' && !runtime.carrierDead && !runtime.canStart && !runtime.canResume
          && runtime.error!=='launch-unsupported';
        const prepared=await Promise.all([
          prepareSession({id:target.sessionId,name:target.sessionName},{window:target.windowId,pane:target.paneId},
            {privateTarget:true,isCancelled:cancelled}),
          needsConversation?getAgentDiscovery():Promise.resolve(null),
        ]);
        if(cancelled())return false;
        const [preparedSession,snapshot]=prepared;
        if(preparedSession && preparedSession.switchEpoch!==windowSwitchRef.current)return false;
        workspace=preparedSession?.workspace??null;discovery=snapshot;
        if(currentRef.current && needsConversation && runtime.run?.sessionId && !discovery?.runs.some(run=>
          run.agentId===runtime.run!.agentId && run.runId===runtime.run!.runId
          && run.paneId===target.paneId && run.sessionId===runtime.run!.sessionId))
          throw new Error(t('project.agent.runtimeReadFailed'));
        if(!workspace)throw new Error(t('api.loadFailed'));
      }
      // Selection, fresh runtime, topology, lens and discovery become visible together. Until here
      // the mounted role still owns its title, content and input; no B-labelled copy of A exists.
      beginNavigation('project');
      projectSelectionRef.current={projectId:project.id,roleId:role.id};
      roleOpenedRef.current=target?`${project.id}:${role.id}:${runtime.operationId}:${target.paneId}`:null;
      projectTerminal.clear();projectAgent.select(project,role,runtime);
      setProjectTopologyHealthy(true);setProjectReadIssues({discovery:null,topology:null});
      if(discovery){++discoveryReadSequence.current;setAgentDiscovery(discovery);setProjectDiscoveryHealthy(true);}
      if(workspace){
        const saved=localStorage.getItem('tw_lens_'+workspace.paneId);
        const value=saved==='terminal'?'terminal':'chat';
        pendingProjectLensRef.current=value;setLensSelection({paneId:workspace.paneId,value});
        publishSession(workspace,true);
      }else {currentRef.current=null;setCurrent(null);}
      if (sameProject) void projectRoles.refresh(project.id);
      setSessionLoading(false);setBooting(false);if(!options?.keepDrawerOpen)setDrawerOpen(false);
      history.replaceState(history.state,'','#');
      if(preparedRuntime?.launchMode)void projectAgent.launch(role,runtime,preparedRuntime.launchMode,true);
      else if(options?.restore && !runtime.target && !runtime.run && runtime.canResume && !runtime.canStart && runtime.operationId
        && runtime.roleVersion===role.version && runtime.pendingHistory?.agentId===options.restore.agentId
        && runtime.pendingHistory.sessionId===options.restore.sessionId) {
        void projectAgent.launch(role,runtime,'resume',true);
      }
      return true;
    }catch(error){
      if(!cancelled())reportNavigationError(error,t('project.restoreFailed'));
      return false;
    }finally{
      if(ownsRequest()){setOpeningProjectId(null);setSessionLoading(false);}
      if(pendingBoundProjectRef.current?.request===request)pendingBoundProjectRef.current=null;
    }
  },[beginNavigation,projectAgent.select,projectAgent.refresh,projectAgent.isRemoved,projectAgent.launch,projectRoles.refresh,
    prepareSession,publishSession,reportNavigationError,resumeProjectOpening,projectTerminal.clear]);

  const enterProjectTerminal = useCallback(async (
    project: Project, resource: ProjectTerminalSnapshot,
    options?: {keepDrawerOpen?: boolean; requireBound?: boolean;
      preparedSnapshot?: {navigationEpoch:number;projectId:string;terminalId:string;value:ProjectTerminalSnapshot}},
  ): Promise<boolean> => {
    const preparedSnapshot=options?.preparedSnapshot;
    if(preparedSnapshot && (preparedSnapshot.navigationEpoch!==sessionSelectionRef.current
      || preparedSnapshot.projectId!==project.id || preparedSnapshot.terminalId!==resource.terminal.id))return false;
    const epoch = beginNavigation(undefined, false, true);
    const request = projectTargetRequestRef.current;
    const owns = () => epoch === sessionSelectionRef.current && request === projectTargetRequestRef.current;
    const cancelled = () => !owns() || projectTerminals.isRemoved(resource.terminal.id)
      || (options?.requireBound === true && !getBoundProjects().includes(project.id));
    if (options?.requireBound) pendingBoundProjectRef.current = {projectId: project.id, request};
    const retry=()=>{if(!cancelled())void enterProjectTerminal(project,resource,{keepDrawerOpen:options?.keepDrawerOpen===true,requireBound:options?.requireBound===true});};
    navigationRetryRef.current=retry;
    if(options?.requireBound)boundProjectRetryRef.current={projectId:project.id,retry};
    try {
      if (cancelled()) return false;
      if (perspectiveRef.current === 'project' && projectSelectionRef.current?.terminalId === resource.terminal.id
        && projectSelectionRef.current.projectId === project.id) {
        projectTerminalNavigationRef.current = {id: resource.terminal.id, epoch};
        void projectTerminal.refresh();
        setSessionLoading(false);
        if (!options?.keepDrawerOpen) setDrawerOpen(false);
        return true;
      }
      const sameProject = projectSelectionRef.current?.projectId === project.id;
      if (!sameProject) setOpeningProjectId(project.id);
      const snapshot = preparedSnapshot?.value ?? await getProjectTerminal(project.id, resource.terminal.id, 'fresh');
      if (cancelled()) return false;
      if (snapshot.runtime.status === 'exited') {
        projectTerminals.remove(project.id, resource.terminal.id);
        return false;
      }
      const target = snapshot.runtime.target;
      const prepared = target ? await prepareSession(
        {id: target.sessionId, name: target.sessionName},
        {window: target.windowId, pane: target.paneId},
        {privateTarget: true, isCancelled: cancelled},
      ) : null;
      if (cancelled() || (prepared && prepared.switchEpoch !== windowSwitchRef.current)) return false;
      if (target && !prepared) throw Error(t('api.loadFailed'));
      const publishedEpoch = beginNavigation('project');
      projectTerminalNavigationRef.current = {id: snapshot.terminal.id, epoch: publishedEpoch};
      projectAgent.clear();
      projectSelectionRef.current = {projectId: project.id, roleId: null, terminalId: snapshot.terminal.id};
      projectTerminal.select(project, snapshot);
      setProjectTopologyHealthy(true);
      setProjectReadIssues({discovery: null, topology: null});
      if (prepared) {
        const saved = localStorage.getItem('tw_lens_' + prepared.workspace.paneId);
        setLensSelection({paneId: prepared.workspace.paneId, value: saved === 'chat' ? 'chat' : 'terminal'});
        publishSession(prepared.workspace, true);
      } else {
        currentRef.current = null;
        setCurrent(null);
      }
      projectTerminals.record(snapshot);
      if (sameProject) {
        void projectRoles.refresh(project.id);
        void projectTerminals.refresh(project.id);
      }
      setSessionLoading(false);
      setBooting(false);
      if (!options?.keepDrawerOpen) setDrawerOpen(false);
      history.replaceState(history.state, '', '#');
      return true;
    } catch (error) {
      if (!cancelled()) reportNavigationError(error,t('project.restoreFailed'));
      return false;
    } finally {
      if (owns()) { setOpeningProjectId(null); setSessionLoading(false); }
      if (pendingBoundProjectRef.current?.request === request) pendingBoundProjectRef.current = null;
    }
  }, [beginNavigation, prepareSession, publishSession, reportNavigationError, projectAgent.clear, projectTerminal.select,
    projectTerminal.refresh, projectTerminals.remove, projectTerminals.record, projectTerminals.refresh,
    projectTerminals.isRemoved, projectRoles.refresh]);

  const terminalOpenedRef = useRef<string | null>(null);
  const [terminalOpenRetry, setTerminalOpenRetry] = useState(0);
  useEffect(() => {
    const selected = projectTerminal.selection;
    const target = projectTerminal.snapshot?.runtime.target;
    if (!selected || !target || !projectTerminal.verified || projectTerminals.isRemoved(selected.terminalId)
      || !['running', 'dead'].includes(projectTerminal.snapshot?.runtime.status ?? '')) {
      if (!selected) terminalOpenedRef.current = null;
      return;
    }
    const key = JSON.stringify([selected, projectTerminal.snapshot?.runtime.operationId, target]);
    if (current?.session.id === target.sessionId && current.session.name === target.sessionName
      && current.window.id === target.windowId && current.paneId === target.paneId) {
      terminalOpenedRef.current = key;
      return;
    }
    if (terminalOpenedRef.current === key) return;
    let cancelled = false;
    const epoch = sessionSelectionRef.current;
    const openingOwner = projectOpeningOwnerRef.current;
    const stale = () => cancelled || epoch !== sessionSelectionRef.current
      || projectSelectionRef.current?.terminalId !== selected.terminalId || projectTerminals.isRemoved(selected.terminalId);
    void prepareSession({id: target.sessionId, name: target.sessionName},
      {window: target.windowId, pane: target.paneId}, {privateTarget: true, isCancelled: stale}).then(prepared => {
      if (stale() || !prepared || prepared.switchEpoch !== windowSwitchRef.current) return;
      terminalOpenedRef.current = key;
      setProjectTopologyHealthy(true);
      setProjectOpeningError(previous => previous?.key === openingOwner ? null : previous);
      const saved = localStorage.getItem('tw_lens_' + target.paneId);
      setLensSelection({paneId: target.paneId, value: saved === 'chat' ? 'chat' : 'terminal'});
      publishSession(prepared.workspace, true);
    }).catch(error => {
      if (stale() || handledAuth(error)) return;
      setProjectOpeningError({
        key: openingOwner,
        message: workspaceNavigationMessage(error, t('project.terminal.unavailable')),
        retry: () => {
          if (epoch !== sessionSelectionRef.current || projectOpeningOwnerRef.current !== openingOwner
            || projectTerminals.isRemoved(selected.terminalId)) return;
          setProjectOpeningError(null);setTerminalOpenRetry(value=>value+1);
        },
      });
    });
    return () => { cancelled = true; };
  }, [projectTerminal.selection, projectTerminal.snapshot?.runtime.target, projectTerminal.snapshot?.runtime.operationId,
    projectTerminal.verified, current?.session.id, current?.window.id, current?.paneId, prepareSession, publishSession,
    handledAuth, projectTerminals.isRemoved, terminalOpenRetry]);

  const selectProjectItem = useCallback((project: Project, item: ProjectItem) => item.kind === 'agent'
    ? enterProjectAgent(project, item.role) : enterProjectTerminal(project, item.snapshot), [enterProjectAgent, enterProjectTerminal]);

  const enterProjectPage = useCallback((project: Project): void => {
    const selected = projectSelectionRef.current;
    if (perspectiveRef.current === 'project' && selected?.projectId === project.id
      && !selected.roleId && !selected.terminalId && !currentRef.current) {
      // A stable root click still supersedes an in-flight runtime selection.
      beginNavigation(undefined, false, true);
    } else {
      projectAccessRef.current.ready = false;
      projectAccessRef.current.terminalReady = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      beginNavigation('project', true);
      projectTerminalNavigationRef.current = null;
      roleOpenedRef.current = null;
      projectSelectionRef.current = {projectId: project.id, roleId: null};
      projectAgent.selectProject(project);
    }
    navigationRetryRef.current = null;
    setSessionLoading(false);
    history.replaceState(history.state, '', '#');
  }, [beginNavigation, projectAgent.selectProject]);

  const returnToProject = useCallback((): void => {
    if (perspectiveRef.current === 'project' && selectedProject
      && projectSelectionRef.current?.projectId === selectedProject.id) enterProjectPage(selectedProject);
  }, [selectedProject, enterProjectPage]);
  // All sibling Agents/terminals share one level. The logical parent is available for direct entries,
  // too, while the existing coordinator keeps Sheets/Drawer above this page during asynchronous cleanup.
  useBackButton(!needToken && rootView === 'project' && !!selectedProjectItem
    && selectedProjectItem.kind !== 'project', returnToProject, true);

  const visibleProjectPageId = !needToken && rootView === 'project' && selectedProjectItem?.kind === 'project'
    ? selectedProjectItem.projectId : null;
  const [projectSettingsId, setProjectSettingsId] = useState<string | null>(null);
  const projectSettingsButtonRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (projectSettingsId && projectSettingsId !== visibleProjectPageId) setProjectSettingsId(null);
    if (!directFilesOpen) {
      projectGuidelineViewerOwner.current = null;
    } else if (projectGuidelineViewerOwner.current && projectGuidelineViewerOwner.current !== visibleProjectPageId) {
      projectGuidelineViewerOwner.current = null;
      ++docOpenSequenceRef.current;
      setFileManagerOpen(false);
    }
  }, [visibleProjectPageId, projectSettingsId, directFilesOpen]);
  // Scroll events only update the ref. Persist the latest positions when leaving this project page.
  useEffect(() => () => persistProjectPagePreferences(), [visibleProjectPageId, persistProjectPagePreferences]);
  const rememberProjectScroll = (projectId: string, scrollTop: number): void => {
    const before = projectPagePreferences[projectId] ?? DEFAULT_PROJECT_PAGE_UI;
    if (before.scrollPositions.resources === scrollTop) return;
    projectPagePreferences[projectId] = {...before, scrollPositions: {...before.scrollPositions, resources: scrollTop}};
    projectPagePreferencesDirty.current = true;
  };
  const rememberProjectDescriptionExpansion = (projectId: string, descriptionExpanded: boolean): void => {
    const before = projectPagePreferences[projectId] ?? DEFAULT_PROJECT_PAGE_UI;
    if (!!before.descriptionExpanded === descriptionExpanded) return;
    projectPagePreferences[projectId] = {...before, descriptionExpanded};
    projectPagePreferencesDirty.current = true;
  };

  const projectCreationTarget = (project: Project): ProjectCreationTarget => ({
    project, navigationEpoch: sessionSelectionRef.current,
    bindingGeneration: projectBindingGenerationRef.current.get(project.id) ?? 0,
    requireBound: perspectiveRef.current !== 'project' || projectSelectionRef.current?.projectId !== project.id,
  });
  const canOpenCreatedItem = (target: ProjectCreationTarget): boolean =>
    target.navigationEpoch === sessionSelectionRef.current
    && target.bindingGeneration === (projectBindingGenerationRef.current.get(target.project.id) ?? 0)
    && (!target.requireBound || getBoundProjects().includes(target.project.id));

  const openNewProjectAgent = (project: Project): void => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setProjectRoleSheet({...projectCreationTarget(project), role: null});
    setProjectAddTarget(null);
  };
  const openProjectAdoption = (project: Project, kind:'agent'|'terminal'): void => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const target = {id: createRequestId('adoption'), kind, project, navigationEpoch: sessionSelectionRef.current,
      bindingGeneration: projectBindingGenerationRef.current.get(project.id) ?? 0, account: projectAdoptionContextRef.current.account};
    projectAdoptionRef.current = target; setProjectAdoption(target); setProjectAddTarget(null);
  };
  const canRecordProjectAdoption = (target:ProjectAdoptionTarget):boolean => projectAdoptionContextRef.current.live
    && target.account===projectAdoptionContextRef.current.account
    && target.bindingGeneration===(projectBindingGenerationRef.current.get(target.project.id)??0)
    && getBoundProjects().includes(target.project.id);
  const ownsProjectAdoption = (target:ProjectAdoptionTarget):boolean => projectAdoptionRef.current?.id===target.id
    && target.navigationEpoch===sessionSelectionRef.current && canRecordProjectAdoption(target);
  const recordAdoptedProjectAgent = (target: ProjectAdoptionTarget, role: ProjectAgentRole): void => {
    if (!projectAdoptionContextRef.current.live || target.account !== projectAdoptionContextRef.current.account
      || role.projectId !== target.project.id || projectAgent.isRemoved(role.projectId, role.id)
      || target.bindingGeneration !== (projectBindingGenerationRef.current.get(target.project.id) ?? 0)
      || !getBoundProjects().includes(target.project.id)) return;
    recordProjectRole(role);
  };
  const recordAdoptedProjectTerminal = (target:ProjectAdoptionTarget,snapshot:ProjectTerminalSnapshot):void => {
    if(!canRecordProjectAdoption(target)||snapshot.terminal.projectId!==target.project.id||projectTerminals.isRemoved(snapshot.terminal.id))return;
    projectTerminals.record(snapshot);
  };
  const editAdoptedProjectAgent = (id: string, role: ProjectAgentRole): void => {
    const target = projectAdoptionRef.current;
    if(!target||target.id!==id||target.kind!=='agent'||!ownsProjectAdoption(target)
      ||role.projectId!==target.project.id||projectAgent.isRemoved(role.projectId,role.id))return;
    const next:ProjectAdoptionTarget={...target,edit:{kind:'agent',role}};
    projectAdoptionRef.current=next;setProjectAdoption(next);
  };
  const finishAdoptedProjectAgent = (target:ProjectAdoptionTarget,role:ProjectAgentRole):void => {
    recordAdoptedProjectAgent(target,role);
    if(!ownsProjectAdoption(target)||role.projectId!==target.project.id||projectAgent.isRemoved(role.projectId,role.id))return;
    closeProjectAdoption();
    void enterProjectAgent(target.project, role, {requireBound: true});
  };
  const editAdoptedProjectTerminal = (id:string,snapshot:ProjectTerminalSnapshot):void => {
    const target=projectAdoptionRef.current;
    if(!target||target.id!==id||target.kind!=='terminal'||!ownsProjectAdoption(target)
      ||snapshot.terminal.projectId!==target.project.id||projectTerminals.isRemoved(snapshot.terminal.id))return;
    const next:ProjectAdoptionTarget={...target,edit:{kind:'terminal',snapshot,initialName:snapshot.terminal.name,initialDescription:snapshot.terminal.description??''}};
    projectAdoptionRef.current=next;setProjectAdoption(next);
  };
  const saveAdoptedProjectTerminal = async (target:ProjectAdoptionTarget,name:string,description=''):Promise<void> => {
    const edit=target.edit;
    if(edit?.kind!=='terminal'||!ownsProjectAdoption(target))return;
    if(projectTerminals.isRemoved(edit.snapshot.terminal.id)){closeProjectAdoption();return;}
    try{
      const terminal=await renameProjectTerminal(target.project.id,edit.snapshot.terminal.id,name,edit.snapshot.terminal.version,description);
      if(canRecordProjectAdoption(target)&&!projectTerminals.isRemoved(terminal.id))projectTerminals.recordMetadata(terminal);
      if(!ownsProjectAdoption(target))return;
      if(projectTerminals.isRemoved(terminal.id)){closeProjectAdoption();return;}
      closeProjectAdoption();
      void enterProjectTerminal(target.project,{...edit.snapshot,terminal},{requireBound:true});
    }catch(error){
      if(error instanceof ApiError&&error.code==='VERSION_CONFLICT'&&ownsProjectAdoption(target)){
        try{
          const snapshot=await getProjectTerminal(target.project.id,edit.snapshot.terminal.id, 'fresh');
          if(ownsProjectAdoption(target)&&!projectTerminals.isRemoved(snapshot.terminal.id)){
            projectTerminals.recordMetadata(snapshot.terminal);
            const next:ProjectAdoptionTarget={...target,edit:{...edit,snapshot}};
            projectAdoptionRef.current=next;setProjectAdoption(next);
          }
        }catch{/* Preserve the draft and original conflict when version refresh fails. */}
      }
      throw error;
    }
  };
  const openNewProjectTerminal = (project: Project): void => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    newWindowGenerationRef.current++;
    setProjectNewTerminal({...projectCreationTarget(project), requestId: createRequestId('terminal')});
    setProjectAddTarget(null);
  };

  const leaveProjectTerminal = useCallback((project: Project, id: string, items: ProjectItem[], navigationEpoch: number) => {
    projectTerminals.remove(project.id, id);
    if (projectSelectionRef.current?.projectId !== project.id || projectSelectionRef.current.terminalId !== id) return;
    const ownsNavigation = navigationEpoch === sessionSelectionRef.current;
    // Closing is already authoritative. Clear the old workspace even if a newer intent is still
    // preparing, without cancelling that intent or making its success necessary for convergence.
    projectAccessRef.current.terminalReady = false;
    projectAccessRef.current.ready = false;
    projectTerminal.clear();
    projectTerminalNavigationRef.current = null;
    projectSelectionRef.current = {projectId: project.id, roleId: null};
    currentRef.current = null;
    setCurrent(null);
    projectAgent.selectProject(project);
    if (!ownsNavigation) return;
    setSessionLoading(false);
    const index = items.findIndex(item => item.id === id);
    const remaining = items.filter(item => item.id !== id && (item.kind === 'terminal'
      ? !projectTerminals.isRemoved(item.id) : !projectAgent.isRemoved(project.id, item.id)));
    const next = remaining[Math.min(Math.max(index, 0), remaining.length - 1)];
    if (next) void selectProjectItem(project, next);
  }, [projectTerminals.remove, projectTerminals.isRemoved, selectProjectItem, projectTerminal.clear,
    projectAgent.selectProject, projectAgent.isRemoved]);

  useEffect(() => {
    const selected = projectTerminal.selection;
    if (selected && projectTerminal.project && projectTerminal.snapshot?.runtime.status === 'exited') {
      leaveProjectTerminal(projectTerminal.project, selected.terminalId, projectTabItems,
        projectTerminalNavigationRef.current?.epoch ?? sessionSelectionRef.current);
    }
  }, [projectTerminal.selection, projectTerminal.snapshot, projectTerminal.project, leaveProjectTerminal]);

  const createProjectWindow = async (name: string, cwd?: string, cmd?: Startup): Promise<void> => {
    const target = projectNewTerminal;
    if (!target) return;
    const snapshot = await createProjectTerminal(target.project.id, {
      name, ...(cwd ? {cwd} : {}), ...startupFields(cmd), requestId: target.requestId,
    });
    projectTerminals.record(snapshot);
    if (projectNewTerminalRef.current?.requestId !== target.requestId) return;
    setProjectNewTerminal(null);
    projectNewTerminalRef.current = null;
    if (snapshot.runtime.status !== 'exited' && canOpenCreatedItem(target)) {
      await enterProjectTerminal(target.project, snapshot, {requireBound: target.requireBound});
    }
  };

  const openProjectTerminalMenu = (project: Project, snapshot: ProjectTerminalSnapshot, items: ProjectItem[]) => {
    if (projectTerminalBusyRef.current) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setProjectTerminalError(null);
    setProjectTerminalMenu({project, snapshot, items, sizeMenu: Symbol()});
  };

  const moveManagedProjectTerminal = (direction: 'left' | 'right'): void => {
    if (!projectTerminalMenu || projectTerminalBusyRef.current) return;
    const {project, snapshot, items} = projectTerminalMenu;
    if (!moveProjectItem(project.id, items, snapshot.terminal.id, direction)) {
      setProjectTerminalError(t('project.agent.orderFailed'));
      return;
    }
    setProjectTerminalError(null);
    setProjectTerminalMenu(current => current ? {...current, items: orderedProjectAgents(current.project.id, current.items)} : null);
  };

  const openProjectTerminalRename = (): void => {
    if (!projectTerminalMenu) return;
    const {project, snapshot} = projectTerminalMenu;
    const formId = ++projectTerminalRenameSequenceRef.current;
    projectTerminalRenameOwnerRef.current = formId;
    setProjectTerminalRename({project, terminal: snapshot.terminal, initialName: snapshot.terminal.name, initialDescription: snapshot.terminal.description??'', formId});
    setProjectTerminalMenu(null);
  };

  const submitProjectTerminalRename = async (name: string, description=''): Promise<void> => {
    const target = projectTerminalRename;
    if (!target) return;
    try {
      const terminal = await renameProjectTerminal(target.project.id, target.terminal.id, name, target.terminal.version, description);
      projectTerminals.recordMetadata(terminal);
      void projectTerminals.refresh(target.project.id);
      if (projectTerminalRenameOwnerRef.current === target.formId) closeProjectTerminalRename();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'VERSION_CONFLICT'
        && projectTerminalRenameOwnerRef.current === target.formId) {
        try {
          const snapshot = await getProjectTerminal(target.project.id, target.terminal.id, 'fresh');
          projectTerminals.recordMetadata(snapshot.terminal);
          if (projectTerminalRenameOwnerRef.current === target.formId) {
            setProjectTerminalRename(current => current?.formId === target.formId
              ? {...current, terminal: snapshot.terminal} : current);
          }
        } catch { /* Keep the original conflict visible; a failed read must not discard the draft. */ }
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
    if (projectSelectionRef.current?.terminalId === target.snapshot.terminal.id) {
      projectAccessRef.current.terminalReady = false;
      projectAccessRef.current.ready = false;
    }
    try {
      await closeProjectTerminal(target.project.id, target.snapshot.terminal.id, target.snapshot.terminal.version);
      closed = true;
      if (epoch === sessionSelectionRef.current) projectRemoval.success(t('project.terminal.closed'));
      leaveProjectTerminal(target.project, target.snapshot.terminal.id, target.items, epoch);
      setProjectTerminalMenu(current => current?.snapshot.terminal.id === target.snapshot.terminal.id ? null : current);
    } catch (error) {
      if (!handledAuth(error)) setProjectTerminalError(error instanceof Error ? error.message : t('project.terminal.closeFailed'));
    } finally {
      if (!closed) release();
      projectTerminalBusyRef.current = false;
      setProjectTerminalBusy(false);
    }
  };

  const launchManagedProjectRole = ():void => {
    const menu=projectRoleMenu;
    const choice=menu?.launchChoice;
    if(!menu || !choice || choice.epoch!==sessionSelectionRef.current || projectDeleteBusyRef.current)return;
    const {project,role}=menu;
    setProjectRoleMenu(null);setProjectDeleteError(null);
    void enterProjectAgent(project,role,{preparedRuntime:{
      navigationEpoch:choice.epoch,projectId:project.id,roleId:role.id,value:choice.runtime,launchMode:choice.mode,
    }});
  };

  const stopManagedProjectRole = async ():Promise<void> => {
    const menu=projectRoleMenu;
    if(!menu?.stopChoice || menu.stopEpoch!==sessionSelectionRef.current || projectDeleteBusyRef.current)return;
    projectDeleteBusyRef.current=true;setProjectRoleMutation('stop');setProjectDeleteError(null);
    const {project,role,stopChoice}=menu;
    const epoch=sessionSelectionRef.current;
    const stillSelected=()=>epoch===sessionSelectionRef.current && perspectiveRef.current==='project'
      && projectSelectionRef.current?.projectId===project.id && projectSelectionRef.current.roleId===role.id;
    const release=projectAgent.hold(project.id,role.id,true);
    if(stillSelected()){
      projectAccessRef.current.ready=false;projectAccessRef.current.terminalReady=false;
    }
    try {
      const state=await stopProjectAgent(project.id,role.id,{expectedVersion:role.version,...stopChoice});
      release(state);
      if(projectSelectionRef.current?.projectId===project.id)setProjectResourceRefresh(value=>value+1);
      if(stillSelected()){
        ++windowSwitchRef.current;roleOpenedRef.current=null;currentRef.current=null;setCurrent(null);
      }
      setProjectRoleMenu(current=>current?.sizeMenu===menu.sizeMenu?null:current);
    }catch(error){
      release();
      if(stillSelected())void projectAgent.refresh();
      if(!handledAuth(error)){
        setProjectDeleteError({projectId:project.id,roleId:role.id,message:projectStopFailure(error,'project.agent.stopUnconfirmed')});
        setProjectRoleMenu(current=>{
          if(current?.sizeMenu!==menu.sizeMenu)return current;
          const {stopChoice:_,...rest}=current;return rest;
        });
      }
    }finally{projectDeleteBusyRef.current=false;setProjectRoleMutation(null);}
  };
  const canRemoveConfig = !!projectRoleMenu && projectDeleteError?.projectId===projectRoleMenu.project.id
    && projectDeleteError.roleId===projectRoleMenu.role.id && projectDeleteError.configOnlyVersion===projectRoleMenu.role.version;
  const deleteManagedProjectRole = async (options?:{configOnly:true}):Promise<void> => {
    if(options && !canRemoveConfig)return;
    const target=projectRoleMenu;if(!target || projectDeleteBusyRef.current)return;
    projectDeleteBusyRef.current=true;setProjectRoleMutation('delete');setProjectDeleteError(null);
    const navigationEpoch=sessionSelectionRef.current;
    const release=projectAgent.hold(target.project.id,target.role.id);
    try {
      try {await deleteProjectAgent(target.project.id,target.role.id,target.role.version,options);}
      catch(error){if(!(error instanceof ApiError && error.code==='PROJECT_AGENT_NOT_FOUND'))throw error;}
      if (navigationEpoch === sessionSelectionRef.current)
        projectRemoval.success(t(options?.configOnly ? 'project.agent.configDeleted' : 'project.agent.deleted'));
      const all=projectItems(target.project.id,target.roles,target.terminals??[]);const remaining=all.filter(item=>item.id!==target.role.id&&(item.kind==='terminal'||!projectAgent.isRemoved(target.project.id,item.id)));
      if(navigationEpoch===sessionSelectionRef.current && perspectiveRef.current==='project'
        && projectSelectionRef.current?.projectId===target.project.id && projectSelectionRef.current.roleId===target.role.id){
        const index=all.findIndex(item=>item.id===target.role.id);
        const next=remaining[Math.min(Math.max(index,0),remaining.length-1)];
        if(next)void selectProjectItem(target.project,next);
        else {
          ++sessionSelectionRef.current;++windowSwitchRef.current;
          projectSelectionRef.current={projectId:target.project.id,roleId:null};
          currentRef.current=null;setCurrent(null);projectAgent.selectProject(target.project);
          history.replaceState(history.state,'','#');
        }
      }
      projectRoles.remove(target.project.id,target.role.id);
      void projectRoles.refresh(target.project.id);
      setProjectRoleMenu(current=>current?.role.id===target.role.id && current.project.id===target.project.id?null:current);
    }catch(error){
      if(!handledAuth(error)){
        const code=error instanceof ApiError ? error.code : null;
        const key=code==='VERSION_CONFLICT'?'project.agent.deleteConflict'
          :code==='PROJECT_AGENT_IDENTITY_MISMATCH'?'project.agent.deleteIdentity'
          :code==='TASK_TRANSITION_INVALID'?'project.agent.stopPendingTask'
          :code==='PROJECT_AGENT_LAUNCH_UNCONFIRMED'?'project.agent.deleteLaunchUnknown'
          :code==='PROJECT_AGENT_STOP_UNCONFIRMED'?'project.agent.deleteStopUnknown'
          :code==='PROJECT_AGENT_ADOPTION_PENDING'?'project.agent.deleteAdoptionPending'
          :code==='PROJECT_AGENT_RUNTIME_UNAVAILABLE'?'project.agent.deleteRuntimeUnavailable'
          :'project.agent.deleteUnconfirmed';
        const allowConfigOnly=code==='PROJECT_AGENT_LAUNCH_UNCONFIRMED' || code==='PROJECT_AGENT_STOP_UNCONFIRMED'
          || code==='PROJECT_AGENT_IDENTITY_MISMATCH';
        setProjectDeleteError({projectId:target.project.id,roleId:target.role.id,message:t(key),
          ...(allowConfigOnly?{configOnlyVersion:target.role.version}:{})});
        void getProjectAgent(target.project.id,target.role.id).then(role=>{
          projectRoles.record(role);
          setProjectRoleMenu(current=>current?.role.id===target.role.id && current.project.id===target.project.id?{...current,role,roles:current.roles.map(row=>row.id===role.id?role:row)}:current);
        }).catch(()=>{/* retain retryable target */});
      }
    }finally{release();projectDeleteBusyRef.current=false;setProjectRoleMutation(null);}
  };
  const openProjectAgentTarget = useCallback(async (target:{projectId:string;roleId:string;terminalNotificationId?:string}) => {
    if(projectAgent.isRemoved(target.projectId,target.roleId))return false;
    // Explicit intent cancels every older navigation, including perspective restores and terminal
    // lookups. Keep the mounted Surface owner until the validated target actually changes.
    const epoch=beginNavigation(undefined,false,true);
    const request=projectTargetRequestRef.current;
    const isCurrent=()=>epoch===sessionSelectionRef.current && request===projectTargetRequestRef.current;
    const retry=()=>{void openProjectAgentTarget(target);};
    navigationRetryRef.current=retry;
    if(getBoundProjects().includes(target.projectId))boundProjectRetryRef.current={projectId:target.projectId,retry};
    setSessionLoading(true);
    try {
      const [project,role]=await Promise.all([getProject(target.projectId),getProjectAgent(target.projectId,target.roleId)]);
      if(!isCurrent() || projectAgent.isRemoved(target.projectId,target.roleId))return false;
      const opened=await enterProjectAgent(project,role);
      if(!opened)return false;
      if(target.terminalNotificationId)void markCanonicalTerminalRead([target.terminalNotificationId]);
      return true;
    }catch(error){if(isCurrent())reportNavigationError(error,t('project.restoreFailed'));return false;}
    finally{if(isCurrent()){setSessionLoading(false);resumeProjectOpening(epoch);}}
  },[beginNavigation,enterProjectAgent,markCanonicalTerminalRead,reportNavigationError,projectAgent.isRemoved,resumeProjectOpening]);

  const openProjectTerminalTarget=useCallback(async(target:{projectId:string;terminalId:string;terminalNotificationId?:string})=>{
    const epoch=beginNavigation(undefined,false,true);const request=projectTargetRequestRef.current;
    const retry=()=>{void openProjectTerminalTarget(target);};
    navigationRetryRef.current=retry;
    if(getBoundProjects().includes(target.projectId))boundProjectRetryRef.current={projectId:target.projectId,retry};
    setSessionLoading(true);
    try{const [project,snapshot]=await Promise.all([getProject(target.projectId),getProjectTerminal(target.projectId,target.terminalId, 'fresh')]);
      if(epoch!==sessionSelectionRef.current||request!==projectTargetRequestRef.current)return false;
      const opened=await enterProjectTerminal(project,snapshot);if(opened&&target.terminalNotificationId)void markCanonicalTerminalRead([target.terminalNotificationId]);return opened;
    }catch(error){if(epoch===sessionSelectionRef.current && request===projectTargetRequestRef.current)reportNavigationError(error,t('project.restoreFailed'));return false;}
    finally{if(epoch===sessionSelectionRef.current && request===projectTargetRequestRef.current)setSessionLoading(false);}
  },[beginNavigation,enterProjectTerminal,markCanonicalTerminalRead,reportNavigationError]);

  const restorePerspective=useCallback(async(view:RootView,force=false,legacySession?:string,onlyTarget?:string):Promise<void>=>{
    if(!force && perspectiveRef.current===view)return;
    const epoch=beginNavigation(view,true);
    const request=projectTargetRequestRef.current;
    navigationRetryRef.current=()=>{void restorePerspective(view,true,legacySession);};
    setSessionLoading(true);
    history.replaceState(history.state,'','#');
    const cancelled=()=>epoch!==sessionSelectionRef.current || request!==projectTargetRequestRef.current || perspectiveRef.current!==view;
    try {
      if(view==='project'){
        const last=getLastProjectAgentSelection();
        const boundIds=getBoundProjects().filter(id=>!onlyTarget || id===onlyTarget);
        const ids=last && boundIds.includes(last.projectId)?[last.projectId,...boundIds.filter(id=>id!==last.projectId)]:boundIds;
        for(const id of ids){
          if(cancelled())return;
          const retry=()=>{if(getBoundProjects().includes(id))void restorePerspective(view,true,legacySession,id);};
          navigationRetryRef.current=retry;
          boundProjectRetryRef.current={projectId:id,retry};
          pendingBoundProjectRef.current={projectId:id,request};
          let project:Project;let roles:ProjectAgentRole[];let terminals:ProjectTerminalSnapshot[];
          if(last?.projectId===id){
            const terminalId=(last as {terminalId?:string}).terminalId;
            try {
              if(terminalId && !projectTerminals.isRemoved(terminalId)){
                const [freshProject,snapshot]=await Promise.all([getProject(id),getProjectTerminal(id,terminalId, 'fresh')]);
                if(cancelled())return;
                if(freshProject.archivedAt)continue;
                if(snapshot.runtime.status!=='exited'){
                  await enterProjectTerminal(freshProject,snapshot,{keepDrawerOpen:true,requireBound:true,
                    preparedSnapshot:{navigationEpoch:epoch,projectId:id,terminalId,value:snapshot}});return;
                }
                projectTerminals.remove(id,terminalId);
              }else if(last.roleId && !projectAgent.isRemoved(id,last.roleId)){
                const roleId=last.roleId;
                const [freshProject,role,runtime]=await Promise.all([getProject(id),getProjectAgent(id,roleId),getProjectAgentRuntime(id,roleId, 'fresh')]);
                if(cancelled())return;
                if(freshProject.archivedAt)continue;
                await enterProjectAgent(freshProject,role,{keepDrawerOpen:true,requireBound:true,
                  preparedRuntime:{navigationEpoch:epoch,projectId:id,roleId,value:runtime}});return;
              }else if(!terminalId && last.roleId===null){
                const freshProject=await getProject(id);
                if(cancelled())return;
                if(freshProject.archivedAt)continue;
                projectTerminal.clear();projectSelectionRef.current={projectId:id,roleId:null};
                projectAgent.selectProject(freshProject);setSessionLoading(false);return;
              }
            }catch(error){
              if(cancelled())return;
              if(error instanceof ApiError && error.code==='PROJECT_NOT_FOUND')continue;
              if(!(error instanceof ApiError && ['PROJECT_AGENT_NOT_FOUND','PROJECT_TERMINAL_NOT_FOUND'].includes(error.code??'')))throw error;
            }
          }
          try {
            // Restoration may enter a terminal directly from this list. Verify
            // all candidates together so an exited first choice can be skipped.
            [project,roles,terminals]=await Promise.all([getProject(id),listProjectAgents(id),listProjectTerminals(id,'fresh')]);
            if(cancelled())return;
            if(project.archivedAt)continue;
          }catch(error){
            if(cancelled())return;
            if(error instanceof ApiError && error.code==='PROJECT_NOT_FOUND'){if(projectSelectionRef.current?.projectId===id){projectAgent.clear();projectSelectionRef.current=null;}continue;}
            throw error;
          }
          if(cancelled())return;
          if(!getBoundProjects().includes(id))continue;
          const savedTerminal=(last as {terminalId?:string}|null)?.terminalId;
          const visibleTerminals=terminals.filter(row=>row.runtime.status!=='exited'&&!projectTerminals.isRemoved(row.terminal.id));
          if(savedTerminal&&last?.projectId===id){const terminal=visibleTerminals.find(row=>row.terminal.id===savedTerminal);if(terminal){await enterProjectTerminal(project,terminal,{keepDrawerOpen:true,requireBound:true,
            preparedSnapshot:{navigationEpoch:epoch,projectId:id,terminalId:terminal.terminal.id,value:terminal}});return;}}
          const available=orderedProjectAgents(id,roles.filter(role=>!projectAgent.isRemoved(id,role.id)));
          const role=last?.projectId===id && last.roleId===null ? undefined
            : (last?.projectId===id?available.find(role=>role.id===last.roleId):undefined)??available[0];
          if(role)await enterProjectAgent(project,role,{keepDrawerOpen:true,requireBound:true});
          else if(visibleTerminals.length && (last?.roleId!==null || !!savedTerminal)){await enterProjectTerminal(project,visibleTerminals[0]!,{keepDrawerOpen:true,requireBound:true,
            preparedSnapshot:{navigationEpoch:epoch,projectId:id,terminalId:visibleTerminals[0]!.terminal.id,value:visibleTerminals[0]!}});}
          else {
            projectTerminal.clear();projectSelectionRef.current={projectId:id,roleId:null};
            projectAgent.selectProject(project);setSessionLoading(false);
          }
          return;
        }
      }else{
        const allNames=getBoundSessions();setBound(allNames);
        const names=allNames.filter(name=>!onlyTarget || name===onlyTarget);
        // No bound destination exists to restore. The independent health read still discovers tmux;
        // avoid a second directory request and unrelated navigation errors for this empty perspective.
        if(!names.length)return;
        const savedName=getLastSessionName();
        const anticipated=onlyTarget??legacySession??savedName;
        if(anticipated&&names.includes(anticipated))pendingDrawerSelectionRef.current={name:anticipated,epoch};
        const rememberedId=!onlyTarget || onlyTarget===savedName ? getLastSession() : null;
        const ownSessionRetry=(name:string):void=>{
          const retry=()=>{if(getBoundSessions().includes(name))void restorePerspective(view,true,legacySession,name);};
          navigationRetryRef.current=retry;
          bindingRetryOwnerRef.current={name,retry,isOwner:()=>!cancelled()};
        };
        if(rememberedId && savedName && names.includes(savedName))ownSessionRetry(savedName);
        else if(names.length===1)ownSessionRetry(names[0]!);
        const rows=rememberedId?await getSessionTopology([rememberedId], { fresh: true }):null;
        const sessions=rows?rows.map(row=>row.session):await sessionCandidates(names);if(cancelled())return;
        const available=names.flatMap(name=>sessions.filter(session=>session.name===name && !session.projectOwned));
        // App-written legacy hashes are location preferences, so they only resolve inside bound items.
        const remembered=available.find(session=>session.name===legacySession)
          ??available.find(session=>session.name===getLastSessionName())??available.find(session=>session.id===getLastSession());
        const ordered=remembered?[remembered,...available.filter(session=>session.id!==remembered.id)]:available;
        for(const session of ordered){
          if(cancelled())return;
          if(!getBoundSessions().includes(session.name))continue;
          ownSessionRetry(session.name);
          try {
            pendingDrawerSelectionRef.current={name:session.name,epoch};
            if(await openSession(session,null,{isCancelled:()=>cancelled() || !getBoundSessions().includes(session.name),
              ...(rows&&rememberedId?{freshTopology:{sessionId:rememberedId,navigationEpoch:epoch,rows}}:{})}))return;
          }catch(error){
            if(cancelled())return;
            if(error instanceof ApiError && error.status===404)continue;
            throw error;
          }
        }
      }
    }catch(error){
      if(!cancelled())reportNavigationError(error, t(view==='project'?'project.restoreFailed':'app.workspaceOpenFailed'));
    }finally{
      if(!cancelled())setSessionLoading(false);
      if(pendingBoundProjectRef.current?.request===request)pendingBoundProjectRef.current=null;
      if(pendingDrawerSelectionRef.current?.epoch===epoch)pendingDrawerSelectionRef.current=null;
    }
  },[beginNavigation,enterProjectAgent,enterProjectTerminal,openSession,reportNavigationError,projectAgent.isRemoved,projectAgent.selectProject,projectAgent.clear,projectTerminal.clear,projectTerminals.isRemoved,projectTerminals.remove]);

  // Only the Drawer mode buttons confirm a user switch. Restoration/deep-links use the underlying
  // navigation entry directly, and no delayed target result can overwrite this immediate confirmation.
  const switchPerspective = useCallback((view: RootView): void => {
    if (perspectiveRef.current === view) return;
    void restorePerspective(view);
    setBindToast({ text: t(view === 'project' ? 'project.root.switchedProject' : 'project.root.switchedSession'), perspective: view });
  }, [restorePerspective]);

  // Tap an inbox row → mark it seen and deep-link to that pane (cross-session safe). Mirrors the
  // notification-tap resolver: resolve the live session by name, then openSession with the target.
  const openInboxRow = useCallback(async (
    row: ReturnType<typeof inboxRows>[number],
  ): Promise<boolean> => {
    if(row.projectTerminal){setInboxOpen(false);const opened=await openProjectTerminalTarget({...row.projectTerminal,...(row.terminalNotificationId?{terminalNotificationId:row.terminalNotificationId}:{})});if(opened&&!row.terminalNotificationId)setSeen(markInboxSeen(row.pane,row.ts));return opened;}
    if (row.projectAgent) {
      setInboxOpen(false);
      const opened=await openProjectAgentTarget({...row.projectAgent,...(row.terminalNotificationId?{terminalNotificationId:row.terminalNotificationId}:{})});
      if(opened && !row.terminalNotificationId)setSeen(markInboxSeen(row.pane,row.ts));
      return opened;
    }
    const selectionEpoch = beginNavigation();
    const request = projectTargetRequestRef.current;
    const isCurrent = () => selectionEpoch === sessionSelectionRef.current && request === projectTargetRequestRef.current;
    setInboxOpen(false);
    navigationRetryRef.current=()=>{void openInboxRow(row);};
    setCompletedChatEntry(null);
    try {
      const session = (await getSessions()).find((s) => s.name === row.session);
      if(!isCurrent())return false;
      if (!session || session.projectOwned){reportNavigationError(null,t('app.workspaceSessionGone'));return false;}
      // Resolve the window outline once, then use the same selector as Drawer taps. The selector fetches
      // a fresh pane snapshot and commits Session + Window + requested Pane together.
      const windows = await getWindows(session.id, { fresh: true });
      if (!isCurrent()) return false;
      const targetWindow = windows.find((candidate) => candidate.id === row.window);
      if (!targetWindow){reportNavigationError(null,t('app.workspaceTargetUnavailable'));return false;}
      setDrawerOpen(false);
      const opened = await selectCachedSession({ session, windows, window: targetWindow, paneId: row.pane });
      if (opened) {
        if (row.terminalNotificationId) void markCanonicalTerminalRead([row.terminalNotificationId]);
        else setSeen(markInboxSeen(row.pane, row.ts));
      }
      if (opened && row.view === 'done') {
        setCompletedChatEntry({
          paneId: row.pane,
          session: row.session,
          window: row.window,
          request: ++completedChatEntrySeqRef.current,
        });
      }
      return opened;
    } catch (e) {
      if(isCurrent())reportNavigationError(e);
      return false;
    } finally { resumeProjectOpening(selectionEpoch); }
  }, [getWindows, selectCachedSession, reportNavigationError, markCanonicalTerminalRead, openProjectAgentTarget,openProjectTerminalTarget, beginNavigation,resumeProjectOpening]);

  // Take over an orphan (claude running outside tmux): the server spawns `claude --resume` in the chosen
  // target (new session, or a new window of an existing session) and — if kill — SIGTERMs the original,
  // returning the new {session,window,pane}; we navigate into it. Throws on failure (409 gone / session
  // changed / spawn failed) so the takeover sheet can surface it; success closes the sheet + inbox.
  const doTakeover = useCallback(async ({ signal, sessionId, processStart, target, kill, name }: OrphanTakeoverRequest) => {
    const o = takeoverTarget;
    if (!o) return;
    const navigationEpoch=beginNavigation();
    try {
      const out = await takeoverOrphan({ pid: o.pid, sessionId, processStart, target, kill, name }, signal);
      if (signal.aborted || takeoverTargetRef.current !== o) return;
      // Pin the target session into this device's list so the taken-over session is reachable later —
      // without this a brand-new `cc-…` session would vanish from the drawer the moment you navigate away.
      if (out.name) {
        try { setBound(addBoundSession(out.name)); void reportBound(); }
        catch { toast.warning(t('app.bindingNotSaved')); }
      }
      if (kill && !out.killed) toast.warning(t('inbox.orphans.endUnconfirmed'));
      setTakeoverTarget(null);
      setInboxOpen(false);
      try {
        if (out.name && out.session && navigationEpoch===sessionSelectionRef.current) {
          activatePerspective('session');setDrawerOpen(false);
          const opened = await openSession({ id: out.session, name: out.name }, {
            window: out.window ?? null,
            pane: out.pane ?? null,
          },{isCancelled:()=>navigationEpoch!==sessionSelectionRef.current});
          if (!opened && navigationEpoch === sessionSelectionRef.current) toast.warning(t('app.takeoverOpenFailed'));
        }
      } catch (e) {
        if (!handledAuth(e) && navigationEpoch === sessionSelectionRef.current) toast.warning(t('app.takeoverOpenFailed'));
      }
      try { setOrphans(await getOrphans()); } catch { /* refresh best-effort */ }
    } finally { resumeProjectOpening(navigationEpoch); }
  }, [takeoverTarget, openSession, handledAuth, toast, beginNavigation,activatePerspective,resumeProjectOpening]);

  // 清除已完成: advance the high-water mark to the current max ts → all present done rows become history
  // (working/needs are never filtered, so this only clears completed). Button is hidden when no done row.
  const markAllRead = useCallback(() => {
    const canonicalIds = inboxRows(states, seen, readTs == null ? Infinity : readTs)
      .flatMap((row) => row.terminalNotificationId ? [row.terminalNotificationId] : []);
    if (canonicalIds.length) void markCanonicalTerminalRead(canonicalIds, true);
    const m = maxTs(states);
    try { setInboxReadTs(m); setReadTs(m); }
    catch { toast.error(t('inbox.clearUnconfirmed')); }
  }, [states, seen, readTs, markCanonicalTerminalRead, toast]);

  // Resolve exactly the restored session once. Ordinary navigation may follow
  // name changes or replacement ids, which would be unsafe for this result.
  async function openRestoredSession(
    target: { id: string; name: string; logicalId: string }, bind: boolean, dismissed: () => boolean,
  ): Promise<boolean> {
    const navigationEpoch = sessionSelectionRef.current;
    const cancelled = () => dismissed() || navigationEpoch !== sessionSelectionRef.current
      || (!bind && !getBoundSessions().includes(target.name));
    try {
      const rows = await getSessionTopology([target.id], { fresh: true });
      const row = rows.find(({ session }) => session.id === target.id && session.name === target.name
        && !session.projectOwned && !session.backend
        && session.logicalId === target.logicalId);
      if (!row || cancelled()) return false;
      const prepared = await prepareSession(row.session, null, {
        freshTopology: { sessionId: target.id, navigationEpoch, rows: [row] }, isCancelled: cancelled,
      });
      if (!prepared || prepared.switchEpoch !== windowSwitchRef.current || cancelled()) return false;
      if (bind) { setBound(addBoundSession(target.name)); void reportBound(); }
      beginNavigation('session');
      publishSession(prepared.workspace);
      setSessionLoading(false);
      setDrawerOpen(false);
      setSettingsOpen(false);
      closeRecovery();
      return true;
    } catch (error) {
      if (!cancelled()) handledAuth(error);
      return false;
    }
  }

  // Existing sessions bind and open their first window/pane through the normal navigation owner.
  const bindExistingSession = useCallback(async (name: string, label = name): Promise<void> => {
    try { setBound(addBoundSession(name)); }
    catch { throw new Error(t('app.bindingNotSaved')); }
    reportBound();
    setDrawerBoundRevealRevision((revision) => revision + 1);
    setBindOpen(false);
    setBindToast({ text: t('bind.bound', { name: label }) });
    await selectSession(name,undefined,undefined,'first');
  }, [reportBound,selectSession,setBindToast]);

  // A newly created session is live and opens immediately.
  const bindSession = useCallback((name: string) => {
    try { setBound(addBoundSession(name)); void reportBound(); }
    catch { toast.warning(t('app.sessionCreatedUnbound')); }
    setBindOpen(false);
    selectSession(name);
  }, [selectSession, toast]);

  const unbindProject = useCallback((projectId:string):void=>{
    projectBindingGenerationRef.current.set(projectId, (projectBindingGenerationRef.current.get(projectId) ?? 0) + 1);
    if(projectAdoptionRef.current?.project.id===projectId){projectAdoptionRef.current=null;setProjectAdoption(null);}
    const retryOwner=boundProjectRetryRef.current;
    if(retryOwner?.projectId===projectId && navigationRetryRef.current===retryOwner.retry){
      boundProjectRetryRef.current=null;navigationRetryRef.current=null;setNavigationError(null);
    }
    if (perspectiveRef.current === 'project' && projectSelectionRef.current?.projectId === projectId) {
      projectAccessRef.current.ready = false;
      projectAccessRef.current.terminalReady = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      beginNavigation('project', true);
      projectTerminalNavigationRef.current = null;
      roleOpenedRef.current = null;
      navigationRetryRef.current = null;
      setSessionLoading(false);
      history.replaceState(history.state, '', '#');
      return;
    }
    const pending=pendingBoundProjectRef.current;
    if(pending?.projectId!==projectId || pending.request!==projectTargetRequestRef.current)return;
    invalidateProjectTarget();++windowSwitchRef.current;
    pendingBoundProjectRef.current=null;setSessionLoading(false);
  },[beginNavigation,invalidateProjectTarget]);

  const unbindSession = useCallback((name: string) => {
    unbinding.dismiss();
    try { setBound(removeBoundSession(name)); }
    catch { unbinding.error(t('app.bindingNotSaved')); return; }
    reportBound();
    const retryOwner=bindingRetryOwnerRef.current;
    const supersededBinding=retryOwner?.name===name && !retryOwner.isOwner();
    if(retryOwner?.name===name){
      bindingRetryOwnerRef.current=null;
      if(retryOwner.isOwner() && navigationRetryRef.current===retryOwner.retry){
        navigationRetryRef.current=null;setNavigationError(null);
      }
    }
    if(pendingDrawerSelectionRef.current?.name===name){
      pendingDrawerSelectionRef.current=null;
      if(!supersededBinding){
        ++sessionSelectionRef.current;++windowSwitchRef.current;pendingWindowPaneRef.current=null;
        setSessionLoading(false);
      }
    }
    // If the open session was the one removed, fall back to the empty state.
    setCurrent((c) => (c && c.session.name === name ? null : c));
    unbinding.success(t('app.sessionUnbound'));
  }, [unbinding]);

  const selectPane = useCallback((paneId: string) => {
    // Selecting a pane is also a navigation decision. Cancel an older in-flight Window switch so its
    // response cannot overwrite this user's explicit pane choice.
    const bindingOwner=bindingRetryOwnerRef.current;
    if(bindingOwner?.isOwner())setSessionLoading(false);
    navigationRetryRef.current=null;setNavigationError(null);
    ++windowSwitchRef.current;invalidateProjectTarget();
    pendingWindowPaneRef.current = null;
    if (currentRef.current?.paneId !== paneId) setControlsRevision((revision) => revision + 1);
    setCurrent((c) => {
      if (!c || (c.session.backend === 'rex' && !c.panes.some(pane => pane.id === paneId))) return c;
      if(!c.session.projectOwned && perspectiveRef.current==='session')
        remember({ sessionId:c.session.id, sessionName:c.session.name, windowId: c.window.id, paneId });
      return { ...c, paneId, navigationIdentityFromStructure: c.paneId === paneId && !!c.navigationIdentityFromStructure };
    });
  }, [invalidateProjectTarget]);

  // Splice a window's post-split/close panes into `current`: the pane list (when it's the open window)
  // AND that window's cached pane COUNT in the windows strip, so the long-press menu immediately offers
  // the right actions (分屏 for a lone pane vs 管理分屏 once split) instead of a stale count until the
  // next getWindows.
  const refreshPanes = useCallback((windowId: string, panes: HostPane[], identityDiscovery?: AgentDiscoverySnapshot | null) => {
    const selected = currentRef.current;
    if (identityDiscovery !== undefined && selected?.window.id === windowId && panes.length && panes.every(pane => !pane.agentIdentityPending
      && (pane.agent === null || (typeof pane.agent === 'string' && !!pane.agent)))) {
      const window = {...selected.window,panes:panes.length,paneList:panes};
      navigationCanonicalRef.current = {sessionId:selected.session.id,window,
        signal:navigationIdentitySignal(window,identityDiscovery?.runs ?? [],identityDiscovery !== null)};
    }
    setCurrent((c) => {
      if (!c) return c;
      if (!c.windows.some((w) => w.id === windowId)) return c;
      const windows = c.windows.map((w) => {
        if (w.id !== windowId) return w;
        const sameCommand = w.paneList?.filter(old => panes.some(pane => pane.id === old.id && pane.command === old.command));
        return { ...w, panes: panes.length, paneList: mergePaneAgents(sameCommand, panes) };
      });
      if (c.window.id !== windowId) return { ...c, windows };
      const refreshedWindow = windows.find((w) => w.id === windowId) || c.window;
      const mergedPanes = mergePaneAgents(c.panes, panes);
      const paneId = panes.some((pane) => pane.id === c.paneId) || !panes.length
        ? c.paneId
        : pickId(panes, getLastPane(windowId));
      // An inconclusive identity read does not supersede the structural selection's navigation
      // confirmation. Explicit pending/null/Agent and a replaced selection still take effect immediately.
      const navigationIdentityFromStructure = !!c.navigationIdentityFromStructure && paneId === c.paneId
        && panes.some(pane => !pane.agentIdentityPending && !Object.hasOwn(pane, 'agent')
          && refreshedWindow.paneList?.some(known => known.id === pane.id && known.command === pane.command
            && !known.agentIdentityPending && Object.hasOwn(known, 'agent')));
      return { ...c, windows, window: refreshedWindow, panes: mergedPanes, paneId, navigationIdentityFromStructure };
    });
  }, []);

  // tmux rewrites a window's NAME the moment an app starts or stops in it (automatic-rename; measured at
  // ~0.5s), but only a window action re-read the window list, so a tab kept the old name until something
  // unrelated happened. The panes poll carries it along now, so a rename lands on that tick.
  const refreshWindows = useCallback((sessionId: string, windows: HostWindow[]) => {
    setCurrent((c) => {
      if (!c || c.session.id !== sessionId) return c;
      return withNavigationWindows(c, windows);
    });
  }, []);

  const refreshWindowGeometry = useCallback(async (windowId: string, sessionId: string) => {
    const revision = windowGeometryRevisionRef.current.get(windowId);
    const [windows, panes] = await Promise.all([getWindows(sessionId, { fresh: true }), getPanes(windowId, { fresh: true })]);
    if (revision !== windowGeometryRevisionRef.current.get(windowId)) return null;
    refreshWindows(sessionId, windows);
    refreshPanes(windowId, panes);
    const freshWindow = windows.find((window) => window.id === windowId);
    if (freshWindow) {
      setManageWindow((managed) => managed?.id === windowId
        ? { ...managed, ...freshWindow, panes: panes.length, paneList: panes.map((pane) => ({ ...pane })) }
        : managed);
    }
    return { window: freshWindow, panes, windows };
  }, [refreshPanes, refreshWindows]);

  // Persist automatic pane replacement as well as explicit navigation. Without this, a reload after an
  // externally closed pane would briefly retry the same stale id before the topology poll corrected it.
  useEffect(() => {
    const pending = pendingWindowPaneRef.current;
    if (pending && current
      && pending.windowId === current.window.id
      && pending.initialPaneId === current.paneId) return;
    if (current && !current.session.projectOwned && perspectiveRef.current==='session') remember({
      sessionId: current.session.id,
      sessionName: current.session.name,
      windowId: current.window.id,
      paneId: current.paneId,
    });
  }, [current?.session.id, current?.window.id, current?.paneId]);

  // Sizes can change outside handmux (another tmux client, terminal resize, etc.). Management sheets
  // must therefore resolve their target from tmux when they open instead of reusing the dimensions
  // captured when the session/window was first selected. If the refresh itself fails, keep the existing
  // management action available with the last known snapshot; auth failures still return to login.
  const openWindowManagement = useCallback(async (sourceWindow: WorkspaceWindow) => {
    const win = hostWindow(sourceWindow);
    if (!win) return;
    const session = current?.session;
    const sessionId = session?.id;
    if (!sessionId || !session) { setManageWindow(win); return; }
    try {
      const windows = await getWindows(sessionId, { fresh: true });
      const freshWindow = windows.find((w) => w.id === win.id);
      if (!freshWindow) return toast.error(t('app.workspaceTargetUnavailable'));
      setCurrent((c) => {
        if (!c || c.session.id !== sessionId) return c;
        return withNavigationWindows(c, windows);
      });
      setManageWindow(managedWindow(hostWindow(freshWindow), session, windows.map(hostWindow)));
    } catch (e) {
      if (!handledAuth(e)) setManageWindow(managedWindow(win, session, current.windows));
    }
  }, [current?.session, current?.windows, handledAuth, toast]);

  const projectSizeMenu = rootView === 'project' ? (projectTerminalMenu ?? projectRoleMenu) : projectRoleMenu;
  const projectSizeMenuId = projectSizeMenu?.sizeMenu;
  const projectSizeProjectId = projectSizeMenu?.project.id;
  const projectSizeIsTerminal = !!projectTerminalMenu && projectSizeMenu===projectTerminalMenu;
  const projectSizeResourceId = projectSizeIsTerminal ? projectTerminalMenu.snapshot.terminal.id : projectRoleMenu?.role.id;
  const projectSizeEpoch = sessionSelectionRef.current;
  const projectSizeWindow = rootView === 'project' && projectSizeMenuId && windowInManagement?.projectSizeOwner?.menu === projectSizeMenuId
    && windowInManagement.projectSizeOwner.epoch === projectSizeEpoch ? windowInManagement : null;
  useEffect(() => {
    if (needToken || !projectSizeMenuId || !projectSizeProjectId || !projectSizeResourceId) return;
    const epoch = projectSizeEpoch;
    let cancelled = false;
    const ownsRead = () => !cancelled && sessionSelectionRef.current === epoch;
    // A project tab ID is a resource ID. Resolve its owned tmux window even when another tab is selected.
    const runtime = projectSizeIsTerminal
      ? getProjectTerminal(projectSizeProjectId, projectSizeResourceId, 'fresh').then(snapshot => snapshot.runtime)
      : getProjectAgentRuntime(projectSizeProjectId, projectSizeResourceId, 'fresh').then(state=>{
          if(ownsRead())setProjectRoleMenu(menu=>{
            if(menu?.sizeMenu!==projectSizeMenuId)return menu;
            if(state.canStop && state.operationId && state.run?.runId){
              const stopChoice={expectedOperationId:state.operationId,expectedRunId:state.run.runId};
              return {...menu,stopChoice,stopEpoch:epoch};
            }
            if(menu.openedEpoch!==epoch || menu.role.version!==state.roleVersion)return menu;
            const mode=state.canResume && state.operationId ? 'resume'
              : state.canStart && (state.neverStarted || (!state.operationId && state.status==='stopped')) ? 'new' : null;
            return mode?{...menu,launchChoice:{mode,runtime:state,epoch}}:menu;
          });
          return state;
        });
    void runtime.then(async ({target}) => {
      if (!target || !ownsRead() || perspectiveRef.current!=='project') return;
      const windows = (await getWindows(target.sessionId, { fresh: true })).map(hostWindow);
      const window = windows.find(candidate => candidate.id === target.windowId);
      if (!window || !ownsRead() || perspectiveRef.current!=='project') return;
      setManageWindow({ ...managedWindow(window, {id: target.sessionId, name: target.sessionName}, windows),
        projectSizeOwner: {menu: projectSizeMenuId, epoch} });
    }).catch(error => { if (ownsRead()) handledAuth(error); });
    return () => { cancelled = true; };
  }, [needToken, projectSizeMenuId, projectSizeProjectId, projectSizeResourceId, projectSizeIsTerminal, projectSizeEpoch, handledAuth]);

  const openPaneManagement = useCallback(async (paneId: string, targetWindowId = current?.window?.id) => {
    if (!paneId) return;
    const rexRead = isRexPaneAddress(paneId) ? Symbol() : null;
    rexPaneManagementReadRef.current = rexRead;
    if (!targetWindowId) { setManagePane(paneId); return; }
    const sessionSelection = sessionSelectionRef.current;
    const windowAtStart = currentRef.current?.window.id;
    const isCurrentRead = () => {
      const windowId = currentRef.current?.window.id;
      return !rexRead || (rexPaneManagementReadRef.current === rexRead
        && sessionSelectionRef.current === sessionSelection && (windowId === targetWindowId || windowId === windowAtStart));
    };
    const advanceGeometryRevision = () => {
      if (!rexRead) return undefined;
      const revision = (windowGeometryRevisionRef.current.get(targetWindowId) ?? 0) + 1;
      windowGeometryRevisionRef.current.set(targetWindowId, revision);
      return revision;
    };
    const beginRexFlow = () => {
      if (!isRexPaneAddress(paneId)) {
        rexPaneResizeRef.current = null;
        return;
      }
      const selection = Symbol();
      if (rexPaneResizeRef.current?.windowId !== targetWindowId) {
        rexPaneResizeRef.current = { windowId: targetWindowId, selection, pending: Promise.resolve(), restore: null };
      } else {
        rexPaneResizeRef.current.selection = selection;
      }
      setPaneLayoutRestoreReady(!!rexPaneResizeRef.current.restore);
      setPaneSplitError(null);
    };
    // Fence topology and map reads started before or during the fresh ownership read.
    const revision = advanceGeometryRevision();
    try {
      let panes = await getPanes(targetWindowId, { fresh: true });
      if (!isCurrentRead()) return;
      const fresh = !rexRead || windowGeometryRevisionRef.current.get(targetWindowId) === revision;
      if (!fresh) {
        const opened = currentRef.current;
        if (opened?.window.id !== targetWindowId) return;
        panes = opened.panes;
      }
      if (!panes.some(pane => pane.id === paneId)) return;
      if (fresh) {
        advanceGeometryRevision();
        refreshPanes(targetWindowId, panes);
      }
      if (managePaneWindowRef.current !== targetWindowId) {
        if (managePaneWindowRef.current) savedLayoutsRef.current.delete(managePaneWindowRef.current);
        savedLayoutsRef.current.delete(targetWindowId);
        setPaneLayoutRestoreReady(false);
      }
      managePaneWindowRef.current = targetWindowId;
      setManagedPaneWidth(panes.find((pane) => pane.id === paneId)?.width ?? null);
      setManagedPaneHeight(panes.find((pane) => pane.id === paneId)?.height ?? null);
      beginRexFlow();
      setManagePane(paneId);
    } catch (e) {
      if (!handledAuth(e) && isCurrentRead()) {
        managePaneWindowRef.current = targetWindowId;
        setManagedPaneWidth(current?.panes?.find((pane) => pane.id === paneId)?.width ?? null);
        setManagedPaneHeight(current?.panes?.find((pane) => pane.id === paneId)?.height ?? null);
        beginRexFlow();
        setManagePane(paneId);
      }
    }
  }, [current?.window?.id, current?.panes, refreshPanes, handledAuth]);

  const refreshPaneMap = useCallback(async (targetWindowId = current?.window?.id) => {
    if (!targetWindowId) return;
    try {
      if (isRexWindowAddress(targetWindowId)) {
        const revision = windowGeometryRevisionRef.current.get(targetWindowId);
        const panes = await getPanes(targetWindowId, { fresh: true });
        if (windowGeometryRevisionRef.current.get(targetWindowId) === revision) refreshPanes(targetWindowId, panes);
      } else {
        refreshPanes(targetWindowId, await getPanes(targetWindowId, { fresh: true }));
      }
    } catch (e) {
      handledAuth(e);
    }
  }, [current?.window?.id, refreshPanes, handledAuth]);

  const setManagedWindowDimension = useCallback((windowId: string, axis: 'width' | 'height', size: number) => {
    setManageWindow((win) => (win?.id === windowId ? { ...win, [axis]: size } : win));
    setCurrent((state) => {
      if (!state) return state;
      const windows = state.windows.map((win) => (win.id === windowId ? { ...win, [axis]: size } : win));
      return {
        ...state,
        windows,
        window: state.window.id === windowId ? { ...state.window, [axis]: size } : state.window,
      };
    });
  }, []);

  const readResizedPanes = useCallback(async (windowId: string) => {
    const revision = windowGeometryRevisionRef.current.get(windowId);
    const panes = await getPanes(windowId, { fresh: true });
    if (revision !== windowGeometryRevisionRef.current.get(windowId)) return null;
    refreshPanes(windowId, panes);
    return panes;
  }, [refreshPanes]);

  // Neighboring splits may resize the visible pane. Consecutive readbacks can arrive
  // before React commits either, so keep the last accepted dimensions for overlapping steps.
  const lastResizedPane = useRef<HostPane | null>(null);
  const watchGridResize = useCallback((windowId: string, sessionId?: string) => {
    const opened = currentRef.current;
    const terminal = termRef.current;
    if (!terminal || opened?.window.id !== windowId || (sessionId && opened.session.id !== sessionId)) return;
    const atStart = lastResizedPane.current;
    return (panes: readonly HostPane[], showSize = true) => {
      const active = currentRef.current;
      if (termRef.current !== terminal || active?.paneId !== opened.paneId
        || active.window.id !== windowId || active.session.id !== opened.session.id) return;
      const pane = panes.find(item => item.id === opened.paneId);
      if (pane?.width == null || pane.height == null) return;
      const latest = lastResizedPane.current;
      const before = latest !== atStart && latest?.id === pane.id ? latest : opened.panes.find(item => item.id === pane.id);
      lastResizedPane.current = pane;
      if (showSize) terminal.flash({ cols: pane.width, rows: pane.height });
      if (pane.height !== before?.height) terminal.refreshGrid('height');
      else if (pane.width !== before?.width) terminal.refreshGrid('width');
    };
  }, []);

  // Window resizing changes the total grid; tmux redistributes the change through the current layout.
  const resizeManagedWindowDimension = async (win: HostWindow, axis: 'width' | 'height', delta: number, displayedSize: number) => {
    if (!Number.isFinite(displayedSize) || (win.projectSizeOwner && win.projectSizeOwner.epoch !== sessionSelectionRef.current)) return;
    const size = axis === 'width' ? clampCols(displayedSize + delta) : clampRows(displayedSize + delta);
    const sessionId = win.manageSession?.id ?? current?.session?.id;
    const request = ++sizeRequest.current;
    setWindowSizeUnconfirmed(false);
    const resized = watchGridResize(win.id, sessionId);
    setManagedWindowDimension(win.id, axis, size);
    setWindowResizePending((count) => count + 1);
    try {
      await resizeWindow(win.id, axis === 'width' ? size : null, axis === 'height' ? size : null);
      windowGeometryRevisionRef.current.set(win.id, (windowGeometryRevisionRef.current.get(win.id) ?? 0) + 1);
      if (sessionId) {
        const fresh = await refreshWindowGeometry(win.id, sessionId);
        if (fresh) resized?.(fresh.panes);
      }
    } catch (e) {
      if (handledAuth(e) || request !== sizeRequest.current) return;
      setWindowSizeUnconfirmed(true);
      try {
        if (!sessionId) return;
        const fresh = (await refreshWindowGeometry(win.id, sessionId))?.window;
        if (request === sizeRequest.current && fresh?.[axis] !== undefined) setManagedWindowDimension(win.id, axis, fresh[axis]!);
      } catch (refreshError) { handledAuth(refreshError); }
    } finally { setWindowResizePending((count) => Math.max(0, count - 1)); }
  };

  const restoreManagedWindowSize = async (win: HostWindow) => {
    const sessionId = win.manageSession?.id ?? current?.session?.id;
    const sessionName = win.manageSession?.name ?? current?.session?.name;
    if (!sessionId || (win.projectSizeOwner && win.projectSizeOwner.epoch !== sessionSelectionRef.current)) return;
    const request = ++sizeRequest.current;
    setWindowSizeUnconfirmed(false);
    const resized = watchGridResize(win.id, sessionId);
    try {
      await restoreWindowSize(win.id);
      windowGeometryRevisionRef.current.set(win.id, (windowGeometryRevisionRef.current.get(win.id) ?? 0) + 1);
      const geometry = await refreshWindowGeometry(win.id, sessionId);
      if (!geometry) return;
      const { window: fresh, panes, windows } = geometry;
      if (fresh && sessionName) {
        setManageWindow(managed => managed?.id === win.id && managed.projectSizeOwner === win.projectSizeOwner
          ? { ...managed, ...managedWindow({ ...hostWindow(fresh), panes: panes.length, paneList: panes.map((pane) => ({ ...pane })) },
            win.manageSession ?? { id: sessionId, name: sessionName }, windows.map(hostWindow)) }
          : managed);
      }
      resized?.(panes);
      setDrawerWindowOrderVersion((version) => version + 1);
    } catch (e) {
      if (!handledAuth(e) && request === sizeRequest.current) setWindowSizeUnconfirmed(true);
    }
  };

  const windowSizeControls = (win: HostWindow | null) => win && !isRexWindowAddress(win.id) && <>
    {(['width', 'height'] as const).map(axis => {
      const size = win[axis];
      if (typeof size !== 'number' || !Number.isFinite(size)) return null;
      return <ColumnStepper key={axis}
        label={t(axis === 'width' ? 'resize.windowWidth' : 'resize.windowHeight')}
        cols={size} unit={axis === 'width' ? 'resize.columns' : 'resize.rows'}
        onAdjust={(delta, displayedSize) => void resizeManagedWindowDimension(win, axis, delta, displayedSize)}
        onRestore={() => void restoreManagedWindowSize(win)}
        restoreLabel={t('resize.restoreAutoSize')} restoreDisabled={windowResizePending > 0}
      />;
    })}
    {windowSizeUnconfirmed && <p className="sheet-error" role="alert">{t('resize.windowUnconfirmed')}</p>}
  </>;

  const resizeManagedRexGrid = useCallback((resize: PaneGridResize) => {
    const flow = rexPaneResizeRef.current;
    const paneId = managePane;
    if (!flow || !paneId) return;
    const isOpen = () => rexPaneResizeRef.current === flow && currentRef.current?.window.id === flow.windowId;
    setPaneResizePending(count => count + 1);
    flow.pending = flow.pending.then(async () => {
      if (!isOpen()) return;
      const panes = currentRef.current?.panes ?? [];
      if (rexPaneSizeOwners(panes, panes.find(pane => pane.id === paneId), flow.restore?.dividers).size) return;
      const resized = watchGridResize(flow.windowId);
      setPaneSplitError(null);
      let error: string | null = null;
      try {
        const result = await resizeRexGrid(paneId, resize);
        flow.restore = 'dividers' in result ? rememberRexGrid(flow.restore, result) : null;
      } catch (cause) {
        if (handledAuth(cause)) return;
        const code = cause instanceof ApiError ? cause.code : null;
        if ('restore' in resize && code === 'REX_TOPOLOGY_CHANGED') flow.restore = null;
        if (code === 'REX_GRID_OWNED') error = t('resize.rexSizeUnknown');
        else if (code === 'REX_GRID_LIMIT') error = t('resize.rexSizeLimit');
        else if (code === 'REX_GRID_UNAVAILABLE') error = t('resize.rexSizeUnavailable');
        else error = t(cause instanceof ApiError && cause.status === 409 ? 'resize.splitChanged' : 'resize.splitFailed');
      }
      const readbackRevision = (windowGeometryRevisionRef.current.get(flow.windowId) ?? 0) + 1;
      windowGeometryRevisionRef.current.set(flow.windowId, readbackRevision);
      try {
        const panes = await getPanes(flow.windowId, { fresh: true });
        const isCurrentReadback = windowGeometryRevisionRef.current.get(flow.windowId) === readbackRevision;
        if (isCurrentReadback) {
          refreshPanes(flow.windowId, panes);
          if (!error) resized?.(panes, false);
          if (error && flow.restore && rexGridRestoreChanged(flow.restore, panes)) flow.restore = null;
          if (error === t('resize.rexSizeUnknown') && rexPaneSizeOwners(
            panes, panes.find(pane => pane.id === paneId), flow.restore?.dividers,
          ).size) error = null;
        }
      } catch (cause) {
        if (handledAuth(cause)) return;
        error ??= t('resize.splitFailed');
      }
      if (isOpen()) {
        setPaneSplitError(error);
        setPaneLayoutRestoreReady(!!flow.restore);
      }
    }).finally(() => setPaneResizePending(count => count - 1));
  }, [managePane, handledAuth, refreshPanes, watchGridResize]);

  const resizeManagedPaneDimension = useCallback(async (axis: PaneResizeAxis, delta: number, displayedValue: number) => {
    const windowId = current?.window?.id;
    const pane = current?.panes?.find((item) => item.id === managePane);
    const canResize = axis === 'width' ? canResizePaneWidth : canResizePaneHeight;
    if (!windowId || !pane || !canResize(current.panes, pane.id) || !Number.isFinite(displayedValue)) return;
    const size = axis === 'width' ? clampCols(displayedValue + delta) : clampRows(displayedValue + delta);
    const request = ++sizeRequest.current;
    setPaneSplitError(null);
    const resized = watchGridResize(windowId);
    if (axis === 'width') setManagedPaneWidth(size);
    else setManagedPaneHeight(size);
    setPaneResizePending((count) => count + 1);
    try {
      let saved = savedLayoutsRef.current.get(windowId);
      if (saved == null) {
        saved = getWindowLayout(windowId)
          .then((result) => {
            const layout = recordOf(result)?.layout;
            return typeof layout === 'string' ? layout : '';
          })
          .catch(() => '');
        savedLayoutsRef.current.set(windowId, saved);
      }
      const layout = await saved;
      if (layout) {
        savedLayoutsRef.current.set(windowId, layout);
        if (managePaneWindowRef.current === windowId) setPaneLayoutRestoreReady(true);
      } else {
        savedLayoutsRef.current.delete(windowId);
      }
      await resizePane(pane.id, axis === 'width' ? size : null, axis === 'height' ? size : undefined);
      windowGeometryRevisionRef.current.set(windowId, (windowGeometryRevisionRef.current.get(windowId) ?? 0) + 1);
      const panes = await readResizedPanes(windowId);
      if (!panes) return;
      const freshPane = panes.find((item) => item.id === pane.id);
      setManagedPaneWidth(freshPane?.width ?? null);
      setManagedPaneHeight(freshPane?.height ?? null);
      resized?.(panes, pane.id === current.paneId);
    } catch (e) {
      if (handledAuth(e) || request !== sizeRequest.current) return;
      setPaneSplitError(t('resize.splitFailed'));
      try {
        const panes = await readResizedPanes(windowId);
        if (!panes || request !== sizeRequest.current) return;
        const freshPane = panes.find((item) => item.id === pane.id);
        setManagedPaneWidth(freshPane?.width ?? null);
        setManagedPaneHeight(freshPane?.height ?? null);
      }
      catch (refreshError) { handledAuth(refreshError); }
    } finally { setPaneResizePending((count) => Math.max(0, count - 1)); }
  }, [current, managePane, readResizedPanes, handledAuth, watchGridResize]);

  const restoreManagedPaneLayout = useCallback(async () => {
    if (isRexPaneAddress(managePane)) {
      const restore = rexPaneResizeRef.current?.restore;
      if (restore) resizeManagedRexGrid({ restore });
      return;
    }
    const windowId = current?.window?.id;
    if (!windowId) return;
    const saved = savedLayoutsRef.current.get(windowId);
    const request = ++sizeRequest.current;
    setPaneSplitError(null);
    const resized = watchGridResize(windowId);
    const layout = saved && await saved;
    if (!layout) return;
    try {
      await applyWindowLayout(windowId, layout);
      windowGeometryRevisionRef.current.set(windowId, (windowGeometryRevisionRef.current.get(windowId) ?? 0) + 1);
      const panes = await readResizedPanes(windowId);
      if (!panes) return;
      const restoredPane = panes.find((item) => item.id === managePane);
      setManagedPaneWidth(restoredPane?.width ?? null);
      setManagedPaneHeight(restoredPane?.height ?? null);
      resized?.(panes);
      savedLayoutsRef.current.delete(windowId);
      setPaneLayoutRestoreReady(false);
    } catch (e) {
      if (!handledAuth(e) && request === sizeRequest.current) setPaneSplitError(t('resize.splitFailed'));
    }
  }, [current, managePane, readResizedPanes, handledAuth, resizeManagedRexGrid, watchGridResize]);

  // Split `paneId` into two (dir 'h' left|right, 'v' top/bottom); jump the phone to the new pane. The
  // decision logic (call the api, refetch, pick the new pane) lives in paneActions.js — unit-tested there.
  const splitPaneAction = useCallback(async (paneId: string, dir: string) => {
    const windowId = current?.window?.id;
    if (!windowId) return;
    const navigationEpoch = sessionSelectionRef.current;
    const windowEpoch = windowSwitchRef.current;
    closePaneManagement();
    setManageWindow(null);
    savedLayoutsRef.current.delete(windowId);
    try {
      const { panes, selectPaneId } = await runSplitPane({
        paneId, dir, windowId, api: { splitPane: apiSplitPane }, getPanes,
      });
      if (navigationEpoch !== sessionSelectionRef.current) return;
      refreshPanes(windowId, panes);
      setDrawerWindowOrderVersion((version) => version + 1);
      if (isRexWindowAddress(windowId) && windowEpoch !== windowSwitchRef.current) return;
      setOpenMapFor(windowId);
      selectPane(selectPaneId); // you split to work in the new pane
    } catch (e) {
      if (handledAuth(e)) return;
      toast.error(t('pane.splitFailed'));
    }
  }, [current, refreshPanes, selectPane, handledAuth, toast, closePaneManagement]);

  // Close `paneId`; if it was the pane being viewed, re-target to a survivor (via pickId).
  const closeManagedPane = useCallback(async () => {
    const paneId = managePane;
    const windowId = current?.window?.id;
    const viewedPaneId = current?.paneId ?? null;
    if (!paneId || !windowId) return;
    paneClosure.dismiss();
    const navigationEpoch = sessionSelectionRef.current;
    const windowEpoch = windowSwitchRef.current;
    const rexFlow = isRexPaneAddress(paneId) ? rexPaneResizeRef.current : null;
    const rexSelection = rexFlow?.selection;
    const finishClose = () => {
      if (rexFlow) {
        if (rexPaneResizeRef.current === rexFlow && rexFlow.selection === rexSelection) closePaneManagement();
      } else {
        setManagePane(existing => existing === paneId ? null : existing);
      }
    };
    if (!rexFlow) {
      savedLayoutsRef.current.delete(windowId);
      managePaneWindowRef.current = null;
      setManagedPaneWidth(null);
      setManagedPaneHeight(null);
      setPaneLayoutRestoreReady(false);
    }
    let closeAccepted = false;
    try {
      const { panes, selectPaneId } = await runClosePane({
        paneId, windowId, viewedPaneId, getPanes, pickId,
        api: { closePane: async id => { await apiClosePane(id); closeAccepted = true; } },
      });
      if (!panes.length) {
        finishClose();
        paneClosure.warning(t('pane.closeUnconfirmed'));
        return;
      }
      const closed = !panes.some(pane => pane.id === paneId);
      if (closed) forgetPaneAgent(paneId);
      if (navigationEpoch !== sessionSelectionRef.current) return;
      finishClose();
      refreshPanes(windowId, panes);
      setDrawerWindowOrderVersion((version) => version + 1);
      if (isRexWindowAddress(windowId) && windowEpoch !== windowSwitchRef.current) return;
      if (!closed) {
        paneClosure.warning(t('pane.closeUnconfirmed'));
        return;
      }
      if (selectPaneId) selectPane(selectPaneId);
      paneClosure.success(t('pane.closed'));
    } catch (error) {
      finishClose();
      if (handledAuth(error)) return;
      if (closeAccepted) {
        paneClosure.warning(t('pane.closeUnconfirmed'));
        return;
      }
      if (error instanceof ApiError && error.code === 'REX_LAST_PANE') {
        try {
          const panes = await getPanes(windowId, { fresh: true });
          if (navigationEpoch === sessionSelectionRef.current) {
            refreshPanes(windowId, panes);
            setDrawerWindowOrderVersion(version => version + 1);
          }
        } catch (refreshError) {
          if (handledAuth(refreshError)) return;
        }
        paneClosure.info(t('pane.lastPane'));
        return;
      }
      paneClosure.error(t('pane.closeFailed'));
    }
  }, [managePane, current, refreshPanes, selectPane, handledAuth, paneClosure, closePaneManagement, forgetPaneAgent]);

  // Split a SINGLE-pane window straight from its manage sheet — works whether or not it's the open
  // window (a background window has no map to long-press). We split its active pane, then switch the
  // view to that window and land on the new pane, so you actually see the split you just made.
  const splitWindowAction = useCallback(async (win: HostWindow, dir: string) => {
    const sessionId = win.manageSession?.id ?? current?.session?.id;
    const sessionName = win.manageSession?.name ?? current?.session?.name;
    if (!win || !sessionId) return;
    const navigationEpoch = sessionSelectionRef.current;
    const windowEpoch = windowSwitchRef.current;
    setManageWindow(null);
    try {
      const src = await getPanes(win.id, { fresh: true });
      const base = src.find((p) => p.active) || src[0];
      if (!base) return toast.error(t('app.workspaceTargetUnavailable'));
      const { panes, selectPaneId } = await runSplitPane({
        paneId: base.id, dir, windowId: win.id, api: { splitPane: apiSplitPane }, getPanes,
      });
      if (navigationEpoch !== sessionSelectionRef.current) return;
      if (isRexWindowAddress(win.id) && windowEpoch !== windowSwitchRef.current) {
        refreshPanes(win.id, panes);
        setDrawerWindowOrderVersion((version) => version + 1);
        return;
      }
      if (current?.session?.id === sessionId) {
        setControlsRevision((revision) => revision + 1);
        setCurrent((c) => {
          if (!c || c.session.id !== sessionId) return c;
          const paneList = panes.map((pane) => ({ ...pane }));
          const windows = c.windows.map((w) => (w.id === win.id
            ? { ...w, panes: panes.length, paneList }
            : w));
          const nextWindow = windows.find((w) => w.id === win.id) || { ...win, panes: panes.length, paneList };
          return { ...c, windows, window: nextWindow, panes, paneId: selectPaneId, navigationIdentityFromStructure: false };
        });
        if(!current.session.projectOwned && perspectiveRef.current==='session')
          remember({ sessionId, sessionName:current.session.name, windowId: win.id, paneId: selectPaneId });
      } else if (sessionName) {
        // Splitting a background window is the point at which the user explicitly asks to see it.
        const opened = await selectSession(sessionName, win.id, selectPaneId);
        if (!opened) return;
      }
      setDrawerWindowOrderVersion((version) => version + 1);
      setOpenMapFor(win.id);
    } catch (e) {
      if (handledAuth(e)) return;
      toast.error(t('pane.splitFailed'));
    }
  }, [current, handledAuth, toast, refreshPanes, selectSession]);

  // "管理分屏" on a multi-pane window's manage sheet → open the split map AND its pane-manage sheet on the
  // current pane, so you land straight in "manage the split" (tap another tile to re-target). If that
  // window isn't the open one, switch to it first (only the active window renders a map).
  //
  // History-stack ordering matters: closing the manage-window sheet unwinds its back-button entry via a
  // DEFERRED history.back(). If we push the pane sheet's OWN back-button entry before that fires, the
  // deferred back() pops the pane sheet's fresh entry and its popstate slams the sheet shut — you'd see
  // only the map. So the manage-window entry must unwind BEFORE the pane sheet opens: the non-current
  // branch gets that gap for free from selectWindow's network await; the current-window branch explicitly
  // waits for the unwinding popstate.
  const manageSplit = useCallback(async (sourceWindow: WorkspaceWindow) => {
    const win = hostWindow(sourceWindow);
    if (!win) return;
    // The split map is portalled above the workspace surface. Close the Drawer only when
    // the user explicitly chooses this action; opening the Window action menu must leave it open.
    setDrawerOpen(false);
    let paneId = current?.paneId;
    const targetSessionId = win.manageSession?.id ?? current?.session?.id;
    const targetSessionName = win.manageSession?.name ?? current?.session?.name;
    if (targetSessionId !== current?.session?.id) {
      setManageWindow(null);
      if (!targetSessionName || !await selectSession(targetSessionName, win.id)) return;
      paneId = currentRef.current?.paneId;
    } else if (win.id !== current?.window?.id) {
      setManageWindow(null);
      paneId = (await selectWindow(win)) ?? undefined;
    } else {
      await new Promise<void>((resolve) => {
        const fin = () => { clearTimeout(timer); window.removeEventListener('popstate', fin); resolve(); };
        const timer = setTimeout(fin, 80); // fallback: no overlay entry to unwind → no popstate
        window.addEventListener('popstate', fin);
        setManageWindow(null);
      });
    }
    if (!paneId) return; // switch failed (no panes / auth) — don't strand an openMapFor for a window that never mounts
    setOpenMapFor(win.id);
    await openPaneManagement(paneId, win.id);
  }, [current, selectSession, selectWindow, openPaneManagement]);

  // Reload the recent (send) history whenever the open session OR window changes — history is
  // window-level, keyed by session NAME + window ID. Use the tmux window ID (@N), which is stable for the
  // window's life — NOT window.name, which tmux auto-renames to the running command, so keying by name
  // made the key drift under you and the history "vanish" moments after a send.
  const recentSession = current?.session?.name;
  const recentWin = current?.window?.id;
  useEffect(() => {
    setRecent(recentSession && recentWin ? getRecent(recentSession, recentWin) : []);
  }, [recentSession, recentWin]);

  // Sync idea count for the badge when the active window changes.
  const ideaSession = current?.session?.name;
  const ideaWin = windowIdeaKey(current?.window);
  const ideaRexLegacyName = current && isRexWindowAddress(current.window.id) ? legacyRexWindowIdeaName(current.window) : undefined;
  const ideaRexLegacyWindows = ideaRexLegacyName ? current?.windows : undefined;
  useEffect(() => {
    if (ideaSession && ideaRexLegacyName && ideaRexLegacyWindows) {
      migrateWindowIdeas(() => migrateRexWindowIdeas(ideaSession, ideaRexLegacyWindows, ideaRexLegacyName));
    }
    setIdeaCount(ideaSession && ideaWin ? getIdeas(ideaSession, ideaWin).length : 0);
  }, [ideaSession, ideaWin, ideaRexLegacyName, ideaRexLegacyWindows, migrateWindowIdeas]);

  // Seeing a pane clears its pending notification (you've arrived; the alert has done its job).
  useEffect(() => {
    // Both perspectives share the visible workspace. Full-screen tools obscure it, so completion
    // behind Files/Git/Browser/Settings remains unread until the user returns to the pane.
    if (!terminalOverlayOpen && current?.paneId) {
      clearPaneNotification(current.paneId);
    }
  }, [rootView, terminalOverlayOpen, current?.paneId]);

  // While a pane is open, keep it marked "seen" as new events land — you're watching it live. New Core
  // terminal events use the service-level read ledger; only an older Server falls back to device-local ts.
  useEffect(() => {
    // A project role uses the same visible Surface and read ledger as an ordinary terminal.
    const pane = current?.paneId;
    if (!pane || terminalOverlayOpen) return;
    const state = visibleCurrentPaneState('session', pane, states);
    if (!state) return;
    if (state?.terminalUnread && state.terminalNotificationId) {
      void markCanonicalTerminalRead([state.terminalNotificationId]);
      return;
    }
    const ts = state?.ts;
    if (ts != null && getInboxSeen()[pane] !== ts) setSeen(markInboxSeen(pane, ts));
  }, [rootView, terminalOverlayOpen, current?.paneId, states, markCanonicalTerminalRead]);

  // Web Share Target: when launched from the system share sheet (Android only — iOS Safari has no
  // share target, so this never fires there), sw.js stashed the file in a cache and redirected with
  // ?share. Pull it out and open the file browser to pick a destination + upload. Runs once on launch;
  // clearing the flag up front keeps StrictMode's double-invoke (and any refresh) from re-triggering.
  useEffect(() => {
    if (!hasShareFlag()) return;
    clearShareFlag();
    let cancelled = false;
    (async () => {
      const file = await takeSharedFile();
      if (cancelled || !file) return;
      setPendingShare(file);
      ++docOpenSequenceRef.current;
      docTabs.activate('home');
      setFileManagerOpen(true);
    })();
    return () => { cancelled = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- launch-time intake, run once

  useEffect(()=>{
    if(needToken)return;
    const sync=()=>{if(document.visibilityState==='visible')void reportBound()};
    void reportBound();document.addEventListener('visibilitychange',sync);
    return()=>document.removeEventListener('visibilitychange',sync);
  },[needToken]);

  // A notification tap deep-links here. Two delivery paths converge on one resolver:
  //  • SW WindowClient.navigate() changes our hash → 'hashchange' (live app), or reloads → boot effect.
  //  • SW postMessage({type:'navigate'}) — fallback for engines without navigate().
  // openSession's own writeSessionHash uses replaceState (no hashchange), so this can't self-loop.
  useEffect(() => {
    if (needToken) return;
    const go=({session,window,pane}:{session?:string|null;window?:string|null;pane?:string|null})=>{
      if(session)void selectSession(session,window??undefined,pane??undefined);
    };
    const onMsg = (event: MessageEvent<unknown>) => {
      const data = recordOf(event.data);
      if (!data) return;
      if(data.type==='navigate-project-terminal'&&typeof data.projectId==='string'&&typeof data.terminalId==='string')void openProjectTerminalTarget({projectId:data.projectId,terminalId:data.terminalId,...(typeof data.terminalNotificationId==='string'?{terminalNotificationId:data.terminalNotificationId}:{})});
      else if(data.type==='navigate-project-agent' && typeof data.projectId==='string' && typeof data.roleId==='string')void openProjectAgentTarget({projectId:data.projectId,roleId:data.roleId,...(typeof data.terminalNotificationId==='string'?{terminalNotificationId:data.terminalNotificationId}:{})});
      else if (data.type === 'navigate') void go({
        session: typeof data.session === 'string' ? data.session : null,
        window: typeof data.window === 'string' ? data.window : null,
        pane: typeof data.pane === 'string' ? data.pane : null,
      });
      else if (data.type === 'navigate-inbox' && typeof data.id === 'string') {
        setNotifInboxOpen(true); setPendingNotifDetail(data.id);
      }
    };
    const onHash = (event?:Event) => {
      const r=readRoute();
      const state=history.state;
      if(event && (state?.exitRoot || state?.exitGuard || state?.overlay || state?.fileOverlay || state?.gitOverlay)){
        const session=perspectiveRef.current==='session'?currentRef.current?.session:null;
        if(session && !session.projectOwned)writeSessionHash(session.name);
        else history.replaceState(history.state,'','#');
        return;
      }
      if(r.projectId&&r.terminalId)void openProjectTerminalTarget({projectId:r.projectId,terminalId:r.terminalId,...(r.terminalNotificationId?{terminalNotificationId:r.terminalNotificationId}:{})});
      else if(r.projectId && r.roleId)void openProjectAgentTarget({projectId:r.projectId,roleId:r.roleId,...(r.terminalNotificationId?{terminalNotificationId:r.terminalNotificationId}:{})});
      else if(r.session && (r.window!==null || r.pane!==null))go(r);
      // Cold legacy hashes are handled by initial restore below. Overlay/exit-guard traversal can
      // reveal an older App-written hash: it closes a history layer, not a new workspace selection.
      else if(r.session && event){
        // A new legacy hash still uses bound restoration; structured/SW targets stay explicit.
        void restorePerspective('session',true,r.session);
      }
    };
    onHash();
    navigator.serviceWorker?.addEventListener('message', onMsg);
    window.addEventListener('hashchange', onHash);
    return () => {
      navigator.serviceWorker?.removeEventListener('message', onMsg);
      window.removeEventListener('hashchange', onHash);
    };
  }, [needToken, selectSession, openProjectAgentTarget,openProjectTerminalTarget,restorePerspective]);

  // Cold-launch deep-link: a notification tap opened `/#/inbox/<id>`. Open the page+detail, mark read, then
  // clean the hash (replaceState) so the back-button/exit-guard state machines aren't left on an inbox URL.
  useEffect(() => {
    if (needToken) return;
    const r = readRoute();
    if (r.inbox) {
      setNotifInboxOpen(true);
      if (r.inboxId) setPendingNotifDetail(r.inboxId);
      history.replaceState(history.state, '', '#');
    }
  }, [needToken]); // eslint-disable-line react-hooks/exhaustive-deps -- launch-time deep-link, run once

  // Fetch the manual-push inbox: on mount, on foreground, and each time the inbox page opens/closes (so a
  // delete/open-detail reconciles). Manual pushes are low-frequency → no live polling. Prune the read-id
  // set to ids still present so it can't grow unbounded.
  useEffect(() => {
    if (needToken) return;
    let alive = true;
    const refresh = async () => {
      const mutation = notifMutationRef.current;
      try {
        const list = await getNotifications();
        if (!alive || mutation !== notifMutationRef.current) return;
        setNotifItems(list);
        setReadIds(pruneReadInboxIds(list.map((n) => n.id)));
        setNotifError('');
      } catch (e) {
        if (alive && mutation === notifMutationRef.current && !handledAuth(e)) {
          // Preserve known client stages (SW/config timeouts) and HTTP status instead of collapsing
          // every real failure into the same generic text. Unknown network errors stay user-friendly.
          const error = recordOf(e);
          const detail = typeof error?.code === 'string' && error.code.startsWith('push.')
            ? (typeof error.message === 'string' ? error.message : '')
            : (typeof error?.status === 'number' ? `HTTP ${error.status}` : '');
          setNotifError(detail ? `${t('pushInbox.loadFailed')} (${detail})` : t('pushInbox.loadFailed'));
        }
      }
    };
    refresh();
    const onVis = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; document.removeEventListener('visibilitychange', onVis); };
  }, [needToken, notifInboxOpen, notifRetrySeq, handledAuth]);

  const discoverRecoveredRun = useCallback(async (
    paneId: string,
    sessionId: string,
    agentId: string,
  ): Promise<AgentRunRef | null> => {
    const next = await getAgentDiscovery();
    setAgentDiscovery(next);
    return next.runs.find((candidate) => candidate.agentId === agentId
      && candidate.paneId === paneId && candidate.sessionId === sessionId) ?? null;
  }, []);
  const conversationRecovery = useConversationActivationRecovery(
    projectLiveReady ? currentPaneId : null,
    projectLiveReady && lens === 'chat' && agentDiscovery?.descriptors.some(descriptor =>
      descriptor.capabilities.conversationActivation === true && isAgentConversationEnabled(descriptor.id)) === true,
    discoverRecoveredRun,
    onAuthFail,
  );
  const authoritativePaneSession = (projectLiveReady ? agentDiscovery : null)?.runs.find((candidate) => (
    candidate.paneId === currentPaneId && !!candidate.sessionId
  )) ?? null;
  const authoritativePaneRun = authoritativePaneSession ?? (projectLiveReady ? agentDiscovery : null)?.runs.find((candidate) => (
    candidate.paneId === currentPaneId
  )) ?? null;
  const currentAgent = currentPaneAgent(current, states, conversationActivationOwnershipPin);
  const rememberedRestartAgent = currentPaneId
    ? chatAgentByPaneRef.current.get(currentPaneId)
      ?? localStorage.getItem(`tw_chat_agent_${currentPaneId}`) : null;
  const restartPaneAgent = currentAgent ?? authoritativePaneSession?.agentId ?? rememberedRestartAgent;
  const verifiedRestartAgent = currentAgent ?? authoritativePaneSession?.agentId ?? null;
  const restartLookupEnabled = !projectAgent.selection && projectLiveReady && lens === 'chat' && (verifiedRestartAgent
    ? agentDiscovery?.descriptors.some((descriptor) => descriptor.id === verifiedRestartAgent
      && descriptor.capabilities.conversationRestart === true) === true
    : agentDiscovery?.descriptors.some((descriptor) => (
      descriptor.capabilities.conversationRestart === true
    )) === true);
  const conversationRestart = useConversationRestart(
    authoritativePaneSession?.agentId === restartPaneAgent ? authoritativePaneSession : null,
    restartLookupEnabled,
    onAuthFail,
    projectLiveReady ? currentPaneId : null,
    verifiedRestartAgent,
  );
  const conversationRestartInProgress = projectLiveReady && conversationRestart.status === 'restarting';
  useEffect(() => {
    if (conversationRestart.error) {
      toast.error(`${t('chat.restart.notStarted')} ${conversationRestart.error}`);
    }
  }, [conversationRestart.error]);
  const durableRestartRecovery = projectLiveReady && conversationRestart.status !== 'restarting'
    ? conversationRestartRecoveryForPane(conversationRestart.receipt, authoritativePaneRun) : null;
  const previousChatAgent = current?.paneId ? chatAgentByPaneRef.current.get(current.paneId) : null;
  const retainSelectedConversation = lens === 'chat' && !!current?.paneId && !!previousChatAgent
    && conversationIdentityByPaneRef.current.has(`${current.paneId}\0${previousChatAgent}`);
  // A receipt only bridges the shell gap where Runtime has no verified current run. Any discovered run,
  // including a native sessionless Codex, wins without mutating the durable recovery record. An already
  // selected, verified conversation likewise keeps its history when discovery temporarily loses the run.
  const durableActivationRecovery = !projectLiveReady || retainSelectedConversation ? null : conversationRecoveryForSessionlessPane(
    conversationRecovery.receipt,
    authoritativePaneRun,
  );
  const durableConversationRecovery = durableRestartRecovery ?? durableActivationRecovery;
  const restartRecoveryGuideVisible = Boolean(durableRestartRecovery) || conversationRestartInProgress;
  const recoveryLookupUncertain = conversationRecovery.status === 'loading'
    || conversationRecovery.status === 'unknown'
    || conversationRestart.status === 'loading' || conversationRestart.status === 'unknown';

  // A controlled takeover briefly replaces the old Codex with a shell before the managed Codex child is
  // visible. Pin that pane's identity through the gap so the chat page and its App Server poll do not
  // disappear halfway through startup.
  const canonicalCurrentAgent = hasCanonicalCurrentPaneAgent(current);
  // The pane's last verified Agent owns an explicitly selected chat view until the user leaves it. Runtime
  // and tmux discovery are asynchronous health signals: a transient null must not replace the Conversation Surface with a
  // freshly mounted Terminal and then switch back on the next poll.
  if (current?.paneId && currentAgent) {
    if (chatAgentByPaneRef.current.get(current.paneId) !== currentAgent) {
      clearPaneConversationIdentities(conversationIdentityByPaneRef.current, current.paneId);
      rememberRecent(chatAgentByPaneRef.current, current.paneId, currentAgent);
      localStorage.setItem(`tw_chat_agent_${current.paneId}`, currentAgent);
    }
  } else if (current?.paneId && canonicalCurrentAgent
    && !retainSelectedConversation
    && !(lens === 'chat' && (durableConversationRecovery || recoveryLookupUncertain))) {
    // A shell must not resurrect an old conversation after the user leaves chat. While chat is selected,
    // its verified identity owns the readable history, independently of the current process/run lease.
    forgetPaneAgent(current.paneId);
  }
  const persistedChatAgent = current?.paneId
    ? localStorage.getItem(`tw_chat_agent_${current.paneId}`) : null;
  const chatAgent = current?.paneId
    ? currentAgent ?? projectConversationDisplayIdentity?.agentId ?? authoritativePaneSession?.agentId
      ?? durableRestartRecovery?.agentId
      ?? conversationActivationDisplayTarget?.agentId
      ?? (durableActivationRecovery
        ? activationRecoveryAgentId(durableActivationRecovery.recovery) : null)
      ?? (canonicalCurrentAgent && !retainSelectedConversation
        && !(lens === 'chat' && recoveryLookupUncertain)
        ? null : chatAgentByPaneRef.current.get(current.paneId)
        ?? (persistedChatAgent && persistedChatAgent.length <= 64 ? persistedChatAgent : null))
    : null;
  const rawCurrentKind = current?.paneId ? states[current.paneId]?.kind : null;
  const currentKind = rawCurrentKind === 'working' || rawCurrentKind === 'permission'
    || rawCurrentKind === 'compacting' || rawCurrentKind === 'error' ? rawCurrentKind : null;

  const requestChatFollowLatest = useCallback((paneId: string): void => {
    setChatFollowLatest((currentRequest) => ({
      paneId,
      request: currentRequest.request + 1,
    }));
  }, []);

  const consumeCompletedChatEntry = useCallback((request: number): void => {
    setCompletedChatEntry((currentRequest) => (
      currentRequest?.request === request ? null : currentRequest
    ));
  }, []);

  // Record a just-sent command into this WINDOW's recent history (deduped + capped in storage).
  const onCommandSent = useCallback((cmd: string, submitted = true) => {
    termRef.current?.wake?.(); // a dock send/fill landed → wake the poll loop (covers BottomDock too)
    if (submitted && current?.paneId) noteActivity(current.paneId);
    const paneId = current?.paneId;
    const name = current?.session?.name;
    const win = current?.window?.id; // stable window ID, not the auto-renamed window.name
    if (name && win) setRecent(pushRecent(name, win, cmd));
  }, [current, noteActivity]);

  // ★/☆ on a panel row: toggle membership of the global favorites list.
  const toggleFavorite = useCallback((cmd: string) => {
    setFavorites(getFavorites().includes(cmd) ? removeFavorite(cmd) : addFavorite(cmd));
  }, []);
  // ✕ on a history row: drop that one entry from THIS window's recent history.
  const removeRecentCmd = useCallback((cmd: string) => {
    const name = current?.session?.name;
    const win = current?.window?.id; // stable window ID, not the auto-renamed window.name
    if (name && win) setRecent(removeRecent(name, win, cmd));
  }, [current]);

  // The current pane's cwd (from /panes), used as the default base when resolving a relative doc path.
  const currentPaneCwd = current?.panes?.find((p) => p.id === current.paneId)?.cwd || null;

  const refreshAgentRun = useCallback(async (stale: AgentRunRef, isCurrent?: () => boolean): Promise<AgentRunRef | null> => {
    const result = await fetchDiscoverySnapshot();
    if (isCurrent?.() === false || result.epoch !== sessionSelectionRef.current
      || result.sequence !== discoveryReadSequence.current) return null;
    if (!result.snapshot) throw result.error;
    applyDiscoverySnapshot(result);
    return result.snapshot.runs.find((candidate) => (
      candidate.agentId === stale.agentId && candidate.paneId === stale.paneId
      && candidate.sessionId === stale.sessionId
    )) ?? null;
  }, [fetchDiscoverySnapshot, applyDiscoverySnapshot]);
  const discoverActivatedRun = useCallback(async (stale: AgentRunRef, signal?: AbortSignal): Promise<AgentRunRef | null> => {
    const next = await getAgentDiscovery(signal);
    if (signal?.aborted) return null;
    setAgentDiscovery(next);
    return next.runs.find((candidate) => (
      candidate.paneId === stale.paneId
      && (candidate.sessionId !== undefined || candidate.agentId !== stale.agentId)
    )) ?? null;
  }, []);

  const discoveredAgentRun: AgentRunRef | null = agentDiscovery?.runs.find((run) => (
    run.paneId === current?.paneId && run.agentId === chatAgent
  )) ?? null;
  // Run leases are process-local and revoked authoritatively. Keeping the previous lease across a missing
  // discovery snapshot creates an infinite stale-run loop after exit/restart; the selected chat lens stays
  // mounted without it and reconnects as soon as Runtime publishes the replacement.
  const currentAgentRun = !projectLiveReady ? null : canonicalCurrentAgent && !currentAgent ? null : discoveredAgentRun;
  const activationPending = activationTargetMatches(
    conversationActivationTarget, currentPaneId, chatAgent,
  );
  // Keep the confirmed source lease stable while Runtime moves through raw process → shell → managed
  // process. A replacement sessionless run is not ready yet and must not abort/restart activation.
  const activationRun = projectLiveReady ? activationRunFor(
    conversationActivationDisplayTarget, currentPaneId, currentAgentRun,
  ) : null;
  const currentAgentDescriptor = agentDiscovery?.descriptors.find((descriptor) => (
    descriptor.id === chatAgent
  )) ?? null;
  // A missing descriptor is still unknown. An explicit false cannot own a
  // saved chat lens in an otherwise usable ordinary project terminal.
  const projectTerminalChatUnsupported = !!projectTerminal.selection
    && currentAgentDescriptor?.capabilities.conversation === false;
  const conversationEnabled = chatAgent
    ? isAgentConversationEnabled(chatAgent) : false;
  const composerSurfaceKey = current?.session?.id && current?.window?.id
    ? `${current.session.id}\0${current.window.id}` : null;
  const lastComposerIdentityRef = useRef<{
    surfaceKey: string;
    revision: number;
    identity: AgentConversationIdentity;
  } | null>(null);
  const composerRetainedForSurface = lastComposerIdentityRef.current?.surfaceKey === composerSurfaceKey
    && lastComposerIdentityRef.current?.revision === controlsRevision;
  // A chat window switch clears panes before the replacement Agent is known. Keep the existing Composer
  // alive through that short topology gap so opening the keyboard immediately cannot fall back to the
  // terminal dock and then remount a second input when /panes returns.
  const composerSurfaceTransitionPending = lens === 'chat'
    && lastComposerIdentityRef.current !== null
    && (current?.panes.length === 0 || (chatAgent !== null && conversationEnabled));
  const projectConversationAgent = projectAgent.runtime?.agentId ?? projectAgent.role?.agentId;
  const projectConversationDescriptor = agentDiscovery?.descriptors.find(descriptor => descriptor.id === projectConversationAgent);
  const projectConversationEnabled = !!projectConversationAgent && isAgentConversationEnabled(projectConversationAgent);
  // Navigation availability is independent of session readiness and grants no read/write/activation
  // authority. A stopped carrier keeps its role startup entry even when Conversation is disabled.
  const projectStartupAvailable = !!projectAgent.selection && (projectAgent.runtime?.carrierDead === true
    || projectAgent.runtime?.canStart === true || projectAgent.runtime?.canResume === true
    || projectAgent.runtime?.error === 'launch-unsupported');
  const projectChatAllowed = projectStartupAvailable || (projectConversationEnabled
    && (projectConversationDescriptor?.capabilities.conversation === true
      || (!projectConversationDescriptor && lens === 'chat')));
  const projectChatLensEnabled = !!projectAgent.selection && projectChatAllowed && !!roleTarget
    && displayWorkspace?.session.id === roleTarget.sessionId && displayWorkspace.session.name === roleTarget.sessionName
    && displayWorkspace.window.id === roleTarget.windowId && displayWorkspace.paneId === roleTarget.paneId;
  const chatLens = lens === 'chat' && !currentPaneIsPlaceholder && !projectTerminalChatUnsupported
    && (projectAgent.selection ? projectChatAllowed
      : (currentPaneIdentityPending || conversationEnabled || recoveryLookupUncertain || !!durableConversationRecovery
        || composerRetainedForSurface || composerSurfaceTransitionPending));
  terminalActivityOwnerRef.current = {paneId:current?.paneId ?? null,
    allowed:!needToken && projectCarrierWritable && !chatLens};
  const conversationActivation = useAgentConversationActivation(
    chatLens && (!projectTerminal.selection||projectLiveReady) && currentAgentDescriptor?.capabilities.conversationActivation === true
      ? activationRun : null,
    chatLens && (!projectTerminal.selection||projectLiveReady) && currentAgentDescriptor?.capabilities.conversationActivation === true,
    discoverActivatedRun,
    onAuthFail,
  );
  // A failed capability GET is not an operation. The server's session fence remains authoritative
  // for uncertain writes; locally pause only an actual operation or recovery receipt.
  const restartDeliveryPaused = ['restarting', 'recovering'].includes(
    conversationRestart.status,
  ) || durableRestartRecovery !== null || (conversationRestart.status !== 'ready'
    && conversationRestart.receipt !== null && authoritativePaneSession !== null
    && conversationRestart.receipt.agentId === authoritativePaneSession.agentId
    && conversationRestart.receipt.paneId === authoritativePaneSession.paneId
    && conversationRestart.receipt.recovery.sessionId === authoritativePaneSession.sessionId);
  const conversationIdentityKey = current?.paneId && chatAgent
    ? `${current.paneId}\0${chatAgent}` : null;
  if (conversationIdentityKey && currentAgentRun?.sessionId
    && currentAgentDescriptor?.capabilities.conversation === true) {
    rememberRecent(conversationIdentityByPaneRef.current, conversationIdentityKey, {
      agentId: currentAgentRun.agentId,
      paneId: currentAgentRun.paneId,
      sessionId: currentAgentRun.sessionId,
    });
  }
  const activationOwner = conversationActivation.owner;
  const takeoverAvailable = !!currentAgentRun && !!activationOwner
    && conversationActivation.status === 'ready'
    && conversationActivation.descriptor !== null
    && activationOwner.agentId === currentAgentRun.agentId
    && activationOwner.paneId === currentAgentRun.paneId
    && activationOwner.runId === currentAgentRun.runId;
  invalidateRememberedConversationOnTakeover(
    conversationIdentityByPaneRef.current,
    conversationIdentityKey,
    currentAgentRun,
    takeoverAvailable,
  );
  const rememberedConversationIdentity = conversationIdentityKey
    ? conversationIdentityByPaneRef.current.get(conversationIdentityKey) ?? null : null;
  // A sessionless process is only authoritatively native/unmanaged after its activation descriptor is
  // available. While the managed App Server restarts, show explicit restart progress instead of
  // reclassifying the temporarily sessionless process as an unmanaged takeover.
  const currentConversationIdentity = durableConversationRecovery || conversationRestartInProgress
    ? null
    : activationPending && !currentAgentRun?.sessionId
    ? null
    : conversationIdentityForActivation(
      currentAgentRun,
      rememberedConversationIdentity,
      takeoverAvailable,
    );
  // Conversation capability owns one normalized Web Surface for every Agent. Provider identity stops at
  // Runtime discovery; Timeline and Composer never select a provider-specific implementation.
  const normalizedConversationRun = currentAgentDescriptor?.capabilities.conversation === true
    && currentAgentRun?.sessionId
    ? currentAgentRun : null;
  const conversationAccessReady = projectLiveReady && (!projectAgent.selection || normalizedConversationRun !== null);
  // Descriptor availability gates live operations, not the last verified history. Empty discovery during
  // restart must leave the identity intact so useAgentConversation can retain its projection and reconnect.
  const normalizedConversationIdentity = projectAgent.selection
    ? projectConversationDisplayIdentity ?? (retainedProjectConversation ? currentConversationIdentity ?? {
      agentId:retainedProjectConversation.nativeAgentId!,paneId:retainedProjectConversation.workspace.paneId,
      sessionId:retainedProjectConversation.nativeSessionId!,
    } : null)
    : currentConversationIdentity;
  // Keep the composer mounted while a selected conversation is temporarily
  // unresolved (for example during the first content fetch). Replacing it with
  // null would destroy the focused textarea and dismiss the soft keyboard.
  //
  // The pane's Agent (probed from /panes) and Runtime's run are published on separate cadences, so a
  // re-identification leaves a window where the two disagree and this pane has no resolved identity — while
  // the composer the user is typing in is still on screen. That window must not tear the composer down
  // either: unmounting the focused textarea dismisses the phone's keyboard mid-typing (measured: the pane
  // probe settles on another Agent one poll before its run is published, and the composer vanishes). Holding
  // it costs nothing — with the identity gone the descriptor is gone too, so the send button is already
  // disabled and the draft cannot reach the wrong conversation. A takeover/activation guide is the one case
  // that owns the page instead, so the composer still stands down for it.
  if (composerSurfaceKey && normalizedConversationIdentity) {
    lastComposerIdentityRef.current = {
      surfaceKey: composerSurfaceKey,
      revision: controlsRevision,
      identity: normalizedConversationIdentity,
    };
  }
  const heldByGuide = !!durableConversationRecovery || conversationRestartInProgress || activationPending
    || takeoverAvailable;
  const retainedComposerIdentity = !heldByGuide
    && lastComposerIdentityRef.current?.surfaceKey === composerSurfaceKey
    && lastComposerIdentityRef.current?.revision === controlsRevision
    ? lastComposerIdentityRef.current.identity : null;
  const retainedComposerIdentityAcrossSurface = !heldByGuide && composerSurfaceTransitionPending
    ? lastComposerIdentityRef.current?.identity ?? null : null;
  const composerIdentity = projectAgent.selection ? normalizedConversationIdentity : normalizedConversationIdentity ?? (chatLens
    ? (recoveryLookupUncertain ? rememberedConversationIdentity : null)
      ?? retainedComposerIdentityAcrossSurface ?? retainedComposerIdentity
    : null);
  const chatLensAvailable = !currentPaneIsPlaceholder && currentAgentDescriptor?.capabilities.conversation === true
    && conversationEnabled
    && (!!normalizedConversationRun || !!normalizedConversationIdentity
      || !!durableConversationRecovery
      || (currentAgentDescriptor.capabilities.conversationActivation === true && !!activationRun));
  // `lens` is the sole view owner. Availability controls only whether a terminal pane can opt into chat;
  // it must never evict an already selected chat view during a transient discovery or connection outage.
  useEffect(() => {
    if (
      lens !== 'chat'
      || (!projectTerminalChatUnsupported && (projectAgent.selection ? projectChatAllowed
        : (conversationEnabled || currentPaneIdentityPending || recoveryLookupUncertain
          || composerRetainedForSurface || composerSurfaceTransitionPending)))
      || !current?.paneId
    ) return;
    setLens('terminal');
    localStorage.setItem(`tw_lens_${current.paneId}`, 'terminal');
  }, [composerRetainedForSurface, composerSurfaceTransitionPending, conversationEnabled,
    current?.paneId, lens, recoveryLookupUncertain, projectAgent.selection, projectChatAllowed, projectTerminalChatUnsupported, currentPaneIdentityPending, setLens]);
  const conversationAgents = (agentDiscovery?.descriptors ?? [])
    .filter((descriptor) => descriptor.capabilities.conversation)
    .map((descriptor) => ({
      id: descriptor.id,
      label: descriptor.label,
      enabled: conversationEnabledByAgent[descriptor.id]
        ?? getAgentConversationEnabled(descriptor.id),
      experimental: descriptor.capabilityMetadata?.conversation?.experimental === true,
    }));
  const toggleAgentConversation = useCallback((agentId: string, enabled: boolean): void => {
    setAgentConversationEnabled(agentId, enabled);
    setConversationEnabledByAgent((currentValue) => ({ ...currentValue, [agentId]: enabled }));
    if (!enabled && agentId === chatAgent && current?.paneId
      && !projectStartupAvailable) {
      setLens('terminal');
      localStorage.setItem(`tw_lens_${current.paneId}`, 'terminal');
    }
  }, [chatAgent, current?.paneId, projectStartupAvailable, setLens]);
  const controlsReadbackRef = useRef<{ run: AgentRunRef | null; refresh: () => Promise<void> } | null>(null);
  const captureControlsReadback = useCallback((target: AgentRunRef) => {
    const active = controlsReadbackRef.current;
    if (!active?.run || active.run.agentId !== target.agentId || active.run.paneId !== target.paneId
      || active.run.runId !== target.runId || active.run.sessionId !== target.sessionId) return null;
    return active.refresh;
  }, []);
  const conversationDisplayKey = projectAgent.selection ? projectConversationDisplayKey
    : JSON.stringify([projectTerminal.selection, navigationRevision, projectTerminal.snapshot?.runtime.operationId, displayWorkspace?.paneId]);
  const conversationDisplayIdentity = !needToken && chatLens ? normalizedConversationIdentity : null;
  const conversationControlCapabilities = currentAgentDescriptor?.capabilities;
  // Project roles own their launch and recovery. A replacement pane cannot use the shell restart receipt.
  const restartAction = projectAgent.selection ? {
    ...conversationRestart,
    canRestart: conversationAccessReady && !!projectAgent.role && !!projectAgent.runtime?.canStop
      && !!projectAgent.runtime.operationId && !!projectConversationDisplayIdentity && !projectAgent.starting
      && normalizedConversationRun?.runId === liveProjectRun?.runId
      && normalizedConversationRun?.sessionId === liveProjectRun?.sessionId,
    confirmationKey: JSON.stringify([projectConversationAccessKey, projectAgent.role?.version]),
    confirmHint: t('project.agent.restartConfirmHint'),
    restart: async () => {
      if (!projectAgent.role || !projectAgent.runtime) return;
      restartChatOwner.current = projectSurfaceNavigationKey;
      roleOpenedRef.current = null;
      try {
        await projectAgent.launch(projectAgent.role, projectAgent.runtime, 'restart');
      } catch (error) {
        if (handledAuth(error)) return;
        toast.error(projectStopFailure(error, 'project.agent.restartUnconfirmed'));
        void projectAgent.refresh();
      }
    },
  } : conversationRestart;
  const agentInteraction = useAgentInteraction(
    chatLens && (!projectTerminal.selection||projectLiveReady) && normalizedConversationRun ? normalizedConversationRun : null,
    projectLiveReady && conversationControlCapabilities?.interaction === true,
    onAuthFail,
    currentAgentDescriptor && conversationControlCapabilities?.interaction !== true ? null : conversationDisplayIdentity,
  );
  const sessionControlRun = chatLens && currentAgentDescriptor?.capabilities.sessionControl === true
    && !!currentAgentRun?.sessionId && currentAgentRun.agentId === normalizedConversationIdentity?.agentId
    && currentAgentRun.paneId === normalizedConversationIdentity.paneId
    && currentAgentRun.sessionId === normalizedConversationIdentity.sessionId ? currentAgentRun : null;
  const modelDisplayIdentity = !currentAgentDescriptor || conversationControlCapabilities?.sessionControl === true
    ? conversationDisplayIdentity : null;
  const agentSessionControl = useAgentSessionControl(sessionControlRun, onAuthFail, modelDisplayIdentity);
  const genericConversation = useAgentConversation(
    chatLens && !needToken ? normalizedConversationRun : null,
    onAuthFail,
    refreshAgentRun,
    chatLens && !needToken ? normalizedConversationIdentity : null,
    !!displayWorkspace && chatLens && !needToken,
    { key: projectAgent.selection ? projectConversationAccessKey : JSON.stringify([conversationDisplayKey, terminalTarget,
      currentAgentRun?.runId, currentAgentRun?.sessionId]), displayKey: conversationDisplayKey, allowed: conversationAccessReady },
    captureControlsReadback,
    agentSessionControl.onModelChanged,
  );
  const conversationSendable = canSendConversation((genericConversation.displayDescriptor ?? genericConversation.descriptor)?.capabilities);
  const conversationControlsEnabled = !!conversationControlCapabilities && [
    conversationControlCapabilities.conversationGoal,
    conversationControlCapabilities.conversationPlan,
    conversationControlCapabilities.conversationContext,
    conversationControlCapabilities.conversationPermission,
    conversationControlCapabilities.conversationCommands,
  ].some(Boolean) || conversationSendable;
  const controlsRun = conversationDisplayIdentity && projectLiveReady && conversationControlsEnabled ? normalizedConversationRun : null;
  const agentConversationControls = useAgentConversationControls(controlsRun, !!controlsRun, onAuthFail,
    conversationControlsEnabled || !currentAgentDescriptor ? conversationDisplayIdentity : null);
  const showConversationMilestones = conversationControlCapabilities?.conversationGoal === true
    || conversationControlCapabilities?.conversationPlan === true || !!agentConversationControls.snapshot?.goal
    || !!agentConversationControls.snapshot?.plan || !!agentConversationControls.snapshot?.goalActions?.length;
  controlsReadbackRef.current = { run: controlsRun, refresh: agentConversationControls.refresh };
  const serverConversationActivity = agentConversationControls.snapshot?.activity
    ?? agentConversationControls.snapshot?.context?.activity
    ?? (genericConversation.status === 'loading' || genericConversation.status === 'reconnecting'
      ? 'unknown'
      : currentKind === 'compacting' ? 'compacting'
        : currentKind === 'permission' ? 'waiting'
          : currentKind === 'working' ? 'working' : 'idle');
  const canonicalConversationItems = genericConversation.canonicalItems ?? genericConversation.items;
  const conversationSubmissionProjection = useMemo(() => projectConversationSubmissions(
    canonicalConversationItems,
    genericConversation.localSubmissions ?? [],
    agentConversationControls.snapshot?.queue?.items ?? [],
    genericConversation.submissionReceipts ?? [],
  ), [canonicalConversationItems, genericConversation.localSubmissions,
    agentConversationControls.snapshot?.queue?.items, genericConversation.submissionReceipts]);
  const conversationActivity = projectConversationActivity(
    serverConversationActivity,
    conversationSubmissionProjection.timeline,
  );
  const projectedConversation = useMemo(() => ({
    ...genericConversation,
    items: projectConversationTimeline(
      canonicalConversationItems,
      conversationSubmissionProjection.timeline,
    ),
  }), [canonicalConversationItems, conversationSubmissionProjection.timeline, genericConversation]);
  const conversationControlRequestSequence = useRef(0);
  const [conversationControlRequest, setConversationControlRequest] = useState({
    identity: '', goal: 0, goalEdit: 0, model: 0,
  });
  const conversationRequestIdentity = normalizedConversationIdentity
    ? `${normalizedConversationIdentity.agentId}\0${normalizedConversationIdentity.sessionId}` : '';
  const requestForCurrentConversation = conversationControlRequest.identity === conversationRequestIdentity
    ? conversationControlRequest : { identity: conversationRequestIdentity, goal: 0, goalEdit: 0, model: 0 };
  const consumeModelOpenRequest = useCallback((requestId: number): void => {
    setConversationControlRequest((current) => current.identity === conversationRequestIdentity
      && current.model === requestId ? { ...current, model: 0 } : current);
  }, [conversationRequestIdentity]);
  const consumeGoalOpenRequest = useCallback((requestId: number): void => {
    setConversationControlRequest((current) => current.identity === conversationRequestIdentity
      && current.goal === requestId ? { ...current, goal: 0, goalEdit: 0 } : current);
  }, [conversationRequestIdentity]);
  const handleConversationSlash = useCallback(async (text: string): Promise<boolean> => {
    const match = text.trim().match(/^\/(model|effort|goal|compact|clear)(?:\s+([\s\S]+))?$/i);
    if (!match) return false;
    const command = match[1]!.toLowerCase();
    const argument = match[2]?.trim() ?? '';
    if (command === 'model' || command === 'effort') {
      if (!conversationControlCapabilities?.sessionControl) return false;
      if (!argument) {
        const requestId = ++conversationControlRequestSequence.current;
        setConversationControlRequest((current) => ({
          ...(current.identity === conversationRequestIdentity
            ? current : { goal: 0, goalEdit: 0, model: 0 }),
          identity: conversationRequestIdentity, model: requestId,
        }));
        return true;
      }
      await agentSessionControl.update(command === 'model' ? { model: argument } : { effort: argument });
      return true;
    }
    if (command === 'goal') {
      if (!conversationControlCapabilities?.conversationGoal) return false;
      const action = argument.toLowerCase();
      if (!argument || action === 'edit') {
        const request = ++conversationControlRequestSequence.current;
        setConversationControlRequest((current) => {
          return {
            ...(current.identity === conversationRequestIdentity
              ? current : { goal: 0, goalEdit: 0, model: 0 }),
            identity: conversationRequestIdentity, goal: request,
            goalEdit: action === 'edit' ? request : 0,
          };
        });
        return true;
      }
      const goalActions = agentConversationControls.snapshot?.goalActions ?? [];
      if (action === 'clear') {
        if (!goalActions.includes('clear')) return false;
        await agentConversationControls.goalAction('clear');
      }
      else if (action === 'pause' || action === 'resume') {
        if (!goalActions.includes('update')) return false;
        await agentConversationControls.goalAction('update', {
          status: action === 'pause' ? 'paused' : 'active',
        });
      } else {
        if (!goalActions.includes('start')) return false;
        await agentConversationControls.goalAction('start', { objective: argument });
      }
      return true;
    }
    if (!conversationControlCapabilities?.conversationCommands
      || !agentConversationControls.snapshot?.commands?.includes(command as 'compact' | 'clear')) return false;
    await agentConversationControls.command(command as 'compact' | 'clear');
    return true;
  }, [agentConversationControls, agentSessionControl, conversationControlCapabilities,
    conversationRequestIdentity]);
  const paneSurfaceIdentity = !chatLens
    ? 'terminal'
    : durableConversationRecovery
      ? `conversation-recovery\0${durableConversationRecovery.operationId}`
      : normalizedConversationIdentity
      ? `conversation\0${normalizedConversationIdentity.agentId}\0${normalizedConversationIdentity.sessionId}`
      : activationRun && currentAgentDescriptor?.capabilities.conversationActivation === true
        ? `conversation-activation\0${activationRun.runId}` : 'chat-unavailable';
  const projectTerminalSurfaceKey = projectAgent.selection && !chatLens
    ? JSON.stringify([projectSurfaceNavigationKey, projectAgent.runtime?.operationId ?? retainedProjectTerminal?.operationId,
      displayWorkspace?.session.id, displayWorkspace?.session.name, displayWorkspace?.window.id, displayPaneId]) : projectTerminal.selection&&!chatLens?JSON.stringify(['terminal',projectTerminal.selection.projectId,projectTerminal.selection.terminalId,navigationRevision,projectTerminal.snapshot?.runtime.operationId,displayPaneId]):null;
  const paneSurfaceOwnerKey = projectTerminalSurfaceKey ?? `${displayPaneId ?? 'none'}\0${paneSurfaceIdentity}`;
  // Conversation controls own the focused textarea. Keep one controls fragment mounted while a chat
  // window changes so its async pane/Agent hydration can update props without replacing the Composer DOM;
  // the Composer refreshes its draft and identity when the session changes. Terminal controls still reset
  // on an intentional pane navigation.
  const paneSurfaceControlsKey = chatLens
    ? 'conversation-controls'
    : projectTerminalSurfaceKey ?? `${composerSurfaceKey ?? 'none'}\0${controlsRevision}`;
  const completedEntryRequest = completedChatEntry
    && completedChatEntry.paneId === current?.paneId
    && completedChatEntry.window === current?.window.id
    && completedChatEntry.session === current?.session.name
    ? completedChatEntry.request : 0;
  useEffect(() => {
    if (!completedChatEntry || !current) return;
    if (completedChatEntry.paneId !== current.paneId
      || completedChatEntry.window !== current.window.id
      || completedChatEntry.session !== current.session.name) setCompletedChatEntry(null);
  }, [completedChatEntry, current]);

  // Opening and refreshing transfer the same path's read ownership; navigation owns sheet recovery.
  const beginDocRead = (key: string) => {
    const request = Symbol();
    pendingDocReadsRef.current.set(key, request);
    return () => pendingDocReadsRef.current.get(key) === request;
  };

  // Open a doc by ABSOLUTE path: dedupe into a tab, record the recent, reveal the sheet.
  //
  // The tab opens BEFORE the bytes arrive and shows the viewer's loading page: awaiting the fetch first
  // meant a big file left the screen frozen on the file list with no feedback at all. The type is
  // guessed from the extension for that first paint and corrected by the server's answer.
  // On failure the tab is closed again so callers can recover exactly as before (throws to them).
  const openAbsDoc = async (abs: string, anchor?: string, readOnlyPaths: readonly string[] | null = null): Promise<void> => {
    const request = ++docOpenSequenceRef.current;
    // A requested `#heading` rides on the tab as { anchor, at }: a NEW object every time, so re-tapping
    // the same terminal link (same path, same anchor) still triggers a fresh jump in DocView.
    const anchorRequest = anchor ? { anchor, at: Date.now() } : null;
    // Images open in the inline viewer. Fetch the bytes HERE (not in DocView) so a bad path THROWS
    // just like fetchDoc does — that way a relative/ambiguous tap falls into the same "pick the base
    // dir" recovery below, instead of opening a dead tab. The object URL rides on the tab as content;
    // closeDocTab revokes it on actual close. Re-tapping a ready image re-activates and refreshes it.
    const name = abs.split('/').pop() || abs;
    const image = isImageName(abs);
    if (image) {
      // Re-tapping an already-open image re-activates it and refreshes (conditional — re-downloads only
      // if the file changed on disk); a first open fetches the bytes and records the mtime for later.
      if (docTabs.tabs.some((tab) => tab.key === abs && !tab.loading)) {
        docTabs.activate(abs);
        void refreshDocTab(abs);
        if (!fileManagerOpen) setFileManagerOpen(true);
        return;
      }
    }
    const ownsTab = beginDocRead(abs);
    // Revealing the sheet is what shows the viewer's loading page, so it happens before the bytes arrive.
    // Remember whether it was ALREADY open: a failed open has to put the user back where they were, and
    // closing only the tab left them on a file listing they never asked for, with the recovery prompt
    // (base-dir picker / error toast) stacked on top of it.
    const sheetWasOpen = fileManagerOpen;
    const alreadyLoaded = docTabs.tabs.some((tab) => tab.key === abs && !tab.loading && typeof tab.content === 'string');
    const savedVersion = docSavedVersions.current.get(abs);
    docTabs.openDoc(abs, {
      type: image ? 'image' : guessDocType(abs),
      name,
      loading: !alreadyLoaded,
      readOnlyPaths,
      anchorRequest,
    });
    if (!sheetWasOpen) setFileManagerOpen(true);
    try {
      if (image) {
        const fetched = await fetchImageUrl(abs); // throws on 404/401 → caller's recovery
        if (!ownsTab()) {
          if (!('notModified' in fetched)) URL.revokeObjectURL(fetched.url);
          return;
        }
        if ('notModified' in fetched) { docTabs.refreshDoc(abs, { loading: false }); return; }
        docTabs.refreshDoc(abs, { content: fetched.url, mtime: fetched.mtimeMs, loading: false });
        pushRecentDoc({ path: abs, name, type: 'image', ts: Date.now() });
        return;
      }
      const res = await fetchDoc(abs); // throws on non-2xx (404/400/…)
      if (!ownsTab() || docSavedVersions.current.get(abs) !== savedVersion) return;
      if ('notModified' in res) { docTabs.refreshDoc(abs, { loading: false }); return; }
      docTabs.refreshDoc(abs, {
        type: res.type,
        name: res.name,
        content: res.content,
        loading: false,
        ...(res.mtimeMs !== undefined ? { mtime: res.mtimeMs } : {}),
        ...(res.size !== undefined ? { size: res.size } : {}),
        ...(res.birthtimeMs !== undefined ? { birthtimeMs: res.birthtimeMs } : {}),
      });
      pushRecentDoc({ path: abs, name: res.name, type: res.type, ts: Date.now() });
    } catch (error) {
      if (!ownsTab() || docSavedVersions.current.get(abs) !== savedVersion) return;
      if (alreadyLoaded) {
        if (docOpenSequenceRef.current !== request) return;
        throw error;
      }
      docTabs.closeTab(abs, docTabs.active); // undo the failed open unless the user has moved on
      if (docOpenSequenceRef.current !== request) return; // do not disturb a newer opening or its caller
      if (!sheetWasOpen) setFileManagerOpen(false); // and never leave the sheet open on a doc that failed
      throw error;
    } finally {
      if (ownsTab()) pendingDocReadsRef.current.delete(abs);
    }
  };

  // Closing an image tab frees its object URL (created in openAbsDoc). The URL must outlive tab
  // SWITCHES — DocView unmounts on every switch — so we revoke here, on actual close, not on unmount.
  const closeDocTab = (key: string) => {
    pendingDocReadsRef.current.delete(key);
    if (docTabs.active === key) ++docOpenSequenceRef.current;
    const tab = docTabs.tabs.find((t) => t.key === key);
    if (tab?.type === 'image' && typeof tab.content === 'string') URL.revokeObjectURL(tab.content);
    docTabs.closeTab(key);
  };

  // Refetch a doc tab's content IN PLACE so it's never stale — whenever a doc becomes visible again:
  // switching to its tab, or re-opening the sheet. (Re-tapping a file goes through openAbsDoc, which
  // refetches too.) A CONDITIONAL GET (passes the tab's last-known mtime): if the file is unchanged the
  // server answers { notModified } and we do nothing — no content transfer, no re-render (so scroll and
  // read-aloud aren't disturbed when nothing changed). Images work the same way over /download (304 when
  // unchanged); a changed image swaps in a fresh object URL and revokes the old blob. Uses refreshDoc,
  // not openDoc, so an async result landing after the user has switched away doesn't steal focus back.
  // Best-effort: a since-deleted/moved/unreadable file keeps its last-good content.
  // `force` (the viewer's 重新加载 button): drop the conditional mtime so the file is really re-read
  // and re-rendered, even when the server would have answered 304. An explicit reload that silently
  // does nothing reads as a broken button.
  const refreshDocTab = async (key: string, force = false): Promise<void> => {
    const tab = docTabs.tabs.find((t) => t.key === key);
    if (!tab || tab.type === 'home') return;
    const savedVersion = docSavedVersions.current.get(key);
    const ownsTab = beginDocRead(key);
    try {
      if (tab.type === 'image') {
        const res = await fetchImageUrl(key, force ? null : tab.mtime ?? null);
        if (!ownsTab()) {
          if (!('notModified' in res)) URL.revokeObjectURL(res.url);
          return;
        }
        // A tab that is still loading must stop showing the loading page even on a 304 (it has no
        // content of its own to fall back on yet).
        if ('notModified' in res) { docTabs.refreshDoc(key, { loading: false }); return; }
        const old = tab.content;
        docTabs.refreshDoc(key, { content: res.url, mtime: res.mtimeMs, loading: false });
        if (typeof old === 'string') URL.revokeObjectURL(old); // free the superseded blob (the <img> is already re-pointed)
        return;
      }
      const res = await fetchDoc(key, force ? null : tab.mtime ?? null);
      if (!ownsTab() || docSavedVersions.current.get(key) !== savedVersion) return;
      if ('notModified' in res) { // unchanged on disk → leave the content (and its scroll/TTS) alone
        if (tab.loading) docTabs.refreshDoc(key, { loading: false });
        return;
      }
      docTabs.refreshDoc(key, {
        type: res.type,
        name: res.name,
        content: res.content,
        loading: false,
        ...(res.mtimeMs !== undefined ? { mtime: res.mtimeMs } : {}),
        ...(res.size !== undefined ? { size: res.size } : {}),
        ...(res.birthtimeMs !== undefined ? { birthtimeMs: res.birthtimeMs } : {}),
      });
    } catch (error) {
      if (!ownsTab() || docSavedVersions.current.get(key) !== savedVersion) return;
      // A takeover also owns failure cleanup: keep any last-good bytes, but never orphan a loading tab.
      if (tab.loading) {
        if (tab.content !== undefined) docTabs.refreshDoc(key, { loading: false });
        else docTabs.closeTab(key);
      }
      if (force) throw error;
    } finally {
      if (ownsTab()) pendingDocReadsRef.current.delete(key);
    }
  };

  const applySavedDoc = (key: string, document: EditableDoc) => {
    docSavedVersions.current.set(key, document.revision);
    docTabs.refreshDoc(key, {
      type: document.type, name: document.name, content: document.content, loading: false,
      ...(document.mtimeMs !== undefined ? { mtime: document.mtimeMs } : {}),
      ...(document.size !== undefined ? { size: document.size } : {}),
      ...(document.birthtimeMs !== undefined ? { birthtimeMs: document.birthtimeMs } : {}),
    });
  };

  // Switching to a doc tab is instant (activate), then its content refreshes in the background.
  const activateDocTab = (key: string) => { ++docOpenSequenceRef.current; docTabs.activate(key); void refreshDocTab(key); };

  const reopenFiles = () => {
    ++docOpenSequenceRef.current;
    if (rootView === 'project') {
      docTabs.activate('home');
      directoryTool.open('files');
    } else {
      setFileManagerOpen(true);
      void refreshDocTab(docTabs.active);
    }
  };

  // req() throws Error("/api/... -> 404"); map the trailing status to a readable reason.
  const friendlyDocError = (error: unknown): string => {
    const message = error instanceof Error ? error.message : '';
    const m = /-> (\d+)/.exec(message);
    const status = error instanceof ApiError ? error.status : m ? Number(m[1]) : 0;
    if (status === 404) return t('app.docNotFound');
    if (status === 413) return t('app.docTooLarge');
    if (status === 415) return t('filebrowser.previewUnsupported');
    if (status === 400) return t('app.docUnsupported');
    return t('app.docOpenFailed');
  };

  // Resolve relative links from the saved base or window snapshot first, then check the live cwd.
  const onOpenDoc = async (rawPath: string, anchor?: string, readOnlyPaths?: readonly string[]): Promise<void> => {
    if (isAbsolute(rawPath)) {
      // No base to fill for an absolute path → surface the reason as a transient toast.
      try { await openAbsDoc(rawPath, anchor, readOnlyPaths); } catch (e) { toast.error(friendlyDocError(e)); }
      return;
    }
    const selectedPaneId = current?.paneId ?? null;
    const paneId = currentPaneIsPlaceholder ? null : selectedPaneId;
    const base = (paneId ? getPaneBase(paneId) : null) ?? currentPaneCwd;
    const firstPath = base ? joinPath(base, rawPath) : null;
    const windowEpoch = windowSwitchRef.current;
    let request = ++docOpenSequenceRef.current;
    const ownsResolution = () => request === docOpenSequenceRef.current
      && windowEpoch === windowSwitchRef.current && (currentRef.current?.paneId ?? null) === selectedPaneId;
    const tryOpen = async (path: string): Promise<boolean> => {
      const opening = openAbsDoc(path, anchor);
      request = docOpenSequenceRef.current;
      try { await opening; return true; }
      catch { return false; }
    };
    if (firstPath && await tryOpen(firstPath)) return;
    if (!ownsResolution()) return;

    let seedCwd = base;
    if (paneId) {
      const response = await fetchPaneCwd(paneId).catch(() => null);
      if (!ownsResolution()) return;
      const liveCwd = recordOf(response)?.cwd;
      if (typeof liveCwd === 'string' && liveCwd.startsWith('/')) {
        seedCwd = liveCwd;
        const livePath = joinPath(liveCwd, rawPath);
        if (livePath !== firstPath && await tryOpen(livePath)) return;
      }
    }
    if (ownsResolution()) setBasePrompt({ rawPath, paneId, seedCwd, ...(anchor ? { anchor } : {}) });
  };

  // DirPicker pick: resolve+open the unresolved relative path against the chosen base dir, then
  // remember it for this pane. On failure (still not found there), keep the picker open and surface
  // the reason as a toast so the user can pick another directory.
  const pickBaseDir = async (baseDir: string): Promise<void> => {
    if (!basePrompt) return;
    try {
      await openAbsDoc(joinPath(baseDir, basePrompt.rawPath), basePrompt.anchor);
    } catch (e) {
      toast.error(friendlyDocError(e));
      return;
    }
    if (basePrompt.paneId) setPaneBase(basePrompt.paneId, baseDir);
    // Defer the picker close by a tick. openAbsDoc just opened FileManager, whose layered-Back effect
    // synchronously pushes a history entry. If we closed the picker in THIS commit, useBackButton's
    // cleanup (cleanups run before setups) would fire history.back() to reclaim the picker's entry
    // BEFORE FileManager's push — and FileManager's freshly-bound popstate handler would catch that
    // stray pop and step "back" out of the just-opened preview into its directory (so the doc never
    // shows and you had to tap again). One tick later, FileManager's entry is already on top, so the
    // cleanup sees a non-overlay state and skips the reclaim — no stray pop.
    setTimeout(() => setBasePrompt(null), 0);
  };

  // A tapped terminal link doesn't act straight away (anti-误触): pop a confirm card near the tap. The
  // link carries its kind — a doc path opens the reader/image viewer; a web URL asks to open Browser.
  // Pass the raw tap point — DocLinkPopover clamps its own measured box inside the viewport.
  const onDocLinkTap = (link: TerminalOutputLink | OutputLink, cx: number, cy: number): void => {
    if (link.kind === 'url') {
      const raw = link.raw || link.path;
      if (raw) setLocalUrlPrompt({ raw, x: cx, y: cy });
      return;
    }
    if (!link.path) return;
    setDocLinkPrompt({
      path: link.path,
      ...('anchor' in link && link.anchor ? { anchor: link.anchor } : {}),
      x: cx,
      y: cy,
    });
  };
  const confirmDocLink = (): void => {
    if (!docLinkPrompt) return;
    // The overlay hooks queue the viewer's history entry behind the card's cleanup.
    // Start the read immediately even if the browser never delivers popstate.
    setDocLinkPrompt(null);
    void onOpenDoc(docLinkPrompt.path, docLinkPrompt.anchor);
  };

  // Confirm a terminal web link → open it as a new built-in browser tab.
  const [localUrlError, setLocalUrlError] = useState<string | null>(null);
  const [localUrlOpening, setLocalUrlOpening] = useState(false);
  const [localUrlBusyMode, setLocalUrlBusyMode] = useState<BrowserMode | null>(null);
  const localUrlAbortRef = useRef<AbortController | null>(null);
  const localUrlRequestRef = useRef(0);
  const confirmLocalUrl = async (_path: string, mode: BrowserMode = 'direct'): Promise<void> => {
    const p = localUrlPrompt;
    if (!p) return;
    localUrlAbortRef.current?.abort();
    const requestId = ++localUrlRequestRef.current;
    const controller = new AbortController();
    localUrlAbortRef.current = controller;
    setLocalUrlBusyMode(mode);
    setLocalUrlOpening(true);
    try {
      const opened = await browser.openUrl(p.raw, { mode, signal: controller.signal });
      if (requestId !== localUrlRequestRef.current) return;
      if (!opened) { setLocalUrlError(t('localurl.failed')); return; }
      setLocalUrlPrompt(null);
      setLocalUrlError(null);
    } catch (e) {
      if (requestId !== localUrlRequestRef.current) return;
      if (handledAuth(e)) return;
      setLocalUrlError(e instanceof Error && e.message ? e.message : t('localurl.failed'));
    } finally {
      if (requestId === localUrlRequestRef.current) {
        localUrlAbortRef.current = null;
        setLocalUrlBusyMode(null);
        setLocalUrlOpening(false);
      }
    }
  };
  const closeLocalUrl = () => {
    localUrlRequestRef.current += 1;
    localUrlAbortRef.current?.abort();
    localUrlAbortRef.current = null;
    setLocalUrlBusyMode(null);
    setLocalUrlOpening(false);
    setLocalUrlPrompt(null);
    setLocalUrlError(null);
  };

  const openingFailure = openingTarget && projectOpeningError?.key === projectOpeningOwner ? projectOpeningError : null;
  const openingRecovery = !displayWorkspace ? openingFailure : null;
  const navigationRecovery = !selectedProjectItem && !displayWorkspace ? navigationError : null;
  const terminalRuntime = projectTerminal.snapshot?.runtime;
  const terminalCommandUnconfirmed = terminalRuntime?.commandUnconfirmed && !projectTerminal.error;
  const terminalRuntimeMessage = t(terminalCommandUnconfirmed
    ? 'project.terminal.commandUnconfirmed' : 'project.terminal.unavailable');
  const terminalListState = selectedProjectId ? projectTerminals.states[selectedProjectId] : undefined;
  // The selected snapshot can be ready before either list. Reveal the ordered strip
  // once, with whatever succeeded, without blocking the workspace or hiding warm tabs.
  const projectWindowsLoading = !projectRoleState?.initialReadSettled || !terminalListState?.initialReadSettled;
  const showResourceRecovery = !!visibleProjectPageId && !projectTabItems.length;
  const agentsNeedRecovery = showResourceRecovery && !!projectRoleState?.error && !projectRoleState.loaded;
  const terminalsNeedRecovery = showResourceRecovery && !!terminalListState?.error && !terminalListState.loaded;
  const projectNoticeScope = JSON.stringify([rootView, navigationRevision, selectedProjectItem,
    current?.session.id, current?.window.id, current?.paneId]);
  const ownedProjectRetry = (retry: () => void | Promise<unknown>) => () => {
    if (perspectiveRef.current !== 'project'
      || projectReadOwner(projectSelectionRef.current, sessionSelectionRef.current) !== projectSelectionOwnerKey) return;
    return retry();
  };
  const retryAgentList = ownedProjectRetry(() => selectedProjectId ? projectRoles.refresh(selectedProjectId) : undefined);
  const retryTerminalList = ownedProjectRetry(() => selectedProjectId ? projectTerminals.refresh(selectedProjectId) : undefined);
  const retryOpeningAgent = (projectAgent.verified && openingFailure?.retry) || ownedProjectRetry(projectAgent.refresh);
  const retryOpeningTerminal = (projectTerminal.verified && openingFailure?.retry
    && ['running', 'dead'].includes(projectTerminal.snapshot?.runtime.status ?? '') && openingFailure.retry)
    || ownedProjectRetry(projectTerminal.refresh);
  const retryProjectTopology = ownedProjectRetry(() => {
    setProjectReadIssues(issues => issues.topology?.owner === projectSelectionOwnerKey ? {...issues, topology:null} : issues);
    setTopologyRetryRevision(value => value + 1);
  });
  const toolbarOwner = !needToken && rootView === 'project'
    ? JSON.stringify([selectedProjectItem, navigationRevision]) : null;
  const toolbarProjectPath = selectedProject && selectedProject.id === selectedProjectId ? selectedProject.rootPath || null : null;
  let toolbarMessage: string | null = null;
  let retryToolbarDirectory: WorkspaceFailure['retry'] = null;
  if (toolbarOwner && !toolbarProjectPath) {
    if (!selectedProjectItem) {
      toolbarMessage = t('project.tools.selectProject');
    } else if (projectTerminal.selection ? projectTerminal.error : projectAgent.readFailed) {
      toolbarMessage = t('project.restoreFailed');
      retryToolbarDirectory = ownedProjectRetry(projectTerminal.selection ? projectTerminal.refresh : projectAgent.refresh);
    }
  }
  const directoryTool = useProjectDirectoryTool(toolbarOwner, toolbarProjectPath, toolbarMessage);
  const projectFiles = directoryTool.active?.kind === 'files' ? directoryTool.active : null;
  const projectGit = directoryTool.active?.kind === 'git' ? directoryTool.active : null;
  const fileManagerOpen = directFilesOpen || !!projectFiles;
  const showingConversation = chatLens && !!displayWorkspace && !!normalizedConversationIdentity
    && !durableConversationRecovery && !conversationRestartInProgress;
  const conversationShowsConnectionFailure = showingConversation
    && (genericConversation.status === 'error' || (genericConversation.canonicalReady
      && (!conversationAccessReady || genericConversation.status === 'reconnecting')));
  const workspaceFailures: WorkspaceFailure[] = [];
  if (navigationError && !navigationRecovery) workspaceFailures.push(navigationError);
  if (openingFailure && !openingRecovery && !conversationShowsConnectionFailure) workspaceFailures.push({...openingFailure,
    retry: projectTerminal.selection ? retryOpeningTerminal : retryOpeningAgent});
  const addProjectFailure = (kind: string, message: string, retry: WorkspaceFailure['retry'], pending = false): void => {
    workspaceFailures.push({key: `${projectNoticeScope}:${kind}`, message, retry, pending});
  };
  if (rootView === 'project' && displayWorkspace && projectTerminal.selection
    && (terminalCommandUnconfirmed
      || terminalRuntime?.error === 'identity-mismatch'
      || (!showingConversation && (projectTerminal.error || terminalRuntime?.status === 'unavailable')))) {
    addProjectFailure('terminal', terminalRuntimeMessage, ownedProjectRetry(projectTerminal.refresh));
  }
  if (rootView === 'project' && selectedProjectItem && !showingConversation) {
    if (projectAgent.readFailed && (displayWorkspace || selectedProjectItem.kind === 'project')) {
      addProjectFailure('agent', t(selectedProjectItem.kind === 'project' ? 'project.restoreFailed' : 'project.agent.runtimeReadFailed'),
        ownedProjectRetry(projectAgent.refresh));
    }
    if (displayWorkspace && projectReadIssues.discovery && projectReadIssues.discovery.owner === projectReadOwnerKey) {
      addProjectFailure('discovery', projectReadIssues.discovery.message, ownedProjectRetry(retryProjectDiscovery));
    }
    if (displayWorkspace && projectReadIssues.topology && projectReadIssues.topology.owner === projectSelectionOwnerKey) {
      addProjectFailure('topology', projectReadIssues.topology.message, retryProjectTopology);
    }
    if (!agentsNeedRecovery && (projectRoleState?.error || projectRoleState?.loading)) {
      addProjectFailure('agent-list', t('project.page.agentsReadFailed'), retryAgentList, !projectRoleState.error);
    }
    if (!terminalsNeedRecovery && (terminalListState?.error || terminalListState?.loading)) {
      addProjectFailure('terminal-list', t('project.page.terminalsReadFailed'), retryTerminalList, !terminalListState.error);
    }
  }
  // Explicit hash/notification navigation owns its target; otherwise restore only the active perspective.
  useEffect(()=>{
    if(needToken)return;
    const route=readRoute();
    if(route.projectId || (route.session && (route.window!==null || route.pane!==null))){setBooting(false);return;}
    void restorePerspective(route.session?'session':perspectiveRef.current,true,route.session??undefined);
    return()=>{++sessionSelectionRef.current;++windowSwitchRef.current;};
  },[needToken,restorePerspective]);

  // Poll pane states for the inbox. Light cadence; paused while the tab is hidden. This is
  // separate from the terminal's own poll — it only feeds the inbox roster / unread count. Re-polls
  // immediately when `bound` changes (the deps) so a bind/unbind updates the filtered roster at once.
  // Only successful terminal submissions accelerate this roster; ordinary typing and native chat do not.
  usePollingLoop({
    fetch: () => {
      let projects: string[]=[];
      try { const saved:unknown=JSON.parse(localStorage.getItem('handmux.drawer.bound-projects') || '[]');
        if(Array.isArray(saved)) projects=saved.filter((id):id is string=>typeof id==='string'); } catch { /* device storage unavailable */ }
      if(projectAgent.selection && !projects.includes(projectAgent.selection.projectId))projects.push(projectAgent.selection.projectId);
      return getStates(bound, projects);
    },
    apply: (s) => {
      const next = s || {};
      setStates(next);
    },
    intervalMs: 5_000,
    burstKey: activityTick,
    burstDelaysMs: [2_000, 3_000],
    burstEnabled: !chatLens,
    enabled: !needToken,
    deps: [bound, projectAgent.selection],
  });

  // Selected pane identity belongs to Runtime's /panes projection, not the Inbox compatibility roster.
  // Background navigation identity is filled separately, after publishing this structural refresh.
  // The drawer already supplied the complete Session/Window outline when a row was tapped. The first
  // poll for a newly selected target therefore only fills in Pane metadata; subsequent polls refresh the
  // Window list for external renames/reordering. This keeps a cached drawer switch free of a duplicate
  // getWindows request while retaining live updates after the first tick.
  useEffect(() => {
    topologyPollKeyRef.current = null;
    // A selection completed in the background must be rechecked on foreground wake.
    if (document.hidden && current) prefetchedPanesRef.current.delete(current.panes);
  }, [current?.window?.id, current?.session?.id]);
  const fetchCurrentTopology = async (periodic: boolean) => {
    const windowId = current?.window?.id;
    const sessionId = current?.session?.id;
    if (!windowId || !sessionId) return null;
    const navigationEpoch=sessionSelectionRef.current;
    let identityDiscovery: AgentDiscoverySnapshot | null | undefined;
    const pollKey = `${sessionId}\0${windowId}\0${topologyRefreshRevision}`;
    const firstPoll = topologyPollKeyRef.current !== pollKey;
    let strip: HostWindow[] | undefined;
    // Entry, foreground wakes and explicit retries must not join an older read.
    const readPanes = async (fresh: boolean): Promise<HostPane[]> => {
      identityDiscovery = undefined;
      const onReadStart = () => { identityDiscovery = navigationDiscoveryRef.current; };
      if (fresh || firstPoll) return getPanes(windowId, { fresh, onReadStart });
      const layout = await getPanes(windowId, { fresh, onReadStart, includeWindows: sessionId });
      if (Array.isArray(layout)) return layout;
      strip = layout.windows.map(hostWindow);
      return layout.panes;
    };
    const geometryRevision = windowGeometryRevisionRef.current.get(windowId) ?? 0;
    const windowGeometryRevisions = new Map(windowGeometryRevisionRef.current);
    const pending = paneRequestsRef.current.get(windowId);
    const fromSelection = prefetchedPanesRef.current.delete(current.panes);
    const prefetched = fromSelection && !periodic && topologyPollKeyRef.current === null ? current.panes : null;
    let panes:HostPane[];let windows:HostWindow[]|null;
    try {
      panes = pending ? await pending : (prefetched || await readPanes(!periodic));
      if(navigationEpoch!==sessionSelectionRef.current)return null;
      // Structural switches must get identity on this first tick, not five seconds later.
      if(panes.some(pane=>pane.agentIdentityPending)) panes=await readPanes(true);
      if(navigationEpoch!==sessionSelectionRef.current)return null;
      if (firstPoll) topologyPollKeyRef.current = pollKey;
      windows = firstPoll ? null : strip ?? (current?.session.projectOwned
        ? await getWindows(sessionId, { fresh: !periodic })
        : (await getSessionTopology([sessionId], { fresh: !periodic })).find(row => row.session.id === sessionId)?.windows.map(hostWindow) ?? null);
    }catch(error){if(navigationEpoch!==sessionSelectionRef.current)return null;throw error;}
    return { windowId, sessionId, panes, windows, geometryRevision, windowGeometryRevisions, navigationEpoch, identityDiscovery };
  };
  usePollingLoop({
    fetch: () => fetchCurrentTopology(false),
    fetchInterval: () => fetchCurrentTopology(true),
    apply: (fresh) => {
      if (!fresh || fresh.navigationEpoch!==sessionSelectionRef.current) return;
      // A pre-mutation poll can finish after the fresh resize readback. Do not let its old
      // pane or window dimensions overwrite the accepted geometry for this window.
      if (fresh.geometryRevision !== (windowGeometryRevisionRef.current.get(fresh.windowId) ?? 0)) return;
      // /windows spans the whole session, including a different window open in management.
      // Keep this poll's current-pane data, but reject its window list if any returned window mutated.
      const windows = fresh.windows?.every((window) => (
        (fresh.windowGeometryRevisions.get(window.id) ?? 0)
          === (windowGeometryRevisionRef.current.get(window.id) ?? 0)
      )) ? fresh.windows : null;
      setProjectTopologyHealthy(true);
      navigationIdentitySourceReadyRef.current = true;
      const selected = projectSelectionRef.current;
      const owner = selected ? projectReadOwner(selected, fresh.navigationEpoch) : null;
      setProjectReadIssues(issues => issues.topology?.owner === owner ? {...issues,topology:null} : issues);
      refreshPanes(fresh.windowId, fresh.panes, fresh.identityDiscovery);
      if (windows) refreshWindows(fresh.sessionId, windows);
      if (windows) setNavigationIdentityRevision(revision => revision + 1);
      // The open steppers are separate from the topology snapshot. Follow accepted external
      // geometry changes, but let an in-flight mutation retain its optimistic value/readback.
      if (paneResizePending === 0 && managePaneWindowRef.current === fresh.windowId) {
        const pane = fresh.panes.find((candidate) => candidate.id === managePane);
        setManagedPaneWidth(pane?.width ?? null);
        setManagedPaneHeight(pane?.height ?? null);
      }
      if (windowResizePending === 0 && windows) {
        setManageWindow((managed) => {
          if (!managed || (managed.manageSession?.id ?? current?.session.id) !== fresh.sessionId) return managed;
          const window = windows.find((candidate) => candidate.id === managed.id);
          return window ? { ...managed, ...window } : managed;
        });
      }
    },
    onError: recoverCurrentTopology,
    intervalMs: 5_000,
    enabled: !needToken && !!current?.window?.id,
    deps: [current?.window?.id, current?.session?.id, topologyRefreshRevision, topologyRetryRevision],
  });

  useNavigationIdentityRefresh({
    windows: current?.session.backend ? [] : current?.windows ?? [],
    excludedWindowId: current?.window.id,
    confirmation: current && navigationIdentitySourceReadyRef.current && navigationCanonicalRef.current?.sessionId === current.session.id
      && navigationCanonicalRef.current.window.id === current.window.id ? navigationCanonicalRef.current : undefined,
    confirmationScope: JSON.stringify([needToken,navigationIdentitySourceRevision,current?.session.id,current?.session.name]),
    enabled: !needToken && navigationIdentitySourceReadyRef.current && !!current && !current.session.projectOwned && rootView === 'session',
    scope: JSON.stringify([rootView, current?.session.id, current?.window.id, navigationRevision]),
    runs: agentDiscovery?.runs ?? [],
    runsLoaded: agentDiscovery !== null,
    refreshKey: navigationIdentityRevision,
    repeat: false,
    onIdentity: (expected, fresh) => {
      setCurrent(workspace => {
        if (!workspace || workspace.session.projectOwned || workspace.window.id === expected.id) return workspace;
        const live = workspace.windows.find(window => window.id === expected.id);
        if (!live || navigationStructure(live) !== navigationStructure(expected)) return workspace;
        const panes = mergeNavigationIdentity(live.paneList ?? [], expected.paneList ?? [], fresh);
        if (!panes) return workspace;
        return {...workspace, windows: workspace.windows.map(window => window.id === live.id ? {...window, paneList: panes} : window)};
      });
    },
  });

  usePollingLoop({
    fetch: fetchDiscoverySnapshot,
    apply: applyDiscoverySnapshot,
    deps: [projectReadOwnerKey],
    intervalMs: 5_000,
    enabled: !needToken,
  });

  // First non-empty /states with no stored read-ts: treat everything already there as history (seed the
  // high-water mark to the current max ts) so a cold start doesn't flood the inbox with old completions.
  useEffect(() => {
    if (readTs != null) return;
    const m = maxTs(states);
    if (m > 0) { setInboxReadTs(m); setReadTs(m); }
  }, [states, readTs]);

  // Only the drawer displays unmanaged Agents. Opening it starts an immediate scan.
  usePollingLoop({
    fetch: () => getOrphans(),
    apply: (o) => setOrphans(Array.isArray(o) ? o : []),
    intervalMs: 15000,
    enabled: !needToken && drawerOpen && rootView === 'session',
  });

  if (needToken) {
    if (authPrompt === 'origin') return <OriginRejectedPrompt onRetry={retryOrigin} onAuthorize={() => setAuthPrompt('device')} />;
    if (authPrompt === 'token' && isTokenEnabled()) {
      return <TokenPrompt onSaved={validateToken} error={tokenCheckError} busy={tokenCheckBusy} />;
    }
    return <DevicePairingPrompt onSaved={() => {
      // The explicit pairing flow is complete. Keep future recovery on the Token-first entry point.
      setAuthPrompt('token');
      setNeedToken(false);
      setBooting(true);
    }} />;
  }

  const inboxList = inboxRows(states, seen, readTs == null ? Infinity : readTs);
  const inboxTop = topView(inboxList);
  const sessionInbox = sessionInboxViews(inboxList);
  const projectInbox = projectInboxViews(inboxList);
  const paneInbox = paneInboxViews(inboxList);
  const inboxReconnecting = inboxReconnectNeeded(agentDiscovery);
  // windowId → agent id, for the per-window agent logo on a collapsed WindowTab (a single-pane window, or an
  // inactive multi-pane one where we only have this aggregate). The active multi-pane window renders per-pane
  // instead (paneAgents below), so it doesn't rely on this squash. A state entry exists only for a pane
  // actually running an agent, so this is its agent.
  // The pane the user chose for a window decides its badge; tmux's active pane is only the fallback for a
  // window this client has never opened.
  const navigationPanes = current?.navigationIdentityFromStructure ? current.window.paneList ?? current.panes : current?.panes ?? [];
  const { windowAgents, paneAgents } = navigationAgentMaps(current && { ...current, panes: navigationPanes }, states, getLastPane);
  // paneId → agent id, for the per-pane agent logo inside the active window's pane menu (states is keyed by
  // pane, so this is the live truth for each one; a pane not running an agent simply has no entry → no logo).
  const changelogUnread = !!LATEST_RELEASE && clSeen !== LATEST_RELEASE;
  // Opening Settings acknowledges the latest release after an upgrade and keeps the update notice quiet
  // until a newer release arrives.
  const readSet = new Set(readIds);
  const notifUnreadCount = notifItems.filter((n) => !readSet.has(n.id)).length; // per-message → in-page count
  // Top red dot follows the LATEST-time high-water: it shows only while a notification newer than the last
  // one you've SEEN (by opening the page) exists. Opening the page clears it even if messages inside are
  // still unread; a newer push relights it. (Per-message unread lives on the rows / the count, not here.)
  const hasNewNotif = (notifItems[0]?.ts ?? -Infinity) > notifSeenTs; // items are newest-first
  const openSettings = () => {
    setSettingsOpen(true);
    if (!securitySeen) { setSecuritySeen(); setSecuritySeenState(true); }
    if (updateInfo?.latest) { setVersionSeen(updateInfo.latest); setVerSeen(updateInfo.latest); } // acknowledge → clears updateDot
  };
  const openChangelog = () => {
    setChangelogOpen(true);
    if (LATEST_RELEASE) { setChangelogSeen(LATEST_RELEASE); setClSeen(LATEST_RELEASE); } // opening clears the unread dot
  };
  const managedPane = current?.panes?.find((pane) => pane.id === managePane);
  const managedRexPane = isRexPaneAddress(managePane);
  const restorePaneControl = {
    onRestore: restoreManagedPaneLayout,
    restoreLabel: t(managedRexPane ? 'resize.restoreGrid' : 'resize.restoreRatio'),
    restoreDisabled: !paneLayoutRestoreReady || paneResizePending > 0,
  };
  const paneSizeControls = paneSizeAxes.map(axis => {
    if (!managedPane || !managePane) return null;
    const width = axis === 'width';
    const label = t(width ? 'resize.paneWidth' : 'resize.paneHeight');
    if (managedRexPane) {
      const split = managedPane.splitRatios?.[axis];
      const size = managedPane[axis];
      const unit = width ? 'resize.columns' : 'resize.rows';
      if (typeof size !== 'number' || !Number.isFinite(size)) return null;
      if (!split) return <p key={axis} className="settings-hint">{label} · {t(unit, { n: size })}</p>;
      return <ColumnStepper key={axis} label={label} cols={size} unit={unit}
        onAdjust={delta => resizeManagedRexGrid({ axis, id: split.id, delta })} {...restorePaneControl} />;
    }
    const canResize = width ? canResizePaneWidth : canResizePaneHeight;
    if (!canResize(current?.panes, managePane)) {
      return hasGeometry(current?.panes) && <p key={axis} className="settings-hint">
        {t(width ? 'resize.paneWidthWindowHint' : 'resize.paneHeightWindowHint')}
      </p>;
    }
    const size = width ? managedPaneWidth : managedPaneHeight;
    return typeof size === 'number' && Number.isFinite(size) && <ColumnStepper key={axis} label={label}
      cols={size} unit={width ? 'resize.columns' : 'resize.rows'}
      onAdjust={(delta, displayedValue) => void resizeManagedPaneDimension(axis, delta, displayedValue)} {...restorePaneControl} />;
  });
  const rexHasStepper = managedRexPane && paneSizeAxes.some(axis => rexGridSplit(managedPane, axis));
  const rexRestoreOnly = managedRexPane && !!managedPane && paneLayoutRestoreReady && !rexHasStepper;
  const paneSizeContent = <>{paneSizeControls}{rexRestoreOnly && <div className="sheet-size-buttons">
    <SizeRestoreButton {...restorePaneControl} />
  </div>}</>;
  const rexSizeOwners = rexHasStepper || rexRestoreOnly
    ? rexPaneSizeOwners(current?.panes ?? [], managedPane, rexPaneResizeRef.current?.restore?.dividers) : null;
  const rexSizeOwnerMessage = rexSizeOwners?.size === 1 && rexSizeOwners.has(undefined)
    ? t('resize.rexSizeUnknown') : rexSizeOwners?.size ? t('resize.rexSizeControlled', {
      owners: new Intl.ListFormat(getLangCode()).format(
        Array.from(rexSizeOwners, name => name ?? t('resize.rexSizeClient'))),
    }) : null;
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
  const managedWindowList = manageWindow?.manageSessionWindows ?? current?.windows ?? [];
  const managedWindowIsLast = managedWindowList.length <= 1;

  // Keep the dock mounted while an opened terminal is revalidated. Its access token gates input
  // independently and follows the selected target when a replacement is still being resolved.
  const dockPaneId = projectAgent.selection
    ? liveProjectTarget?.paneId ?? displayWorkspace?.paneId ?? '' : displayWorkspace?.paneId ?? '';
  const dockWindowId = projectAgent.selection
    ? liveProjectTarget?.windowId ?? displayWorkspace?.window.id : displayWorkspace?.window.id;
  const terminalDock = (
    <BottomDock
      ref={dockRef}
      access={{ key: projectTerminalSurfaceKey ?? dockPaneId, allowed: projectCarrierWritable }}
      pane={dockPaneId}
      onAuthFail={onAuthFail}
      onInputError={(error) => termRef.current?.inputFailed(error)}
      onKey={sendKey}
      onText={sendLiveText}
      cwd={projectCarrierReady ? currentPaneCwd : null}
      agent={projectCarrierReady ? currentAgent ?? null : null}
      windowId={dockWindowId ?? null}
      recent={projectAgent.selection ? (projectCarrierReady && current ? getRecent(current.session.name, current.window.id) : []) : recent}
      favorites={favorites.map((text): ShortcutItem => ({ kind: 'cmd', text, source: 'local' }))}
      onSent={onCommandSent}
      onToggleFav={(item) => toggleFavorite(item.text)}
      onRemoveRecent={removeRecentCmd}
      shortcuts={serverShortcuts}
      micAvailable={!!micAvailable}
      voiceMode={serverConfig?.asrMode ?? 'streaming'}
      desktopUnified={desktopInput}
      terminalFocused={terminalFocused}
      onLeaveTerminal={() => termRef.current?.blurInput?.()}
      onReturnToTerminal={() => { focusTerminal(); }}
    />
  );

  return (
    // Project home keeps its toolbar visible by shrinking to the keyboard's
    // available height. Terminal/Agent workspaces still lift as one unit so the keys + input and
    // terminal bottom meet above the keyboard; transform prevents iOS from undoing that lift.
    <AgentCatalogProvider descriptors={agentDiscovery?.descriptors ?? EMPTY_AGENT_CATALOG}
      runs={agentDiscovery?.runs ?? []} loaded={agentDiscovery !== null}>
    <OverlayProvider keyboardInset={inset} chatTone={chatTone} className={rootView === 'project' ? 'project-ui' : ''}>
      <div className={`app${rootView === 'project' ? ' project-ui' : ''}`} data-chat-tone={chatTone}
        data-desktop-input={detectedDesktopInput || undefined}
        onPointerDownCapture={captureTerminalOwner}
        onFocusCapture={({ target }) => {
          if (target.matches('.chat-composer .cc-text, .bottom-dock .input-text, .bottom-dock .cmd-capture')) {
            setWorkspaceEditor(target);
          }
        }}
        onBlurCapture={({ target }) => {
          if (target === workspaceEditor) setWorkspaceEditor(null);
        }}
        style={workspaceStyle(inset, rootView === 'project' && selectedProjectItem?.kind === 'project')}>
      <header className="topbar">
        <button ref={drawerMenuRef} className="hamburger" onClick={openDrawer}
          aria-label={t('drawer.title')} aria-expanded={drawerOpen} aria-controls="session-drawer"><span className="hamburger-glyph" aria-hidden="true"><i /><i /><i /></span></button>
        <div className="topbar-title">
          {rootView === 'project' ? (
            <button type="button" className="session-name" onClick={openDrawer}
              aria-expanded={drawerOpen} aria-controls="session-drawer">{selectedProject?.name || t('project.root.projects')}</button>
          ) : (
            <button type="button" className="session-name" {...(terminalCapabilities.manage ? sessionNameLongPress : {})}
              onClick={(event) => {
                if (terminalCapabilities.manage) sessionNameLongPress.onClick(event);
                if (!event.defaultPrevented) openDrawer();
              }}
              aria-label={current ? terminalSessionLabel(current.session) : t('drawer.title')} aria-expanded={drawerOpen} aria-controls="session-drawer">
              {current ? <TerminalSessionName session={current.session} /> : '—'}
            </button>
          )}
        </div>
        {rootView === 'session' && (
          <button className="topbar-icon" onClick={() => setIdeaOpen(true)} aria-label={t('app.ideas')} title={t('app.ideas')}
            disabled={!current}>
            <BulbIcon />
            {ideaCount > 0 && <span className="idea-badge">{ideaCount}</span>}
          </button>
        )}
        {inboxControl}
        <button className="topbar-icon" onClick={() => setUsageOpen(true)} aria-label={t('usage.title')} title={t('usage.title')}><GaugeIcon /></button>
        <button className={`topbar-icon browser-entry${browserStatus ? ` ${browserStatus}` : ''}`}
          onClick={() => browser.setOpen(true)} aria-label={t('app.browser')} title={t('app.browser')}>
          <GlobeIcon />
        </button>
        <button className="topbar-icon"
          onClick={() => rootView === 'project' ? directoryTool.open('git') : setGitOpen(true)} aria-label="Git" title="Git"><GitIcon /></button>
        <button className="topbar-icon"
          onClick={reopenFiles} aria-label={t('app.files')} title={t('app.files')}><FolderIcon /></button>
      </header>
      {recovery.pending && !recovery.operation && !recovery.open && !editingWorkspace && !displayWorkspace && (
        <button type="button" className="workspace-restore-hint" onClick={() => openRecovery(drawerMenuRef.current)}>
          {t('workspace.available')} · {t('workspace.view')}
        </button>
      )}
      <UsagePage
        open={usageOpen}
        onClose={() => setUsageOpen(false)}
        onAuthFail={onAuthFail}
      />
      <Settings
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onDeviceLoggedOut={() => { setSettingsOpen(false); onAuthFail(); }}
        onLogout={() => { if (hasDeviceSession()) setLogoutConfirm(true); else void logout(); }}
        workspaceProtection={recovery.protection}
        recoveryOpen={recoveryDialogOpen}
        recoveryPending={!!recovery.pending}
        recoveryOperation={recovery.operation}
        onOpenRecovery={(event) => openRecovery(event.currentTarget)}
        chatTone={chatTone}
        onChatTone={pickChatTone}
        conversationFontSize={conversationFontSize}
        onConversationFontSize={pickConversationFontSize}
        conversationAgents={conversationAgents}
        onConversationAgentEnabled={toggleAgentConversation}
        keyboardMode={keyboardMode}
        onKeyboardMode={chooseKeyboardMode}
        terminalTransport={terminalTransport}
        onTerminalTransport={chooseTerminalTransport}
        snapshotInterval={snapshotInterval}
        onSnapshotInterval={chooseSnapshotInterval}
        agentIntegrations={agentIntegrations}
        termRef={termRef}
        onOpenChangelog={openChangelog}
        changelogUnread={changelogUnread}
        notifUnread={hasNewNotif}
        onOpenInbox={openNotifInbox}
        updateInfo={updateInfo}
        voiceEnabled={serverConfig?.asr ?? false}
        voiceProvider={serverConfig?.asrProvider ?? null}
        voiceMode={serverConfig?.asrMode ?? null}
        voiceFillerFilterSupported={serverConfig?.asrFillerFilter ?? false}
      />
      {showServerReloadDialog && (
        <OverlayPortal>
          <div className="settings-confirm-backdrop server-reload-dialog-backdrop">
            <div className="settings-confirm server-reload-dialog" role="alertdialog" aria-modal="true"
              aria-labelledby="server-reload-title" aria-describedby="server-reload-hint"
              onClick={(event) => event.stopPropagation()}>
              <h2 id="server-reload-title">{t('app.serverUpdatedTitle')}</h2>
              <p id="server-reload-hint">{t('app.serverUpdatedHint')}</p>
              <div className="settings-confirm-actions">
                <button type="button" autoFocus onClick={() => setServerReloadDialogDismissed(true)}>
                  {t('app.serverUpdatedLater')}
                </button>
                <button type="button" className="reload-action" onClick={() => window.location.reload()}>
                  {t('app.serverUpdatedReload')}
                </button>
              </div>
            </div>
          </div>
        </OverlayPortal>
      )}
      <Changelog open={changelogOpen} onClose={() => setChangelogOpen(false)} />
      <InboxPage
        open={notifInboxOpen}
        detailId={notifDetailId}
        items={notifItems}
        readIds={readIds}
        onOpenDetail={openNotifDetail}
        onCloseDetail={closeNotifDetail}
        onClose={closeNotifInbox}
        onDelete={deleteNotifItem}
        deletingId={notifDeletingId}
        error={notifError}
        onRetry={() => setNotifRetrySeq((n) => n + 1)}
        onMarkAllRead={markAllNotifRead}
        unreadCount={notifUnreadCount}
      />
      <Drawer
        open={drawerOpen}
        onOpen={openDrawer}
        currentSessionId={current?.session?.id ?? null}
        currentSessionName={current?.session?.name ?? null}
        savedProject={savedProject}
        currentProjectId={selectedProjectId ?? null}
        currentProjectTerminalId={projectTerminal.selection?.terminalId??null}
        currentProjectRoleId={projectAgent.selection?.roleId ?? null}
        currentWindowId={current?.window?.id ?? null}
        currentPaneId={current?.paneId ?? null}
        {...(current ? { currentPanes: navigationPanes } : {})}
        bound={bound}
        reloadRequired={serverReloadRequired}
        revealRevision={drawerRevealRevision}
        boundRevealRevision={drawerBoundRevealRevision}
        onSelectProject={project=>{enterProjectPage(project);setDrawerOpen(false);}}
        onSelectProjectAgent={(project,role)=>{void enterProjectAgent(project,role,{requireBound:true});}}
        onAddProjectItem={project => openProjectAddMenu(project)}
        onSelectProjectTerminal={(project,snapshot)=>{void enterProjectTerminal(project,snapshot,{requireBound:true});}}
        onManageProjectTerminal={openProjectTerminalMenu}
        onUnbindProject={unbindProject}
        onProjectAgentSaved={recordProjectRole}
        onManageProjectAgent={openProjectRoleMenu}
        onSelectSession={(selection) => {
          // Let the drawer paint the selected row once before its close transition starts.
          const selected=selectCachedSession(selection,true);
          const epoch=sessionSelectionRef.current;
          drawerCloseTimerRef.current=window.setTimeout(() => {
            drawerCloseTimerRef.current=null;
            if(epoch===sessionSelectionRef.current && perspectiveRef.current==='session')setDrawerOpen(false);
          }, 140);
          return selected;
        }}
        onUnbind={unbindSession}
        onBind={() => setBindOpen(true)}
        onClose={() => setDrawerOpen(false)}
        onReloadApp={() => window.location.reload()}
        orphans={orphans}
        onTakeoverRequest={(orphan) => {
          if (orphan.cwd) setTakeoverTarget({ ...orphan });
        }}
        projectTaskBeta={projectTaskBeta}
        onSwitchProject={() => switchPerspective('project')}
        onSwitchSession={() => switchPerspective('session')}
        onOpenSettings={openSettings}
        onNewWindow={openNewWindowForSession}
        onManageWindow={(sessionName, window, targetSession, sessionWindows) => {
          if (targetSession && sessionWindows?.length) {
            const windows = sessionWindows.map(hostWindow);
            const targetWindow = windows.find((item) => item.id === window.id) || hostWindow(window);
            // Opening a Window menu is an inspection/action request. It must not navigate away from
            // the current Session; actions that need the target view switch explicitly when chosen.
            setManageWindow(managedWindow(targetWindow, targetSession, windows));
            return;
          }
          if (current?.session?.name === sessionName) {
            void openWindowManagement(window);
            return;
          }
          // Older/partial Drawer snapshots may lack the session id. Resolve the target in the
          // background without changing the visible workspace.
          void getSessions().then((sessions) => {
            const session = sessions.find((candidate) => candidate.name === sessionName);
            if (!session) return toast.error(t('app.workspaceSessionGone'));
            return getWindows(session.id, { fresh: true }).then((windows) => {
              const targetWindow = windows.find((item) => item.id === window.id);
              if (!targetWindow) return toast.error(t('app.workspaceTargetUnavailable'));
              setManageWindow(managedWindow(hostWindow(targetWindow), session, windows.map(hostWindow)));
            });
          }).catch((error) => {
            if (!handledAuth(error)) toast.error(workspaceNavigationMessage(error, t('app.workspaceOpenFailed')));
          });
        }}
        onRenameSession={renameSessionFromDrawer}
        onDeleteSession={deleteSessionFromDrawer}
        onMoveSession={moveSessionFromDrawer}
        windowOrderVersion={drawerWindowOrderVersion}
        rootView={rootView}
        sessionInboxViews={sessionInbox}
        projectInboxViews={projectInbox}
        paneInboxViews={paneInbox}
        windowAgents={windowAgents}
        navigationRuns={agentDiscovery?.runs ?? []}
        navigationRunsLoaded={agentDiscovery !== null}
        navigationConfirmationScope={JSON.stringify([needToken,navigationIdentitySourceRevision])}
        navigationIdentityReady={!needToken && navigationIdentitySourceReadyRef.current}
        currentIdentityConfirmation={current && navigationIdentitySourceReadyRef.current && navigationCanonicalRef.current?.sessionId === current.session.id
          && navigationCanonicalRef.current.window.id === current.window.id ? navigationCanonicalRef.current : undefined}
      />
      {logoutConfirm && <DeviceLogoutDialog busy={logoutBusy} error={logoutError}
        onClose={() => { setLogoutConfirm(false); setLogoutError(''); }}
        onConfirm={() => { void logout(); }} />}
      <WorkspaceRestoreDialog
        open={recoveryDialogOpen}
        returnFocusRef={recoveryTriggerRef}
        checkpoints={recovery.checkpoints}
        selection={recovery.selection}
        loading={recovery.loading}
        readError={recovery.readError}
        onSelect={recovery.show}
        plan={recovery.plan}
        operation={recovery.operation}
        onRestore={recovery.restore}
        {...(recovery.pending && recovery.pending.checkpointId === recovery.plan?.checkpointId ? { onIgnore: recovery.ignore } : {})}
        onClose={closeRecovery}
        bound={bound}
        onOpenSession={openRestoredSession}
      />
      <BindSession
        open={bindOpen}
        bound={bound}
        onBound={bindSession}
        canCreateRex={serverConfig?.sessionCreateBackends?.includes('rex') === true}
        onExistingBound={bindExistingSession}
        onClose={() => setBindOpen(false)}
        onAuthFail={onAuthFail}
      />
      <NewWindowModal
        className={projectNewTerminal ? 'project-management-dialog' : ''}
        key={projectNewTerminal?.requestId??'ordinary-window'}
        open={newWinOpen||!!projectNewTerminal}
        onClose={closeNewWindow}
        onCreate={projectNewTerminal?createProjectWindow:createNewWindow}
        projectCwd={projectNewTerminal?.project.rootPath}
        paneId={projectNewTerminal?null:newWindowTarget?.cwdPaneId ?? null}
        session={projectNewTerminal ? null : newWindowTarget?.session ?? null}
        useHomeDirectory={newWindowTarget?.session.backend === 'rex' && !newWindowTarget.cwdPaneId}
      />
      <RenameModal
        open={!!renameTarget}
        title={renameTarget?.kind === 'session' ? t('app.renameSession') : t('app.renameWindow')}
        currentName={renameTarget?.kind === 'window' ? terminalWindowEditableName(renameTarget) : renameTarget?.name || ''}
        onClose={() => setRenameTarget(null)}
        onSubmit={submitRename}
      />
      <OrphanTakeoverSheet
        open={!!takeoverTarget}
        orphan={takeoverTarget}
        onConfirm={doTakeover}
        onClose={() => setTakeoverTarget(null)}
      />
      <ActionSheet className="project-management-dialog" open={!!projectAddTarget} title={t(projectAddTarget?.kind==='agent'?'project.agent.add':projectAddTarget?.kind==='terminal'?'project.terminal.add':'project.item.add')} subtitle={projectAddTarget?.project.name ?? ''}
        onClose={() => setProjectAddTarget(null)} actions={projectAddTarget ? [
          ...(projectAddTarget.kind!=='terminal'?[{key: 'add-agent', icon: <AgentMark agent={null}/>, label: t('project.agent.create'), onClick: () => {
            openNewProjectAgent(projectAddTarget.project);
          }},
          {key: 'adopt-agent', icon: <AgentMark agent={null}/>, label: t('project.agent.adopt'), onClick: () => {
            openProjectAdoption(projectAddTarget.project,'agent');
          }}]:[]),
          ...(projectAddTarget.kind!=='agent' ? [{key: 'add-terminal', icon: <CommandIcon/>, label: t('project.terminal.add'), onClick: () => {
            openNewProjectTerminal(projectAddTarget.project);
          }},{key:'adopt-terminal',icon:<TerminalMark/>,label:t('project.terminal.adopt'),onClick:()=>{
            openProjectAdoption(projectAddTarget.project,'terminal');
          }}] : []),
        ] : []}/>
      <ActionSheet className="project-management-dialog" key={projectTerminalMenu?.snapshot.terminal.id ?? 'no-project-terminal'} open={!!projectTerminalMenu}
        title={projectTerminalMenu?.snapshot.terminal.name ?? ''} onClose={() => {
          if (!projectTerminalBusyRef.current) {
            setProjectTerminalMenu(null);
            setProjectTerminalError(null);
          }
        }} actions={projectTerminalMenu ? [
          ...(projectTerminalMenu.items.length > 1 ? [[
            {key: 'move-left', icon: <ArrowUpIcon/>, label: t('app.moveLeft'),
              disabled: projectTerminalBusy || !moveTarget(projectTerminalMenu.items, projectTerminalMenu.snapshot.terminal.id, 'left'),
              onClick: () => moveManagedProjectTerminal('left')},
            {key: 'move-right', icon: <span className="drawer-order-icon-down"><ArrowUpIcon/></span>, label: t('app.moveRight'),
              disabled: projectTerminalBusy || !moveTarget(projectTerminalMenu.items, projectTerminalMenu.snapshot.terminal.id, 'right'),
              onClick: () => moveManagedProjectTerminal('right')},
          ]] : []),
          {key: 'rename', icon: <PencilIcon/>, label: t('project.terminal.edit'), disabled: projectTerminalBusy,
            onClick: openProjectTerminalRename},
          {key: 'close', icon: <XIcon/>, label: t('common.close'), danger: true, confirm: true,
            confirmLabel: t('project.terminal.closeConfirm'), disabled: projectTerminalBusy, onClick: closeManagedProjectTerminal},
        ] : []}>
        {projectSizeMenu === projectTerminalMenu && windowSizeControls(projectSizeWindow)}
        {projectTerminalError && <p className="sheet-error" role="alert">{projectTerminalError}</p>}
      </ActionSheet>
      {projectTerminalRename && <RenameModal className="project-management-dialog" closeIcon={<XIcon/>} key={projectTerminalRename.formId} open title={t('project.terminal.edit')}
        currentName={projectTerminalRename.initialName} currentDescription={projectTerminalRename.initialDescription} nameLabel={t('project.name')}
        validateName={validProjectResourceName} nameRule={t('project.resource.nameRule')}
        footer={<div className="settings-hint sheet-meta"><div>{t('project.directory')}</div><div>{projectTerminalRename.terminal.cwd}</div></div>}
        onClose={closeProjectTerminalRename} onSubmit={submitProjectTerminalRename}/>}
      {projectRoleSheet && <ProjectAgentSheet key={`${projectRoleSheet.project.id}:${projectRoleSheet.role?.id ?? 'new'}`}
        project={projectRoleSheet.project} role={projectRoleSheet.role} onClose={() => setProjectRoleSheet(null)}
        onSaved={(role, restore) => {
          recordProjectRole(role);
          setProjectRoleSheet(null);
          if (projectRoleSheet.role === null && canOpenCreatedItem(projectRoleSheet)) {
            void enterProjectAgent(projectRoleSheet.project, role, {requireBound: projectRoleSheet.requireBound, ...(restore ? {restore} : {})});
          }
        }} />}
      {projectAdoption&&!projectAdoption.edit&&(projectAdoption.kind==='agent'
        ?<AdoptProjectItemSheet key={projectAdoption.id} project={projectAdoption.project} kind="agent" onClose={closeProjectAdoption}
          onRecorded={role=>recordAdoptedProjectAgent(projectAdoption,role)} onAdopted={role=>editAdoptedProjectAgent(projectAdoption.id,role)}/>
        :<AdoptProjectItemSheet key={projectAdoption.id} project={projectAdoption.project} kind="terminal" onClose={closeProjectAdoption}
          onRecorded={snapshot=>recordAdoptedProjectTerminal(projectAdoption,snapshot)} onAdopted={snapshot=>editAdoptedProjectTerminal(projectAdoption.id,snapshot)}/>)}
      {projectAdoption?.edit?.kind==='agent'&&<ProjectAgentSheet key={`${projectAdoption.id}:edit`} project={projectAdoption.project}
        role={projectAdoption.edit.role} confirmAdoption responsibilitiesLabel={t('project.description')} onClose={closeProjectAdoption}
        onSaved={role=>finishAdoptedProjectAgent(projectAdoption,role)}/>}
      {projectAdoption?.edit?.kind==='terminal'&&<RenameModal className="project-management-dialog" closeIcon={<XIcon/>} key={`${projectAdoption.id}:edit`} open title={t('project.terminal.edit')}
        currentName={projectAdoption.edit.initialName} currentDescription={projectAdoption.edit.initialDescription} nameLabel={t('project.name')}
        validateName={validProjectResourceName} nameRule={t('project.resource.nameRule')}
        footer={<div className="settings-hint sheet-meta"><div>{t('project.directory')}</div><div>{projectAdoption.edit.snapshot.terminal.cwd}</div></div>}
        onClose={closeProjectAdoption} onSubmit={(name,description)=>saveAdoptedProjectTerminal(projectAdoption,name,description)}/>}
      <ActionSheet className="project-management-dialog" key={projectRoleMenu ? `${projectRoleMenu.project.id}:${projectRoleMenu.role.id}` : 'no-project-role'}
        open={!!projectRoleMenu} title={projectRoleMenu?.role.name || ''} onClose={() => {if(!projectDeleteBusyRef.current){setProjectRoleMenu(null);setProjectDeleteError(null);}}}
        actions={projectRoleMenu ? [
          ...(projectRoleMenu.launchChoice?.epoch===projectSizeEpoch?[{key:'launch-agent',icon:<PlayIcon />,
            label:projectRoleMenu.launchChoice.mode==='resume'
              ? projectResumeLabel(projectRoleMenu.launchChoice.runtime) : t('project.agent.launchRun'),
            disabled:projectDeleteBusy,onClick:launchManagedProjectRole}]:[]),
          ...(projectMenuRoles.length>1 ? [[
            {key:'move-left',icon:<ArrowUpIcon />,label:t('app.moveLeft'),disabled:projectDeleteBusy || !moveTarget(projectMenuRoles,projectRoleMenu.role.id,'left'),
              onClick:()=>moveProjectRole('left')},
            {key:'move-right',icon:<span className="drawer-order-icon-down"><ArrowUpIcon /></span>,label:t('app.moveRight'),disabled:projectDeleteBusy || !moveTarget(projectMenuRoles,projectRoleMenu.role.id,'right'),
              onClick:()=>moveProjectRole('right')},
          ]] : []),
          {key:'edit-agent',icon:<PencilIcon />,label:t('project.agent.edit'),disabled:projectDeleteBusy,
            onClick:()=>{setProjectRoleSheet({project:projectRoleMenu.project,role:projectRoleMenu.role});setProjectRoleMenu(null);}},
          ...(projectRoleMenu.stopChoice && projectRoleMenu.stopEpoch===projectSizeEpoch?[{key:`stop-agent-${projectRoleMenu.stopChoice.expectedOperationId}-${projectRoleMenu.stopChoice.expectedRunId}`,icon:<StopIcon />,label:t(projectRoleMutation==='stop'?'project.agent.stopping':'project.agent.stop'),danger:true,confirm:true,
            confirmLabel:t('project.agent.stopConfirm'),disabled:projectDeleteBusy,onClick:stopManagedProjectRole}]:[]),
          {key:'delete-agent',icon:<XIcon />,label:t(projectRoleMutation==='delete'?'project.agent.deleting':'project.agent.delete'),danger:true,confirm:true,
            confirmLabel:t('project.agent.deleteConfirm'),disabled:projectDeleteBusy,onClick:()=>deleteManagedProjectRole()},
          ...(canRemoveConfig?[{key:'remove-agent-config',icon:<XIcon />,label:t('project.agent.deleteConfigOnly'),
            danger:true,confirm:true,confirmLabel:t('project.agent.deleteConfigConfirm'),disabled:projectDeleteBusy,
            onClick:()=>deleteManagedProjectRole({configOnly:true})}]:[]),
        ] : []}>
        {projectSizeMenu === projectRoleMenu && windowSizeControls(projectSizeWindow)}
        {projectDeleteError && projectDeleteError.projectId===projectRoleMenu?.project.id && projectDeleteError.roleId===projectRoleMenu.role.id && <p className="sheet-error" role="alert">{projectDeleteError.message}</p>}
      </ActionSheet>
      <ActionSheet
        open={!!manageWindow}
        title={t('app.manageWindow')}
        subtitle={manageWindow ? windowManageSubtitle(manageWindow) + (isRexWindowAddress(manageWindow.id) ? '' : ` · ${manageWindow.id}`) : ''}
        onClose={() => setManageWindow(null)}
        actions={manageWindow ? [
          // A single-pane window has nothing to reorder-within, but IS splittable — offer it here so a
          // lone pane can be split from the window-level menu (the per-pane menu only appears once there's
          // a map to long-press). Shown for ANY single-pane window, current or not (split switches to it).
          ...(manageWindow.panes === 1 ? [
            [
              { key: 'split-h', icon: <SplitHIcon />, label: t('pane.splitH'), onClick: () => splitWindowAction(manageWindow, 'h') },
              { key: 'split-v', icon: <SplitVIcon />, label: t('pane.splitV'), onClick: () => splitWindowAction(manageWindow, 'v') },
            ],
          ] : []),
          // A window that ALREADY has a split → jump straight to its split map to manage the panes.
          ...(manageWindow.panes > 1 ? [
            { key: 'manage-split', icon: <PaneMapIcon />, label: t('pane.manage'), onClick: () => manageSplit(manageWindow) },
          ] : []),
          // Reorder: shown only with >1 window (nothing to reorder otherwise, mirrors delete). Each
          // direction disables at its edge so positions stay put during repeated taps. onClick does
          // NOT close the sheet — moveManagedWindow keeps it open for the next nudge.
          ...(managedWindowList.length > 1 ? [[
            {
              key: 'move-left', icon: <ArrowUpIcon />, label: t('app.moveLeft'),
              disabled: !moveTarget(managedWindowList, manageWindow.id, 'left'),
              onClick: () => moveManagedWindow('left'),
            },
            {
              key: 'move-right', icon: <span className="drawer-order-icon-down"><ArrowUpIcon /></span>, label: t('app.moveRight'),
              disabled: !moveTarget(managedWindowList, manageWindow.id, 'right'),
              onClick: () => moveManagedWindow('right'),
            },
          ]] : []),
          {
            key: 'rename', icon: <PencilIcon />, label: t('common.rename'),
            onClick: () => {
              const sessionId = manageWindow.manageSession?.id ?? current?.session?.id;
              const sessionName = manageWindow.manageSession?.name ?? current?.session?.name;
              setRenameTarget({
                kind: 'window', id: manageWindow.id, name: manageWindow.name || '',
                ...(sessionId ? { sessionId } : {}),
                ...(sessionName ? { sessionName } : {}),
              });
              setManageWindow(null);
            },
          },
          // Deleting the session's last window takes the whole session down — still allowed, but the
          // confirm step warns about it explicitly (a normal window just confirms the delete).
          {
            key: `delete-${manageWindow.id}-${managedWindowIsLast ? 'session' : 'window'}`,
            icon: <XIcon />, label: t('app.deleteWindow'), danger: true, confirm: true,
            confirmLabel: managedWindowIsLast
              ? t('app.deleteLastWindowConfirm')
              : t('app.deleteConfirm'),
            onClick: () => deleteManagedWindow(managedWindowIsLast),
          },
        ] : []}
      >
        {windowSizeControls(manageWindow)}
        {manageWindow?.manageError && <p className="sheet-error" role="alert">{manageWindow.manageError}</p>}
      </ActionSheet>
      <ActionSheet
        open={!!managePane}
        title={t('pane.manageTitle')}
        subtitle={managePane ? isRexPaneAddress(managePane)
          ? terminalPaneLabel(managedPane ?? { id: managePane })
          : `${paneManageSubtitle(current?.panes, managePane)} · ${managePane}` : ''}
        onClose={closePaneManagement}
        actions={managePane ? [
          [
            { key: 'split-h', icon: <SplitHIcon />, label: t('pane.splitH'), onClick: () => splitPaneAction(managePane, 'h') },
            { key: 'split-v', icon: <SplitVIcon />, label: t('pane.splitV'), onClick: () => splitPaneAction(managePane, 'v') },
          ],
          ...(!isRexPaneAddress(managePane) || (current?.panes.length ?? 0) > 1 ? [{
            key: `close-${managePane}`, icon: <XIcon />, label: t('pane.close'), danger: true, confirm: true,
            confirmLabel: t('pane.closeConfirm'), onClick: closeManagedPane,
          }] : []),
        ] : []}
      >
        {rexSizeOwners ? <div className="sheet-size-section">
          <fieldset className="sheet-size-group" disabled={!!rexSizeOwnerMessage}>{paneSizeContent}</fieldset>
          <p className="sheet-size-owner" role="status">{rexSizeOwnerMessage}</p>
        </div> : paneSizeContent}
        {paneSplitError && <p className="sheet-error" role="alert">{paneSplitError}</p>}
      </ActionSheet>
      <FileManager
        open={fileManagerOpen}
        focusModal={!!visibleProjectPageId && projectGuidelineViewerOwner.current === visibleProjectPageId
          && !localUrlPrompt && !browser.open}
        projectDirectory={projectFiles}
        onRetryProjectDirectory={retryToolbarDirectory}
        pane={rootView === 'session' ? (currentPaneIsPlaceholder ? null : current?.paneId ?? null)
          : projectFiles ? null : projectDocumentPane?.paneId ?? null}
        windowId={rootView === 'session' ? current?.window.id ?? null
          : projectFiles ? null : projectDocumentPane?.window.id ?? null}
        tabs={docTabs.tabs}
        active={docTabs.active}
        onActivate={activateDocTab}
        onCloseTab={closeDocTab}
        onMinimize={() => { ++docOpenSequenceRef.current; setFileManagerOpen(false); if (projectFiles) directoryTool.close(); }}
        onOpenDoc={onOpenDoc}
        onReloadDoc={(key) => refreshDocTab(key, true)}
        onSavedDoc={applySavedDoc}
        onOpenUrl={(url, point) => setLocalUrlPrompt({ raw: url, x: point.x, y: point.y })}
        pendingShare={pendingShare}
        onPendingConsumed={() => setPendingShare(null)}
      />
      <GitPanel open={gitOpen || !!projectGit} projectDirectory={projectGit} onRetryProjectDirectory={retryToolbarDirectory}
        pane={rootView === 'session' ? (currentPaneIsPlaceholder ? null : current?.paneId ?? null) : null}
        windowId={rootView === 'session' ? current?.window.id ?? null
          : projectGit?.path ? JSON.stringify([selectedProjectItem, projectGit.path]) : null}
        onClose={() => { setGitOpen(false); if (projectGit) directoryTool.close(); }} />
      {/* App-wide upload lock (portal on <body>) — driven by the shared uploadJob store from either the
          chat ＋ or the file browser; blocks interaction during a transfer, Cancel is the only control. */}
      <UploadOverlay />
      {/* One-time "Add to Home Screen" coach — self-gates (standalone / dismissed / desktop → nothing). */}
      <AddToHome />
      <BrowserSheet browser={browser} staticPreview={staticPreview} />
      <WorkspaceFeedback failures={needToken ? [] : workspaceFailures} editing={editingWorkspace} exitHint={exitHint} />
      {docLinkPrompt && (
        <DocLinkPopover
          path={docLinkPrompt.anchor ? `${docLinkPrompt.path}#${docLinkPrompt.anchor}` : docLinkPrompt.path}
          x={docLinkPrompt.x}
          y={docLinkPrompt.y}
          onOpen={confirmDocLink}
          onClose={() => setDocLinkPrompt(null)}
        />
      )}
      {localUrlPrompt && (
        <DocLinkPopover
          icon={<GlobeIcon />}
          name={t('localurl.title')}
          path={localUrlPrompt.raw}
          openLabel={t('localurl.open')}
          {...(localUrlError ? { note: localUrlError } : {})}
          x={localUrlPrompt.x}
          y={localUrlPrompt.y}
          busy={localUrlOpening}
          busyMode={localUrlBusyMode}
          allowRepeat={true}
          modeChoices={true}
          proxyAvailable={browser.proxyAvailable}
          copyable
          onOpen={confirmLocalUrl}
          onClose={closeLocalUrl}
        />
      )}
      <IdeaPanel
        open={ideaOpen}
        session={current?.session?.name || ''}
        window={ideaWin}
        micAvailable={!!micAvailable}
        voiceMode={serverConfig?.asrMode ?? 'streaming'}
        onClose={() => setIdeaOpen(false)}
        {...(currentPaneIsPlaceholder ? {} : { onSend: (text: string) => {
          dockRef.current?.fill(text);
          setIdeaOpen(false);
        } })}
        onCountChange={setIdeaCount}
      />
      <DirPicker
        open={!!basePrompt}
        seedCwd={basePrompt?.seedCwd ?? null}
        pane={basePrompt?.paneId ?? null}
        hint={basePrompt ? <>{t('app.cannotLocate')} <code>{basePrompt.rawPath}</code>{t('app.pickItsDir')}</> : null}
        onPick={pickBaseDir}
        onClose={() => setBasePrompt(null)}
      />
      {rootView === 'project' && selectedProjectItem && <>
        {selectedProjectItem.kind !== 'project' && <WindowBar windows={projectWindowsLoading ? [] : projectWindows}
          windowsLoading={projectWindowsLoading}
          leading={<button type="button"
            className="win-tab project-home-tab"
            aria-label={t('project.page.back')} title={t('project.page.back')}
            onClick={returnToProject}>
            <HomeIcon />
          </button>}
          trackWindowId={projectRoleMenu&&projectRoleMenu.project.id===selectedProjectId?projectRoleMenu.role.id:projectTerminalMenu&&projectTerminalMenu.project.id===selectedProjectId?projectTerminalMenu.snapshot.terminal.id:null}
          windowAgents={Object.fromEntries(projectTabRoles.map(role=>[role.id,role.agentId]))}
          windowIcons={Object.fromEntries(projectTabTerminals.map(row=>[row.terminal.id,<TerminalMark/>]))}
          currentWindowId={selectedProjectItem.kind==='agent'?selectedProjectItem.roleId:selectedProjectItem.kind==='terminal'?selectedProjectItem.terminalId:''}
          panes={[]} currentPaneId={current?.paneId??''}
          onSelectWindow={tab=>{const item=projectTabItems.find(row=>row.id===tab.id);if(selectedProject&&item)void selectProjectItem(selectedProject,item);}}
          onSelectPane={selectPane} onNewWindow={()=>{if(selectedProject)openProjectAddMenu(selectedProject);}}
          newWindowLabel={t('project.item.add')} newWindowDisabled={!selectedProject}
          onManageWindow={tab=>{const item=projectTabItems.find(row=>row.id===tab.id);if(!selectedProject||!item)return;if(item.kind==='agent')openProjectRoleMenu(selectedProject,item.role,projectTabRoles,projectTabTerminals);else openProjectTerminalMenu(selectedProject,item.snapshot,projectTabItems);}}
          lens={lens} chatLensEnabled={projectTerminal.selection?conversationEnabled && currentAgentDescriptor?.capabilities.conversation === true:projectChatLensEnabled}
          onLensChange={value=>{const target=projectTerminal.selection?terminalTarget:roleTarget;if(!target||displayWorkspace?.paneId!==target.paneId)return;setLens(value);localStorage.setItem('tw_lens_'+target.paneId,value);}}/>}
      </>}

      {rootView === 'project' && selectedProjectItem?.kind === 'project' ? (
        selectedProject?.id === selectedProjectItem.projectId && <Fragment key={selectedProject.id}>
          <ProjectPage projectId={selectedProject.id} description={selectedProject.description} statusRefresh={projectResourceRefresh} items={projectTabItems}
            repositoryRoot={selectedProject.repositoryRoot} onOpenGit={() => directoryTool.open('git')}
            inboxStatus={projectInbox[selectedProject.id]}
            descriptionExpanded={projectPagePreferences[selectedProject.id]?.descriptionExpanded ?? false}
            onDescriptionExpandedChange={expanded => rememberProjectDescriptionExpansion(selectedProject.id, expanded)}
            scrollTop={projectPagePreferences[selectedProject.id]?.scrollPositions.resources ?? 0}
            onScrollChange={top => rememberProjectScroll(selectedProject.id, top)}
            settingsButtonRef={projectSettingsButtonRef}
            onOpenSettings={() => setProjectSettingsId(selectedProject.id)}
            agentsState={projectRoleState} terminalsState={terminalListState}
            resourceRecovery={agentsNeedRecovery || terminalsNeedRecovery ? {
              message: t(agentsNeedRecovery && terminalsNeedRecovery ? 'project.page.resourcesReadFailed'
                : agentsNeedRecovery ? 'project.page.agentsReadFailed' : 'project.page.terminalsReadFailed'),
              retry: () => {
                if (agentsNeedRecovery) void retryAgentList();
                if (terminalsNeedRecovery) void retryTerminalList();
              },
            } : null}
            onSelectItem={item=>{void selectProjectItem(selectedProject,item);}}
            onManageItem={item=>{if(item.kind==='agent')openProjectRoleMenu(selectedProject,item.role,projectTabRoles,projectTabTerminals);
              else openProjectTerminalMenu(selectedProject,item.snapshot,projectTabItems);}}
            onAddAgent={()=>openProjectAddMenu(selectedProject,'agent')} onAddTerminal={()=>openProjectAddMenu(selectedProject,'terminal')} />
          <ProjectSettingsSheet project={selectedProject} open={projectSettingsId === selectedProject.id}
            covered={fileManagerOpen} returnFocusRef={projectSettingsButtonRef} onClose={() => setProjectSettingsId(null)}
            onOpenDoc={path=>{
              projectGuidelineViewerOwner.current = selectedProject.id;
              return onOpenDoc(path, undefined, PROJECT_GUIDELINE_FILES.map(name=>joinPath(selectedProject.rootPath,name)));
            }}
            onSaved={project=>{projectAgent.recordProject(project);projectTerminal.recordProject(project);setSavedProject(project);}}
            onNotice={text=>setBindToast({text,perspective:'project'})} />
        </Fragment>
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
          {!selectedProjectItem && <WindowBar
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
            onManageWindow={openWindowManagement}
            {...(terminalSessionCapabilities(displayWorkspace.session).manage ? { onManagePane: openPaneManagement } : {})}
            onBeforePaneMapOpen={refreshPaneMap}
            paneSheetOpen={!!managePane}
            openMapFor={openMapFor}
            onMapOpened={() => setOpenMapFor(null)}
            onPaneMapOpenChange={setPaneMapOpen}
            trackWindowId={manageWindow?.id ?? null}
            lens={lens}
            chatLensEnabled={chatLensAvailable || chatLens}
            onLensChange={(v) => { setLens(v); localStorage.setItem('tw_lens_' + displayWorkspace.paneId, v); }}
          />}
          {/* The host replaces the primary Surface and its matching controls as one keyed bundle. */}
          <div className={`pane-surface-page ${chatLens ? 'conversation-page' : 'terminal-page'}`}>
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
              durableConversationRecovery || conversationRestartInProgress ? (
                <ConversationRecoveryGuide operation={restartRecoveryGuideVisible ? 'restart' : 'activation'}
                  controller={restartRecoveryGuideVisible ? conversationRestart : conversationRecovery}
                  onTerminal={() => {
                    clearConversationActivation();
                    setLens('terminal');
                    localStorage.setItem(`tw_lens_${displayWorkspace.paneId}`, 'terminal');
                  }} />
              ) : normalizedConversationIdentity ? (
                <AgentConversationView
                  key={`conversation-view\0${normalizedConversationIdentity.agentId}\0${normalizedConversationIdentity.sessionId}`}
                  conversation={projectedConversation}
                  queueItems={agentConversationControls.snapshot?.queue?.items ?? []}
                  displayOnly={!conversationAccessReady}
                  onAuthFail={onAuthFail}
                  onOpenTool={dismissChatKeyboard}
                  working={conversationActivity === 'working'}
                  activity={conversationActivity}
                  {...(projectLiveReady ? {onDocLinkTap} : {})}
                  completedEntryRequest={completedEntryRequest}
                  onCompletedEntryConsumed={consumeCompletedChatEntry}
                  followLatestRequest={chatFollowLatest.paneId === displayWorkspace.paneId
                    ? chatFollowLatest.request : 0}
                  conversationFontSize={conversationFontSize}
                  {...(scheduledClock?.key === JSON.stringify([displayWorkspace.session.name, displayWorkspace.paneId, normalizedConversationIdentity.agentId, normalizedConversationIdentity.sessionId]) && scheduledClock.now !== undefined ? { scheduledClock } : {})}
                  {...(projectLiveReady ? {onScheduleRecovery: (recovery: import('./agentConversationTypes.js').ConversationRecovery) => agentComposerRef.current?.openScheduledRecovery({
                    agentId: normalizedConversationIdentity.agentId, sessionId: normalizedConversationIdentity.sessionId,
                    tmuxSession: displayWorkspace.session.name, paneId: displayWorkspace.paneId, recovery,
                  })} : {})}
                  onAddToComposer={(text: string) => agentComposerRef.current?.fill(text)}
                  {...(projectLiveReady ? {
                    onRestoreRevertedPrompt: (run: AgentRunRef, text: string) =>
                      agentComposerRef.current?.restoreRevertedPrompt(run, text) ?? false,
                  } : {})} />
              ) : activationRun
                && currentAgentDescriptor?.capabilities.conversationActivation === true ? (
                <AgentConversationActivationGuide run={activationRun}
                  controller={conversationActivation}
                  onActivationChange={setConversationActivationPending}
                  onTerminal={() => {
                    clearConversationActivation();
                    setLens('terminal');
                    localStorage.setItem(`tw_lens_${displayWorkspace.paneId}`, 'terminal');
                  }} />
              ) : projectAgent.selection ? (
                <div className="chat-view">
                  <ProjectAgentStartupGuide ownerKey={projectPendingOwnerKey} deadline={projectPendingDeadline} runtime={projectAgent.runtime} loading={projectAgent.loading}
                    starting={projectAgent.starting} launchStartedAt={projectAgent.launchStartedAt} connecting error={projectAgent.error}
                    onStart={() => void projectAgent.start()} onRetry={() => void projectAgent.refresh()}
                    onResume={() => void projectAgent.start('resume')}
                    onTerminal={roleTarget && displayWorkspace.paneId===roleTarget.paneId ? () => {setLens('terminal');localStorage.setItem('tw_lens_' + roleTarget.paneId,'terminal');} : undefined} />
                </div>
              ) : (
                <div className="chat-view">
                  <div className="agent-conversation-state">
                    <LensBoot hint={t('common.loading')} />
                  </div>
                </div>
              )
            ) : (
              <Terminal
                ref={termRef}
                key={displayWorkspace.paneId}
                pane={displayWorkspace.paneId}
                readEnabled={projectCarrierReady && terminalSessionCapabilities(displayWorkspace.session).snapshot}
                writeEnabled={projectCarrierWritable}
                {...(projectStoppedAction ? {statusAction:projectStoppedAction} : {})}
                stream={terminalStream && terminalSessionCapabilities(displayWorkspace.session).live}
                snapshotIntervalMs={snapshotInterval}
                desktop={desktopInput}
                autoFocusInput={!terminalOverlayOpen && !(projectAgent.selection && dockRef.current?.composerFocused())}
                inset={inset}
                onAuthFail={onAuthFail}
                {...(projectCarrierReady ? {onDocLinkTap} : {})}
                onInputFocusChange={setTerminalFocused}
                onInputData={enqueueTerminalInput}
                onInputKeys={enqueueTerminalKeys}
                onRequestDraft={focusDraft}
                onKeepKeyboard={() => dockRef.current?.keepKeyboardForGesture?.() ?? false}
                onTap={() => {
                  if (desktopInput) focusTerminal();
                  else dockRef.current?.hideKeyboard();
                }}
              />
            )
          )}
              controls={placeholderPane ? null : chatLens ? (
            composerIdentity ? (<>
              <AgentInteractionLayer controller={agentInteraction}
                onOpenTerminal={() => {
                setLens('terminal');
                localStorage.setItem(`tw_lens_${displayWorkspace.paneId}`, 'terminal');
              }} />
              <AgentConversationComposer
                ref={agentComposerRef}
                scheduledRun={currentAgentRun}
                onScheduledClock={setScheduledClock}
                {...(composerIdentity.paneId === displayWorkspace.paneId
                  ? {tmuxSession: displayWorkspace.session.name, paneId: displayWorkspace.paneId} : {})}
                agentId={composerIdentity.agentId}
                sessionId={composerIdentity.sessionId}
                desktop={desktopInput}
                busy={currentKind === 'working' || currentKind === 'permission'
                  || currentKind === 'compacting'
                  || genericConversation.items.some((item) => item.provisional)}
                activity={conversationActivity}
                conversation={projectedConversation}
                pendingTarget={composerIdentity.paneId !== displayWorkspace.paneId}
                deliveryPaused={!projectLiveReady || restartDeliveryPaused || !normalizedConversationIdentity}
                submissionScope={conversationDisplayKey}
                attachmentAccess={{key: projectConversationAccessKey, allowed: conversationAccessReady && !!normalizedConversationIdentity}}
                onSendStart={() => requestChatFollowLatest(displayWorkspace.paneId)}
                cwd={currentPaneCwd}
                shortcuts={serverShortcuts}
                micAvailable={!!micAvailable}
                voiceMode={serverConfig?.asrMode ?? 'streaming'}
                onAuthFail={onAuthFail}
                {...(projectLiveReady ? {onSlashCommand: handleConversationSlash} : {})}
                headerContent={<>
                  {showConversationMilestones
                    ? <AgentConversationMilestoneControls controller={agentConversationControls}
                      goalOpenRequest={requestForCurrentConversation.goal}
                      onGoalOpenRequestConsumed={consumeGoalOpenRequest}
                      goalEditRequest={requestForCurrentConversation.goalEdit}
                      chatTone={chatTone} keyboardInset={inset} /> : null}
                </>}
                queueContent={conversationSendable
                  ? <AgentConversationQueueControl controller={agentConversationControls}
                    key={JSON.stringify([composerIdentity.agentId, composerIdentity.paneId, composerIdentity.sessionId])}
                    conversation={projectedConversation}
                    items={conversationSubmissionProjection.queue}
                    activity={serverConversationActivity}
                    chatTone={chatTone} keyboardInset={inset} /> : undefined}
                actionContent={normalizedConversationIdentity
                  ? <AgentConversationActionControls controller={agentConversationControls}
                    key={JSON.stringify([normalizedConversationIdentity.agentId, normalizedConversationIdentity.paneId, normalizedConversationIdentity.sessionId])}
                    sessionId={normalizedConversationIdentity.sessionId}
                    agentLabel={currentAgentDescriptor?.id === normalizedConversationIdentity.agentId ? currentAgentDescriptor.label : undefined}
                    showPermission={conversationControlCapabilities && conversationControlCapabilities.conversationPermission === true}
                    showContext={conversationControlCapabilities && (conversationControlCapabilities.conversationContext === true
                      || conversationControlCapabilities.conversationCommands === true
                      || conversationControlCapabilities.conversationRestart === true)}
                    restartController={restartAction}
                    restartEnabled={conversationControlCapabilities?.conversationRestart === true} /> : undefined}
                sessionControl={sessionControlRun || agentSessionControl.modelControl
                  ? <AgentModelControl key={JSON.stringify([composerIdentity.agentId, composerIdentity.paneId, composerIdentity.sessionId])}
                    control={agentSessionControl} runId={sessionControlRun?.runId} busy={currentKind === 'working'
                    || currentKind === 'permission' || currentKind === 'compacting'
                    || genericConversation.items.some((item) => item.provisional)}
                    openRequest={requestForCurrentConversation.model}
                    onOpenRequestConsumed={consumeModelOpenRequest} />
                  : undefined}
                chatTone={chatTone}
                keyboardInset={inset}
              />
            </>) : null
          ) : !projectAgent.selection ? terminalDock : null} />
          </div>
        </>
      ) : navigationRecovery ? (
        <div className="chat-view"><div className="agent-conversation-state" role="status">
          <p>{navigationRecovery.message}</p>
          {navigationRecovery.retry && <button type="button" className="fontbtn" onClick={navigationRecovery.retry}>{t('common.retry')}</button>}
        </div></div>
      ) : bound.length === 0 ? (
        <button className="empty-cta" onClick={() => setBindOpen(true)}>
          {t('app.noBoundSession')}<span>{t('app.tapToBind')}</span>
        </button>
      ) : (
        <div className="loading">{t('app.selectSessionHint')}</div>
      )}
      {rootView === 'project' && projectAgent.selection?.roleId && lens === 'terminal' && terminalDock}
      </div>
    </OverlayProvider>
    </AgentCatalogProvider>
  );
}
