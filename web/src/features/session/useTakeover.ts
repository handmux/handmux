import { t } from '../../i18n';
import { useToast } from '../../overlays/Toast.js';
import { useState, useCallback, useRef } from 'react';
import { addBoundSession } from '../../storage.js';
import { getOrphans, takeoverOrphan } from '../../api.js';
import { reportBound } from '../../push.js';
import { usePollingLoop } from '../../hooks/usePollingLoop.js';
import type { DrawerOrphan } from '../../components/Drawer.jsx';
import type { OrphanSession, OrphanTakeoverRequest } from '../../components/OrphanTakeoverSheet.jsx';
import type { useNavigation } from '../../workspace/useNavigation.js';
import type { useBoundSessions } from './useBoundSessions.js';
import type { useInboxState } from '../inbox/useInboxState.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useWorkspaceLayout } from '../../layout/useWorkspaceLayout.js';
import type { useSessionLoader } from './useSessionLoader.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useProjectOpening } from '../project/useProjectOpening.js';
import type { useAccessState } from '../../app/useAccessState.js';

interface Inputs {
  navigation: Pick<ReturnType<typeof useNavigation>, 'beginNavigation'>;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>, 'setBound'>;
  inboxState: Pick<ReturnType<typeof useInboxState>, 'setInboxOpen'>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'sessionSelectionRef' | 'activatePerspective'>;
  layout: ReturnType<typeof useWorkspaceLayout>;
  sessionLoader: Pick<ReturnType<typeof useSessionLoader>, 'openSession'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth' | 'onAuthFail'>;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'resumeProjectOpening'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function useTakeover({ navigation, boundSessions, inboxState, workspace, layout, sessionLoader, authentication,
  projectOpening, access }: Inputs) {
  const { beginNavigation } = navigation;
  const { setBound } = boundSessions;
  const { setInboxOpen } = inboxState;
  const { sessionSelectionRef, activatePerspective } = workspace;
  const { setOpen: setDrawerOpen, drawerVisible } = layout;
  const { openSession } = sessionLoader;
  const { handledAuth } = authentication;
  const { resumeProjectOpening } = projectOpening;
  const { needToken } = access;

  const [orphans, setOrphans] = useState<DrawerOrphan[]>([]); // claude sessions running outside tmux (/api/orphans)
  const [takeoverTarget, setTakeoverTarget] = useState<OrphanSession | null>(null); // orphan being taken over (opens the sheet)

  const toast = useToast();
  const takeoverTargetRef = useRef(takeoverTarget);
  takeoverTargetRef.current = takeoverTarget;

  // Forward the confirmed source and selected history together, never the local abort signal.
  const doTakeover = useCallback(async ({ signal, ...request }: OrphanTakeoverRequest) => {
    const o = takeoverTarget;
    if (!o) return;
    const navigationEpoch=beginNavigation();
    try {
      const out = await takeoverOrphan({ ...request, pid: o.pid }, signal);
      if (signal.aborted || takeoverTargetRef.current !== o) return;
      // Pin the target session into this device's list so the taken-over session is reachable later —
      // without this a brand-new `cc-…` session would vanish from the drawer the moment you navigate away.
      if (out.name) {
        try { setBound(addBoundSession(out.name)); void reportBound(); }
        catch { toast.warning(t('app.bindingNotSaved')); }
      }
      if (request.kill && !out.killed) toast.warning(t('inbox.orphans.endUnconfirmed'));
      setTakeoverTarget(null);
      setInboxOpen(false);
      try {
        if (out.name && out.session && navigationEpoch===sessionSelectionRef.current) {
          activatePerspective('session');setDrawerOpen(false);
          const opened = await openSession({ id: out.session, name: out.name }, {
            window: out.window ?? null,
            pane: out.pane ?? null,
          },{isCancelled:()=>navigationEpoch!==sessionSelectionRef.current});
          if (!opened && navigationEpoch === sessionSelectionRef.current) toast.warning(t('app.takeoverOpenFailed'));
        }
      } catch (e) {
        if (!handledAuth(e) && navigationEpoch === sessionSelectionRef.current) toast.warning(t('app.takeoverOpenFailed'));
      }
      try { setOrphans(await getOrphans()); } catch { /* refresh best-effort */ }
    } finally { resumeProjectOpening(navigationEpoch); }
  }, [takeoverTarget, openSession, handledAuth, toast, beginNavigation,activatePerspective,resumeProjectOpening]);

  // Only the drawer displays unmanaged Agents. Opening it starts an immediate scan.
  usePollingLoop({
    fetch: () => getOrphans(),
    apply: (o) => setOrphans(Array.isArray(o) ? o : []),
    intervalMs: 15000,
    enabled: !needToken && drawerVisible,
    repeat: !layout.wide,
  });

  return {
    takeoverTarget, setTakeoverTarget, orphans, doTakeover,
  };
}
