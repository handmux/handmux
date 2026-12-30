import { getRecent } from '../../storage.js';
import { isRexWindowAddress, terminalWindowScope } from '../../terminalSessions.js';
import BottomDock, {type BottomDockProps} from '../../components/BottomDock.jsx';
import { DesktopDraft } from '../panes/DesktopDraft.js';
import type { ShortcutItem } from '../../shortcutMerge.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useWorkspaceRefs } from '../../app/useWorkspaceRefs.js';
import type { surfaceKeys } from '../../workspace/surfaceKeys.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useTerminalInputQueue } from './useTerminalInputQueue.js';
import type { useResources } from '../../app/useResources.js';
import type { useRecovery } from '../conversation/useRecovery.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useCommandHistory } from './useCommandHistory.js';
import type { useViewport } from '../../app/useViewport.js';
import type { useSettings } from '../../app/useSettings.js';
import type { usePreferences } from '../../app/usePreferences.js';
import type { useInput } from '../../app/useInput.js';

interface Inputs {
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent'>;
  surface: Pick<ReturnType<typeof useSurface>,
    'liveProjectTarget' | 'displayWorkspace' | 'projectCarrierWritable' | 'projectCarrierReady'
  >;
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'dockRef' | 'termRef'>;
  keys: Pick<ReturnType<typeof surfaceKeys>, 'projectTerminalSurfaceKey'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'onAuthFail'>;
  terminalInputQueue: Pick<ReturnType<typeof useTerminalInputQueue>, 'sendKey' | 'sendLiveText'>;
  toolsHost: Pick<ReturnType<typeof useResources>, 'currentPaneCwd'>;
  chatRecovery: Pick<ReturnType<typeof useRecovery>, 'currentAgent'>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current'>;
  commandHistory: Pick<ReturnType<typeof useCommandHistory>,
    'recent' | 'favorites' | 'onCommandSent' | 'toggleFavorite' | 'removeRecentCmd'
  >;
  viewport: Pick<ReturnType<typeof useViewport>, 'inset'>;
  settings: Pick<ReturnType<typeof useSettings>, 'serverShortcuts' | 'micAvailable' | 'serverConfig'>;
  preferences: Pick<ReturnType<typeof usePreferences>, 'desktopInput' | 'device'>;
  input: Pick<ReturnType<typeof useInput>, 'terminalFocused' | 'focusTerminal'>;
}

export function TerminalDock({ projects, surface, handles, keys, authentication, terminalInputQueue, toolsHost, chatRecovery,
  workspace, commandHistory, viewport, settings, preferences, input }: Inputs) {
  const { projectAgent } = projects;
  const { liveProjectTarget, displayWorkspace, projectCarrierWritable, projectCarrierReady } = surface;
  const { dockRef, termRef } = handles;
  const { projectTerminalSurfaceKey } = keys;
  const { onAuthFail } = authentication;
  const { sendKey, sendLiveText } = terminalInputQueue;
  const { currentPaneCwd } = toolsHost;
  const { currentAgent } = chatRecovery;
  const { current } = workspace;
  const { recent, favorites, onCommandSent, toggleFavorite, removeRecentCmd } = commandHistory;
  const { serverShortcuts, micAvailable, serverConfig } = settings;
  const { desktopInput } = preferences;
  const { terminalFocused, focusTerminal } = input;

  // Keep the dock mounted while an opened terminal is revalidated. Its access token gates input
  // independently and follows the selected target when a replacement is still being resolved.
  const dockPaneId = projectAgent.selection
    ? liveProjectTarget?.paneId ?? displayWorkspace?.paneId ?? '' : displayWorkspace?.paneId ?? '';
  const dockWindowId = projectAgent.selection
    ? liveProjectTarget?.windowId ?? displayWorkspace?.window.id : displayWorkspace?.window.id;
  const dock: BottomDockProps = {
    access: { key: projectTerminalSurfaceKey ?? dockPaneId, allowed: projectCarrierWritable },
    pane: dockPaneId,
    onAuthFail: onAuthFail,
    onInputError: (error) => termRef.current?.inputFailed(error),
    onKey: sendKey,
    onText: sendLiveText,
    cwd: projectCarrierReady ? currentPaneCwd : null,
    agent: projectCarrierReady ? currentAgent ?? null : null,
    windowId: dockWindowId ?? null,
    recent: projectAgent.selection ? (projectCarrierReady && current ? getRecent(current.session.name, current.window.id) : []) : recent,
    favorites: favorites.map((text): ShortcutItem => ({ kind: 'cmd', text, source: 'local' })),
    onSent: onCommandSent,
    onToggleFav: (item) => toggleFavorite(item.text),
    onRemoveRecent: removeRecentCmd,
    shortcuts: serverShortcuts,
    micAvailable: !!micAvailable,
    voiceMode: serverConfig?.asrMode ?? 'streaming',
    desktopUnified: desktopInput,
    commandEnter: preferences.device === 'tablet',
    terminalFocused: terminalFocused,
    onLeaveTerminal: () => termRef.current?.blurInput?.(),
    onReturnToTerminal: () => { focusTerminal(); },
  };
  if (!desktopInput) return <BottomDock ref={dockRef} {...dock} />;
  const session = displayWorkspace?.session;
  const scope = terminalWindowScope(session, dockWindowId);
  if (!isRexWindowAddress(dockWindowId)) {
    dock.draftTarget = session?.epoch && dockWindowId
      ? { epoch: session.epoch, session: session.id, window: dockWindowId } : null;
  }
  return <DesktopDraft {...dock} key={JSON.stringify([scope,dockPaneId])} scope={scope} dockRef={dockRef}
    onSent={(text,submitted) => onCommandSent(text,submitted,dockPaneId)}/>;
}
