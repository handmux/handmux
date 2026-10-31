import type { DatabaseSync } from 'node:sqlite';
import type { OwnedAgentTarget } from './agentLaunchStore.js';
export interface ProjectTerminal {
    id: string;
    projectId: string;
    name: string;
    cwd: string;
    version: number;
    createdAt: string;
    updatedAt: string;
}
export interface ProjectTerminalIntent {
    terminal: ProjectTerminal;
    requestId: string;
    ownerToken: string;
    operationId: string;
    sessionName: string;
    cwd: string;
    cmd: string;
    phase: 'prepared' | 'dispatched' | 'observed';
    cmdPhase: 'prepared' | 'dispatched' | 'complete';
    target?: OwnedAgentTarget;
    closedAt?: string;
    input?: {
        name: string;
        cwd: string | null;
        cmd: string;
    };
}
export function createProjectTerminalStore(db: DatabaseSync, notifyWrite: () => void) {
    const decode = (row: Record<string, unknown> | undefined) => row ? JSON.parse(row.record_json as string) as ProjectTerminalIntent : null;
    return {
        list(projectId: string): ProjectTerminalIntent[] { return db.prepare('SELECT record_json FROM project_terminals WHERE project_id = ? AND closed_at IS NULL ORDER BY rowid').all(projectId).map(row => decode(row)!); },
        all(): ProjectTerminalIntent[] { return db.prepare('SELECT record_json FROM project_terminals WHERE closed_at IS NULL').all().map(row => decode(row)!); },
        get(projectId: string, id: string) { return decode(db.prepare('SELECT record_json FROM project_terminals WHERE project_id = ? AND id = ?').get(projectId, id)); },
        byRequest(projectId: string, requestId: string) { return decode(db.prepare('SELECT record_json FROM project_terminals WHERE project_id = ? AND request_id = ?').get(projectId, requestId)); },
        put(intent: ProjectTerminalIntent): void {
            db.prepare(`INSERT INTO project_terminals(id,project_id,request_id,record_json,closed_at) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET record_json=excluded.record_json,closed_at=excluded.closed_at`).run(intent.terminal.id, intent.terminal.projectId, intent.requestId, JSON.stringify(intent), intent.closedAt ?? null);
            notifyWrite();
        },
    };
}
