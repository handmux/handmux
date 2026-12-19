export type ProjectTaskStoreState = 'ready' | 'recovering' | 'unavailable';
export type TaskStatus = 'draft' | 'ready' | 'canceled';
export type TaskPriority = 'none' | 'high' | 'medium' | 'low';

export interface ProjectTaskStatus {
  status: ProjectTaskStoreState;
  schemaVersion: number;
  recoveryNotice?: string;
  error?: { code: string; message: string };
}

export interface Project {
  id: string;
  name: string;
  description: string;
  rootPath: string;
  repositoryRoot: string | null;
  defaultAgent: 'codex' | 'claude' | null;
  executionMode: 'project-root' | 'worktree';
  version: number;
  archivedAt: string | null;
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

export interface TaskDraftInput {
  title: string;
  objective: string;
  acceptanceCriteria: string[];
  scope: string | null;
  constraints: string | null;
  references: TaskReference[];
  priority: TaskPriority;
}

export interface ProjectAgentDraft {
  name: string;
  agentId: string;
  responsibilities: string;
}
export interface ProjectAgentRole extends ProjectAgentDraft {
  id: string;
  projectId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectAgentCandidate {
  paneId: string;
  runId: string;
  sourceToken: string;
  agentId: string;
  sessionName: string;
  windowName: string;
  windowIndex: number;
  paneIndex: number;
}

export interface ProjectAgentRuntimeState {
  status: 'stopped' | 'starting' | 'running' | 'unavailable' | 'interrupted';
  canStart: boolean; operationId?: string; agentId: string; roleVersion: number;
  continuity: 'new' | 'existing';
  target?: {sessionId: string; sessionName: string; windowId: string; paneId: string};
  carrierDead?: boolean;
  canResume?: boolean;
  pendingHistory?: import('../agentHistory.js').AgentHistoryRef;
  canStop?: boolean;
  neverStarted?: true;
  run?: {agentId: string; paneId: string; runId: string; sessionId?: string};
  error?: 'launch-unsupported' | 'launch-unknown' | 'identity-mismatch' | 'process-unavailable';
}

export interface ProjectTerminal {
 id:string;projectId:string;name:string;description?:string;cwd:string;version:number;createdAt:string;updatedAt:string;
}
export interface ProjectTerminalCandidate {
 paneId:string;sourceToken:string;sessionName:string;windowName:string;windowIndex:number;paneIndex:number;currentCommand:string;
}
export interface ProjectTerminalSnapshot {
 terminal:ProjectTerminal;
 runtime:{status:'creating'|'running'|'dead'|'unavailable'|'exited';operationId:string;
  target?:{sessionId:string;sessionName:string;windowId:string;paneId:string};
  commandUnconfirmed?:boolean;error?:'identity-mismatch'|'terminal-unknown'};
}
export interface ProjectResourceStatus {
  status?: 'unstarted' | 'idle' | 'running' | 'done' | 'stopped';
  activityAt?: number;
}
export interface ProjectResourceStatuses {
  agents: Record<string, ProjectResourceStatus>;
  terminals: Record<string, ProjectResourceStatus>;
}
export type ProjectItemSelection={kind:'agent';projectId:string;roleId:string}|{kind:'terminal';projectId:string;terminalId:string}|{kind:'project';projectId:string};

export type ProjectTaskType = 'feature' | 'bug' | 'task';
export type ProjectTaskState = 'ready' | 'in-progress' | 'in-review' | 'completed' | 'archived';
export interface ProjectTaskExecutionSummary {
  id:string;roleId:string;phase:'queued'|'dispatching'|'accepted'|'unknown'|'rejected'|'canceled';reason?:string;
}
export interface ProjectTaskRecord {
  execution?:ProjectTaskExecutionSummary;
  needsContinuation?:boolean;
  id: string; projectId: string; description: string; title: string;
  type: ProjectTaskType; status: ProjectTaskState; assigneeRoleId: string | null;
  result: string; returnReason: string; progressNote: string; version: number; createdAt: string; updatedAt: string;
}
export interface ProjectTaskInput {
  description: string; title: string; type: ProjectTaskType; assigneeRoleId: string | null;
}
export type ProjectTaskUpdateInput = Partial<ProjectTaskInput> & {progressNote?: string};
export type ProjectTaskAction = 'start' | 'continue' | 'submit' | 'return' | 'complete' | 'reopen' | 'archive';
