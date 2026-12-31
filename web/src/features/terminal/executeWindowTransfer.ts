import { ApiError, getSessionTopology, transferWindow, type TmuxSession, type TmuxSessionTopology, type TmuxWindow } from '../../api.js';
import { UnauthorizedError } from '../../apiErrors.js';
import { sameOwner } from '../../components/desktopNavigationOrder.js';
import { transferWindowFavs } from '../../favStore.js';
import { getLastPane, remember, terminalDraftKey, transferWindowHistory, transferWindowPreferences } from '../../storage.js';
import { isRexWindowAddress, terminalWindowScope } from '../../terminalSessions.js';
import { transferIdeas } from '../ideas/windowIdentity.js';
import { acceptsWindow } from './windowTransfer.js';

export function movedPaneAddress(pane: string, windowId: string) {
  return isRexWindowAddress(windowId) ? windowId.replace('rex:w:', 'rex:p:') + ':' + pane.split(':').at(-1) : pane;
}

function transferLocalData(source: TmuxSessionTopology, original: TmuxWindow,
  target: TmuxSessionTopology, moved: TmuxWindow) {
  // The host has already moved the window. A conflict in one local store
  // must not strand unrelated settings or drafts at the old address.
  let localFailed = false;
  const move = (save: () => void) => {
    try { save(); } catch { localFailed = true; }
  };
  const from = source.session, to = target.session;
  const previous = getLastPane(original.id);
  if (previous) move(() => remember({ windowId: moved.id, paneId: movedPaneAddress(previous, moved.id) }));
  const oldScope = terminalWindowScope(from, original.id);
  const newScope = terminalWindowScope(to, moved.id);
  const panes = new Set(original.paneList?.map(pane => pane.id));
  for (const pane of moved.paneList ?? []) panes.add(movedPaneAddress(pane.id, original.id));
  const addresses: Record<string, string> = {};
  for (const pane of panes) {
    const next = movedPaneAddress(pane, moved.id);
    if (next !== pane) {
      addresses[pane] = next;
      move(() => {
        const lens = localStorage.getItem('tw_lens_' + pane);
        if (lens) localStorage.setItem('tw_lens_' + next, lens);
        else localStorage.removeItem('tw_lens_' + next);
      });
    }
    move(() => {
      const before = terminalDraftKey(oldScope, pane);
      const after = terminalDraftKey(newScope, next);
      const draft = localStorage.getItem(before);
      if (!draft) return;
      if (localStorage.getItem(after)) throw new Error('Draft already present');
      localStorage.setItem(after, draft);
      localStorage.removeItem(before);
    });
  }
  if (original.id !== moved.id) {
    move(() => transferWindowPreferences(original.id, moved.id, addresses));
    move(() => transferWindowFavs(original.id, moved.id));
  }
  move(() => transferIdeas(from.name, original, source.windows, to.name, moved, target.windows));
  move(() => transferWindowHistory(from.name, original.id, to.name, moved.id));
  return localFailed;
}

export class TransferUncertain extends Error {}
export class TransferRefreshFailed extends Error {}

export async function executeTransfer(source: TmuxSession, target: TmuxSession,
  win: Pick<TmuxWindow, 'id'|'name'|'panes'>, before: string | undefined, last: boolean,
  read = getSessionTopology, send = transferWindow) {
  const load = () => read([source.id, target.id], { fresh: true });
  const initial = await load();
  const from = initial.find(row => sameOwner(row.session, source));
  const to = initial.find(row => sameOwner(row.session, target));
  const original = from?.windows.find(item => item.id === win.id);
  if (!from || !to || !original || !acceptsWindow(source, target)
    || (from.windows.length === 1) !== last || (before && !to.windows.some(item => item.id === before))) {
    throw new Error('Window transfer target changed');
  }
  const expected = isRexWindowAddress(win.id)
    ? target.id.replace('rex:s:', 'rex:w:') + ':' + win.id.split(':').at(-1) : win.id;
  if (to.windows.some(item => item.id === expected)) throw new Error('Window already linked');

  let confirmed = false;
  try {
    const id = await send(from.session, to.session, original.id, before, last);
    confirmed = id === expected;
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error;
    if (error instanceof UnauthorizedError) throw error;
    // A lost acknowledgement may follow an applied move. Read both owners, never replay it.
  }
  // Rex discovery can return HTTP 200 with a partial roster while its socket
  // is unavailable. Retry an incomplete projection just like a failed read.
  for (let attempt = 0; attempt < 2; attempt++) {
    let rows: TmuxSessionTopology[];
    try { rows = await load(); }
    catch (error) {
      if (error instanceof UnauthorizedError) throw error;
      continue;
    }
    const destination = rows.find(row => sameOwner(row.session, to.session));
    const window = destination?.windows.find(item => item.id === expected);
    const remaining = rows.find(row => sameOwner(row.session, from.session));
    if (!destination || !window || remaining?.windows.some(item => item.id === original.id)
      || (!remaining && (!last || rows.some(row => row.session.id === source.id || row.session.name === source.name)))) {
      continue;
    }
    const localFailed = transferLocalData(from, original, destination, window);
    return { destination, window, remaining, sourceGone: !remaining && !isRexWindowAddress(win.id), localFailed };
  }
  if (!confirmed) throw new TransferUncertain();
  // Preserve the host-confirmed address even when discovery remains unavailable.
  // Don't delete any session binding based on an incomplete roster.
  transferLocalData(from, original, to, { ...original, id: expected });
  throw new TransferRefreshFailed();
}
