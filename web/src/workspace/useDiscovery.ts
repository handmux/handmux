import { useCallback } from 'react';
import { t } from '../i18n';
import { getAgentDiscovery } from '../api.js';
import { usePollingLoop } from '../hooks/usePollingLoop.js';
import { projectReadOwner } from './projectReadOwner.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useDiscoveryState } from './useDiscoveryState.js';
import type { useAuthentication } from '../app/useAuthentication.js';
import type { useAccessState } from '../app/useAccessState.js';

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>, 'sessionSelectionRef'>;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectSelectionRef'>;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>,
    'discoveryReadSequence' | 'setAgentDiscovery' | 'setProjectDiscoveryHealthy'
    | 'setProjectReadIssues' | 'projectReadOwnerKey'
  >;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function useDiscovery({ workspace, projects, discoveryState, authentication, access }: Inputs) {
  const { sessionSelectionRef } = workspace;
  const { projectSelectionRef } = projects;
  const { discoveryReadSequence, setAgentDiscovery, setProjectDiscoveryHealthy, setProjectReadIssues,
    projectReadOwnerKey } = discoveryState;
  const { handledAuth } = authentication;
  const { needToken } = access;

  const fetchDiscoverySnapshot = useCallback(async () => {
    const epoch = sessionSelectionRef.current, selected = projectSelectionRef.current;
    const owner = selected?.roleId ? projectReadOwner(selected, epoch) : null;
    const sequence = ++discoveryReadSequence.current;
    try { return {snapshot: await getAgentDiscovery(), error: null, owner, epoch, sequence}; }
    catch (error: unknown) { return {snapshot: null, error, owner, epoch, sequence}; }
  }, []);
  const applyDiscoverySnapshot = useCallback((result: Awaited<ReturnType<typeof fetchDiscoverySnapshot>>): void => {
    if (result.epoch !== sessionSelectionRef.current || result.sequence !== discoveryReadSequence.current) return;
    if (result.snapshot) {
      setAgentDiscovery(result.snapshot); setProjectDiscoveryHealthy(true);
      setProjectReadIssues(issues => issues.discovery?.owner === result.owner ? {...issues, discovery:null} : issues);
    } else {
      if (handledAuth(result.error)) return;
      setProjectDiscoveryHealthy(false);
      if (result.owner) setProjectReadIssues(issues => ({...issues, discovery:{owner:result.owner!,
        message:t('project.agent.discoveryReadFailed')}}));
    }
  }, [fetchDiscoverySnapshot, handledAuth]);
  const retryProjectDiscovery = useCallback(() => fetchDiscoverySnapshot().then(applyDiscoverySnapshot),
    [fetchDiscoverySnapshot, applyDiscoverySnapshot]);

  usePollingLoop({
    fetch: fetchDiscoverySnapshot,
    apply: applyDiscoverySnapshot,
    deps: [projectReadOwnerKey],
    intervalMs: 5_000,
    enabled: !needToken,
  });

  return {
    fetchDiscoverySnapshot, applyDiscoverySnapshot, retryProjectDiscovery,
  };
}
