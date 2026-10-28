import {AgentLaunchNotCreatedError} from '../agent-runtime/cliLaunch.js';
import { randomUUID } from 'node:crypto';
import type { AgentCliLaunchAdapterV1, PreparedAgentLaunch } from '../agent-runtime/cliLaunch.js';
import type { AgentRunLease, AgentRunRef } from '../agent-runtime/run.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import { createProjectAgentLaunchStore } from './agentLaunchStore.js';
import type { OwnedAgentTarget, ProjectAgentLaunchIntent } from './agentLaunchStore.js';
import type { ProjectTaskRuntime } from './runtime.js';
import { ProjectTaskError, requireExpectedVersion, requireTrimmedString } from './schema.js';
export type CarrierObservation = {kind: 'owned'; target: OwnedAgentTarget; dead?: boolean} | {kind: 'missing'} | {kind: 'unknown'} | {kind: 'mismatch'};
export interface ProjectAgentCarrier {
 read(intent: ProjectAgentLaunchIntent): Promise<CarrierObservation>;
 destroy(intent: ProjectAgentLaunchIntent, beforeDestroy: () => Promise<void>): Promise<CarrierObservation>;
 create(intent: ProjectAgentLaunchIntent, launch: PreparedAgentLaunch, beforeCreate?: () => Promise<void>): Promise<CarrierObservation>;
}
export interface ProjectAgentRuntimeState {
 status: 'stopped' | 'starting' | 'running' | 'unavailable' | 'interrupted';
 canStart: boolean; operationId?: string; agentId: string; roleVersion: number;
 target?: OwnedAgentTarget; run?: AgentRunRef; continuity: 'new' | 'existing';
 carrierDead?: boolean;
 error?: 'launch-unsupported' | 'launch-unknown' | 'identity-mismatch' | 'process-unavailable';
}
export function createProjectAgentLaunchService(options: {
 runtime: ProjectTaskRuntime; carrier: ProjectAgentCarrier;
 lock: {withLock<T>(owner: {operationId: string}, fn: ()=>Promise<T>): Promise<T>};
 launchFor(agentId: string): AgentCliLaunchAdapterV1 | null;
 currentRun(paneId: string): AgentRunLease | null;
}) {
 const store=()=>createProjectAgentLaunchStore(options.runtime.requireDatabase(),()=>options.runtime.successfulWrite());
 const pending=new Map<string,Promise<unknown>>();
 async function serial<T>(id: string, fn:()=>Promise<T>): Promise<T> {
  const before=pending.get(id);const promise=(async()=>{await before?.catch(()=>{});return fn()})();pending.set(id,promise);
  try{return await promise}finally{if(pending.get(id)===promise)pending.delete(id)}
 }
 async function config(projectId: string,roleId: string) {
  const source=options.runtime.requireStore();const role=await source.getProjectAgent(projectId,roleId);const project=await source.getProject(projectId);
  if(project.archivedAt)throw new ProjectTaskError('PROJECT_NOT_FOUND',404,'Project is archived');
  return {role,project};
 }
 async function reconcile(intent: ProjectAgentLaunchIntent, persist: boolean): Promise<ProjectAgentRuntimeState> {
  const base={operationId:intent.operationId,agentId:intent.agentId,roleVersion:intent.roleVersion,continuity:'existing' as const,canStart:false};
  let observed:CarrierObservation;try{observed=await options.carrier.read(intent)}catch{observed={kind:'unknown'}}
  if(observed.kind==='mismatch')return {...base,status:'interrupted',error:'identity-mismatch'};
  if(observed.kind==='unknown')return {...base,status:'unavailable',error:'launch-unknown'};
  if(observed.kind==='missing')return {...base,status:intent.target || intent.phase==='prepared'?'interrupted':'unavailable',canStart:!!intent.target || intent.phase==='prepared',...(intent.target || intent.phase==='prepared'?{}:{error:'launch-unknown' as const})};
  if(observed.dead)return {...base,status:'interrupted',canStart:true,target:observed.target,carrierDead:true};
  const target=observed.target;const lease=options.currentRun(target.paneId);
  if(lease && (lease.signal.aborted || lease.ref.agentId!==intent.agentId || !lease.process
    || (intent.process && (lease.process.pid!==intent.process.pid || lease.process.startedAt!==intent.process.startedAt || lease.process.tty!==intent.process.tty)))) {
   return {...base,status:'interrupted',error:'identity-mismatch'};
  }
  // Startup may briefly expose a read-only config probe. Only a Runtime-associated native session
  // proves the final Agent process; the owned runner identity still protects the carrier meanwhile.
  const running=lease?.ref.sessionId ? lease : null;
  if(persist && (!intent.target || (running?.process && !intent.process))) {
   const next={...intent,phase:'observed' as const,target,...(running?.process?{process:{...running.process}}:{})};
   store().put(next,intent.operationId);
  }
  return {...base,target,status:running?'running':'starting',...(running?{run:{...running.ref}}:{})};
 }
 function nextLaunchEligibility(state:ProjectAgentRuntimeState,role:{agentId:string;version:number}):ProjectAgentRuntimeState {
  if(!state.canStart)return state;
  const supported=!!options.launchFor(role.agentId);
  return {...state,agentId:role.agentId,roleVersion:role.version,canStart:supported,
   ...(!supported?{status:'unavailable' as const,error:'launch-unsupported' as const}:{})};
 }
 return {
  // undefined = ordinary terminal; null = known role whose current ownership cannot authorize delivery.
  async notificationLocation(paneId:string,sessionName:string) {
   // Pane IDs can be reused by unrelated sessions after a tmux restart. Locate the exact carrier
   // first; reconcile still requires its owner, epoch and pane identity before authorizing delivery.
   const intent=store().list().find(row=>row.sessionName===sessionName);
   if(!intent)return undefined;
   try {
    const {project,role}=await config(intent.projectId,intent.roleId);
    const state=await reconcile(intent,false);
    if(!state.target || state.target.paneId!==paneId || state.target.sessionName!==sessionName)return null;
    return {projectId:project.id,roleId:role.id,projectName:project.name,roleName:role.name};
   }catch{return null}
  },
  async roster(projectIds: readonly string[]) {
   const result: Array<{paneId:string;sessionName:string;projectAgent:{projectId:string;roleId:string;projectName:string;roleName:string}}> = [];
   const source=options.runtime.requireStore();
   const projects=await source.listProjects({archived:false});
   for(const project of projects.filter(project=>projectIds.includes(project.id))) {
    const roles=await source.listProjectAgents(project.id);
    for(const role of roles) {
     const intent=store().get(role.id);if(!intent)continue;
     const state=await reconcile(intent,false);if(!state.target)continue;
     result.push({paneId:state.target.paneId,sessionName:state.target.sessionName,
      projectAgent:{projectId:project.id,roleId:role.id,projectName:project.name,roleName:role.name}});
    }
   }
   return result;
  },
  async read(projectId:string,roleId:string):Promise<ProjectAgentRuntimeState>{
   const {role}=await config(projectId,roleId);const intent=store().get(roleId);
   if(intent){
    if(pending.has(roleId) && intent.phase==='prepared')return {status:'starting',canStart:false,operationId:intent.operationId,agentId:intent.agentId,roleVersion:intent.roleVersion,continuity:'new'};
    return nextLaunchEligibility(await reconcile(intent,false),role);
   }
   const supported=!!options.launchFor(role.agentId);
   return {status:supported?'stopped':'unavailable',canStart:supported,agentId:role.agentId,roleVersion:role.version,continuity:'new',...(supported?{}:{error:'launch-unsupported' as const})};
  },
  async remove(projectId:string,roleId:string,input:Record<string,unknown>):Promise<void>{
   const expectedVersion=requireExpectedVersion(input.expectedVersion,'PROJECT_AGENT_VALIDATION');
   return serial(roleId,()=>options.lock.withLock({operationId:`project-agent-${roleId}`},async()=>{
    const check=async()=>{
     assertRequestAuthority();const {role}=await config(projectId,roleId);assertRequestAuthority();
     if(role.version!==expectedVersion)throw new ProjectTaskError('VERSION_CONFLICT',409,'Agent role changed; refresh before deleting');
    };
    await check();assertRequestAuthority();
    const intent=store().get(roleId);
    if(intent){
     const checkRun=()=>{
      const paneId=intent.target?.paneId;if(!paneId)return;
      const lease=options.currentRun(paneId);
      if(lease && (lease.signal.aborted || lease.ref.agentId!==intent.agentId || !lease.process
       || (intent.process && (lease.process.pid!==intent.process.pid || lease.process.startedAt!==intent.process.startedAt || lease.process.tty!==intent.process.tty))))
       throw new ProjectTaskError('PROJECT_AGENT_IDENTITY_MISMATCH',409,'Agent process identity changed; refresh before deleting');
     };
     let observed=await options.carrier.read(intent);assertRequestAuthority();
     if(observed.kind==='owned'){
      intent.target=observed.target;checkRun();
      // Freeze even a recovered create response before any destruction. Preserve it on unknown stop.
      const pinned={...intent,target:observed.target};
      store().put(pinned,intent.operationId);
      observed=await options.carrier.destroy(pinned,async()=>{await check();assertRequestAuthority();checkRun();});assertRequestAuthority();
     }
     if(observed.kind==='mismatch')throw new ProjectTaskError('PROJECT_AGENT_IDENTITY_MISMATCH',409,'Agent terminal identity changed; refresh its status before deleting');
     if(observed.kind!=='missing' || (!intent.target && intent.phase==='dispatched')){
      // A never-observed dispatched create can still be in flight outside this server after a crash.
      throw new ProjectTaskError('PROJECT_AGENT_STOP_UNCONFIRMED',409,'Agent stop could not be confirmed; configuration is kept. Retry reading its status');
     }
    }
    await check();assertRequestAuthority();
    await options.runtime.requireStore().deleteProjectAgent(projectId,roleId,expectedVersion);
   }));
  },
  async start(projectId:string,roleId:string,input:Record<string,unknown>):Promise<ProjectAgentRuntimeState>{
   const expectedVersion=requireExpectedVersion(input.expectedVersion,'PROJECT_AGENT_VALIDATION');
   const requestId=requireTrimmedString(input.requestId,'requestId',128,'PROJECT_AGENT_VALIDATION');
   return serial(roleId,()=>options.lock.withLock({operationId:`project-agent-${roleId}`},async()=>{
    assertRequestAuthority();const {role,project}=await config(projectId,roleId);assertRequestAuthority();
    let previous=store().get(roleId);
    if(previous){const state=nextLaunchEligibility(await reconcile(previous,true),role);assertRequestAuthority();if(!state.canStart || previous.requestId===requestId)return state;previous=store().get(roleId)}
    if(role.version!==expectedVersion)throw new ProjectTaskError('VERSION_CONFLICT',409,'Agent role changed; refresh before starting');
    const launch=options.launchFor(role.agentId);
    if(!launch)return {status:'unavailable',canStart:false,agentId:role.agentId,roleVersion:role.version,continuity:'new',error:'launch-unsupported'};
    const operationId=randomUUID();const intent:ProjectAgentLaunchIntent={roleId,operationId,requestId,ownerToken:randomUUID(),agentId:role.agentId,roleVersion:role.version,cwd:project.rootPath,instructions:`${role.name}\n\n${role.responsibilities}`,sessionName:`hm-a-${operationId}`,phase:'prepared'};
    store().put(intent,previous?.operationId??null);
    let prepared:PreparedAgentLaunch;
    try{prepared=await launch.prepare({cwd:intent.cwd,instructions:intent.instructions},new AbortController().signal)}catch{
     return {status:'unavailable',canStart:true,operationId,agentId:role.agentId,roleVersion:role.version,continuity:'new',error:'process-unavailable'};
    }
    assertRequestAuthority();const fresh=await config(projectId,roleId);assertRequestAuthority();
    if(fresh.role.version!==expectedVersion)throw new ProjectTaskError('VERSION_CONFLICT',409,'Agent role changed; refresh before starting');
    intent.phase='dispatched';store().put(intent,operationId);
    try{await options.carrier.create(intent,prepared,async()=>{
     assertRequestAuthority();const checked=await config(projectId,roleId);assertRequestAuthority();
     if(checked.role.version!==expectedVersion)throw new ProjectTaskError('VERSION_CONFLICT',409,'Agent role changed; refresh before starting');
    })}catch(error){
     assertRequestAuthority();
     if(error instanceof ProjectTaskError){intent.phase='prepared';if(store().get(roleId)?.operationId===operationId)store().put(intent,operationId);throw error;}
     if(error instanceof AgentLaunchNotCreatedError){intent.phase='prepared';store().put(intent,operationId);
      return {status:'unavailable',canStart:true,operationId,agentId:role.agentId,roleVersion:role.version,continuity:'new',error:'process-unavailable'};
     }
     // Unknown outcome must be reconciled; never blindly replay create.
    }
    const state=await reconcile(intent,true);return {...state,continuity:'new'};
   }));
  },
 };
}
export type ProjectAgentLaunchService=ReturnType<typeof createProjectAgentLaunchService>;
