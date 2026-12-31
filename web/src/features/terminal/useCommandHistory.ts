import { useEffect, useState, useCallback } from 'react';
import { getFavorites, addFavorite, removeFavorite, getRecent, pushRecent, removeRecent } from '../../storage.js';
import { t } from '../../i18n';
import { useToast } from '../../overlays/Toast.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useWorkspaceRefs } from '../../app/useWorkspaceRefs.js';
import type { useInboxState } from '../inbox/useInboxState.js';

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current'>;
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'termRef'>;
  inboxState: Pick<ReturnType<typeof useInboxState>, 'noteActivity'>;
}

export function useCommandHistory({ workspace, handles, inboxState }: Inputs) {
  const { current } = workspace;
  const { termRef } = handles;
  const { noteActivity } = inboxState;
  const toast = useToast();

  const [favorites, setFavorites] = useState(getFavorites); // global favorite commands
  const [recent, setRecent] = useState<string[]>([]); // current session's recent commands (keyed by session name)


  // Reload the recent (send) history whenever the open session OR window changes — history is
  // window-level, keyed by session NAME + window ID. Use the tmux window ID (@N), which is stable for the
  // window's life — NOT window.name, which tmux auto-renames to the running command, so keying by name
  // made the key drift under you and the history "vanish" moments after a send.
  const recentSession = current?.session?.name;
  const recentWin = current?.window?.id;
  useEffect(() => {
    setRecent(recentSession && recentWin ? getRecent(recentSession, recentWin) : []);
  }, [recentSession, recentWin]);

  // Record a just-sent command into this WINDOW's recent history (deduped + capped in storage).
  const onCommandSent = useCallback((cmd: string, submitted = true, paneId = current?.paneId) => {
    termRef.current?.wake?.(); // a dock send/fill landed → wake the poll loop (covers BottomDock too)
    if (submitted && paneId) noteActivity(paneId);
    const name = current?.session?.name;
    const win = current?.window?.id; // stable window ID, not the auto-renamed window.name
    if (!name || !win) return;
    // The terminal already acknowledged the write. History is best-effort.
    try { setRecent(pushRecent(name, win, cmd)); }
    catch { toast.warning(t('dock.input.historyNotSaved')); }
  }, [current, noteActivity, toast]);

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

  return {
    recent, favorites, onCommandSent, toggleFavorite, removeRecentCmd,
  };
}
