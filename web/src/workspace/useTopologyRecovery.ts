import { useCallback } from 'react';
import { t } from '../i18n';
import { ApiError, getSessionTopology } from '../api.js';
import { sameOwner } from '../components/desktopNavigationOrder.js';
import { projectReadOwner } from './projectReadOwner.js';
import type { usePaneRequests } from './usePaneRequests.js';
import type { useAuthentication } from '../app/useAuthentication.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useDiscoveryState } from './useDiscoveryState.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useSessionLoader } from '../features/session/useSessionLoader.js';
import type { useManagementState } from '../features/terminal/useManagementState.js';

interface Inputs {
  paneRequests: Pick<ReturnType<typeof usePaneRequests>,
    'navigationIdentitySourceReadyRef' | 'navigationCanonicalRef'
    | 'setNavigationIdentitySourceRevision' | 'topologyRecoveryRef' | 'pendingWindowPaneRef'
  >;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'perspectiveRef' | 'sessionSelectionRef' | 'currentRef' | 'setCurrent' | 'setNavigationError' | 'windowSwitchRef'
  >;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>,
    'setProjectTopologyHealthy' | 'setProjectReadIssues'
  >;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectSelectionRef'>;
  sessionLoader: Pick<ReturnType<typeof useSessionLoader>, 'openSession'>;
  management: Pick<ReturnType<typeof useManagementState>, 'transferringWindowRef'>;
}

export function useTopologyRecovery({ paneRequests, authentication, workspace, discoveryState, projects, sessionLoader, management }: Inputs) {
  const { navigationIdentitySourceReadyRef, navigationCanonicalRef, setNavigationIdentitySourceRevision,
    topologyRecoveryRef, pendingWindowPaneRef } = paneRequests;
  const { handledAuth } = authentication;
  const { perspectiveRef, sessionSelectionRef, currentRef, setCurrent, setNavigationError, windowSwitchRef } = workspace;
  const { setProjectTopologyHealthy, setProjectReadIssues } = discoveryState;
  const { projectSelectionRef } = projects;
  const { openSession } = sessionLoader;
  const { transferringWindowRef } = management;

  // An open page can outlive the terminal server. Its addresses can disappear (404) or be
  // reused under another epoch. Coalesce timer and foreground recovery, and let navigation win.
  const recoverCurrentTopology = useCallback((error: unknown): void => {
    navigationIdentitySourceReadyRef.current = false;
    navigationCanonicalRef.current = null;
    setNavigationIdentitySourceRevision(revision => revision + 1);
    if (handledAuth(error)) return;
    if (perspectiveRef.current==='project') {
      setProjectTopologyHealthy(false);
      const selected = projectSelectionRef.current;
      if (selected?.roleId || selected?.terminalId) {
        const owner = projectReadOwner(selected, sessionSelectionRef.current);
        setProjectReadIssues(issues => ({...issues, topology:{owner,
          message:t('project.agent.topologyReadFailed')}}));
      }
      // The project runtime loop independently checks its target. A failed
      // layout poll must not also trigger a second, forced runtime read.
      return;
    }
    if (!(error instanceof ApiError) || topologyRecoveryRef.current) return;
    const restarted = error.code === 'TMUX_RESTARTED';
    if (!restarted && error.status !== 404 && error.code !== 'REX_RESTARTED') return;
    const expected = currentRef.current;
    // A local transfer owns its readback, including a 404 from the old address before the receipt.
    if (!expected || pendingWindowPaneRef.current || transferringWindowRef.current === expected.window.id) return;
    const navigationEpoch=sessionSelectionRef.current;
    let switchEpoch=windowSwitchRef.current;
    // Every id can now refer to a different terminal. Retire the old input while re-resolving by name.
    if (restarted) {
      currentRef.current = null;
      setCurrent(null);
    }
    const cancelled=()=>navigationEpoch!==sessionSelectionRef.current || perspectiveRef.current!=='session'
      || transferringWindowRef.current === expected.window.id
      || (restarted ? currentRef.current !== null :
        currentRef.current?.session.id!==expected.session.id || currentRef.current?.window.id!==expected.window.id);
    const releaseTarget = () => {
      if (cancelled() || switchEpoch !== windowSwitchRef.current) return;
      setCurrent(active => active?.session.id === expected.session.id && active.window.id === expected.window.id ? null : active);
      setNavigationError({key:`window-gone:${navigationEpoch}`, message:t('app.windowTargetChanged'), retry:null});
    };
    const recovery = (async () => {
      try {
        // A scoped fresh topology includes the whole roster. The display list can still
        // contain a session that ended when its last window moved.
        const rows = await getSessionTopology([expected.session.id], {fresh:true});
        if (cancelled() || switchEpoch !== windowSwitchRef.current) return;
        const replacement = rows.find(row => row.session.name === expected.session.name && !row.session.projectOwned);
        if (!replacement) {
          // A transient empty roster after a 404 can be retried by the next poll.
          if (restarted || rows.length) releaseTarget();
          return;
        }
        // A name reused in the same tmux server is a different owner, not a restart.
        const sameSession = sameOwner(replacement.session, expected.session);
        const sameEpoch = !!expected.session.epoch && expected.session.epoch === replacement.session.epoch;
        if ((sameEpoch && !sameSession) || (restarted && (sameEpoch || !replacement.session.epoch))) {
          releaseTarget();
          return;
        }
        if (sameSession && replacement.windows.length && !replacement.windows.some(window => window.id === expected.window.id)) {
          releaseTarget();
          return;
        }
        const opening = openSession(replacement.session, sameSession ? {window:expected.window.id} : null, {
          freshTopology: { sessionId: expected.session.id, navigationEpoch, rows },
          isCancelled: cancelled,
          // Transferring the last Rex window leaves an empty, still-bound session.
          // A successful fresh empty read must release the old input target.
          onEmptyRexSession: releaseTarget,
        });
        switchEpoch = windowSwitchRef.current;
        const opened = await opening;
        if (!opened && restarted) releaseTarget();
      } catch (recoveryError) {
        if (!handledAuth(recoveryError) && restarted) releaseTarget();
      }
    })().finally(() => {
      if (topologyRecoveryRef.current === recovery) topologyRecoveryRef.current = null;
    });
    topologyRecoveryRef.current = recovery;
  }, [handledAuth, openSession]);

  return {
    recoverCurrentTopology,
  };
}
