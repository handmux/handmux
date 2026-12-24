import { useManagementBack } from '../features/terminal/useManagementState.js';
import { useBackButton } from '../hooks/useBackButton.js';
import type { useWorkspaceLayout } from '../layout/useWorkspaceLayout.js';
import type { useInboxState } from '../features/inbox/useInboxState.js';
import type { useSettings } from './useSettings.js';
import type { useWindowDialogs } from '../features/session/useWindowDialogs.js';
import type { useProjectForms } from '../features/project/useProjectForms.js';
import type { useWindowIdeas } from '../features/ideas/useWindowIdeas.js';
import type { useTakeover } from '../features/session/useTakeover.js';
import type { useResources } from './useResources.js';
import type { useWorkspaceRecoveryDialog } from './useWorkspaceRecoveryDialog.js';
import type { useViewport } from './useViewport.js';
import type { useManagementState } from '../features/terminal/useManagementState.js';

interface Inputs {
  layout: ReturnType<typeof useWorkspaceLayout>;
  inboxState: Pick<ReturnType<typeof useInboxState>, 'inboxOpen' | 'setInboxOpen'>;
  settings: Pick<ReturnType<typeof useSettings>,
    'usageOpen' | 'setUsageOpen' | 'bindOpen' | 'setBindOpen' | 'settingsOpen' | 'setSettingsOpen'
    | 'setServerReloadDialogDismissed' | 'changelogOpen' | 'setChangelogOpen'
  >;
  windowDialogs: Pick<ReturnType<typeof useWindowDialogs>,
    'newWinOpen' | 'closeNewWindow' | 'renameTarget' | 'setRenameTarget'
  >;
  forms: Pick<ReturnType<typeof useProjectForms>, 'projectNewTerminal'>;
  windowIdeas: Pick<ReturnType<typeof useWindowIdeas>, 'ideaOpen' | 'setIdeaOpen'>;
  takeover: Pick<ReturnType<typeof useTakeover>, 'takeoverTarget' | 'setTakeoverTarget'>;
  toolsHost: Pick<ReturnType<typeof useResources>, 'resources'>;
  workspaceRecoveryDialog: Pick<ReturnType<typeof useWorkspaceRecoveryDialog>,
    'recoveryDialogOpen' | 'closeRecovery'
  >;
  viewport: Pick<ReturnType<typeof useViewport>, 'showServerReloadDialog'>;
  management: ReturnType<typeof useManagementState>;
}

export function useOverlayNavigation({ layout, inboxState, settings, windowDialogs, forms, windowIdeas, takeover, toolsHost,
  workspaceRecoveryDialog, viewport, management }: Inputs) {
  const { open: drawerOpen, setOpen: setDrawerOpen } = layout;
  const { inboxOpen, setInboxOpen } = inboxState;
  const { usageOpen, setUsageOpen, bindOpen, setBindOpen, settingsOpen, setSettingsOpen,
    setServerReloadDialogDismissed, changelogOpen, setChangelogOpen } = settings;
  const { newWinOpen, closeNewWindow, renameTarget, setRenameTarget } = windowDialogs;
  const { projectNewTerminal } = forms;
  const { ideaOpen, setIdeaOpen } = windowIdeas;
  const { takeoverTarget, setTakeoverTarget } = takeover;
  const { resources } = toolsHost;
  const { recoveryDialogOpen, closeRecovery } = workspaceRecoveryDialog;
  const { showServerReloadDialog } = viewport;

  // Hardware Back closes the open overlay (→ one level up) instead of exiting the app.
  useBackButton(!layout.wide && drawerOpen, () => setDrawerOpen(false));
  useBackButton(inboxOpen, () => setInboxOpen(false));
  useBackButton(usageOpen, () => setUsageOpen(false));
  useBackButton(bindOpen, () => setBindOpen(false));
  useBackButton(newWinOpen||!!projectNewTerminal, closeNewWindow);
  useBackButton(ideaOpen, () => setIdeaOpen(false));
  useBackButton(!!takeoverTarget, () => setTakeoverTarget(null));
  useBackButton(resources.linkPromptOpen, resources.closeLinkPrompt);
  useBackButton(settingsOpen, () => setSettingsOpen(false));
  useBackButton(recoveryDialogOpen, closeRecovery);
  useBackButton(showServerReloadDialog,
    () => setServerReloadDialogDismissed(true));
  useBackButton(changelogOpen, () => setChangelogOpen(false));
  useManagementBack(management, !!renameTarget, () => setRenameTarget(null));
}
