import { checkLayoutEpoch, hostWindow } from './navigation.js';
import { useEffect } from 'react';
import { getSessionTopology, getWindows, getPanes } from '../api.js';
import { useNavigationIdentityRefresh, navigationStructure, mergeNavigationIdentity } from '../hooks/useNavigationIdentityRefresh.js';
import { usePollingLoop } from '../hooks/usePollingLoop.js';
import type { HostPane, HostWindow } from './types.js';
import type { AgentDiscoverySnapshot } from '../agentCatalog.js';
import { projectReadOwner } from './projectReadOwner.js';
import type { usePaneRequests } from './usePaneRequests.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useDiscoveryState } from './useDiscoveryState.js';
import type { useManagementState } from '../features/terminal/useManagementState.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useTopologyUpdates } from './useTopologyUpdates.js';
import type { useTopologyRecovery } from './useTopologyRecovery.js';
import type { useAccessState } from '../app/useAccessState.js';

interface Inputs {
  paneRequests: Pick<ReturnType<typeof usePaneRequests>,
    'topologyPollKeyRef' | 'prefetchedPanesRef' | 'topologyRefreshRevision' | 'paneRequestsRef'
    | 'navigationIdentitySourceReadyRef' | 'setNavigationIdentityRevision'
    | 'topologyRetryRevision' | 'navigationCanonicalRef' | 'navigationIdentitySourceRevision'
    | 'navigationIdentityRevision'
  >;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'current' | 'sessionSelectionRef' | 'rootView' | 'navigationRevision' | 'setCurrent'
  >;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>,
    'navigationDiscoveryRef' | 'setProjectTopologyHealthy' | 'setProjectReadIssues'
    | 'agentDiscovery'
  >;
  management: ReturnType<typeof useManagementState>;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectSelectionRef'>;
  topologyUpdates: Pick<ReturnType<typeof useTopologyUpdates>, 'refreshPanes' | 'refreshWindows'>;
  topologyRecovery: Pick<ReturnType<typeof useTopologyRecovery>, 'recoverCurrentTopology'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function useTopologyPolling({ paneRequests, workspace, discoveryState, management, projects, topologyUpdates,
  topologyRecovery, access }: Inputs) {
  const { topologyPollKeyRef, prefetchedPanesRef, topologyRefreshRevision, paneRequestsRef,
    navigationIdentitySourceReadyRef, setNavigationIdentityRevision, topologyRetryRevision,
    navigationCanonicalRef, navigationIdentitySourceRevision, navigationIdentityRevision } = paneRequests;
  const { current, sessionSelectionRef, rootView, navigationRevision, setCurrent } = workspace;
  const { navigationDiscoveryRef, setProjectTopologyHealthy, setProjectReadIssues, agentDiscovery } = discoveryState;
  const { windowGeometryRevisionRef } = management;
  const { projectSelectionRef } = projects;
  const { refreshPanes, refreshWindows } = topologyUpdates;
  const { recoverCurrentTopology } = topologyRecovery;
  const { needToken } = access;

  // Selected pane identity belongs to Runtime's /panes projection, not the Inbox compatibility roster.
  // Background navigation identity is filled separately, after publishing this structural refresh.
  // The drawer already supplied the complete Session/Window outline when a row was tapped. The first
  // poll for a newly selected target therefore only fills in Pane metadata; subsequent polls refresh the
  // Window list for external renames/reordering. This keeps a cached drawer switch free of a duplicate
  // getWindows request while retaining live updates after the first tick.
  useEffect(() => {
    topologyPollKeyRef.current = null;
    // A selection completed in the background must be rechecked on foreground wake.
    if (document.hidden && current) prefetchedPanesRef.current.delete(current.panes);
  }, [current?.window?.id, current?.session?.id, current?.session.epoch]);
  const fetchCurrentTopology = async (periodic: boolean) => {
    const windowId = current?.window?.id;
    const sessionId = current?.session?.id;
    if (!windowId || !sessionId) return null;
    const navigationEpoch=sessionSelectionRef.current;
    let identityDiscovery: AgentDiscoverySnapshot | null | undefined;
    const pollKey = `${sessionId}\0${current.session.epoch ?? ''}\0${windowId}\0${topologyRefreshRevision}`;
    const firstPoll = topologyPollKeyRef.current !== pollKey;
    let strip: HostWindow[] | undefined;
    // Entry, foreground wakes and explicit retries must not join an older read.
    const readPanes = async (fresh: boolean): Promise<HostPane[]> => {
      identityDiscovery = undefined;
      const onReadStart = () => { identityDiscovery = navigationDiscoveryRef.current; };
      // A resumed tab may still address a valid pane in an entirely new tmux server.
      if ((fresh || firstPoll) && !current.session.epoch) return getPanes(windowId, { fresh, onReadStart });
      const layout = await getPanes(windowId, { fresh, onReadStart, includeWindows: sessionId });
      if (Array.isArray(layout)) return layout;
      checkLayoutEpoch(current.session, layout.epoch);
      strip = layout.windows.map(hostWindow);
      return layout.panes;
    };
    const geometryRevision = windowGeometryRevisionRef.current.get(windowId) ?? 0;
    const windowGeometryRevisions = new Map(windowGeometryRevisionRef.current);
    const pending = paneRequestsRef.current.get(windowId);
    const fromSelection = prefetchedPanesRef.current.delete(current.panes);
    const prefetched = fromSelection && !periodic && topologyPollKeyRef.current === null ? current.panes : null;
    let panes:HostPane[];let windows:HostWindow[]|null;
    try {
      panes = pending ? await pending : (prefetched || await readPanes(!periodic));
      if(navigationEpoch!==sessionSelectionRef.current)return null;
      // Structural switches must get identity on this first tick, not five seconds later.
      if(panes.some(pane=>pane.agentIdentityPending)) panes=await readPanes(true);
      if(navigationEpoch!==sessionSelectionRef.current)return null;
      if (firstPoll) topologyPollKeyRef.current = pollKey;
      if (firstPoll) windows = null;
      else if (strip) windows = strip;
      else if (current.session.projectOwned) windows = await getWindows(sessionId, { fresh: !periodic });
      else {
        const row = (await getSessionTopology([sessionId], { fresh: !periodic })).find(row => row.session.id === sessionId);
        checkLayoutEpoch(current.session, row?.session.epoch);
        windows = row?.windows.map(hostWindow) ?? null;
      }
    }catch(error){if(navigationEpoch!==sessionSelectionRef.current)return null;throw error;}
    return { windowId, sessionId, panes, windows, geometryRevision, windowGeometryRevisions, navigationEpoch, identityDiscovery };
  };
  usePollingLoop({
    fetch: () => fetchCurrentTopology(false),
    fetchInterval: () => fetchCurrentTopology(true),
    apply: (fresh) => {
      if (!fresh || fresh.navigationEpoch!==sessionSelectionRef.current) return;
      // A pre-mutation poll can finish after the fresh resize readback. Do not let its old
      // pane or window dimensions overwrite the accepted geometry for this window.
      if (fresh.geometryRevision !== (windowGeometryRevisionRef.current.get(fresh.windowId) ?? 0)) return;
      // /windows spans the whole session, including a different window open in management.
      // Keep this poll's current-pane data, but reject its window list if any returned window mutated.
      const windows = fresh.windows?.every((window) => (
        (fresh.windowGeometryRevisions.get(window.id) ?? 0)
          === (windowGeometryRevisionRef.current.get(window.id) ?? 0)
      )) ? fresh.windows : null;
      setProjectTopologyHealthy(true);
      navigationIdentitySourceReadyRef.current = true;
      const selected = projectSelectionRef.current;
      const owner = selected ? projectReadOwner(selected, fresh.navigationEpoch) : null;
      setProjectReadIssues(issues => issues.topology?.owner === owner ? {...issues,topology:null} : issues);
      refreshPanes(fresh.windowId, fresh.panes, fresh.identityDiscovery);
      if (windows) refreshWindows(fresh.sessionId, windows);
      if (windows) setNavigationIdentityRevision(revision => revision + 1);
      management.applyGeometry(fresh, windows, current?.session.id);
    },
    onError: recoverCurrentTopology,
    intervalMs: 5_000,
    enabled: !needToken && !!current?.window?.id,
    deps: [current?.window?.id, current?.session?.id, current?.session.epoch, topologyRefreshRevision, topologyRetryRevision],
  });

  useNavigationIdentityRefresh({
    windows: current?.session.backend ? [] : current?.windows ?? [],
    excludedWindowId: current?.window.id,
    confirmation: current && navigationIdentitySourceReadyRef.current && navigationCanonicalRef.current?.sessionId === current.session.id
      && navigationCanonicalRef.current.window.id === current.window.id ? navigationCanonicalRef.current : undefined,
    confirmationScope: JSON.stringify([needToken,navigationIdentitySourceRevision,current?.session.id,current?.session.name,current?.session.epoch]),
    enabled: !needToken && navigationIdentitySourceReadyRef.current && !!current && !current.session.projectOwned && rootView === 'session',
    scope: JSON.stringify([rootView, current?.session.id, current?.session.epoch, current?.window.id, navigationRevision]),
    runs: agentDiscovery?.runs ?? [],
    runsLoaded: agentDiscovery !== null,
    refreshKey: navigationIdentityRevision,
    repeat: false,
    onIdentity: (expected, fresh) => {
      setCurrent(workspace => {
        if (!workspace || workspace.session.projectOwned || workspace.window.id === expected.id) return workspace;
        const live = workspace.windows.find(window => window.id === expected.id);
        if (!live || navigationStructure(live) !== navigationStructure(expected)) return workspace;
        const panes = mergeNavigationIdentity(live.paneList ?? [], expected.paneList ?? [], fresh);
        if (!panes) return workspace;
        return {...workspace, windows: workspace.windows.map(window => window.id === live.id ? {...window, paneList: panes} : window)};
      });
    },
  });
}
