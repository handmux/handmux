import { t } from '../../i18n';
import { getIdeas, setIdeas, renameWindowIdeas, transferWindowIdeas } from '../../storage.js';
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

type NamedWindow = Pick<HostWindow,'id'|'name'>;
const tmuxKey = (window: NamedWindow) => '\0tmux:' + JSON.stringify([window.name,window.id]);

// Retain the legacy name bucket for the oldest unambiguous window. A duplicate
// that has saved its own list must keep it even after the other window closes.
export function tmuxIdeaKey(session: string, window: NamedWindow, windows: readonly NamedWindow[]): string {
  const own = tmuxKey(window);
  if (getIdeas(session,own).length) return own;
  const older = windows.some(other => other.name === window.name && other.id !== window.id
    && other.id.localeCompare(window.id,'en',{numeric:true}) < 0 && !getIdeas(session,tmuxKey(other)).length);
  return older ? own : window.name || window.id;
}

export function renameTmuxIdeas(session: string, before: NamedWindow, name: string, windows: readonly NamedWindow[]): void {
  if (before.name === name) return;
  const previous = windows.map(window => window.id === before.id ? before : window);
  const source = tmuxIdeaKey(session,before,previous);
  if (!getIdeas(session,source).length) return;
  const collision = windows.some(window => window.id !== before.id && window.name === name)
    || getIdeas(session,name).length > 0;
  const destination = collision ? tmuxKey({...before,name}) : name;
  if (getIdeas(session,destination).length) throw new Error('Idea destination already occupied');
  renameWindowIdeas(session,source,destination);
}

export function transferIdeas(source: string, before: NamedWindow, original: readonly NamedWindow[],
  target: string, moved: NamedWindow, destination: readonly NamedWindow[]) {
  if (isRexWindowAddress(before.id)) {
    migrateRexWindowIdeas(source, original, legacyRexWindowIdeaName(before));
    transferWindowIdeas(source, windowIdeaKey(before), target, windowIdeaKey(moved));
    return;
  }
  const from = tmuxIdeaKey(source, before, original);
  const siblings = destination.filter(item => item.id !== moved.id && item.name === moved.name);
  // An older arriving window would claim the legacy name bucket, even when it has no notes.
  // Pin that bucket to its previous owner before recalculating the destination key.
  const owner = siblings.find(item => tmuxIdeaKey(target, item, siblings) === moved.name);
  if (owner && getIdeas(target, moved.name).length) {
    renameWindowIdeas(target, moved.name, tmuxKey(owner));
  }
  const to = siblings.length || getIdeas(target, moved.name).length ? tmuxKey(moved) : moved.name;
  transferWindowIdeas(source, from, target, to);
}
