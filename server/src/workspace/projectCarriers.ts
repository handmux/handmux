import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync as ProjectDatabase } from 'node:sqlite';
import { createProjectAgentLaunchStore, type OwnedAgentTarget } from '../projectTask/agentLaunchStore.js';
import { pragmaValue } from '../projectTask/migrations.js';
import { listSessions } from '../tmux/commands.js';
import type { WorkspaceCheckpoint, WorkspaceSession, WorkspaceSnapshot } from './schema.js';

const require = createRequire(import.meta.url);

type Topology = Pick<WorkspaceSnapshot, 'sessions' | 'windows' | 'active'>;
type CarrierReceipt = { target?: OwnedAgentTarget; missingWorkspaceTargets?: OwnedAgentTarget[] };

/** Project runtime owns these carriers. Ordinary recovery may still manage released sessions. */
export function createWorkspaceProjectCarriers({ home, run, requireDatabase }: {
  home: string;
  run: (args: string[]) => Promise<string>;
  requireDatabase?: () => ProjectDatabase;
}) {
  const databasePath = path.join(home, '.handmux', 'handmux.sqlite');
  function read<T>(query: (db: ProjectDatabase, version: number) => T, empty: T): T {
    const execute = (db: ProjectDatabase) => query(db, Number(pragmaValue(db, 'user_version')));
    if (requireDatabase) return execute(requireDatabase());
    if (!existsSync(databasePath)) return empty;
    // The CLI can run while the daemon holds the project DB writer lock. It only reads committed receipts.
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try { return execute(db); } finally { db.close(); }
  }

  return {
    async liveSessionIds(sessions: readonly WorkspaceSession[]): Promise<Set<string> | null> {
      const live = await listSessions(claims => read((db, version) => version >= 7
        ? createProjectAgentLaunchStore(db, () => {}).releasedCarriers(claims) : new Set<string>(), new Set<string>()), run);
      const byRuntime = new Map(live.map(row => [row.id, row]));
      // A missing server is reported as an empty list. Only classify an observed topology when
      // all of its sessions are still present at the same identity.
      if (sessions.some(session => byRuntime.get(session.runtimeId)?.name !== session.name)) return null;
      return new Set(sessions.filter(session => byRuntime.get(session.runtimeId)?.projectOwned).map(session => session.id));
    },

    // Read receipts once per listing or plan, never across requests or into execution.
    checkpointFilter() {
      const carriers = new Map<string, OwnedAgentTarget>();
      read((db, version) => {
        if (version < 7) return;
        const rows = db.prepare(`SELECT l.record_json FROM project_agent_launches l
          JOIN project_agent_roles r ON r.id = l.role_id JOIN projects p ON p.id = r.project_id
          WHERE p.archived_at IS NULL`).all();
        if (version >= 8) rows.push(...db.prepare(`SELECT t.record_json FROM project_terminals t
          JOIN projects p ON p.id = t.project_id WHERE p.archived_at IS NULL AND t.closed_at IS NULL`).all());
        for (const row of rows) {
          const receipt = JSON.parse(String(row.record_json)) as CarrierReceipt;
          if (receipt.target?.sessionName) carriers.set(receipt.target.sessionName, receipt.target);
          for (const target of receipt.missingWorkspaceTargets ?? []) carriers.set(target.sessionName, target);
        }
      }, undefined);
      return (checkpoint: WorkspaceCheckpoint): Set<string> => {
        if (!carriers.size) return new Set();
        const windows = new Map(checkpoint.windows.map(window => [window.id, window]));
        return new Set(checkpoint.sessions.filter(session => {
          const target = carriers.get(session.name);
          // The legacy checkpoint lacks owner markers. Require evidence of the observed target,
          // including its runtime topology, before hiding any existing checkpoint session.
          return target?.sessionId === session.runtimeId && session.windowLinks.some(link => {
            const window = windows.get(link.windowId);
            return window?.runtimeId === target.windowId && window.panes.some(pane => pane.runtimeId === target.paneId);
          });
        }).map(session => session.id));
      };
    },
  };
}

export type WorkspaceProjectCarriers = ReturnType<typeof createWorkspaceProjectCarriers>;

export function omitWorkspaceSessions<T extends Topology>(topology: T, excluded: ReadonlySet<string>): T {
  if (!excluded.size) return topology;
  const sessions = topology.sessions.filter(session => !excluded.has(session.id));
  const linkedWindows = new Set(sessions.flatMap(session => session.windowLinks.map(link => link.windowId)));
  const windows = topology.windows.filter(window => linkedWindows.has(window.id));
  let active = topology.active;
  if (active && excluded.has(active.sessionId)) {
    const session = sessions[0];
    const window = windows.find(row => row.id === session?.activeWindowId);
    active = session && window ? { sessionId: session.id, windowId: window.id, paneId: window.activePaneId } : null;
  }
  return { ...topology, sessions, windows, active };
}
