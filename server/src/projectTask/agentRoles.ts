import type { DatabaseSync } from 'node:sqlite';
import { getAgentAdapter } from '../agents/index.js';
import { ProjectTaskError, requireExpectedVersion, requireTrimmedString } from './schema.js';
import type { Project, ProjectAgentRole } from './schema.js';
import {createProjectAgentLaunchStore, type ProjectAgentLaunchIntent} from './agentLaunchStore.js';

export interface ProjectAgentStore {
  listProjectAgents(projectId: string): Promise<ProjectAgentRole[]>;
  getProjectAgent(projectId: string, id: string): Promise<ProjectAgentRole>;
  createProjectAgent(projectId: string, input: Record<string, unknown>): Promise<ProjectAgentRole>;
  reserveAgentWithLaunch(projectId: string, name: string, intent: Omit<ProjectAgentLaunchIntent,'roleId'>): ProjectAgentRole;
  deleteProjectAgent(projectId: string, id: string, expectedVersion: number): Promise<void>;
  updateProjectAgent(projectId: string, id: string, input: Record<string, unknown>): Promise<ProjectAgentRole>;
}

function fromRow(row: Record<string, unknown>): ProjectAgentRole {
  return { id: row.id as string, projectId: row.project_id as string, name: row.name as string,
    agentId: row.agent_id as string, responsibilities: row.responsibilities as string,
    version: row.version as number, createdAt: row.created_at as string, updatedAt: row.updated_at as string };
}

export function createProjectAgentStore(db: DatabaseSync, options: {
  requireProject: (id: string) => Project;
  randomUUID: () => string;
  now: () => Date;
  notifyWrite: () => void;
}): ProjectAgentStore {
  const active = (id: string): void => {
    if (options.requireProject(id).archivedAt) throw new ProjectTaskError('PROJECT_NOT_FOUND', 404, 'Project is archived');
  };
  const get = (projectId: string, id: string): ProjectAgentRole => {
    active(projectId);
    const row = db.prepare('SELECT * FROM project_agent_roles WHERE project_id = ? AND id = ?').get(projectId, id);
    if (!row) throw new ProjectTaskError('PROJECT_AGENT_NOT_FOUND', 404, 'Agent role no longer exists in this project');
    return fromRow(row);
  };
  const fields = (input: Record<string, unknown>, current?: ProjectAgentRole) => {
    const name = requireTrimmedString(input.name === undefined ? current?.name : input.name, 'name', 120, 'PROJECT_AGENT_VALIDATION');
    const agentId = input.agentId === undefined ? current?.agentId : input.agentId;
    // An unavailable provider can retain its existing identity; changing to an unknown identity cannot.
    if (typeof agentId !== 'string' || (!getAgentAdapter(agentId) && agentId !== current?.agentId)) {
      throw new ProjectTaskError('PROJECT_AGENT_VALIDATION', 400, 'Choose a registered Agent type');
    }
    const responsibilities = input.responsibilities === undefined ? current?.responsibilities ?? '' : input.responsibilities;
    if (typeof responsibilities !== 'string') throw new ProjectTaskError('PROJECT_AGENT_VALIDATION', 400, 'responsibilities must be text');
    return {name, agentId, responsibilities};
  };
  const insert = (projectId:string,input:Record<string,unknown>) => {
    active(projectId);
    const draft = fields(input); const id = options.randomUUID(); const timestamp = options.now().toISOString();
    db.prepare(`INSERT INTO project_agent_roles (id, project_id, name, agent_id, responsibilities, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)`).run(id, projectId, draft.name, draft.agentId, draft.responsibilities, timestamp, timestamp);
    return get(projectId,id);
  };
  return {
    async listProjectAgents(projectId) {
      active(projectId);
      return db.prepare('SELECT * FROM project_agent_roles WHERE project_id = ? ORDER BY created_at, id').all(projectId).map(fromRow);
    },
    async getProjectAgent(projectId, id) { return get(projectId, id); },
    async createProjectAgent(projectId, input) {
      const role=insert(projectId,input); options.notifyWrite(); return role;
    },
    reserveAgentWithLaunch(projectId,name,intent) {
      db.exec('BEGIN IMMEDIATE');
      let role:ProjectAgentRole;
      try {
        role=insert(projectId,{name,agentId:intent.agentId});
        createProjectAgentLaunchStore(db,()=>{}).put({...intent,roleId:role.id},null);
        db.exec('COMMIT');
      } catch(error) { db.exec('ROLLBACK'); throw error; }
      options.notifyWrite(); return role;
    },
    async deleteProjectAgent(projectId, id, expectedVersion) {
      const current = get(projectId, id);
      if(db.prepare("SELECT e.id FROM project_task_executions e JOIN tasks t ON t.id=e.task_id WHERE e.role_id=? AND e.closed_at IS NULL AND e.phase IN ('queued','dispatching','unknown') LIMIT 1").get(id))throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Cancel or reconcile pending task messages before deleting this Agent');
      if (current.version !== expectedVersion) throw new ProjectTaskError('VERSION_CONFLICT', 409, 'Agent role changed; refresh before deleting');
      const result = db.prepare('DELETE FROM project_agent_roles WHERE project_id = ? AND id = ? AND version = ?').run(projectId, id, expectedVersion);
      if (result.changes !== 1) throw new ProjectTaskError('VERSION_CONFLICT', 409, 'Agent role changed; refresh before deleting');
      options.notifyWrite();
    },
    async updateProjectAgent(projectId, id, input) {
      const current = get(projectId, id);
      const version = requireExpectedVersion(input.expectedVersion, 'PROJECT_AGENT_VALIDATION');
      if (version !== current.version) throw new ProjectTaskError('VERSION_CONFLICT', 409, 'Agent role changed; refresh before saving again');
      const draft = fields(input, current);
      const result = db.prepare(`UPDATE project_agent_roles SET name = ?, agent_id = ?, responsibilities = ?, version = version + 1, updated_at = ?
        WHERE project_id = ? AND id = ? AND version = ?`).run(draft.name, draft.agentId, draft.responsibilities, options.now().toISOString(), projectId, id, version);
      if (result.changes === 0) {
        get(projectId, id);
        throw new ProjectTaskError('VERSION_CONFLICT', 409, 'Agent role changed; refresh before saving again');
      }
      options.notifyWrite(); return get(projectId, id);
    },
  };
}
