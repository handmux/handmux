import {randomUUID} from 'node:crypto';
import type {AgentRuntime} from '../agent-runtime/runtime.js';
import type {AgentRunLease} from '../agent-runtime/run.js';
import type {ConversationSubmitReceipt} from '../agent-runtime/conversationTypes.js';
import type {ProjectTaskRuntime} from './runtime.js';
import {ConversationContractError} from '../agent-runtime/conversation.js';
import type {ProjectAgentLaunchIntent} from './agentLaunchStore.js';
import type {ProjectAgentDeliveryTarget, ProjectAgentLaunchService} from './agentLaunch.js';
import {ProjectTaskError,requireExpectedVersion,requireTrimmedString} from './schema.js';
import type {ProjectTaskExecutionSummary} from './schema.js';
interface Execution extends ProjectTaskExecutionSummary {
 kind?:'start'|'continue';description?:string;returnReason?:string;
 taskId:string; projectId:string; requestId:string; text:string;closedAt?:string;
 agentId?:string; sessionId?:string; paneId?:string; runId?:string; operationId?:string;runtimeId?:string;authority?:ProjectAgentLaunchIntent;process?:NonNullable<AgentRunLease['process']>;
}
const prefix='project-task:';
export function createProjectTaskExecutionService(options:{runtime:ProjectTaskRuntime;agentLaunch:ProjectAgentLaunchService;agentRuntime:AgentRuntime}) {
 const instanceId=randomUUID();
 const db=()=>options.runtime.requireDatabase();
 const core=()=>options.agentRuntime.conversation;
 const get=(id:string):Execution|null=>{const row=db().prepare('SELECT record_json FROM project_task_executions WHERE id=?').get(id);return row?JSON.parse(String(row.record_json)):null;};
 const rows=(where:string,...bindings:string[])=>db().prepare('SELECT record_json FROM project_task_executions WHERE '+where).all(...bindings).map(row=>JSON.parse(String(row.record_json)) as Execution);
 function save(value:Execution,insert=false,expectedVersion?:number) {
  db().exec('BEGIN IMMEDIATE');
  try {
   if(insert){const task=db().prepare('SELECT version,archived_at,status,assignee_role_id,continuation_pending FROM tasks WHERE id=?').get(value.taskId);if(!task || task.version!==expectedVersion || task.archived_at || (value.kind==='continue' ? task.status!=='in-progress' || task.continuation_pending!==1 : task.status!=='ready') || task.assignee_role_id!==value.roleId)throw new ProjectTaskError('VERSION_CONFLICT',409,'Task changed; refresh before starting');}
   if(insert)db().prepare('INSERT INTO project_task_executions(id,task_id,project_id,role_id,request_id,phase,record_json) VALUES(?,?,?,?,?,?,?)').run(value.id,value.taskId,value.projectId,value.roleId,value.requestId,value.phase,JSON.stringify(value));
   if(insert)db().prepare('INSERT INTO project_task_execution_requests(task_id,request_id,execution_id) VALUES(?,?,?)').run(value.taskId,value.requestId,value.id);
   else db().prepare('UPDATE project_task_executions SET phase=?,record_json=? WHERE id=?').run(value.phase,JSON.stringify(value),value.id);
   db().prepare('UPDATE tasks SET version=version+1,updated_at=?,continuation_pending=CASE WHEN ?=\'accepted\' THEN 0 ELSE continuation_pending END,status=CASE WHEN ?=\'accepted\' AND status=\'ready\' THEN \'in-progress\' ELSE status END WHERE id=?').run(new Date().toISOString(),value.phase,value.phase,value.taskId);
   db().prepare(`INSERT INTO task_events(id,task_id,type,actor,task_version,brief_version,payload_json,created_at)
    SELECT ?,id,'task.updated','system',version,brief_version,?,updated_at FROM tasks WHERE id=?`).run(randomUUID(),JSON.stringify({executionId:value.id,phase:value.phase}),value.taskId);
   db().exec('COMMIT'); options.runtime.successfulWrite();
  }catch(error){try{db().exec('ROLLBACK')}catch{}throw error;}
 }
 function project(value:Execution,receipt:ConversationSubmitReceipt|null) {
  const current=get(value.id);
  if(!current || current.closedAt || current.phase==='canceled' || current.phase==='accepted')return;
  value=current;
  // Missing bounded Core evidence is never proof that the instruction was not written.
  const phase:Execution['phase']=receipt?.submission?.state==='dispatching'?'dispatching':receipt?.submission?.state==='queued'?'queued'
   :receipt?.status==='accepted' && !receipt.submission?'accepted':receipt?.status==='rejected' && receipt.nativeMutation===false?'rejected':'unknown';
  const reason=receipt?.reason ?? (phase==='unknown'?'delivery_unconfirmed':undefined);
  if(value.phase!==phase || value.reason!==reason){const next={...value,phase};delete next.reason;if(reason)next.reason=reason;save(next);}
 }
 async function reconcile(value:Execution) {
  if(!['queued','dispatching','unknown'].includes(value.phase))return;
  project(value,value.agentId && value.sessionId ? core()?.sourceReceipt({agentId:value.agentId,sessionId:value.sessionId},prefix+value.id)??null:null);
 }
 const pending=new Map<string,Promise<unknown>>();
 async function serial<T>(id:string,fn:()=>Promise<T>):Promise<T>{const before=pending.get(id);const work=(async()=>{await before?.catch(()=>{});return fn()})();pending.set(id,work);try{return await work}finally{if(pending.get(id)===work)pending.delete(id)}}
 async function valid(value:Execution,lease:AgentRunLease,text:string) {
  if((value.runtimeId===instanceId && value.runId!==lease.ref.runId) || value.text!==text
   || !['queued','dispatching'].includes(value.phase) || value.agentId!==lease.ref.agentId
   || value.sessionId!==lease.ref.sessionId || value.paneId!==lease.ref.paneId
   || !value.process || !lease.process || value.process.pid!==lease.process.pid
   || value.process.startedAt!==lease.process.startedAt || value.process.tty!==lease.process.tty)return false;
  let target:ProjectAgentDeliveryTarget|null;
  try {
   target=await options.agentLaunch.deliveryTarget(value.projectId,value.roleId,{requireReadable:true});
  } catch(error) {
   if(error instanceof ProjectTaskError && (error.code==='PROJECT_NOT_FOUND' || error.code==='PROJECT_AGENT_NOT_FOUND'))return false;
   throw error;
  }
  if(target?.lease!==lease || target.operationId!==value.operationId)return false;
  const latest=get(value.id);
  const task=db().prepare('SELECT archived_at,status,assignee_role_id,objective,return_reason,continuation_pending FROM tasks WHERE id=? AND project_id=?').get(value.taskId,value.projectId);
  if(!latest || !['queued','dispatching'].includes(latest.phase) || !task || task.archived_at
   || !['ready','in-progress'].includes(String(task.status)) || task.assignee_role_id!==value.roleId
   || task.objective!==(value.description??value.text)
   || (value.kind==='continue' && (task.return_reason!==value.returnReason || task.continuation_pending!==1)))return false;
  if(latest.runtimeId!==instanceId)save({...latest,runtimeId:instanceId,runId:lease.ref.runId});
  return true;
 }
 core()?.registerSource(prefix,{
  validate:async(lease,id,text)=>{const value=get(id.slice(prefix.length));return !!value && await valid(value,lease,text);},
  cancel:(session,id)=>{const value=get(id.slice(prefix.length));if(!value || value.agentId!==session.agentId || value.sessionId!==session.sessionId)throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Task message identity changed; refresh before canceling');if(value.phase==='canceled')return;const next={...value,phase:'canceled' as const};delete next.reason;save(next);},
 });
 async function executeAttempt(projectId:string,taskId:string,input:Record<string,unknown>,kind:'start'|'continue'){return serial(taskId,async()=>{
   const requestId=requireTrimmedString(input.requestId,'requestId',128,'TASK_VALIDATION');
   const task=await options.runtime.requireStore().getProjectTask(projectId,taskId);
   const history=rows('task_id=? AND project_id=?',taskId,projectId);
   const request=db().prepare('SELECT execution_id FROM project_task_execution_requests WHERE task_id=? AND request_id=?').get(taskId,requestId);
   // Both the same request and another browser's duplicate resolve before the stale version check.
   const existing=(request?history.find(row=>row.id===request.execution_id):undefined)??history.find(row=>!row.closedAt && ['queued','dispatching','unknown','accepted'].includes(row.phase));
   if(existing){if(!request){db().prepare('INSERT INTO project_task_execution_requests(task_id,request_id,execution_id) VALUES(?,?,?)').run(taskId,requestId,existing.id);options.runtime.successfulWrite();}await reconcile(existing);return options.runtime.requireStore().getProjectTask(projectId,taskId);}
   if(task.version!==requireExpectedVersion(input.expectedVersion,'TASK_VALIDATION'))throw new ProjectTaskError('VERSION_CONFLICT',409,'Task changed; reload before starting');
   if((kind==='start' ? task.status!=='ready' : task.status!=='in-progress' || !task.needsContinuation || !task.returnReason.trim()) || !task.assigneeRoleId)throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Assign an Agent and use the explicit action for the current task state');
   const roleId=task.assigneeRoleId;
   return options.agentLaunch.withDeliveryTarget(projectId,roleId,async target=>{
   const lease=target?.lease;
   if(!lease || !core())throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Open the assigned Agent and check its current conversation before starting');
   await options.agentRuntime.scheduledTarget(lease.ref);
   const fresh=await options.runtime.requireStore().getProjectTask(projectId,taskId);
   if(fresh.version!==task.version)throw new ProjectTaskError('VERSION_CONFLICT',409,'Task changed; reload before starting');
   const value:Execution={id:randomUUID(),taskId,projectId,roleId,requestId,kind,description:task.description,...(kind==='continue'?{returnReason:task.returnReason}:{}),text:kind==='continue'?`${task.description}\n\nRequested changes:\n${task.returnReason}`:task.description,phase:'dispatching',
    agentId:lease.ref.agentId,sessionId:lease.ref.sessionId!,paneId:lease.ref.paneId,runId:lease.ref.runId,operationId:target!.operationId,authority:target!.authority,runtimeId:instanceId,process:{...lease.process!}};
   // SQLite and the Core ledger are separate stores. A crash after this durable claim is unknown,
   // never an authorization to submit a second instruction or choose another native session.
   save(value,true,task.version);
   try {project(value,await core()!.send(lease,{clientRequestId:prefix+value.id,text:value.text,delivery:'prompt'}));}
   catch {project(value,null);}
   return options.runtime.requireStore().getProjectTask(projectId,taskId);
   });
  });}
 const service={
  async refresh(projectId:string){for(const value of rows("project_id=? AND phase IN ('queued','dispatching','unknown')",projectId))await reconcile(value);},
  async cancelPending(projectId:string,taskId:string,expectedVersion:unknown){return serial(taskId,async()=>{
   const task=await options.runtime.requireStore().getProjectTask(projectId,taskId);
   if(task.version!==requireExpectedVersion(expectedVersion,'TASK_VALIDATION'))throw new ProjectTaskError('VERSION_CONFLICT',409,'Task changed; refresh before canceling');
   if(task.execution && ['queued','dispatching','unknown'].includes(task.execution.phase)) {
    const value=get(task.execution.id)!;
    if(!value.agentId || !value.sessionId || !await core()?.cancelSourceSubmission({agentId:value.agentId,sessionId:value.sessionId},prefix+value.id)) {
     await reconcile(value);
     throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'The instruction may already be sending; inspect the original conversation before canceling');
    }
   }
   return options.runtime.requireStore().getProjectTask(projectId,taskId);
  });},
  start:(projectId:string,taskId:string,input:Record<string,unknown>)=>executeAttempt(projectId,taskId,input,'start'),
  continue:(projectId:string,taskId:string,input:Record<string,unknown>)=>executeAttempt(projectId,taskId,input,'continue'),
  async reviewAction(projectId:string,taskId:string,input:Record<string,unknown>){return serial(taskId,async()=>{
   const task=await options.runtime.requireStore().getProjectTask(projectId,taskId);
   if(!task.execution)return options.runtime.requireStore().applyProjectTaskAction(projectId,taskId,input);
   const value=get(task.execution.id)!;await reconcile(value);
   const latest=get(value.id)!;
   const {agentId,sessionId,paneId,runId,operationId,process,roleId}=latest;
   const conversation=core();
   if(latest.phase!=='accepted' || !conversation || !agentId || !sessionId || !paneId || !runId || !operationId || !process)
    throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Confirm the original delivery before submitting review');
   // An intact older record can recover only its identical existing owned operation. Missing
   // historical authority after role removal is unknown, never a guessed stopped process.
   const authority=latest.authority ?? (await options.agentLaunch.deliveryTarget(projectId,roleId))?.authority;
   if(!authority || authority.roleId!==roleId || authority.operationId!==operationId || authority.agentId!==agentId
    || authority.target?.paneId!==paneId || authority.nativeSession?.sessionId!==sessionId
    || authority.nativeSession.agentId!==agentId || authority.nativeSession.operationId!==operationId
    || authority.process?.pid!==process.pid || authority.process.startedAt!==process.startedAt || authority.process.tty!==process.tty)
    throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'The original execution identity is unavailable; keep its history and inspect the original Agent');
   const ref={agentId,sessionId,paneId,runId};
   const commit=()=>{
    const current=get(latest.id);
    if(!current || current.closedAt || current.phase!=='accepted')throw new ProjectTaskError('VERSION_CONFLICT',409,'Task execution changed; reload before review');
    // The store's expectedVersion check and write execute synchronously inside the Core writer.
    return options.runtime.requireStore().applyProjectTaskAction(projectId,taskId,{...input,executionReviewId:latest.id});
   };
   try{return await options.agentLaunch.withExecutionTarget(authority,async lease=>{
    if(!lease){
     if(!await options.agentRuntime.confirmExecutionStopped(ref,process))throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'The original process has not been confirmed stopped; inspect its conversation before review');
     return conversation.withQuiescentSession({agentId,sessionId},()=>{
      if(options.agentRuntime.activeRuns().some(run=>run.agentId===agentId && run.sessionId===sessionId)
        || options.agentRuntime.interaction?.hasPendingRun(ref))throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'The original session still has activity or an unresolved interaction');
     },commit);
    }
    const hub=options.agentRuntime.interactionLive;
    if(!hub)throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Native interaction status is unavailable; inspect the Agent before review');
    // Opening observation may wait. Acquire it before the final Core writer check, then read the
    // hub's current checkpoint (not the subscription's frozen initial copy) at the commit edge.
    const observation=await hub.subscribe(lease);
    try{return await conversation.withConcludedRun(lease,async()=>await options.agentLaunch.executionTarget(authority)===lease,()=>{
     const checkpoint=hub.currentCheckpoint(lease);
     if(!checkpoint || checkpoint.pending.length)throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Resolve the pending native interaction in the conversation before review');
    },commit);}finally{observation.close();}
   });}catch(error){
    if(error instanceof ConversationContractError)throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Wait for the original conversation to finish and confirm pending delivery before review');
    throw error;
   }
  });},
 };
 options.agentRuntime.conversationMaintenance=async()=>{
  for(const value of rows("phase IN ('queued','dispatching','unknown')"))await reconcile(value);
  // If SQLite committed cancellation but saving the Core removal failed, this only finishes that
  // already-authorized removal. Source validation has blocked dispatch since the SQLite commit.
  for(const value of rows("phase='canceled'"))if(value.agentId && value.sessionId && core()?.sourceReceipt({agentId:value.agentId,sessionId:value.sessionId},prefix+value.id)?.submission?.state==='queued')
   await core()!.cancelSourceSubmission({agentId:value.agentId,sessionId:value.sessionId},prefix+value.id);
 };
 return service;
}
export type ProjectTaskExecutionService=ReturnType<typeof createProjectTaskExecutionService>;
