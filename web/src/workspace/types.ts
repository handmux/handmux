import type { TerminalSessionIdentity } from '../terminalSessions.js';
import type { PaneLayoutSource } from '../paneLayout.js';
import type { PaneSplitRatios, PaneSplitSizeOwner } from '../../../server/src/terminalBackendProtocol.js';

export interface WorkspaceWindow {
  id: string;
  name?: string | null;
  autoName?: string;
  active?: boolean;
  panes: number;
  activePaneId?: string;
  width?: number;
  height?: number;
  paneList?: WorkspacePane[];
}

export interface WorkspacePane extends PaneLayoutSource {
  name?: string;
  paneType?: string;
  renderable?: boolean;
  splitRatios?: PaneSplitRatios;
  agentIdentityPending?: boolean;
  agent?: string | null;
}

export interface HostSession extends TerminalSessionIdentity {
  epoch?: string;
  projectOwned?: boolean;
  id: string;
  name: string;
}

export interface HostWindow extends WorkspaceWindow {
  name: string;
  width?: number;
  height?: number;
  activePaneId?: string;
  paneList?: HostPane[];
  manageSession?: HostSession;
  manageSessionWindows?: HostWindow[];
  transferSessions?: HostSession[];
  manageError?: string;
  managementOwner?: symbol;
  projectSizeOwner?: { menu: symbol; epoch: number };
}

export interface HostPane extends WorkspacePane {
  id: string;
  agentIdentityPending?: boolean;
  cwd?: string | null;
  splitSizeOwner?: PaneSplitSizeOwner;
}

export interface CurrentWorkspace {
  session: HostSession;
  windows: HostWindow[];
  window: HostWindow;
  panes: HostPane[];
  paneId: string;
  // Only the explicit structural selection may borrow paneList identity for navigation.
  navigationIdentityFromStructure?: boolean;
}
