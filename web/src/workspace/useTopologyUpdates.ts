import { pickId, withNavigationWindows } from './navigation.js';
import { useEffect, useCallback } from 'react';
import { getLastPane, remember } from '../storage.js';
import { navigationIdentitySignal } from '../hooks/useNavigationIdentityRefresh.js';
import { mergePaneAgents } from '../paneAgents.js';
import type { HostPane, HostWindow } from './types.js';
import type { AgentDiscoverySnapshot } from '../agentCatalog.js';
import type { useNavigationState } from './useNavigationState.js';
import type { usePaneRequests } from './usePaneRequests.js';

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'currentRef' | 'setCurrent' | 'current' | 'perspectiveRef'
  >;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>, 'navigationCanonicalRef' | 'pendingWindowPaneRef'>;
}

export function useTopologyUpdates({ workspace, paneRequests }: Inputs) {
  const { currentRef, setCurrent, current, perspectiveRef } = workspace;
  const { navigationCanonicalRef, pendingWindowPaneRef } = paneRequests;

  // Splice a window's post-split/close panes into `current`: the pane list (when it's the open window)
  // AND that window's cached pane COUNT in the windows strip, so the long-press menu immediately offers
  // the right actions (分屏 for a lone pane vs 管理分屏 once split) instead of a stale count until the
  // next getWindows.
  const refreshPanes = useCallback((windowId: string, panes: HostPane[], identityDiscovery?: AgentDiscoverySnapshot | null) => {
    const selected = currentRef.current;
    if (identityDiscovery !== undefined && selected?.window.id === windowId && panes.length && panes.every(pane => !pane.agentIdentityPending
      && (pane.agent === null || (typeof pane.agent === 'string' && !!pane.agent)))) {
      const window = {...selected.window,panes:panes.length,paneList:panes};
      navigationCanonicalRef.current = {sessionId:selected.session.id,window,
        signal:navigationIdentitySignal(window,identityDiscovery?.runs ?? [],identityDiscovery !== null)};
    }
    setCurrent((c) => {
      if (!c) return c;
      if (!c.windows.some((w) => w.id === windowId)) return c;
      const windows = c.windows.map((w) => {
        if (w.id !== windowId) return w;
        const sameCommand = w.paneList?.filter(old => panes.some(pane => pane.id === old.id && pane.command === old.command));
        return { ...w, panes: panes.length, paneList: mergePaneAgents(sameCommand, panes) };
      });
      if (c.window.id !== windowId) return { ...c, windows };
      const refreshedWindow = windows.find((w) => w.id === windowId) || c.window;
      const mergedPanes = mergePaneAgents(c.panes, panes);
      const paneId = panes.some((pane) => pane.id === c.paneId) || !panes.length
        ? c.paneId
        : pickId(panes, getLastPane(windowId));
      // An inconclusive identity read does not supersede the structural selection's navigation
      // confirmation. Explicit pending/null/Agent and a replaced selection still take effect immediately.
      const navigationIdentityFromStructure = !!c.navigationIdentityFromStructure && paneId === c.paneId
        && panes.some(pane => !pane.agentIdentityPending && !Object.hasOwn(pane, 'agent')
          && refreshedWindow.paneList?.some(known => known.id === pane.id && known.command === pane.command
            && !known.agentIdentityPending && Object.hasOwn(known, 'agent')));
      return { ...c, windows, window: refreshedWindow, panes: mergedPanes, paneId, navigationIdentityFromStructure };
    });
  }, []);

  // tmux rewrites a window's NAME the moment an app starts or stops in it (automatic-rename; measured at
  // ~0.5s), but only a window action re-read the window list, so a tab kept the old name until something
  // unrelated happened. The panes poll carries it along now, so a rename lands on that tick.
  const refreshWindows = useCallback((sessionId: string, windows: HostWindow[]) => {
    setCurrent((c) => {
      if (!c || c.session.id !== sessionId) return c;
      return withNavigationWindows(c, windows);
    });
  }, []);

  // Persist automatic pane replacement as well as explicit navigation. Without this, a reload after an
  // externally closed pane would briefly retry the same stale id before the topology poll corrected it.
  useEffect(() => {
    const pending = pendingWindowPaneRef.current;
    if (pending && current
      && pending.windowId === current.window.id
      && pending.initialPaneId === current.paneId) return;
    if (current && !current.session.projectOwned && perspectiveRef.current==='session') remember({
      sessionId: current.session.id,
      sessionName: current.session.name,
      windowId: current.window.id,
      paneId: current.paneId,
    });
  }, [current?.session.id, current?.window.id, current?.paneId]);

  return {
    refreshPanes, refreshWindows,
  };
}
