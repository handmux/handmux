import { getPanes } from '../api.js';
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

// Pick the remembered id if it still exists, else the first. We deliberately don't fall back
// to tmux's "active" — the local last-opened choice wins, first is the fallback.
export const pickId = <T extends { id: string }>(items: readonly T[], prefer?: string | null): string => {
  if (prefer && items.some((item) => item.id === prefer)) return prefer;
  const first = items[0];
  if (!first) throw new Error('Cannot pick from an empty item list');
  return first.id;
};

export function pickSelectionPane(panes: readonly HostPane[], rememberedPaneId: string | null, requestedPaneId?: string | null): string {
  return requestedPaneId && panes.some(pane => pane.id === requestedPaneId)
    ? requestedPaneId : pickId(panes, rememberedPaneId);
}

// Explicit terminal switches can publish fresh structure before optional identity probes.
// The identity preflight and commit use the same explicit → remembered → first selection.
export async function getSelectionPanes(windowId: string, rememberedPaneId: string | null, hintedPaneId: string, requestedPaneId?: string | null): Promise<{ panes: HostPane[]; structural: boolean }> {
  const structural = !!hintedPaneId && localStorage.getItem(`tw_lens_${hintedPaneId}`) !== 'chat';
  const panes = await getPanes(windowId, { fresh: true, identity: !structural });
  if (structural && panes.length && localStorage.getItem(`tw_lens_${pickSelectionPane(panes, rememberedPaneId, requestedPaneId)}`) === 'chat') {
    return { panes: await getPanes(windowId, { fresh: true }), structural: false };
  }
  return { panes, structural };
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
