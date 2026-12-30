import { ApiError, getPanes } from '../api.js';
import { mergePaneAgents } from '../paneAgents.js';
import { isRexWindowAddress } from '../terminalSessions.js';
import type { CurrentWorkspace, HostPane, HostSession, HostWindow, WorkspaceWindow } from './types.js';

export const hostWindow = (
  window: WorkspaceWindow & Partial<Pick<HostWindow, 'width' | 'height' | 'activePaneId'>>,
): HostWindow => ({
  ...window,
  name: window.name || (isRexWindowAddress(window.id) ? '' : window.id),
});

export const managedWindow = (
  window: HostWindow,
  session: HostSession,
  windows: readonly HostWindow[],
  managementOwner = Symbol(),
): HostWindow => ({
  ...window,
  managementOwner,
  manageSession: session,
  manageSessionWindows: [...windows],
});

// A valid local choice survives host focus changes. Prefer a fresh pane flag over an older outline.
export const pickId = (panes: readonly HostPane[], remembered?: string | null, activePaneId?: string): string => {
  const pane = panes.find(item => item.id === remembered) ?? panes.find(item => item.active)
    ?? panes.find(item => item.id === activePaneId) ?? panes[0];
  if (!pane) throw new Error('Cannot pick from an empty pane list');
  return pane.id;
};

export function pickSelectionPane(panes: readonly HostPane[], rememberedPaneId: string | null,
  requestedPaneId?: string | null, activePaneId?: string): string | null {
  if (requestedPaneId != null) return panes.some(pane => pane.id === requestedPaneId) ? requestedPaneId : null;
  return panes.length ? pickId(panes, rememberedPaneId, activePaneId) : null;
}

// tmux can reuse every address after a restart. Older servers omit the layout epoch.
export function checkLayoutEpoch(session: HostSession, epoch?: string) {
  if (session.epoch && epoch && session.epoch !== epoch) {
    throw new ApiError('tmux instance changed', 409, null, 'TMUX_RESTARTED');
  }
}

// A tmux window id survives a move. Ask the server to verify its session on the same fresh read.
export async function readSelectionPanes(session: HostSession, windowId: string, identity = true): Promise<HostPane[]> {
  const layout = await getPanes(windowId, { fresh: true, identity, includeWindows: session.id });
  if (Array.isArray(layout)) return layout;
  checkLayoutEpoch(session, layout.epoch);
  return layout.panes;
}

// A terminal can publish structure before optional identity probes. Resolve again if the chat
// preflight needed a second snapshot, since the requested pane may have closed in the meantime.
export async function getSelectionPanes(session: HostSession, window: HostWindow, rememberedPaneId: string | null,
  hintedPaneId: string, requestedPaneId?: string | null) {
  const resolve = (panes: HostPane[]) => pickSelectionPane(panes, rememberedPaneId, requestedPaneId, window.activePaneId);
  const structural = !!hintedPaneId && localStorage.getItem(`tw_lens_${hintedPaneId}`) !== 'chat';
  const panes = await readSelectionPanes(session, window.id, !structural);
  const paneId = resolve(panes);
  if (structural && paneId && localStorage.getItem(`tw_lens_${paneId}`) === 'chat') {
    const enriched = await readSelectionPanes(session, window.id);
    return { panes: enriched, paneId: resolve(enriched), structural: false };
  }
  return { panes, paneId, structural };
}

export function selectionNavigationPanes(previous: readonly HostPane[] | undefined, panes: HostPane[]): HostPane[] {
  const confirmed = (previous ?? []).filter(old => !old.agentIdentityPending && Object.hasOwn(old, 'agent')
    && panes.some(pane => pane.id === old.id && pane.command === old.command));
  // Only identity:false's generated pending may borrow a confirmed navigation mark. Explicit identity
  // fields still win, and unmatched pending keeps blocking the compatibility roster.
  return mergePaneAgents(confirmed, panes.map(pane => pane.agentIdentityPending && !Object.hasOwn(pane, 'agent')
    && confirmed.some(old => old.id === pane.id) ? { ...pane, agentIdentityPending: false } : pane));
}

// Window-only reads carry no identity verdict. Retain the existing pane outline, while any supplied
// paneList can replace explicit identity/pending and cannot inherit a different pane command.
export function withNavigationWindows(current: CurrentWorkspace, windows: HostWindow[]): CurrentWorkspace {
  const nextWindows = windows.map(window => {
    const previous = current.windows.find(old => old.id === window.id)?.paneList;
    if (!previous) return window;
    if (!window.paneList) return { ...window, paneList: previous };
    const sameCommand = previous.filter(old => window.paneList!.some(pane => pane.id === old.id && pane.command === old.command));
    return { ...window, paneList: mergePaneAgents(sameCommand, window.paneList) };
  });
  return { ...current, windows: nextWindows,
    window: nextWindows.find(window => window.id === current.window.id) || current.window,
    navigationIdentityFromStructure: !!current.navigationIdentityFromStructure && !windows.find(window => window.id === current.window.id)
      ?.paneList?.some(pane => pane.agentIdentityPending || Object.hasOwn(pane, 'agent')) };
}
