import type { DatabaseSync } from 'node:sqlite';
import type { AgentRunLease } from '../agent-runtime/run.js';
export interface OwnedAgentTarget { epoch: string; sessionId: string; sessionName: string; windowId: string; paneId: string; runnerPid?: number }
export interface ProjectCarrierClaim {
  sessionId: string; projectId: string; roleId: string; terminalId?:string; operationId: string;
}
export type ReleasedProjectCarriers = (claims: ProjectCarrierClaim[]) => Set<string>;
export interface AdoptionSource extends OwnedAgentTarget {
  runnerPid: number; tty: string; cwd: string; windowName: string; windowIndex: number; paneIndex: number;
  width:number; height:number; currentCommand:string; formerOwner?: ProjectCarrierClaim & {ownerToken:string};
}
export type AdoptedPaneIdentity = Pick<AdoptionSource,'epoch'|'sessionId'|'windowId'|'paneId'|'runnerPid'|'tty'>;
export interface ProjectAgentNativeSession {
  agentId: string; sessionId: string; operationId: string; runId: string;
  cwd: string; instructions: string;
  /** Legacy adoption marker. Removed on the first verified handoff. */
  nativeInstructions?: true;
}
export interface ProjectAgentLaunchIntent {
  roleId: string; operationId: string; requestId: string; ownerToken: string;
  agentId: string; roleVersion: number; cwd: string; instructions: string; sessionName: string;
  phase: 'prepared' | 'dispatched' | 'observed'; target?: OwnedAgentTarget;
  process?: NonNullable<AgentRunLease['process']>;
  mode?: 'new' | 'resume';
  nativeSession?: ProjectAgentNativeSession;
  /** Initial history import, cleared only on authoritative first association. */
  historyRequestId?: string;
  expectedSession?: {agentId: string; sessionId: string};
  excludedSession?: {agentId: string; sessionId: string};
  projectRoot?: string;
  projectId?: string;
  /** Legacy adoption marker. Removed on the first verified handoff. */
  nativeInstructions?: true;
  adoption?: {operationId:string; requestId:string; runId:string; source:AdoptedPaneIdentity};
  missingWorkspaceTargets?: OwnedAgentTarget[];
  previouslyStarted?: true;
  lastActivityAt?: number;
}
export function createProjectAgentLaunchStore(db: DatabaseSync, notifyWrite: () => void) {
  return {
    releasedCarriers(claims: ProjectCarrierClaim[]): Set<string> {
      // Each candidate probes the project's and role's indexed IDs. An unfamiliar project
      // might belong to another HandMux instance on the same tmux server.
      if (!claims.length) return new Set();
      const rows = db.prepare(`SELECT item.value ->> 'sessionId' AS session_id
        FROM json_each(?) AS item
        JOIN projects p ON p.id = item.value ->> 'projectId'
        LEFT JOIN project_agent_launches l ON l.role_id = item.value ->> 'roleId'
        WHERE p.archived_at IS NOT NULL OR (coalesce(item.value ->> 'terminalId','') = '' AND (l.role_id IS NULL OR l.operation_id <> item.value ->> 'operationId'))`)
        .all(JSON.stringify(claims));
      return new Set(rows.map(row => String(row.session_id)));
    },
    list(projectId?:string): Array<ProjectAgentLaunchIntent & {projectId:string}> {
      const sql='SELECT launches.record_json, roles.project_id FROM project_agent_launches launches JOIN project_agent_roles roles ON roles.id = launches.role_id';
      const rows=projectId===undefined ? db.prepare(sql).all() : db.prepare(sql+' WHERE roles.project_id = ?').all(projectId);
      return rows.map(row=>({...JSON.parse(row.record_json as string) as ProjectAgentLaunchIntent,projectId:row.project_id as string}));
    },
    get(roleId: string): ProjectAgentLaunchIntent | null {
      const row=db.prepare('SELECT record_json FROM project_agent_launches WHERE role_id = ?').get(roleId);
      return row ? JSON.parse(row.record_json as string) as ProjectAgentLaunchIntent : null;
    },
    revokeNativeSession(roleId: string, operationId: string, expected: ProjectAgentNativeSession): void {
      const row=db.prepare('SELECT record_json FROM project_agent_launches WHERE role_id = ? AND operation_id = ?').get(roleId,operationId);
      if(!row)return;
      const original=row.record_json as string;
      const intent=JSON.parse(original) as ProjectAgentLaunchIntent;
      if(JSON.stringify(intent.nativeSession)!==JSON.stringify(expected))return;
      const {nativeSession:_,...revoked}=intent;
      const result=db.prepare('UPDATE project_agent_launches SET record_json = ? WHERE role_id = ? AND operation_id = ? AND record_json = ?')
        .run(JSON.stringify(revoked),roleId,operationId,original);
      if(result.changes===1)notifyWrite();
    },
    put(intent: ProjectAgentLaunchIntent, expectedOperation: string | null): void {
      // Synchronous CAS on the same lifecycle-owned connection; no await between read and write.
      const result=expectedOperation === null
        ? db.prepare('INSERT OR IGNORE INTO project_agent_launches(role_id, operation_id, record_json) VALUES(?,?,?)').run(intent.roleId,intent.operationId,JSON.stringify(intent))
        : db.prepare('UPDATE project_agent_launches SET operation_id = ?, record_json = ? WHERE role_id = ? AND operation_id = ?').run(intent.operationId,JSON.stringify(intent),intent.roleId,expectedOperation);
      if(result.changes !== 1) throw new Error('Project Agent launch changed');
      notifyWrite();
    },
  };
}
