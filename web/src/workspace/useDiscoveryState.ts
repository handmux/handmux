import { useState, useRef } from 'react';
import type { AgentDiscoverySnapshot } from '../agentCatalog.js';
import { projectReadOwner } from './projectReadOwner.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useNavigationState } from './useNavigationState.js';

interface Inputs {
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectSelection'>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'sessionSelectionRef'>;
}

export function useDiscoveryState({ projects, workspace }: Inputs) {
  const { projectSelection } = projects;
  const { sessionSelectionRef } = workspace;

  const [agentDiscovery, setAgentDiscovery] = useState<AgentDiscoverySnapshot | null>(null);
  const navigationDiscoveryRef = useRef(agentDiscovery);
  navigationDiscoveryRef.current = agentDiscovery;
  const [projectDiscoveryHealthy, setProjectDiscoveryHealthy] = useState(false);
  const [projectTopologyHealthy, setProjectTopologyHealthy] = useState(true);
  const [projectReadIssues, setProjectReadIssues] = useState<Record<'discovery' | 'topology', {owner: string; message: string} | null>>({discovery:null,topology:null});
  const projectSelectionOwnerKey = projectReadOwner(projectSelection, sessionSelectionRef.current);
  const projectReadOwnerKey = projectSelection?.roleId ? projectSelectionOwnerKey : null;
  const discoveryReadSequence = useRef(0);

  return {
    projectSelectionOwnerKey, projectTopologyHealthy, projectDiscoveryHealthy, agentDiscovery,
    discoveryReadSequence, setAgentDiscovery, setProjectDiscoveryHealthy, setProjectReadIssues,
    setProjectTopologyHealthy, projectReadIssues, projectReadOwnerKey, navigationDiscoveryRef,
  };
}
