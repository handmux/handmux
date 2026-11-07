import type {DatabaseSync} from 'node:sqlite';
import {ProjectTaskError, requireExpectedVersion, requireTrimmedString} from './schema.js';
import type {Project, ProjectTaskRecord, ProjectTaskType} from './schema.js';

export interface ProjectTasksStore {
  listProjectTasks(projectId: string): Promise<ProjectTaskRecord[]>;
  getProjectTask(projectId: string, id: string): Promise<ProjectTaskRecord>;
  createProjectTask(projectId: string, input: Record<string, unknown>): Promise<ProjectTaskRecord>;
  updateProjectTask(projectId: string, id: string, input: Record<string, unknown>): Promise<ProjectTaskRecord>;
  deleteProjectTask(projectId: string, id: string, input: Record<string, unknown>): Promise<void>;
  applyProjectTaskAction(projectId: string, id: string, input: Record<string, unknown>): Promise<ProjectTaskRecord>;
}
const columns = `id, project_id AS projectId, objective AS description, title, type, status,
  assignee_role_id AS assigneeRoleId, result, return_reason AS returnReason, progress_note AS progressNote,
  continuation_pending AS needsContinuation, version, created_at AS createdAt, updated_at AS updatedAt`;
const visible = "archived_at IS NULL AND status IN ('ready','in-progress','in-review','completed','archived')";
const invalid = (message: string): never => {throw new ProjectTaskError('TASK_VALIDATION', 400, message);};
function title(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.trim().length > 240) return invalid('title must contain at most 240 characters');
  return value.trim();
}
function type(value: unknown): ProjectTaskType {
  if (value === undefined) return 'task';
  if (value !== 'feature' && value !== 'bug' && value !== 'task') return invalid('type must be feature, bug, or task');
  return value;
}
function progressNote(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length > 10000) return invalid('progressNote must be text containing at most 10000 characters');
  return value.trim();
}
export function createProjectTasksStore(db: DatabaseSync, deps: {
  requireProject: (id: string) => Project; randomUUID: () => string; now: () => Date; notifyWrite: () => void;
}): ProjectTasksStore {
  const project = (id: string) => {
    if (deps.requireProject(id).archivedAt) throw new ProjectTaskError('PROJECT_NOT_FOUND', 404, 'Project is archived');
  };
  const read = (projectId: string, id: string): ProjectTaskRecord => {
    project(projectId);
    const row = db.prepare(`SELECT ${columns} FROM tasks WHERE project_id = ? AND id = ? AND ${visible}`).get(projectId, id);
    if (!row) throw new ProjectTaskError('TASK_NOT_FOUND', 404, 'Task no longer exists in this project');
    return withExecution(row as unknown as ProjectTaskRecord);
  };
  const withExecution = (row: ProjectTaskRecord): ProjectTaskRecord => {
    row.needsContinuation=!!row.needsContinuation;
    const saved = db.prepare('SELECT record_json FROM project_task_executions WHERE task_id=? AND closed_at IS NULL ORDER BY rowid DESC LIMIT 1').get(row.id);
    if (saved) {const value = JSON.parse(String(saved.record_json)); row.execution = {id:value.id,roleId:value.roleId,phase:value.phase,...(value.reason?{reason:value.reason}:{})};}
    return row;
  };
  const assignee = (projectId: string, value: unknown): string | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !db.prepare('SELECT id FROM project_agent_roles WHERE id = ? AND project_id = ?').get(value, projectId)) {
      return invalid('Choose an Agent from this project, or leave it unassigned');
    }
    return value;
  };
  const version = (row: ProjectTaskRecord, value: unknown) => {
    if (row.version !== requireExpectedVersion(value, 'TASK_VALIDATION')) {
      throw new ProjectTaskError('VERSION_CONFLICT', 409, 'Task changed; reload the latest version before saving');
    }
  };
  // All writes, their version check and event append share one synchronous transaction.
  const write = <T>(operation: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {const value = operation(); db.exec('COMMIT'); deps.notifyWrite(); return value;}
    catch (error) {try {db.exec('ROLLBACK');} catch {} throw error;}
  };
  const event = (id: string, eventType: string, payload: Record<string, unknown>) => {
    db.prepare(`INSERT INTO task_events (id,task_id,type,actor,task_version,brief_version,payload_json,created_at)
      SELECT ?,id,?,'user',version,brief_version,?,updated_at FROM tasks WHERE id = ?`)
      .run(deps.randomUUID(), eventType, JSON.stringify(payload), id);
  };
  return {
    async listProjectTasks(projectId) {
      project(projectId);
      return (db.prepare(`SELECT ${columns} FROM tasks WHERE project_id = ? AND ${visible} ORDER BY created_at DESC,id`).all(projectId) as unknown as ProjectTaskRecord[]).map(withExecution);
    },
    async getProjectTask(projectId, id) {return read(projectId, id);},
    async createProjectTask(projectId, input) {
      return write(() => {
        project(projectId);
        const id = deps.randomUUID(), timestamp = deps.now().toISOString();
        db.prepare(`INSERT INTO tasks (id,project_id,title,objective,type,status,assignee_role_id,created_at,updated_at)
          VALUES (?,?,?,?,?,'ready',?,?,?)`).run(id, projectId, title(input.title),
          requireTrimmedString(input.description, 'description', 100000, 'TASK_VALIDATION'), type(input.type), assignee(projectId, input.assigneeRoleId), timestamp, timestamp);
        event(id, 'task.created', {status: 'ready'});
        return read(projectId, id);
      });
    },
    async updateProjectTask(projectId, id, input) {
      return write(() => {
        const row = read(projectId, id); version(row, input.expectedVersion);
        if (row.status === 'completed' || row.status === 'archived') throw new ProjectTaskError('TASK_TRANSITION_INVALID', 409, 'Ended tasks are read-only; reopen the task first');
        const next = {
          description: Object.hasOwn(input, 'description') ? requireTrimmedString(input.description, 'description', 100000, 'TASK_VALIDATION') : row.description,
          title: Object.hasOwn(input, 'title') ? title(input.title) : row.title,
          type: Object.hasOwn(input, 'type') ? type(input.type) : row.type,
          assigneeRoleId: Object.hasOwn(input, 'assigneeRoleId') ? assignee(projectId, input.assigneeRoleId) : row.assigneeRoleId,
          progressNote: Object.hasOwn(input, 'progressNote') ? progressNote(input.progressNote) : row.progressNote,
        };
        if ((row.status === 'in-review' || (row.execution && !['rejected','canceled'].includes(row.execution.phase))) && (next.description !== row.description || next.assigneeRoleId !== row.assigneeRoleId)) {
          throw new ProjectTaskError('TASK_TRANSITION_INVALID', 409, 'Cancel pending delivery or finish and reopen the task before changing its description or Agent');
        }
        const fields = Object.keys(next).filter(field=>Object.hasOwn(input,field));
        const progressOnly = fields.length === 1 && fields[0] === 'progressNote';
        db.prepare(`UPDATE tasks SET objective=?,title=?,type=?,assignee_role_id=?,progress_note=?,version=version+1,
          brief_version=brief_version+?,updated_at=? WHERE id=? AND version=?`)
          .run(next.description,next.title,next.type,next.assigneeRoleId,next.progressNote,progressOnly?0:1,deps.now().toISOString(),id,row.version);
        event(id, 'task.updated', {fields});
        return read(projectId, id);
      });
    },
    async deleteProjectTask(projectId, id, input) {
      write(() => {
        const row = read(projectId, id); version(row, input.expectedVersion);
        if (row.execution && !['rejected','canceled'].includes(row.execution.phase) && !['completed','archived'].includes(row.status)) throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Cancel the queued task or finish review before deleting it');
        const timestamp = deps.now().toISOString();
        db.prepare('UPDATE tasks SET archived_at=?,updated_at=?,version=version+1 WHERE id=? AND version=?').run(timestamp,timestamp,id,row.version);
        event(id, 'task.archived', {deleted: true});
      });
    },
    async applyProjectTaskAction(projectId, id, input) {
      return write(() => {
        const row = read(projectId, id); version(row, input.expectedVersion);
        if (input.action === 'start' || input.action === 'continue') throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Use the verified task execution service to start');
        if (row.execution && ['queued','dispatching','unknown'].includes(row.execution.phase)) throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Delivery is pending; inspect or cancel its queued message first');
        if(row.execution && (input.action==='submit' || input.action==='complete') && input.executionReviewId!==row.execution.id)throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Check the bound conversation before review');
        if(row.needsContinuation && (input.action==='submit' || input.action==='complete'))throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Continue execution and confirm delivery before submitting the repair for review');
        const transitions = {
          start: {from:['ready'],to:'in-progress'}, submit: {from:['in-progress'],to:'in-review'},
          return: {from:['in-review'],to:'in-progress'}, complete: {from:['in-review'],to:'completed'},
          reopen: {from:['completed','archived'],to:'ready'},
          archive: {from:['ready','in-progress','in-review'],to:'archived'},
        } as const;
        const action = input.action;
        if (typeof action !== 'string' || !Object.hasOwn(transitions,action)) return invalid('Unknown task action');
        const transition = transitions[action as keyof typeof transitions];
        const from = row.status, to = transition.to;
        if (!transition.from.some(status=>status===from)) throw new ProjectTaskError('TASK_TRANSITION_INVALID', 409, 'This action is unavailable for the current task status; reload the task');
        const result = action === 'submit' ? requireTrimmedString(input.result,'result',100000,'TASK_VALIDATION') : row.result;
        const reason = action === 'return' ? requireTrimmedString(input.reason,'reason',100000,'TASK_VALIDATION') : action === 'submit' || action === 'reopen' ? '' : row.returnReason;
        db.prepare(`UPDATE tasks SET status=?,result=?,return_reason=?,continuation_pending=?,updated_at=?,version=version+1 WHERE id=? AND version=?`)
          .run(to,result,reason,action==='return' && row.execution ? 1 : action==='reopen' ? 0 : row.needsContinuation?1:0,deps.now().toISOString(),id,row.version);
        if(action==='return' && row.execution){const closedAt=deps.now().toISOString();db.prepare("UPDATE project_task_executions SET closed_at=?,record_json=json_set(record_json,'$.closedAt',?,'$.closedBy','return','$.result',?,'$.reviewReturnReason',?) WHERE task_id=? AND closed_at IS NULL").run(closedAt,closedAt,row.result,reason,id);}
        if (action === 'reopen') {const closedAt=deps.now().toISOString();db.prepare("UPDATE project_task_executions SET closed_at=?,record_json=json_set(record_json,'$.closedAt',?) WHERE task_id=? AND closed_at IS NULL").run(closedAt,closedAt,id);}
        event(id,'task.updated',{action,from,to});
        return read(projectId,id);
      });
    },
  };
}
