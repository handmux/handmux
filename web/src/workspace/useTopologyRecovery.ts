import { useCallback } from 'react';
import { t } from '../i18n';
import { ApiError } from '../api.js';
import { sessionCandidates } from '../features/session/sessionCandidates.js';
import { projectReadOwner } from './projectReadOwner.js';
import type { usePaneRequests } from './usePaneRequests.js';
import type { useAuthentication } from '../app/useAuthentication.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useDiscoveryState } from './useDiscoveryState.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useSessionLoader } from '../features/session/useSessionLoader.js';

interface Inputs {
  paneRequests: Pick<ReturnType<typeof usePaneRequests>,
    'navigationIdentitySourceReadyRef' | 'navigationCanonicalRef'
    | 'setNavigationIdentitySourceRevision' | 'topologyRecoveryRef'
  >;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'perspectiveRef' | 'sessionSelectionRef' | 'currentRef' | 'setCurrent'
  >;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>,
    'setProjectTopologyHealthy' | 'setProjectReadIssues'
  >;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectSelectionRef'>;
  sessionLoader: Pick<ReturnType<typeof useSessionLoader>, 'openSession'>;
}

export function useTopologyRecovery({ paneRequests, authentication, workspace, discoveryState, projects, sessionLoader }: Inputs) {
  const { navigationIdentitySourceReadyRef, navigationCanonicalRef, setNavigationIdentitySourceRevision,
    topologyRecoveryRef } = paneRequests;
  const { handledAuth } = authentication;
  const { perspectiveRef, sessionSelectionRef, currentRef, setCurrent } = workspace;
  const { setProjectTopologyHealthy, setProjectReadIssues } = discoveryState;
  const { projectSelectionRef } = projects;
  const { openSession } = sessionLoader;

  // A phone can keep its React tree alive while the host or tmux restarts. tmux then recreates every
  // session/window/pane id, so retrying the old pane forever can never recover. A precise 404 from the
  // topology routes means the target is gone (not merely offline): resolve the same pinned session by
  // name and reopen it against the new ids. Coalesce the 5s poll and mobile foreground bursts, and cancel
  // if the user navigates elsewhere while discovery is in flight.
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
    if (!(error instanceof ApiError) || (error.status !== 404 && error.code !== 'REX_RESTARTED') || topologyRecoveryRef.current) return;
    const expected = currentRef.current;
    if (!expected) return;
    const navigationEpoch=sessionSelectionRef.current;
    const cancelled=()=>navigationEpoch!==sessionSelectionRef.current || perspectiveRef.current!=='session'
      || currentRef.current?.session.id!==expected.session.id || currentRef.current?.window.id!==expected.window.id;
    const recovery = (async () => {
      try {
        const sessions = await sessionCandidates([expected.session.name]);
        if(cancelled())return;
        const replacement = sessions.find((session) => session.name === expected.session.name);
        if (!replacement) {
          // An empty list is normal while tmux/workspace recovery is still starting. Keep the old target
          // so the next poll retries instead of stranding the user on a non-retrying empty screen.
          if (sessions.length) {
            setCurrent((value) => (value?.session.name === expected.session.name
              && value.window.id === expected.window.id ? null : value));
          }
          return;
        }
        await openSession(replacement, null, {
          isCancelled: cancelled,
          // Transferring the last Rex window leaves an empty, still-bound session.
          // A successful fresh empty read must release the old input target.
          onEmptyRexSession: () => setCurrent(active =>
            active?.session.id === expected.session.id && active.window.id === expected.window.id ? null : active),
        });
      } catch (recoveryError) {
        handledAuth(recoveryError);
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
