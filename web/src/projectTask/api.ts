import type { AgentHistoryRef } from '../agentHistory.js';
import { requestJson } from '../apiRequest.js';
import type { ProjectAgentRuntimeState, ProjectTerminalSnapshot, ProjectAgentCandidate, ProjectAgentDraft, ProjectAgentRole, Project, ProjectTaskStatus, Task, TaskDraftInput, TaskStatus } from './contracts.js';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Project response');
  return value as Record<string, unknown>;
}

function project(value: unknown): Project {
  const row = record(value);
  if (typeof row.id !== 'string' || typeof row.name !== 'string' || typeof row.description !== 'string' || typeof row.rootPath !== 'string'
    || typeof row.version !== 'number' || typeof row.createdAt !== 'string' || typeof row.updatedAt !== 'string') {
    throw new Error('Invalid Project response');
  }
  return row as unknown as Project;
}

function task(value: unknown): Task {
  const row = record(value);
  if (typeof row.id !== 'string' || typeof row.projectId !== 'string' || typeof row.title !== 'string'
    || typeof row.version !== 'number' || !Array.isArray(row.acceptanceCriteria)) {
    throw new Error('Invalid Task response');
  }
  return row as unknown as Task;
}

const json = (method: string, body?: unknown) => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export async function getProjectTaskStatus(): Promise<ProjectTaskStatus> {
  return record(await requestJson('/api/project-task/status')) as unknown as ProjectTaskStatus;
}

export async function listProjects(archived = false): Promise<Project[]> {
  const value = await requestJson(`/api/projects?archived=${archived}`);
  if (!Array.isArray(value)) throw new Error('Invalid Project list');
  return value.map(project);
}

export const getProject = async (id: string): Promise<Project> => (
  project(await requestJson(`/api/projects/${encodeURIComponent(id)}`))
);

export const createProject = async (name: string, rootPath: string, options?: { reuseExisting?: boolean; description?: string }): Promise<Project> => (
  project(await requestJson('/api/projects', json('POST', { name, rootPath, ...options })))
);

export async function updateProject(id:string,input:{name?:string;description?:string},expectedVersion:number):Promise<Project>{
  return project(await requestJson(`/api/projects/${encodeURIComponent(id)}`,json('PATCH',{...input,expectedVersion})));
}
export const renameProject = (id:string,name:string,expectedVersion:number):Promise<Project> => updateProject(id,{name},expectedVersion);

export const archiveProject = async (id: string, expectedVersion: number, options?: { closeSessions: true }): Promise<Project> => (
  project(await requestJson(`/api/projects/${encodeURIComponent(id)}/archive`, {
    ...json('POST', { expectedVersion, closeSessions: options?.closeSessions }),
    timeoutMs: 30000,
  }))
);

export async function listTasks(
  projectId: string,
  bucket: 'tasks' | 'drafts' | 'canceled' | 'archived',
): Promise<Task[]> {
  const value = await requestJson(`/api/tasks?projectId=${encodeURIComponent(projectId)}&bucket=${bucket}`);
  if (!Array.isArray(value)) throw new Error('Invalid Task list');
  return value.map(task);
}

export const getTask = async (id: string): Promise<Task> => (
  task(await requestJson(`/api/tasks/${encodeURIComponent(id)}`))
);

export const createTask = async (
  projectId: string,
  input: TaskDraftInput,
  status: Exclude<TaskStatus, 'canceled'>,
): Promise<Task> => task(await requestJson('/api/tasks', json('POST', { projectId, ...input, status })));

export const updateTask = async (id: string, input: TaskDraftInput, expectedVersion: number): Promise<Task> => (
  task(await requestJson(`/api/tasks/${encodeURIComponent(id)}`, json('PATCH', { ...input, expectedVersion })))
);

export const promoteTask = async (id: string, expectedVersion: number): Promise<Task> => (
  task(await requestJson(`/api/tasks/${encodeURIComponent(id)}/promote`, json('POST', { expectedVersion })))
);

export const cancelTask = async (id: string, expectedVersion: number): Promise<Task> => (
  task(await requestJson(`/api/tasks/${encodeURIComponent(id)}/cancel`, json('POST', { expectedVersion })))
);

export const archiveTask = async (id: string, expectedVersion: number): Promise<Task> => (
  task(await requestJson(`/api/tasks/${encodeURIComponent(id)}/archive`, json('POST', { expectedVersion })))
);

function projectAgent(value: unknown): ProjectAgentRole {
  const row = record(value);
  if (typeof row.id !== 'string' || typeof row.projectId !== 'string' || typeof row.name !== 'string'
    || typeof row.agentId !== 'string' || typeof row.responsibilities !== 'string'
    || !Number.isSafeInteger(row.version) || (row.version as number) < 1
    || typeof row.createdAt !== 'string' || typeof row.updatedAt !== 'string') {
    throw new Error('Invalid Project Agent response');
  }
  return row as unknown as ProjectAgentRole;
}
const projectAgentsUrl = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/agents`;
export async function listProjectAgents(projectId: string): Promise<ProjectAgentRole[]> {
  const value = await requestJson(projectAgentsUrl(projectId));
  if (!Array.isArray(value)) throw new Error('Invalid Project Agent list');
  return value.map(projectAgent);
}
export const getProjectAgent = async (projectId: string, id: string): Promise<ProjectAgentRole> => (
  projectAgent(await requestJson(`${projectAgentsUrl(projectId)}/${encodeURIComponent(id)}`))
);
export const createProjectAgent = async (projectId: string, input: ProjectAgentDraft & {history?: AgentHistoryRef; requestId?: string}): Promise<ProjectAgentRole> => (
  projectAgent(await requestJson(projectAgentsUrl(projectId), json('POST', input)))
);
export const updateProjectAgent = async (projectId: string, id: string, input: Partial<ProjectAgentDraft> & {expectedVersion: number}): Promise<ProjectAgentRole> => (
  projectAgent(await requestJson(`${projectAgentsUrl(projectId)}/${encodeURIComponent(id)}`, json('PATCH', input)))
);

export async function listProjectAgentCandidates(projectId: string): Promise<ProjectAgentCandidate[]> {
  const value = await requestJson(`/api/projects/${encodeURIComponent(projectId)}/agent-candidates`);
  if (!Array.isArray(value)) throw new Error('Invalid Project Agent candidate list');
  return value.map(value => {
    const row = record(value);
    if (typeof row.paneId !== 'string' || !/^%\d+$/.test(row.paneId) || typeof row.runId !== 'string' || !row.runId
      || typeof row.sourceToken !== 'string' || !row.sourceToken
      || typeof row.agentId !== 'string' || !row.agentId || typeof row.sessionName !== 'string'
      || typeof row.windowName !== 'string' || !Number.isSafeInteger(row.windowIndex) || (row.windowIndex as number) < 0
      || !Number.isSafeInteger(row.paneIndex) || (row.paneIndex as number) < 0) throw new Error('Invalid Project Agent candidate');
    return row as unknown as ProjectAgentCandidate;
  });
}
export async function adoptProjectAgent(projectId: string, input: {paneId: string; runId: string; sourceToken: string; requestId: string}): Promise<ProjectAgentRole> {
  const role = projectAgent(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/adopt-agent`, {...json('POST', input), timeoutMs: 15000}));
  if (role.projectId !== projectId) throw new Error('Invalid Project Agent response');
  return role;
}

function agentRuntime(value: unknown): import('./contracts.js').ProjectAgentRuntimeState {
  const row=record(value);
  if(!['stopped','starting','running','unavailable','interrupted'].includes(String(row.status))
    || typeof row.canStart!=='boolean' || typeof row.agentId!=='string' || !Number.isSafeInteger(row.roleVersion)
    || !['new','existing'].includes(String(row.continuity))
    || (row.carrierDead!==undefined && typeof row.carrierDead!=='boolean')
    || (row.canStop!==undefined && typeof row.canStop!=='boolean')
    || (row.neverStarted!==undefined && row.neverStarted!==true)
    || (row.canResume!==undefined && typeof row.canResume!=='boolean')) throw new Error('Invalid Agent runtime response');
  if(row.pendingHistory!==undefined){
    const selected=record(row.pendingHistory);
    if(selected.agentId!==row.agentId || typeof selected.sessionId!=='string' || !selected.sessionId)
      throw new Error('Invalid Agent history');
  }
  if(row.target!==undefined){const target=record(row.target);
    if(typeof target.sessionName!=='string'
      || !/^\$\d+$/.test(String(target.sessionId)) || !/^@\d+$/.test(String(target.windowId)) || !/^%\d+$/.test(String(target.paneId)))throw new Error('Invalid Agent runtime target');
  }
  return row as unknown as import('./contracts.js').ProjectAgentRuntimeState;
}
// Timed reads may keep an already verified state, never switch or authorize a target.
// Compare all JSON fields (including future identity flags) independently of key order.
function sameRecord(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key)
    && sameRecord(Reflect.get(a, key), Reflect.get(b, key)));
}
export type RuntimeRead<T> = 'fresh' | { verified: T | null };
type ProjectRuntime = ProjectAgentRuntimeState | ProjectTerminalSnapshot;
function runtimeOf(value: ProjectRuntime) {
  return 'runtime' in value ? value.runtime : value;
}
async function readRuntime<T extends ProjectRuntime, M>(
  url: string, parse: (row: Record<string, unknown>) => {state: T; metadata?: M},
  read?: RuntimeRead<T>, include?: 'selection',
) {
  const load = async (fresh: boolean) => {
    const query = new URLSearchParams();
    if (include) query.set('include', include);
    if (fresh) query.set('fresh', '1');
    const row = record(await requestJson(include || fresh ? url + '?' + query : url));
    return parse(row);
  };
  if (read !== 'fresh') {
    const result = await load(false);
    if (!read) return result;
    const prior = read.verified && runtimeOf(read.verified);
    const next = runtimeOf(result.state);
    // Losing or gaining access needs verification, as does terminal exit
    // because it removes the tab on all devices. Labels are display only.
    if (!prior?.target && !next.target && next.status !== 'exited' && !('run' in next && next.run)) return result;
    if (read.verified && sameRecord(prior, next)) {
      if (!('runtime' in result.state)) result.state = read.verified;
      return result;
    }
  }
  return load(true);
}
type AgentSelection = {project: Project; role: ProjectAgentRole; runtime: ProjectAgentRuntimeState};
export function getProjectAgentRuntime(projectId: string, roleId: string, read: RuntimeRead<ProjectAgentRuntimeState>, include: 'selection'): Promise<AgentSelection | ProjectAgentRuntimeState>;
export function getProjectAgentRuntime(projectId: string, roleId: string, read?: RuntimeRead<ProjectAgentRuntimeState>): Promise<ProjectAgentRuntimeState>;
export async function getProjectAgentRuntime(projectId: string, roleId: string, read?: RuntimeRead<ProjectAgentRuntimeState>, include?: 'selection') {
  const url = `${projectAgentsUrl(projectId)}/${encodeURIComponent(roleId)}/runtime`;
  const {state, metadata} = await readRuntime(url, row => {
    if (!include || !('runtime' in row || 'role' in row || 'project' in row)) return {state: agentRuntime(row)};
    const p = project(row.project), role = projectAgent(row.role);
    if (p.id !== projectId || role.projectId !== projectId || role.id !== roleId) throw Error('Invalid Agent selection');
    return {state: agentRuntime(row.runtime), metadata: {project: p, role}};
  }, read, include);
  return metadata ? {...metadata, runtime: state} : state;
}
export async function getProjectResourceStatus(projectId: string, read?: 'fresh'): Promise<import('./contracts.js').ProjectResourceStatuses> {
  const row = record(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/resource-status${read === 'fresh' ? '?fresh=1' : ''}`));
  return {agents: record(row.agents), terminals: record(row.terminals)} as import('./contracts.js').ProjectResourceStatuses;
}
export const startProjectAgent=async(projectId:string,roleId:string,input:{expectedVersion:number;requestId:string;mode?:'new'|'resume';expectedOperationId?:string|null})=>agentRuntime(await requestJson(`${projectAgentsUrl(projectId)}/${encodeURIComponent(roleId)}/start`,json('POST',input)));

export const stopProjectAgent=async(projectId:string,roleId:string,input:{expectedVersion:number;expectedOperationId:string;expectedRunId:string})=>
  agentRuntime(await requestJson(`${projectAgentsUrl(projectId)}/${encodeURIComponent(roleId)}/stop`,{...json('POST',input),timeoutMs:15000}));

export const restartProjectAgent=async(projectId:string,roleId:string,input:Parameters<typeof stopProjectAgent>[2] & {requestId:string})=>
  agentRuntime(await requestJson(`${projectAgentsUrl(projectId)}/${encodeURIComponent(roleId)}/restart`,{...json('POST',input),timeoutMs:30000}));

export const deleteProjectAgent=async(projectId:string,roleId:string,expectedVersion:number,options?:{configOnly:true}):Promise<void>=>{
  await requestJson(`${projectAgentsUrl(projectId)}/${encodeURIComponent(roleId)}`,{
    ...json('DELETE',{expectedVersion,...options}),timeoutMs:15000,
  });
};

function terminalResource(value:unknown):import('./contracts.js').ProjectTerminal {
 const row=record(value);if(typeof row.id!=='string'||typeof row.projectId!=='string'||typeof row.name!=='string'||typeof row.cwd!=='string'||!Number.isSafeInteger(row.version)||typeof row.createdAt!=='string'||typeof row.updatedAt!=='string')throw Error('Invalid Project Terminal response');
 if(row.description!==undefined&&typeof row.description!=='string')throw Error('Invalid Project Terminal response');
 return {...row,description:row.description??''} as unknown as import('./contracts.js').ProjectTerminal;
}
function terminalSnapshot(value:unknown):import('./contracts.js').ProjectTerminalSnapshot {
 const row=record(value),runtime=record(row.runtime);const terminal=terminalResource(row.terminal);
 if(!['creating','running','dead','unavailable','exited'].includes(String(runtime.status))||typeof runtime.operationId!=='string')throw Error('Invalid Project Terminal state');
 if(runtime.target){const target=record(runtime.target);if(typeof target.sessionId!=='string'||typeof target.sessionName!=='string'||typeof target.windowId!=='string'||typeof target.paneId!=='string')throw Error('Invalid Project Terminal target');}
 return {terminal,runtime:runtime as unknown as import('./contracts.js').ProjectTerminalSnapshot['runtime']};
}
const terminalsPath=(projectId:string,id?:string)=>`/api/projects/${encodeURIComponent(projectId)}/terminals${id===undefined?'':'/'+encodeURIComponent(id)}`;
export async function listProjectTerminals(projectId: string, read?: 'fresh') {
  const value = await requestJson(terminalsPath(projectId) + (read === 'fresh' ? '?fresh=1' : ''));
  if (!Array.isArray(value)) throw Error('Invalid Project Terminal list');
  return value.map(terminalSnapshot);
}
export async function getProjectTerminal(
  projectId: string, id: string, read?: RuntimeRead<ProjectTerminalSnapshot>, include?: 'selection',
): Promise<ProjectTerminalSnapshot & {project?: Project}> {
  const {state, metadata} = await readRuntime(terminalsPath(projectId, id), row => {
    const state = terminalSnapshot(row);
    if (!include) return {state};
    const p = 'project' in row ? project(row.project) : undefined;
    if ((p && p.id !== projectId) || state.terminal.projectId !== projectId || state.terminal.id !== id)
      throw Error('Invalid Terminal selection');
    return {state, metadata: p};
  }, read, include);
  return metadata ? {...state, project: metadata} : state;
}
export async function createProjectTerminal(projectId:string,input:{name?:string;cwd?:string;cmd?:string;history?:AgentHistoryRef;requestId:string}){return terminalSnapshot(await requestJson(terminalsPath(projectId),json('POST',input)));}
export async function renameProjectTerminal(projectId:string,id:string,name:string,expectedVersion:number,description?:string){return terminalResource(await requestJson(terminalsPath(projectId,id),json('PATCH',{name,expectedVersion,...(description===undefined?{}:{description})})));}
export async function closeProjectTerminal(projectId:string,id:string,expectedVersion:number){await requestJson(terminalsPath(projectId,id),json('DELETE',{expectedVersion}));}

export async function listProjectTerminalCandidates(projectId:string):Promise<import('./contracts.js').ProjectTerminalCandidate[]> {
 const value=await requestJson(`/api/projects/${encodeURIComponent(projectId)}/terminal-candidates`);
 if(!Array.isArray(value))throw Error('Invalid Project Terminal candidate list');
 return value.map(value=>{const row=record(value);
  if(typeof row.paneId!=='string'||!/^%\d+$/.test(row.paneId)||typeof row.sourceToken!=='string'||!row.sourceToken
   ||typeof row.sessionName!=='string'||typeof row.windowName!=='string'||typeof row.currentCommand!=='string'
   ||!Number.isSafeInteger(row.windowIndex)||(row.windowIndex as number)<0||!Number.isSafeInteger(row.paneIndex)||(row.paneIndex as number)<0)throw Error('Invalid Project Terminal candidate');
  return row as unknown as import('./contracts.js').ProjectTerminalCandidate;
 });
}
export async function adoptProjectTerminal(projectId:string,input:{paneId:string;sourceToken:string;requestId:string}):Promise<import('./contracts.js').ProjectTerminalSnapshot> {
 const snapshot=terminalSnapshot(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/adopt-terminal`,{...json('POST',input),timeoutMs:15000}));
 if(snapshot.terminal.projectId!==projectId)throw Error('Invalid Project Terminal response');
 return snapshot;
}

function projectTask(value: unknown): import('./contracts.js').ProjectTaskRecord {
  const row = record(value);
  if (typeof row.id !== 'string' || typeof row.projectId !== 'string' || typeof row.description !== 'string'
    || typeof row.title !== 'string' || !['feature','bug','task'].includes(String(row.type))
    || !['ready','in-progress','in-review','completed','archived'].includes(String(row.status))
    || !(row.assigneeRoleId === null || typeof row.assigneeRoleId === 'string')
    || typeof row.result !== 'string' || typeof row.returnReason !== 'string' || typeof row.progressNote !== 'string'
    || !Number.isSafeInteger(row.version) || (row.version as number) < 1
    || typeof row.createdAt !== 'string' || typeof row.updatedAt !== 'string') throw new Error('Invalid Project Task response');
  if(row.needsContinuation!==undefined && typeof row.needsContinuation!=='boolean')throw new Error('Invalid task continuation response');
  if(row.execution!==undefined){const execution=record(row.execution);if(typeof execution.id!=='string' || typeof execution.roleId!=='string' || !['queued','dispatching','accepted','unknown','rejected','canceled'].includes(String(execution.phase)) || (execution.reason!==undefined && typeof execution.reason!=='string'))throw new Error('Invalid Project Task execution response');}
  return row as unknown as import('./contracts.js').ProjectTaskRecord;
}
const projectTasksPath = (projectId: string, taskId?: string): string => `/api/projects/${encodeURIComponent(projectId)}/tasks${taskId === undefined ? '' : '/'+encodeURIComponent(taskId)}`;
export async function listProjectTasks(projectId: string) {
  const value = await requestJson(projectTasksPath(projectId),{timeoutMs:8000});
  if (!Array.isArray(value)) throw new Error('Invalid Project Task list');
  return value.map(projectTask);
}
export const getProjectTask = async (projectId: string, taskId: string) => projectTask(await requestJson(projectTasksPath(projectId,taskId),{timeoutMs:8000}));
export const createProjectTask = async (projectId: string, input: import('./contracts.js').ProjectTaskInput) => projectTask(await requestJson(projectTasksPath(projectId),{...json('POST',input),timeoutMs:8000}));
export const updateProjectTask = async (projectId: string, taskId: string, input: import('./contracts.js').ProjectTaskUpdateInput, expectedVersion: number) => projectTask(await requestJson(projectTasksPath(projectId,taskId),{...json('PATCH',{...input,expectedVersion}),timeoutMs:8000}));
export const deleteProjectTask = async (projectId: string, taskId: string, expectedVersion: number): Promise<void> => {await requestJson(projectTasksPath(projectId,taskId),{...json('DELETE',{expectedVersion}),timeoutMs:8000});};
export const applyProjectTaskAction = async (projectId: string, taskId: string, action: import('./contracts.js').ProjectTaskAction, expectedVersion: number, payload?: {result?: string; reason?: string;requestId?:string}) => projectTask(await requestJson(`${projectTasksPath(projectId,taskId)}/actions`,{...json('POST',{action,expectedVersion,...payload}),timeoutMs:8000}));
