import type { DatabaseSync } from 'node:sqlite';
import type { AdoptedPaneIdentity, OwnedAgentTarget } from './agentLaunchStore.js';
export const isValidTerminalName = (name: string) => !!name.trim() && name.length <= 120 && !/[\u0000-\u001f\u007f]/u.test(name);
export interface ProjectTerminal {
    id: string;
    projectId: string;
    name: string;
    description: string;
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
    adoption?: { source: AdoptedPaneIdentity; sourceToken: string };
    input?: {
        name: string;
        cwd: string | null;
        cmd: string;
        history?: {agentId:string;sessionId:string};
    };
}
export function createProjectTerminalStore(db: DatabaseSync, notifyWrite: () => void) {
    const decode = (row: Record<string, unknown> | undefined) => {
        if (!row) return null;
        const intent = JSON.parse(row.record_json as string) as ProjectTerminalIntent;
        intent.terminal.description ??= '';
        return intent;
    };
    return {
        list(projectId: string): ProjectTerminalIntent[] { return db.prepare('SELECT record_json FROM project_terminals WHERE project_id = ? AND closed_at IS NULL ORDER BY rowid').all(projectId).map(row => decode(row)!); },
        all(): ProjectTerminalIntent[] { return db.prepare('SELECT record_json FROM project_terminals WHERE closed_at IS NULL').all().map(row => decode(row)!); },
        get(projectId: string, id: string) { return decode(db.prepare('SELECT record_json FROM project_terminals WHERE project_id = ? AND id = ?').get(projectId, id)); },
        byRequest(projectId: string, requestId: string) { return decode(db.prepare('SELECT record_json FROM project_terminals WHERE project_id = ? AND request_id = ?').get(projectId, requestId)); },
        adoptionFor(sourceToken: string) {
            return decode(db.prepare(`SELECT t.record_json FROM project_terminals t JOIN projects p ON p.id=t.project_id
                WHERE t.closed_at IS NULL AND p.archived_at IS NULL AND json_extract(t.record_json,'$.adoption.sourceToken')=? LIMIT 1`).get(sourceToken));
        },
        discardReservation(intent: ProjectTerminalIntent) {
            const result = db.prepare(`DELETE FROM project_terminals WHERE id=? AND project_id=? AND request_id=?
              AND json_extract(record_json,'$.operationId')=? AND json_extract(record_json,'$.adoption.sourceToken') IS ?
              AND json_extract(record_json,'$.target') IS NULL AND closed_at IS NULL`)
                .run(intent.terminal.id, intent.terminal.projectId, intent.requestId, intent.operationId, intent.adoption?.sourceToken ?? null);
            if (result.changes === 1) notifyWrite();
        },
        put(intent: ProjectTerminalIntent): void {
            db.prepare(`INSERT INTO project_terminals(id,project_id,request_id,record_json,closed_at) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET record_json=excluded.record_json,closed_at=excluded.closed_at`).run(intent.terminal.id, intent.terminal.projectId, intent.requestId, JSON.stringify(intent), intent.closedAt ?? null);
            notifyWrite();
        },
    };
}
