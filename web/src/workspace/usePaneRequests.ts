import { useState, useRef } from 'react';
import type { HostPane, HostWindow } from './types.js';

export function usePaneRequests() {
  // Only the exact pane array published by a switch can satisfy its first topology read.
  // An abandoned switch must not keep panes alive or supply a later foreground refresh.
  const prefetchedPanesRef = useRef(new WeakSet<HostPane[]>());
  // WindowBar switches and the topology poll can start together. Share the same pane request so the
  // switch has one authoritative result instead of racing two fetches for the same window.
  const paneRequestsRef = useRef(new Map<string, Promise<HostPane[]>>());
  // Keep a remembered pane from being overwritten by the temporary active-pane hint while its lookup
  // is in flight. The ref is cleared when the lookup confirms or replaces that pane.
  const pendingWindowPaneRef = useRef<{ windowId: string; initialPaneId: string; rememberedPaneId: string | null; request: Promise<HostPane[]> } | null>(null);
  const topologyPollKeyRef = useRef<string | null>(null);
  const [topologyRefreshRevision, setTopologyRefreshRevision] = useState(0);
  const [topologyRetryRevision, setTopologyRetryRevision] = useState(0);
  const [navigationIdentityRevision, setNavigationIdentityRevision] = useState(0);
  const [navigationIdentitySourceRevision, setNavigationIdentitySourceRevision] = useState(0);
  const navigationIdentitySourceReadyRef = useRef(true);
  const navigationCanonicalRef = useRef<{sessionId:string;window:HostWindow;signal:string}|null>(null);
  const topologyRecoveryRef = useRef<Promise<void> | null>(null);

  return {
    pendingWindowPaneRef, navigationCanonicalRef, prefetchedPanesRef,
    navigationIdentitySourceReadyRef, setNavigationIdentitySourceRevision, topologyRecoveryRef,
    paneRequestsRef, setTopologyRefreshRevision, setTopologyRetryRevision, topologyPollKeyRef,
    topologyRefreshRevision, setNavigationIdentityRevision, topologyRetryRevision,
    navigationIdentitySourceRevision, navigationIdentityRevision,
  };
}
