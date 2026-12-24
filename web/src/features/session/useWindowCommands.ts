import { useToast } from '../../overlays/Toast.js';
import { workspaceNavigationMessage } from '../../workspace/navigationMessage.js';
import type { Startup } from '../../agentHistory.js';
import { pickId, withNavigationWindows } from '../../workspace/navigation.js';
import { useCallback } from 'react';
import { t } from '../../i18n';
import { getLastPane, remember, renameBoundSession,
  moveBoundSession as moveBoundSessionInStorage } from '../../storage.js';
import { getSessionTopology, getWindows, getPanes, createWindow, renameSession, deleteSession,
  renameWindow, ApiError } from '../../api.js';
import { reportBound } from '../../push.js';
import { isRexWindowAddress, terminalSessionBackend } from '../../terminalSessions.js';
import type { HostSession } from '../../workspace/types.js';
import { useLongPress } from '../../hooks/useLongPress.js';
import { writeSessionHash } from '../../hashRoute.js';
import { sessionCandidates } from './sessionCandidates.js';
import { sessionRenameTarget } from './windowTargets.js';
import { renameTmuxIdeas, legacyRexWindowIdeaName, migrateRexWindowIdeas } from '../ideas/windowIdentity.js';
import type { useWindowDialogs } from './useWindowDialogs.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useProjectForms } from '../project/useProjectForms.js';
import type { useBoundSessions } from './useBoundSessions.js';
import type { useWorkspaceRefs } from '../../app/useWorkspaceRefs.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useSurface } from '../../workspace/useSurface.js';

interface Inputs {
  windowDialogs: Pick<ReturnType<typeof useWindowDialogs>,
    'newWindowGenerationRef' | 'newWindowTarget' | 'newWindowTargetRef' | 'closeNewWindow' | 'renameTarget' | 'setRenameTarget'
    | 'openNewWindowTarget'
  >;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'sessionSelectionRef' | 'windowSwitchRef' | 'current' | 'currentRef' | 'setCurrent'
    | 'perspectiveRef'
  >;
  forms: Pick<ReturnType<typeof useProjectForms>, 'projectNewTerminalRef'>;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>,
    'forgetDeletedSession' | 'setDrawerWindowOrderVersion' | 'setBound'
  >;
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'termRef'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth' | 'onAuthFail'>;
  surface: Pick<ReturnType<typeof useSurface>, 'terminalCapabilities'>;
}

export function useWindowCommands({ windowDialogs, workspace, forms, boundSessions, handles, authentication, surface }: Inputs) {
  const { newWindowGenerationRef, newWindowTarget, newWindowTargetRef, closeNewWindow, renameTarget, setRenameTarget,
    openNewWindowTarget } = windowDialogs;
  const { sessionSelectionRef, windowSwitchRef, current, currentRef, setCurrent, perspectiveRef } = workspace;
  const { projectNewTerminalRef } = forms;
  const { forgetDeletedSession, setDrawerWindowOrderVersion, setBound } = boundSessions;
  const { termRef } = handles;
  const { handledAuth, onAuthFail } = authentication;
  const { terminalCapabilities } = surface;

  // Create a new window in the selected Session (in the selected pane's dir, see POST /windows),
  // with an optional name. A Drawer Session plus can target a background Session, so only publish the
  // new workspace when that target is still the visible Session; creating it must not navigate merely
  // because the plus was tapped. Generic errors propagate so the modal re-enables its button.
  const toast = useToast();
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
      created = await createWindow(session, paneId, name || undefined, cwd, cmd);
    } catch (error) {
      if (handledAuth(error) || !isCurrentForm()) return;
      if (!rex && error instanceof ApiError && error.code === 'TMUX_TOPOLOGY_CHANGED') {
        closeNewWindow();
        setDrawerWindowOrderVersion(version => version + 1);
        toast.warning(t('app.sessionTargetChanged'));
        return;
      }
      throw error;
    }
    // A successful POST consumes the form. A failed readback must never offer another create.
    const ownsForm = isCurrentForm();
    if (ownsForm) closeNewWindow();
    setDrawerWindowOrderVersion((version) => version + 1);
    const ownsSelection = () => ownsForm && generation === newWindowGenerationRef.current
      && navigationEpoch === sessionSelectionRef.current && windowEpoch === windowSwitchRef.current;
    if (created.startupUnconfirmed) toast.warning(t('app.windowStartupUnconfirmed'));
    if (!ownsSelection()) return;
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
      if (targetIsCurrent && !session.projectOwned && perspectiveRef.current === 'session')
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
  const sessionDeletion = useToast();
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
      const windows = await getWindows(sessionId, { fresh: true }).catch(windowRefreshFailed);
      if (!rex) {
        const known = windows ?? (current?.session.id === sessionId ? current.windows : null);
        if (known) migrateWindowIdeas(() => renameTmuxIdeas(sessionName, target, newName, known));
        else toast.warning(t('app.windowIdeasNotMoved'));
      }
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

  const sessionNameLongPress = useLongPress<HTMLButtonElement>(() => {
    if (current?.session && terminalCapabilities.manage) setRenameTarget(sessionRenameTarget(current.session));
  });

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
    setBound(moveBoundSessionInStorage(name, direction, neighbor));
    reportBound();
  }, []);

  return {
    openNewWindowForCurrentSession, sessionNameLongPress, openNewWindowForSession,
    renameSessionFromDrawer, deleteSessionFromDrawer, moveSessionFromDrawer, createNewWindow,
    submitRename,
  };
}
