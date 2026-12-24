import { t } from '../../i18n';
import { getIdeas, setIdeas } from '../../storage.js';
import { isRexWindowAddress } from '../../terminalSessions.js';
import type { HostWindow } from '../../workspace/types.js';

export function windowIdeaKey(window: Pick<HostWindow, 'id' | 'name'> | null | undefined): string {
  if (!window) return '';
  return isRexWindowAddress(window.id) ? `rex:window:${window.id.split(':').at(-1)}` : window.name || window.id;
}

export function legacyRexWindowIdeaName(window: Pick<HostWindow, 'name'>): string {
  // Earlier API parsing supplied this label for unnamed Rex windows.
  return window.name || t('settings.group_terminal');
}

export function migrateRexWindowIdeas(sessionName: string, windows: readonly Pick<HostWindow, 'id' | 'name'>[], oldName: string): void {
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
