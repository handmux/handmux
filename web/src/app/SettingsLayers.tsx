import { t } from '../i18n';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import { useDesktopPanelFocus } from '../hooks/usePanelFocus.js';
import { hasDeviceSession } from '../authSession.js';
import Settings from '../components/Settings.jsx';
import UsagePage from '../components/UsagePage.jsx';
import Changelog from '../components/Changelog.jsx';
import type { useSettings } from './useSettings.js';
import type { useAuthentication } from './useAuthentication.js';
import type { useAccessState } from './useAccessState.js';
import type { useLogout } from './useLogout.js';
import type { useWorkspaceRecoveryDialog } from './useWorkspaceRecoveryDialog.js';
import type { usePreferences } from './usePreferences.js';
import type { useConversationAccess } from '../features/conversation/useConversationAccess.js';
import type { useInput } from './useInput.js';
import type { useWorkspaceRefs } from './useWorkspaceRefs.js';
import type { usePushInbox } from '../features/inbox/usePushInbox.js';
import type { useViewport } from './useViewport.js';

interface Inputs {
  settings: Pick<ReturnType<typeof useSettings>,
    'usageOpen' | 'setUsageOpen' | 'settingsOpen' | 'setSettingsOpen' | 'agentIntegrations'
    | 'openChangelog' | 'changelogUnread' | 'updateInfo' | 'serverConfig'
    | 'setServerReloadDialogDismissed' | 'changelogOpen' | 'markChangelogSeen'
    | 'setChangelogOpen'
  >;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'onAuthFail'>;
  access: Pick<ReturnType<typeof useAccessState>, 'setLogoutConfirm'>;
  account: Pick<ReturnType<typeof useLogout>, 'logout'>;
  workspaceRecoveryDialog: Pick<ReturnType<typeof useWorkspaceRecoveryDialog>,
    'recovery' | 'recoveryDialogOpen' | 'openRecovery'
  >;
  preferences: Pick<ReturnType<typeof usePreferences>,
    'chatTone' | 'pickChatTone' | 'terminalClassic' | 'pickTerminalClassic' | 'conversationFontSize' | 'pickConversationFontSize'
    | 'detectedDevice' | 'deviceMode' | 'terminalTransport' | 'chooseTerminalTransport'
    | 'snapshotInterval' | 'chooseSnapshotInterval'
  >;
  conversationAccess: Pick<ReturnType<typeof useConversationAccess>,
    'conversationAgents' | 'toggleAgentConversation'
  >;
  input: Pick<ReturnType<typeof useInput>, 'chooseDeviceMode'>;
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'termRef'>;
  pushInbox: Pick<ReturnType<typeof usePushInbox>, 'hasNewNotif' | 'openNotifInbox'>;
  viewport: Pick<ReturnType<typeof useViewport>, 'showServerReloadDialog'>;
}

export function SettingsLayers({ settings, authentication, access, account, workspaceRecoveryDialog, preferences,
  conversationAccess, input, handles, pushInbox, viewport }: Inputs) {
  const { usageOpen, setUsageOpen, settingsOpen, setSettingsOpen, agentIntegrations, openChangelog,
    changelogUnread, updateInfo, serverConfig, setServerReloadDialogDismissed, changelogOpen,
    markChangelogSeen, setChangelogOpen } = settings;
  const { onAuthFail } = authentication;
  const { setLogoutConfirm } = access;
  const { logout } = account;
  const { recovery, recoveryDialogOpen, openRecovery } = workspaceRecoveryDialog;
  const { chatTone, pickChatTone, conversationFontSize, pickConversationFontSize, detectedDevice,
    deviceMode, terminalTransport, chooseTerminalTransport, snapshotInterval, chooseSnapshotInterval } = preferences;
  const { conversationAgents, toggleAgentConversation } = conversationAccess;
  const { chooseDeviceMode } = input;
  const { termRef } = handles;
  const { hasNewNotif, openNotifInbox } = pushInbox;
  const { showServerReloadDialog } = viewport;
  const reloadPanel = useDesktopPanelFocus<HTMLDivElement>(showServerReloadDialog);

  return (<>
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
        terminalClassic={preferences.terminalClassic}
        onTerminalClassic={preferences.pickTerminalClassic}
        conversationFontSize={conversationFontSize}
        onConversationFontSize={pickConversationFontSize}
        conversationAgents={conversationAgents}
        onConversationAgentEnabled={toggleAgentConversation}
        detectedDevice={detectedDevice}
        deviceMode={deviceMode}
        onDeviceMode={chooseDeviceMode}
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
            <div {...reloadPanel} className="settings-confirm server-reload-dialog" role="alertdialog" aria-modal="true"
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
      <Changelog open={changelogOpen} onRead={markChangelogSeen} onClose={() => setChangelogOpen(false)} />
    </>);
}
