export const PROJECT_TASK_SCHEMA_VERSION = 14;

export type ProjectAgent = 'codex' | 'claude';
export type ProjectExecutionMode = 'project-root' | 'worktree';
// `draft` and `canceled` remain hidden legacy states so existing tasks and
// event history survive migration. New tasks use the public ProjectTaskState values.
export type TaskStatus = 'draft' | 'ready' | 'in-progress' | 'in-review' | 'completed' | 'archived' | 'canceled';
export type TaskPriority = 'none' | 'high' | 'medium' | 'low';

export interface Project {
  id: string;
  name: string;
  description: string;
  rootPath: string;
  repositoryRoot: string | null;
  defaultAgent: ProjectAgent | null;
  executionMode: ProjectExecutionMode;
  version: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectAgentRole {
  id: string;
  projectId: string;
  name: string;
  agentId: string;
  responsibilities: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskReference {
  kind: 'url' | 'path';
  value: string;
  label: string | null;
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  objective: string;
  acceptanceCriteria: string[];
  scope: string | null;
  constraints: string | null;
  references: TaskReference[];
  status: TaskStatus;
  priority: TaskPriority;
  briefVersion: number;
  version: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type TaskEventType = 'task.created' | 'task.updated' | 'task.promoted'
  | 'task.canceled' | 'task.archived';

export interface TaskEvent {
  id: string;
  taskId: string;
  type: TaskEventType;
  actor: 'user' | 'system';
  taskVersion: number;
  briefVersion: number;
  payload: Record<string, unknown>;
  createdAt: string;
}

export type ProjectTaskErrorCode =
  | 'PROJECT_AGENT_VALIDATION'
  | 'PROJECT_AGENT_NOT_FOUND'
  | 'PROJECT_AGENT_STOP_UNCONFIRMED'
  | 'PROJECT_AGENT_LAUNCH_UNCONFIRMED'
  | 'PROJECT_AGENT_ADOPTION_PENDING'
  | 'PROJECT_AGENT_RECOVERY_UNVERIFIED'
  | 'PROJECT_AGENT_IDENTITY_MISMATCH'
  | 'PROJECT_VALIDATION'
  | 'TASK_VALIDATION'
  | 'PROJECT_NOT_FOUND'
  | 'TASK_NOT_FOUND'
  | 'PROJECT_ROOT_EXISTS'
  | 'VERSION_CONFLICT'
  | 'TASK_TRANSITION_INVALID'
  | 'PROJECT_STORE_TOO_NEW'
  | 'PROJECT_STORE_LOCKED'
  | 'PROJECT_STORE_CORRUPT'
  | 'PROJECT_STORE_PERMISSION'
  | 'PROJECT_STORE_FULL';

export class ProjectTaskError extends Error {
  readonly code: ProjectTaskErrorCode;
  readonly status: number;

  constructor(code: ProjectTaskErrorCode, status: number, message: string) {
    super(message);
    this.name = 'ProjectTaskError';
    this.code = code;
    this.status = status;
  }
}

function sqlitePrimaryErrorCode(error: unknown): number | null {
  if (!error || typeof error !== 'object' || !('errcode' in error)) return null;
  const value = error.errcode;
  return typeof value === 'number' && Number.isInteger(value) ? value & 0xff : null;
}

export function isProjectDatabaseCorruption(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : null;
  const primary = sqlitePrimaryErrorCode(error);
  return code === 'SQLITE_CORRUPT' || code === 'SQLITE_NOTADB' || primary === 11 || primary === 26;
}

export function projectStorageError(error: unknown): ProjectTaskError | null {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : null;
  const detail = error instanceof Error ? error.message.toLowerCase() : '';
  const primary = sqlitePrimaryErrorCode(error);
  if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED' || primary === 5 || primary === 6) {
    return new ProjectTaskError(
      'PROJECT_STORE_LOCKED',
      503,
      'Project data is temporarily busy; close other processes using it and try again',
    );
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'SQLITE_READONLY' || primary === 8) {
    return new ProjectTaskError(
      'PROJECT_STORE_PERMISSION',
      503,
      'handmux cannot access Project data; fix ~/.handmux permissions and restart',
    );
  }
  if (code === 'ENOSPC' || code === 'SQLITE_FULL' || primary === 13
    || detail.includes('database or disk is full')) {
    return new ProjectTaskError(
      'PROJECT_STORE_FULL',
      507,
      'The disk is full; free space and try again',
    );
  }
  return null;
}

export function requireTrimmedString(
  value: unknown,
  field: string,
  maximum: number,
  code: 'PROJECT_VALIDATION' | 'TASK_VALIDATION' | 'PROJECT_AGENT_VALIDATION',
): string {
  if (typeof value !== 'string') {
    throw new ProjectTaskError(code, 400, `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maximum) {
    throw new ProjectTaskError(code, 400, `${field} must contain 1-${maximum} characters`);
  }
  return trimmed;
}

export function requireExpectedVersion(
  value: unknown,
  code: 'PROJECT_VALIDATION' | 'TASK_VALIDATION' | 'PROJECT_AGENT_VALIDATION' = 'PROJECT_VALIDATION',
): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new ProjectTaskError(code, 400, 'expectedVersion must be a positive integer');
  }
  return value as number;
}

/** Public, project-scoped task contract. Description is stored in tasks.objective. */
export type ProjectTaskType = 'feature' | 'bug' | 'task';
export type ProjectTaskState = 'ready' | 'in-progress' | 'in-review' | 'completed' | 'archived';
export interface ProjectTaskExecutionSummary {
  id: string; roleId: string; phase: 'queued' | 'dispatching' | 'accepted' | 'unknown' | 'rejected' | 'canceled';
  reason?: string;
}
export interface ProjectTaskRecord {
  execution?: ProjectTaskExecutionSummary;
  needsContinuation?: boolean;
  id: string; projectId: string; description: string; title: string;
  type: ProjectTaskType; status: ProjectTaskState; assigneeRoleId: string | null;
  result: string; returnReason: string; progressNote: string; version: number; createdAt: string; updatedAt: string;
}
