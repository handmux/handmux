import { terminalSessionNameParts } from '../../terminalSessions.js';
import type { HostSession } from '../../workspace/types.js';

export interface NewWindowTarget {
  session: HostSession;
  paneId?: string;
  cwdPaneId?: string;
}

export interface RenameTarget {
  expected?: HostSession;
  kind: 'session' | 'window';
  id: string;
  name: string;
  sessionId?: string;
  sessionName?: string;
  backend?: 'rex';
}

export function sessionRenameTarget(session: HostSession): RenameTarget {
  return { kind: 'session', id: session.id, name: terminalSessionNameParts(session).name,
    ...(session.backend ? { backend: session.backend } : { expected: session }) };
}
