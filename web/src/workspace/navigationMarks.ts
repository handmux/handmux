import { getLastPane } from '../storage.js';
import { navigationAgentMaps } from '../paneAgents.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useInboxState } from '../features/inbox/useInboxState.js';

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current'>;
  inboxState: Pick<ReturnType<typeof useInboxState>, 'states'>;
}

export function navigationMarks({ workspace, inboxState }: Inputs) {
  const { current } = workspace;
  const { states } = inboxState;

  // windowId → agent id, for the per-window agent logo on a collapsed WindowTab (a single-pane window, or an
  // inactive multi-pane one where we only have this aggregate). The active multi-pane window renders per-pane
  // instead (paneAgents below), so it doesn't rely on this squash. A state entry exists only for a pane
  // actually running an agent, so this is its agent.
  // The pane the user chose for a window decides its badge; tmux's active pane is only the fallback for a
  // window this client has never opened.
  const navigationPanes = current?.navigationIdentityFromStructure ? current.window.paneList ?? current.panes : current?.panes ?? [];
  const { windowAgents, paneAgents } = navigationAgentMaps(current && { ...current, panes: navigationPanes }, states, getLastPane);

  return {
    windowAgents, paneAgents, navigationPanes,
  };
}
