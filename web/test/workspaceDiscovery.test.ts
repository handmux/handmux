import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getAgentDiscovery } from '../src/api.js';
import { useDiscovery } from '../src/workspace/useDiscovery.js';
import { useDiscoveryState } from '../src/workspace/useDiscoveryState.js';

vi.mock('../src/api.js', () => ({ getAgentDiscovery: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function renderDiscovery() {
  const workspace = { sessionSelectionRef: { current: 1 } };
  const projectSelection = { projectId: 'current', roleId: 'builder' };
  const projects = { projectSelection, projectSelectionRef: { current: projectSelection } };
  const authentication = { handledAuth: vi.fn(() => false) };
  const { result } = renderHook(() => {
    const discoveryState = useDiscoveryState({ workspace, projects });
    // Exercise the same fetch/apply pair as the timer, with no background polling.
    const discovery = useDiscovery({
      workspace, projects, discoveryState, authentication, access: { needToken: true },
    });
    return { discoveryState, discovery };
  });
  return { workspace, authentication, result };
}

it('discards an earlier navigation response even when the same project role is selected again', async () => {
  const { workspace, result } = renderDiscovery();
  vi.mocked(getAgentDiscovery).mockResolvedValue({ runs: [], descriptors: [], health: [] });
  const stale = await result.current.discovery.fetchDiscoverySnapshot();
  workspace.sessionSelectionRef.current++;
  act(() => result.current.discovery.applyDiscoverySnapshot(stale));
  expect(result.current.discoveryState.agentDiscovery).toBeNull();
  await act(() => result.current.discovery.retryProjectDiscovery());
  expect(result.current.discoveryState.projectDiscoveryHealthy).toBe(true);
  expect(result.current.discoveryState.agentDiscovery).toEqual({ runs: [], descriptors: [], health: [] });
});

it('rejects superseded errors and clears only the active discovery failure on retry', async () => {
  const { result, authentication } = renderDiscovery();
  vi.mocked(getAgentDiscovery)
    .mockRejectedValueOnce(new Error('stale'))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ runs: [], descriptors: [], health: [] });
  const stale = await result.current.discovery.fetchDiscoverySnapshot();
  await act(() => result.current.discovery.retryProjectDiscovery());
  act(() => result.current.discovery.applyDiscoverySnapshot(stale));
  expect(authentication.handledAuth).toHaveBeenCalledTimes(1);
  const { projectReadIssues, projectReadOwnerKey, setProjectReadIssues } = result.current.discoveryState;
  expect(projectReadIssues.discovery?.owner).toBe(projectReadOwnerKey);
  const topology = { owner: 'another-owner', message: 'unavailable' };
  act(() => setProjectReadIssues({ ...projectReadIssues, topology }));
  await act(() => result.current.discovery.retryProjectDiscovery());
  expect(result.current.discoveryState.projectReadIssues).toEqual({ discovery: null, topology });
});
