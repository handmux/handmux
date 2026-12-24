import { useEffect, useState } from 'react';
import { getChangelogSeen, setChangelogSeen, setVersionSeen, getSecuritySeen,
  setSecuritySeen } from '../storage.js';
import { getServerVersion } from '../api.js';
import { useServerConfig } from '../hooks/useServerConfig.js';
import { useClaudeHooks } from '../useClaudeHooks.js';
import { useAsrAvailable } from '../voice/useAsrAvailable.js';
import { DEFAULT_SERVER_SHORTCUTS } from '../shortcutMerge.js';
import { LATEST_RELEASE, SERVER_VERSION_EVENT, serverReloadRequired as isServerReloadRequired } from '../serverVersion.js';
import { useAgentIntegrations } from '../hooks/useAgentIntegrations.js';
import type { useAccessState } from './useAccessState.js';

interface UpdateInfo {
  current?: string | null;
  latest?: string | null;
  updateAvailable?: boolean;
  whatsNew?: { version: string; zh?: string; en?: string }[];
}

interface Inputs {
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function useSettings({ access }: Inputs) {
  const { needToken } = access;

  const [bindOpen, setBindOpen] = useState(false);
  const serverConfig = useServerConfig({ enabled: !needToken, refreshOnOpen: bindOpen });
  const serverShortcuts = serverConfig?.shortcuts || DEFAULT_SERVER_SHORTCUTS;
  const micAvailable = useAsrAvailable(serverConfig);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [securitySeen, setSecuritySeenState] = useState(() => getSecuritySeen());
  const [usageOpen, setUsageOpen] = useState(false);
  const { status: hooksStatus, enable: enableHooks } = useClaudeHooks(serverConfig);
  const agentIntegrations = useAgentIntegrations({ enabled: settingsOpen });
  const [changelogOpen, setChangelogOpen] = useState(false); // "what's new" sheet open
  const [clSeen, setClSeen] = useState(getChangelogSeen); // latest changelog id the user has opened
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null); // { current, latest, updateAvailable } — npm update hint (checked once per launch)
  const [serverReloadRequired, setServerReloadRequired] = useState(isServerReloadRequired);
  const [serverReloadDialogDismissed, setServerReloadDialogDismissed] = useState(false);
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
  const changelogUnread = !!LATEST_RELEASE && clSeen !== LATEST_RELEASE;
  const openSettings = () => {
    setSettingsOpen(true);
    if (!securitySeen) { setSecuritySeen(); setSecuritySeenState(true); }
    if (updateInfo?.latest) setVersionSeen(updateInfo.latest);
  };
  const openChangelog = () => setChangelogOpen(true);
  function markChangelogSeen() {
    if (LATEST_RELEASE && clSeen !== LATEST_RELEASE) {
      setChangelogSeen(LATEST_RELEASE);
      setClSeen(LATEST_RELEASE);
    }
  }

  return {
    serverConfig, settingsOpen, setSettingsOpen, setBindOpen, serverReloadRequired,
    serverReloadDialogDismissed, usageOpen, setUsageOpen, bindOpen, setServerReloadDialogDismissed,
    changelogOpen, setChangelogOpen, hooksStatus, enableHooks, serverShortcuts, micAvailable,
    agentIntegrations, openChangelog, changelogUnread, updateInfo, markChangelogSeen, openSettings,
  };
}
