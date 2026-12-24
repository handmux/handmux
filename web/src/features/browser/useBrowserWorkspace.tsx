import { useBrowser } from '../../hooks/useBrowser.js';
import { usePreviews } from '../../hooks/usePreviews.js';
import { useBackButton } from '../../hooks/useBackButton.js';
import { useBrowserBackStack } from '../../hooks/useBrowserBackStack.js';
import { browserEntryStatus } from '../../browserState.js';
import type { CurrentWorkspace } from '../../workspace/types.js';
import type { useWorkspaceTools } from '../../layout/useWorkspaceTools.js';
import BrowserSheet from '../../components/BrowserSheet.jsx';

export function useBrowserWorkspace(
  enabled: boolean, browserProxy: boolean, current: CurrentWorkspace | null, currentPaneIsPlaceholder: boolean,
) {
  const browser = useBrowser({ enabled, browserProxy });
  const staticPreview = usePreviews(current && currentPaneIsPlaceholder ? { ...current, paneId: null } : current);
  const browserStatus = browserEntryStatus([
    ...browser.tabs,
    ...staticPreview.tabs.map((tab) => ({ ...tab, mode: 'static' })),
  ]);
  return { browser, staticPreview, browserStatus };
}

export function useBrowserSheet(
  { browser, staticPreview }: ReturnType<typeof useBrowserWorkspace>,
  tools: ReturnType<typeof useWorkspaceTools>,
) {
  useBackButton(tools.browser.modal && tools.browser.consentOpen, browser.cancelAccess);
  useBrowserBackStack({
    open: tools.browser.ownsHistory,
    historyActive: browser.historyActive && !staticPreview.selected,
    switchTab: () => {
      staticPreview.deactivate();
      browser.switchTab('history');
    },
    setOpen: browser.setOpen,
  });
  return <BrowserSheet browser={tools.browserModel} staticPreview={staticPreview} docked={tools.browser.docked} desktop={tools.desktop} />;
}
