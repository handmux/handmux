import { historySelection, invalidHistory, type AgentHistory, type AgentHistorySelection, type VerifiedHistoryEntry } from '../agent-runtime/agentHistory.js';
import type { ProjectTerminalRuntime } from './terminalRuntime.js';
import type { ProjectCarrierRead } from '../agent-runtime/ownedProjectTmux.js';
import type {PaneAdoption} from '../agent-runtime/adoptPane.js';
import {AgentLaunchNotCreatedError} from '../agent-runtime/cliLaunch.js';
import {createAgentAdoption, type ProbeGeneration} from './agentAdoption.js';
import { randomUUID } from 'node:crypto';
import type { AgentCliLaunchAdapterV1, PreparedAgentLaunch, ReadLaunchEnvironment } from '../agent-runtime/cliLaunch.js';
import type { AgentRunLease, AgentRunRef } from '../agent-runtime/run.js';
import type { ConversationService } from '../agent-runtime/conversation.js';
import { waitForPaneProcessesToExit } from '../agent-runtime/tmuxRuntime.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import { createProjectAgentLaunchStore } from './agentLaunchStore.js';
import type { AdoptionSource, OwnedAgentTarget, ProjectAgentLaunchIntent } from './agentLaunchStore.js';
import type { ProjectTaskRuntime } from './runtime.js';
import { type ProjectAgentRole, ProjectTaskError, requireExpectedVersion, requireTrimmedString } from './schema.js';
import { liveResourceStatus, resourceActivityAt, type ProjectResourceStatus, type ReadResourceInbox } from './resourceStatus.js';
export type CarrierObservation = {kind: 'owned'; target: OwnedAgentTarget; dead?: boolean; activityAt?: number; paneTty?: string} | {kind: 'missing'; reason?: 'epoch-changed'} | {kind: 'unknown'} | {kind: 'mismatch'};
export interface ProjectAgentCarrier {
 adoption?: PaneAdoption<ProjectAgentLaunchIntent>;
 readLaunchEnvironment?: ReadLaunchEnvironment;
 read(intent: ProjectAgentLaunchIntent, includeActivity?: boolean): Promise<CarrierObservation>;
 readMany?(intents: readonly ProjectAgentLaunchIntent[], options?: ProjectCarrierRead): Promise<CarrierObservation[]>;
 destroy(intent: ProjectAgentLaunchIntent, beforeDestroy: () => Promise<void>, liveOnly?:boolean): Promise<CarrierObservation>;
 create(intent: ProjectAgentLaunchIntent, launch: PreparedAgentLaunch, beforeCreate?: () => Promise<void>): Promise<CarrierObservation>;
}
export interface ProjectAgentRuntimeState {
 status: 'stopped' | 'starting' | 'running' | 'unavailable' | 'interrupted';
 canStart: boolean; operationId?: string; agentId: string; roleVersion: number;
 target?: OwnedAgentTarget; run?: AgentRunRef; continuity: 'new' | 'existing';
 carrierDead?: boolean;
 canResume?: boolean;
 pendingHistory?: AgentHistorySelection;
 canStop?: boolean;
 neverStarted?: true;
 error?: 'launch-unsupported' | 'launch-unknown' | 'identity-mismatch' | 'process-unavailable';
}
export interface ProjectAgentDeliveryTarget {
 lease:AgentRunLease;operationId:string;authority:ProjectAgentLaunchIntent;
}
export function createProjectAgentLaunchService(options: {
 runtime: ProjectTaskRuntime; carrier: ProjectAgentCarrier; history?: AgentHistory;
 lock: {withLock<T>(owner: {operationId: string}, fn: ()=>Promise<T>): Promise<T>};
 launchFor(agentId: string): AgentCliLaunchAdapterV1 | null;
 currentRun(paneId: string): AgentRunLease | null;
 processGeneration?: ProbeGeneration;
 onProcessHandoff?:(paneId:string,result:'unverified'|'repaired'|'superseded')=>void;
 verifyForegroundProcess?:(source:Pick<AdoptionSource,'tty'>,process:NonNullable<AgentRunLease['process']>,pids?:Set<number>)=>Promise<boolean>;
 conversation?:Pick<ConversationService,'pauseSessionDelivery'>|null;
}) {
 const store=()=>createProjectAgentLaunchStore(options.runtime.requireDatabase(),()=>options.runtime.successfulWrite());
 const pending=new Map<string,Promise<unknown>>();
 // Failed metadata writes and unverified handoffs cannot authorize recovery.
 const blockedRecovery=new Set<string>();
 const sameProcess=(a:AgentRunLease['process'],b:AgentRunLease['process'])=>!!a && !!b
  && a.pid===b.pid && a.startedAt===b.startedAt && a.tty===b.tty;
 // Compare the evidence again after waiting for the role lock and after asynchronous verification.
 const sameHandoffSource=(a:ProjectAgentLaunchIntent,b:ProjectAgentLaunchIntent)=>
  a.ownerToken===b.ownerToken && a.mode===b.mode && sameProcess(a.process,b.process)
  && JSON.stringify(a.target)===JSON.stringify(b.target)
  && JSON.stringify(a.nativeSession)===JSON.stringify(b.nativeSession);
 const sessionForResume=(intent:ProjectAgentLaunchIntent)=>blockedRecovery.has(intent.operationId) ? undefined : intent.nativeSession;
 // A restarted tmux server can reuse the old pane number before Runtime retires its lease.
 const previousRun=(intent:ProjectAgentLaunchIntent,ref:AgentRunRef)=>!!intent.expectedSession && intent.nativeSession?.runId===ref.runId;
 const acceptsSession=(intent:ProjectAgentLaunchIntent,ref:AgentRunRef)=>!previousRun(intent,ref) &&
  (!intent.expectedSession || (ref.agentId===intent.expectedSession.agentId && ref.sessionId===intent.expectedSession.sessionId))
  && !(intent.excludedSession?.agentId===ref.agentId && intent.excludedSession.sessionId===ref.sessionId);
 // Call only with a fresh owned live target while holding role serial + workspace lock. This
 // synchronous handoff also covers associations whose callback timed out behind POST start.
 function persistSession(intent:ProjectAgentLaunchIntent,target:OwnedAgentTarget,lease:AgentRunLease,signal?:AbortSignal,verifiedHandoff=false):boolean {
  const ref={...lease.ref},process=lease.process && {...lease.process};
  const current=()=>!signal?.aborted && !lease.signal.aborted && options.currentRun(target.paneId)===lease
   && ref.paneId===target.paneId && lease.ref.runId===ref.runId && lease.ref.agentId===ref.agentId
   && lease.ref.sessionId===ref.sessionId && sameProcess(lease.process,process);
  if(!ref.sessionId || !process || !current())return false;
  const latest=store().get(intent.roleId);
  if(!latest || latest.operationId!==intent.operationId || latest.agentId!==ref.agentId
   || !acceptsSession(latest,ref))return false;
  if(verifiedHandoff){
   if(!sameHandoffSource(latest,intent))return false;
  }else if(latest.process && !sameProcess(latest.process,process))return false;
  if(!verifiedHandoff && latest.nativeSession?.operationId===intent.operationId && latest.nativeSession.runId===ref.runId
   && latest.nativeSession.sessionId===ref.sessionId)return true;
  const {expectedSession:_,excludedSession:__,historyRequestId:___,...confirmed}=latest;
  const next={...confirmed,phase:'observed' as const,target,process,
   nativeSession:{agentId:ref.agentId,sessionId:ref.sessionId,runId:ref.runId,operationId:intent.operationId,cwd:intent.cwd,instructions:intent.instructions,...(intent.nativeInstructions?{nativeInstructions:true as const}:{})}};
  // No await between the final cancellation/current-generation check and synchronous SQLite CAS.
  if(!current())return false;
  try{store().put(next,intent.operationId);blockedRecovery.delete(intent.operationId)}
  catch(error){blockedRecovery.add(intent.operationId);throw error}
  return true;
 }
 async function serial<T>(id: string, fn:()=>Promise<T>): Promise<T> {
  const before=pending.get(id);const promise=(async()=>{await before?.catch(()=>{});return fn()})();pending.set(id,promise);
  try{return await promise}finally{if(pending.get(id)===promise)pending.delete(id)}
 }
 async function config(projectId: string,roleId: string) {
  const source=options.runtime.requireStore();const role=await source.getProjectAgent(projectId,roleId);const project=await source.getProject(projectId);
  if(project.archivedAt)throw new ProjectTaskError('PROJECT_NOT_FOUND',404,'Project is archived');
  return {role,project};
 }
 function rememberObservedTarget(intent:ProjectAgentLaunchIntent,target:OwnedAgentTarget):void {
  assertRequestAuthority();
  const launches=store();
  const latest=launches.get(intent.roleId);
  if(!latest || latest.operationId!==intent.operationId)throw new Error('Project Agent launch changed');
  launches.put({...latest,phase:'observed',target},intent.operationId);
 }
 function restorable(intent:ProjectAgentLaunchIntent):boolean {
  const session=sessionForResume(intent);
  const adapter=session && options.launchFor(session.agentId);
  return !!adapter?.prepareResume;
 }
 // Old adoptions froze the tmux path before checking the native thread. Convert only those
 // explicit records under the role lock, never while observing or associating a running Agent.
 async function normalizeLegacyAdoption(intent:ProjectAgentLaunchIntent,signal:AbortSignal,allowAbsentServer:boolean){
  const saved=sessionForResume(intent);
  if(!saved || !(intent.nativeInstructions || saved.nativeInstructions))return intent;
  const resolve=options.launchFor(saved.agentId)?.resolveAdoptionCwd;
  const read=options.carrier.readLaunchEnvironment;
  let cwd:string;
  try{
   if(!resolve || !read)throw new Error('Native verification unavailable');
   cwd=await resolve({sessionId:saved.sessionId},signal,allowAbsentServer ? keys=>read(keys,{allowAbsentServer:true}) : read);
   signal.throwIfAborted();
  }catch{
   assertRequestAuthority();
   throw new ProjectTaskError('PROJECT_AGENT_RECOVERY_UNVERIFIED',409,'Could not verify the original conversation or its directory.');
  }
  assertRequestAuthority();
  const latest=store().get(intent.roleId);
  const current=latest && sessionForResume(latest);
  if(!latest || latest.operationId!==intent.operationId || !current || current.operationId!==saved.operationId
   || current.sessionId!==saved.sessionId || current.agentId!==saved.agentId || current.runId!==saved.runId)
   throw new ProjectTaskError('VERSION_CONFLICT',409,'Agent or conversation changed. Refresh its status.');
  const {nativeInstructions:_,...launch}=latest;
  const {nativeInstructions:__,...session}=current;
  // An explicit new launch can still hold the previous session as its fallback.
  const next={...launch,...(saved.operationId===latest.operationId?{cwd,instructions:''}:{}),nativeSession:{...session,cwd,instructions:''}};
  store().put(next,latest.operationId);
  return next;
 }
 function stoppableLease(intent:ProjectAgentLaunchIntent):AgentRunLease|null {
  if(!options.verifyForegroundProcess || !options.carrier.readLaunchEnvironment || !intent.target || !intent.process?.startedAt || !intent.process.tty
   || !options.launchFor(intent.agentId)?.verifyStopRecovery || !restorable(intent))return null;
  const lease=options.currentRun(intent.target.paneId);
  const saved=sessionForResume(intent);
  return lease && !lease.signal.aborted && sameProcess(lease.process,intent.process)
   && lease.ref.paneId===intent.target.paneId && lease.ref.agentId===intent.agentId && !!lease.ref.sessionId
   && saved?.operationId===intent.operationId && saved.agentId===lease.ref.agentId
   && saved.runId===lease.ref.runId && saved.sessionId===lease.ref.sessionId && acceptsSession(intent,lease.ref) ? lease : null;
 }
 function pendingTaskDelivery(roleId:string):boolean {
  return !!options.runtime.requireDatabase().prepare("SELECT id FROM project_task_executions WHERE role_id=? AND closed_at IS NULL AND phase IN ('queued','dispatching','unknown') LIMIT 1").get(roleId);
 }
 function observedLaunch(intent: ProjectAgentLaunchIntent): boolean {
  return !!(intent.target || intent.nativeSession || intent.missingWorkspaceTargets?.length || intent.previouslyStarted);
 }
 async function reconcile(intent: ProjectAgentLaunchIntent, persist: boolean, observation?:CarrierObservation): Promise<ProjectAgentRuntimeState> {
  const base={operationId:intent.operationId,agentId:intent.agentId,roleVersion:intent.roleVersion,continuity:'existing' as const,canStart:false};
  let observed:CarrierObservation;try{observed=observation??await options.carrier.read(intent)}catch{observed={kind:'unknown'}}
  if(observed.kind==='mismatch')return {...base,status:'interrupted',error:'identity-mismatch'};
  if(observed.kind==='unknown')return {...base,status:'unavailable',error:'launch-unknown'};
  if(observed.kind==='missing')return {...base,status:intent.target || intent.phase==='prepared'?'interrupted':'unavailable',canStart:!!intent.target || intent.phase==='prepared',...(intent.target || intent.phase==='prepared'?{}:{error:'launch-unknown' as const}),
   ...(intent.phase==='prepared' && !observedLaunch(intent)?{neverStarted:true as const}:{})};
  const target=observed.target;
  if(observed.dead){
   if(persist && !intent.target)rememberObservedTarget(intent,target);
   return {...base,status:'interrupted',canStart:true,target,carrierDead:true};
  }
  const current=options.currentRun(target.paneId);
  const lease=current && !previousRun(intent,current.ref) ? current : null;
  if (intent.adoption?.operationId===intent.operationId && intent.process && !sameProcess(lease?.process,intent.process)) {
   const status=await options.processGeneration?.(intent.process);
   if(status==='exited' || status==='replaced')return {...base,status:'interrupted',canStart:true,carrierDead:true,...(!lease?{target}:{})};
   if (!lease) return {...base,status:'unavailable',error:'process-unavailable'};
  }
  if(lease && (lease.signal.aborted || lease.ref.agentId!==intent.agentId || !lease.process
    || (intent.process && (lease.process.pid!==intent.process.pid || lease.process.startedAt!==intent.process.startedAt || lease.process.tty!==intent.process.tty)))) {
   return {...base,status:'interrupted',error:'identity-mismatch'};
  }
  // Startup may briefly expose a read-only config probe. Only a Runtime-associated native session
  // proves the final Agent process; the owned runner identity still protects the carrier meanwhile.
  const running=lease?.ref.sessionId ? lease : null;
  if(running && !acceptsSession(intent,running.ref))
   return {...base,status:'interrupted',error:'identity-mismatch'};
  if(persist && running) {
   if(!persistSession(intent,target,running))return {...base,status:'interrupted',error:'identity-mismatch'};
  } else if(persist && !intent.target) {
   rememberObservedTarget(intent,target);
  }
  // GET can only offer a stop backed by the current durable association. A lifecycle
  // callback may have revoked that association while the carrier read was pending.
  const latest=running && store().get(intent.roleId);
  const canStop=!!latest && latest.operationId===intent.operationId && stoppableLease(latest)===running;
  return {...base,target,status:running?'running':'starting',...(running?{run:{...running.ref}}:{}),...(canStop?{canStop:true}:{})};
 }
 function nextLaunchEligibility(state:ProjectAgentRuntimeState,role:{agentId:string;version:number},intent:ProjectAgentLaunchIntent):ProjectAgentRuntimeState {
  if(!state.canStart)return state;
  if(intent.historyRequestId){
   // A selected conversation is not a blank role. Even old clients must not auto-create a new one.
   const canResume=!!(intent.expectedSession && options.history && options.launchFor(intent.agentId)?.prepareResume);
   return {...state,roleVersion:role.version,canStart:false,canResume,...(intent.expectedSession?{pendingHistory:intent.expectedSession}:{}),
    ...(!canResume?{status:'unavailable' as const,error:'launch-unsupported' as const}:{})};
  }
  const supported=!!options.launchFor(role.agentId);
  const canResume=restorable(intent);
  return {...state,agentId:role.agentId,roleVersion:role.version,canStart:supported,
   canResume,
   ...(!supported?{status:'unavailable' as const,error:'launch-unsupported' as const}:{})};
 }
 async function deliveryTarget(projectId:string,roleId:string,{requireReadable=false}={}):Promise<ProjectAgentDeliveryTarget|null>{
   const {project}=await config(projectId,roleId); const intent=store().get(roleId);
   if(!intent || project.rootPath!==(intent.projectRoot??intent.cwd))return null;
   const observed=await options.carrier.read(intent);
   if(requireReadable && observed.kind==='unknown')throw new Error('Project Agent carrier could not be checked');
   if(observed.kind!=='owned' || observed.dead)return null;
   const lease=options.currentRun(observed.target.paneId);
   if(requireReadable && (!lease || !lease.ref.sessionId))throw new Error('Project Agent run is temporarily unavailable');
   if(!lease || lease.signal.aborted || !lease.ref.sessionId || lease.ref.agentId!==intent.agentId
    || !intent.process || !sameProcess(intent.process,lease.process) || !acceptsSession(intent,lease.ref)
    || intent.nativeSession?.sessionId!==lease.ref.sessionId || intent.nativeSession.operationId!==intent.operationId)return null;
   const fresh=await config(projectId,roleId);
   const current=store().get(roleId);
   if(!current || current.operationId!==intent.operationId || current.ownerToken!==intent.ownerToken
    || fresh.project.rootPath!==(intent.projectRoot??intent.cwd) || options.currentRun(observed.target.paneId)!==lease
    || lease.signal.aborted || current.nativeSession?.sessionId!==lease.ref.sessionId
    || current.nativeSession.runId!==lease.ref.runId || !sameProcess(current.process,lease.process))return null;
   return {lease,operationId:current.operationId,authority:structuredClone({...current,target:observed.target})};
  }
 async function executionTarget(authority:ProjectAgentLaunchIntent):Promise<AgentRunLease|null>{
  if(!authority.target || !authority.process || !authority.nativeSession || authority.nativeSession.operationId!==authority.operationId)return null;
  let observed:CarrierObservation;try{observed=await options.carrier.read(authority)}catch{return null;}
  if(observed.kind!=='owned' || observed.dead)return null;
  const lease=options.currentRun(observed.target.paneId);
  return lease && !lease.signal.aborted && lease.ref.agentId===authority.agentId
   && lease.ref.sessionId===authority.nativeSession.sessionId && sameProcess(lease.process,authority.process)?lease:null;
 }
 async function readSelection(projectId:string,roleId:string,fresh=false) {
  const {project,role}=await config(projectId,roleId);
  return {project,role,runtime:await readRoleRuntime(role,fresh)};
 }
 async function readRoleRuntime(role:ProjectAgentRole,fresh:boolean):Promise<ProjectAgentRuntimeState>{
   const roleId=role.id;
   const intent=store().get(roleId);
   if(intent){
    if(pending.has(roleId) && intent.phase==='prepared')return {status:'starting',canStart:false,operationId:intent.operationId,agentId:intent.agentId,roleVersion:intent.roleVersion,continuity:'new'};
    const observed=!fresh && options.carrier.readMany
     ? (await options.carrier.readMany([intent]).catch(()=>[]))[0] ?? {kind:'unknown' as const}
     : undefined;
    return nextLaunchEligibility(await reconcile(intent,false,observed),role,intent);
   }
   const supported=!!options.launchFor(role.agentId);
   return {status:supported?'stopped':'unavailable',canStart:supported,agentId:role.agentId,roleVersion:role.version,continuity:'new',...(supported?{}:{error:'launch-unsupported' as const})};
 }
 return {
  ...createAgentAdoption(options,reconcile),
  async createFromHistory(projectId:string,input:Record<string,unknown>):Promise<ProjectAgentRole>{
   const selected=historySelection(input.history);
   const name=requireTrimmedString(input.name,'name',120,'PROJECT_AGENT_VALIDATION');
   const requestId=requireTrimmedString(input.requestId,'requestId',128,'PROJECT_AGENT_VALIDATION');
   const history=options.history;
   if(selected.agentId!==input.agentId || !history || !options.launchFor(selected.agentId)?.prepareResume)return invalidHistory();
   const operationId=randomUUID();
   return options.lock.withLock({operationId},async()=>{
    assertRequestAuthority();
    const roles=options.runtime.requireStore();
    const project=await roles.getProject(projectId);
    if(project.archivedAt)throw new ProjectTaskError('PROJECT_NOT_FOUND',404,'Project is archived');
    const previous=store().list(projectId).find(row=>row.historyRequestId===requestId);
    if(previous){
     if(previous.expectedSession?.agentId!==selected.agentId || previous.expectedSession.sessionId!==selected.sessionId)return invalidHistory();
     const existing=await roles.getProjectAgent(projectId,previous.roleId);
     if(existing.name!==name)return invalidHistory();
     return existing;
    }
    const verified=await history.verify(selected,project.rootPath,AbortSignal.timeout(15_000),undefined,true);
    try{
     assertRequestAuthority();
     // The carrier has not been created. Only the target selection is durable until the first
     // exact Runtime association supplies its run and process identity.
     return roles.reserveAgentWithLaunch(projectId,name,{
      projectId,operationId,requestId:operationId,ownerToken:randomUUID(),agentId:selected.agentId,roleVersion:1,
      projectRoot:project.rootPath,cwd:project.rootPath,instructions:'',sessionName:`hm-a-${operationId}`,
      phase:'prepared',mode:'resume',historyRequestId:requestId,expectedSession:selected,
     });
    }finally{verified.release()}
   });
  },
  async archiveProject(projectId:string,input:{expectedVersion?:unknown;closeSessions?:boolean},terminals?:ProjectTerminalRuntime|null) {
   return options.lock.withLock({operationId:'archive-project-'+projectId},async()=>{
    const projects=options.runtime.requireStore();
    const launches=store();
    // A move can have completed immediately before a service restart. The archive POST may
    // acknowledge that exact pane under the same lock as adoption. Reads remain side-effect free.
    const expectedVersion=requireExpectedVersion(input.expectedVersion);
    const project=await projects.getProject(projectId);
    if(project.archivedAt || project.version!==expectedVersion)return projects.archiveProject(projectId,input);
    const pending=launches.list(projectId).filter(row=>row.adoption?.operationId===row.operationId && !row.target);
    for(const intent of pending) {
     const observed=await options.carrier.read(intent);
     assertRequestAuthority();
     if(observed.kind!=='owned')continue;
     const latest=launches.get(intent.roleId);
     if(latest?.operationId===intent.operationId && !latest.target)
      launches.put({...latest,target:observed.target,phase:'observed'},intent.operationId);
    }
    await terminals?.confirmPendingAdoptions(projectId);
    assertRequestAuthority();
    // Older clients confirmed removing configuration only. They never authorize session termination.
    if(input.closeSessions!==true)return projects.archiveProject(projectId,input);
    if(!terminals)throw new ProjectTaskError('PROJECT_AGENT_STOP_UNCONFIRMED',409,'Session management is unavailable');
    const check=async()=>{
     assertRequestAuthority();
     projects.assertArchivable(projectId,expectedVersion);
    };
    await check();
    // The workspace lock excludes creation, transfer and replacement throughout both passes.
    // Check every target before touching the first one. A partial failure retains all receipts
    // so a retry can distinguish sessions we already closed from unverified launch attempts.
    const stops=[];
    for(const intent of launches.list(projectId))stops.push(await prepareAgentStop(intent,check));
    stops.push(...await terminals.prepareProjectStops(projectId,check));
    for(const stop of stops)await stop();
    assertRequestAuthority();
    return projects.archiveProject(projectId,input,true);
   });
  },
  executionTarget,
  async withExecutionTarget<T>(authority:ProjectAgentLaunchIntent,fn:(lease:AgentRunLease|null)=>Promise<T>):Promise<T>{
   // Read-only historical authority survives role removal; it can never authorize a new send.
   return serial(authority.roleId,()=>options.lock.withLock({operationId:`project-agent-${authority.roleId}`},async()=>fn(await executionTarget(authority))));
  },
  async rememberSession(lease:AgentRunLease,signal:AbortSignal):Promise<void>{
   const ref={...lease.ref},process=lease.process && {...lease.process};
   const current=()=>!signal.aborted && !lease.signal.aborted && options.currentRun(ref.paneId)===lease
    && lease.ref.runId===ref.runId && lease.ref.agentId===ref.agentId && lease.ref.sessionId===ref.sessionId
    && sameProcess(lease.process,process);
   if(!ref.sessionId || !process || !current())return;
   const sessionId=ref.sessionId;
   const intents=store().list().filter(intent=>intent.agentId===ref.agentId
    && (intent.target?.paneId===ref.paneId || (!intent.target && intent.phase==='dispatched')));
   // A newer authoritative association must not leave the previous native session eligible if
   // later ownership reads time out. This only revokes metadata; it never grants recovery authority.
   for(const intent of intents){
    const saved=intent.nativeSession;
    // An unrelated process in the retained shell cannot supersede the adopted native conversation.
    if(intent.adoption?.operationId===intent.operationId && !sameProcess(intent.process,process))continue;
    // A rejected first resume association cannot destroy its retry source. Likewise the old ID
    // cannot prove a requested new conversation succeeded. Both guards clear only on capture.
    if(!acceptsSession(intent,ref))continue;
    if(intent.target?.paneId===ref.paneId && saved
      && (saved.agentId!==ref.agentId || saved.sessionId!==ref.sessionId
       || (saved.operationId===intent.operationId && !!intent.process && !sameProcess(intent.process,process))) && current()){
     // A numeric pane ID is only a candidate across tmux generations. The frozen process
     // proves a same-process session replacement; otherwise ownership must be fresh before
     // even this negative metadata write. Do not wait for the workspace lock to revoke it.
     if(!sameProcess(intent.process,process)){
      const observed=await options.carrier.read(intent);
      if(!current() || observed.kind!=='owned' || observed.dead || observed.target.paneId!==ref.paneId)continue;
     }
     // Fence recovery while a possible same-session handoff is checked under the lock.
     // Keep the original evidence so a verified repair can replace it in one write.
     if(saved.sessionId===sessionId && saved.agentId===ref.agentId && options.launchFor(ref.agentId)?.verifyProcessHandoff){
      blockedRecovery.add(intent.operationId);
      continue;
     }
     try{store().revokeNativeSession(intent.roleId,intent.operationId,saved)}
     catch(error){blockedRecovery.add(intent.operationId);throw error}
    }
   }
   for(const captured of intents)await serial(captured.roleId,()=>options.lock.withLock({operationId:`project-agent-${captured.roleId}`},async()=>{
    if(!current())return;
    const intent=store().get(captured.roleId);
    if(!intent || intent.operationId!==captured.operationId || intent.agentId!==ref.agentId)return;
    const {project}=await config(captured.projectId,captured.roleId);
    if(!current() || project.rootPath!==(intent.projectRoot??intent.cwd))return;
    const previous=intent.process;
    if(!previous || sameProcess(previous,process)){
     const observed=await options.carrier.read(intent);
     if(current() && observed.kind==='owned' && !observed.dead && observed.target.paneId===ref.paneId)
      persistSession(intent,observed.target,lease,signal);
     return;
    }
    const verify=options.launchFor(intent.agentId)?.verifyProcessHandoff;
    const saved=intent.nativeSession;
    if(!sameHandoffSource(intent,captured))return;
    if(!verify || intent.phase!=='observed' || intent.adoption?.operationId===intent.operationId
     || !intent.target?.runnerPid || !process.tty
     || (saved ? saved.operationId!==intent.operationId || saved.agentId!==ref.agentId || saved.sessionId!==sessionId
               : intent.mode!=='resume')
     || !acceptsSession(intent,ref))return;
    const observed=await options.carrier.read(intent,true);
    if(observed.kind==='unknown')throw new Error('Cannot verify project carrier');
    if(!current() || observed.kind!=='owned' || observed.dead || observed.target.paneId!==ref.paneId
     || observed.paneTty!==process.tty)return;
    // The first carrier probe may have been inconclusive before we acquired the lock.
    if(saved)blockedRecovery.add(intent.operationId);
    const verified=await verify({paneId:ref.paneId,runnerPid:intent.target.runnerPid,
     previous,current:process,sessionId,requireResume:!saved},signal);
    if(!current())return;
    if(!verified){
     options.onProcessHandoff?.(ref.paneId,'unverified');
     throw new Error('Cannot verify project process handoff');
    }
    const fresh=await options.carrier.read(intent,true);
    if(fresh.kind==='unknown')throw new Error('Cannot recheck project carrier');
    if(!current() || fresh.kind!=='owned' || fresh.dead || fresh.paneTty!==process.tty
     || fresh.target.paneId!==ref.paneId)return;
    const repaired=persistSession(intent,fresh.target,lease,signal,true);
    options.onProcessHandoff?.(ref.paneId,repaired?'repaired':'superseded');
   }));
  },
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
   const entries: Array<{intent:ProjectAgentLaunchIntent;projectAgent:typeof result[number]['projectAgent']}> = [];
   for(const project of projects.filter(project=>projectIds.includes(project.id))) {
    const roles=await source.listProjectAgents(project.id);
    for(const role of roles) {
     const intent=store().get(role.id);if(!intent)continue;
     entries.push({intent,projectAgent:{projectId:project.id,roleId:role.id,projectName:project.name,roleName:role.name}});
    }
   }
   if(!entries.length)return result;
   const observations=await options.carrier.readMany?.(entries.map(entry=>entry.intent)).catch(()=>[]);
   for(const [index,{intent,projectAgent}] of entries.entries()) {
    // Only carriers without a batch API need individual reads. A missing batch row is unverified.
    const observed=observations ? observations[index] ?? {kind:'unknown' as const} : undefined;
    const state=await reconcile(intent,false,observed);if(!state.target)continue;
    result.push({paneId:state.target.paneId,sessionName:state.target.sessionName,projectAgent});
   }
   return result;
  },
  deliveryTarget,
  async withDeliveryTarget<T>(projectId:string,roleId:string,fn:(target:ProjectAgentDeliveryTarget|null)=>Promise<T>):Promise<T>{
   return serial(roleId,()=>options.lock.withLock({operationId:`project-agent-${roleId}`},async()=>fn(await deliveryTarget(projectId,roleId))));
  },
  readSelection,
  async read(projectId:string,roleId:string,fresh=false):Promise<ProjectAgentRuntimeState>{
   return (await readSelection(projectId,roleId,fresh)).runtime;
  },
  async resourceStatuses(projectId: string, readInbox?: ReadResourceInbox, fresh = false): Promise<Record<string, ProjectResourceStatus>> {
   const roles = await options.runtime.requireStore().listProjectAgents(projectId);
   const intents = store().list(projectId);
   const observation = await options.carrier.readMany?.(intents, { resourceStatus: true, fresh }).catch(() => []) ?? [];
   const byRole = new Map(intents.map((intent, index) => [intent.roleId, { intent, observed: observation[index] }]));
   const rows = await Promise.all(roles.map(async (role): Promise<[string, ProjectResourceStatus]> => {
    const carrier = byRole.get(role.id);
    if (!carrier) return [role.id, { status: 'unstarted' }];
    const { intent, observed } = carrier;
    if (!observed || (pending.has(role.id) && intent.phase === 'prepared')) return [role.id, {}];
    const state = await reconcile(intent, false, observed);
    if (observed.kind === 'owned' && state.target && !state.carrierDead) {
     const lease = state.run && options.currentRun(state.target.paneId);
     const record = state.run && lease && observed.paneTty && lease.process?.tty === observed.paneTty
      ? readInbox?.(state.run) : undefined;
     return [role.id, liveResourceStatus(record?.ready ? 'idle' : 'running', observed.activityAt, record)];
    }
    if (state.neverStarted) return [role.id, { status: 'unstarted' }];
    if (state.carrierDead || (observed.kind === 'missing' && state.canStart)) {
     const activityAt = observed.kind === 'owned' && observed.dead ? observed.activityAt : intent.lastActivityAt;
     return [role.id, { status: 'stopped', ...(activityAt ? { activityAt } : {}) }];
    }
    return [role.id, {}];
   }));
   return Object.fromEntries(rows);
  },
  stop(projectId:string,roleId:string,input:Record<string,unknown>,readInbox?:ReadResourceInbox) {
   return stopOrRestart(projectId,roleId,input,readInbox);
  },
  async restart(projectId:string,roleId:string,input:Record<string,unknown>,readInbox?:ReadResourceInbox) {
   const requestId=requireTrimmedString(input.requestId,'requestId',128,'PROJECT_AGENT_VALIDATION');
   return stopOrRestart(projectId,roleId,input,readInbox,requestId);
  },
  remove, start,
 };
 async function stopOrRestart(projectId:string,roleId:string,input:Record<string,unknown>,readInbox?:ReadResourceInbox,restartRequestId?:string):Promise<ProjectAgentRuntimeState> {
   const expectedVersion=requireExpectedVersion(input.expectedVersion,'PROJECT_AGENT_VALIDATION');
   const expectedOperation=requireTrimmedString(input.expectedOperationId,'expectedOperationId',128,'PROJECT_AGENT_VALIDATION');
   const expectedRun=requireTrimmedString(input.expectedRunId,'expectedRunId',128,'PROJECT_AGENT_VALIDATION');
   const changed=()=>new ProjectTaskError('VERSION_CONFLICT',409,'Agent or conversation changed. Open the menu again.');
   const unverified=()=>new ProjectTaskError('PROJECT_AGENT_IDENTITY_MISMATCH',409,'The running conversation could not be verified. Refresh its status.');
   return serial(roleId,()=>options.lock.withLock({operationId:`project-agent-${roleId}`},async()=>{
    const checkConfig=async()=>{
     assertRequestAuthority();
     const {role,project}=await config(projectId,roleId);
     assertRequestAuthority();
     if(role.version!==expectedVersion)throw changed();
     return {role,project};
    };
    const {role,project}=await checkConfig();
    const intent=store().get(roleId);
    if(restartRequestId && intent?.requestId===restartRequestId){
     if(intent.operationId===expectedOperation || intent.mode!=='resume')throw changed();
     return nextLaunchEligibility(await reconcile(intent,false),role,intent);
    }
    if(!intent || intent.operationId!==expectedOperation)throw changed();
    const lease=stoppableLease(intent);
    if(!lease?.process?.tty || lease.ref.runId!==expectedRun || project.rootPath!==(intent.projectRoot??intent.cwd))throw unverified();
    const session=sessionForResume(intent);
    const verifier=options.launchFor(intent.agentId)?.verifyStopRecovery;
    if(!session || !verifier || !options.carrier.readLaunchEnvironment)throw unverified();
    const checkTasks=()=>{
     if(pendingTaskDelivery(roleId))throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Cancel or reconcile pending task messages before stopping this Agent.');
    };
    checkTasks();
    if(restartRequestId && !options.conversation)throw unverified();
    const release=restartRequestId ? await options.conversation!.pauseSessionDelivery({agentId:session.agentId,sessionId:session.sessionId}) : undefined;
    try {
     assertRequestAuthority();
     const target=await options.carrier.read(intent,true);
     assertRequestAuthority();
     if(target.kind!=='owned' || target.dead || stoppableLease(intent)!==lease)throw unverified();
     const normalized=await normalizeLegacyAdoption(intent,lease.signal,false);
     if(stoppableLease(normalized)!==lease)throw unverified();
     try{await verifier({cwd:normalized.nativeSession!.cwd,sessionId:session.sessionId},lease.signal,options.carrier.readLaunchEnvironment);}
     catch{
      assertRequestAuthority();
      throw new ProjectTaskError('PROJECT_AGENT_RECOVERY_UNVERIFIED',409,'The saved conversation could not be reopened. Keep the Agent running and retry after its history is saved.');
     }
     assertRequestAuthority();
     const process=lease.process;
     const tty=lease.process.tty;
     const pids=restartRequestId ? new Set([process.pid]) : undefined;
     if(target.target.runnerPid)pids?.add(target.target.runnerPid);
     let activityAt=target.activityAt;
     const observed=await options.carrier.destroy(intent,async()=>{
      // The carrier has checked its tmux identity and guards it again in the kill command.
      // Its runner PID can outlive a different native Agent process or conversation.
      const same=await options.verifyForegroundProcess!({tty},process,pids).catch(()=>false);
      await checkConfig();
      const latest=store().get(roleId);
      if(!same || !latest || latest.operationId!==expectedOperation || latest.ownerToken!==intent.ownerToken
       || stoppableLease(latest)!==lease || lease.ref.runId!==expectedRun)throw unverified();
      checkTasks();
      try{activityAt=resourceActivityAt(activityAt,readInbox?.(lease.ref));}
      catch{ /* Retain the tmux observation if Inbox activity is unavailable. */ }
     },true);
     assertRequestAuthority();
     if(observed.kind==='mismatch')throw unverified();
     if(observed.kind!=='missing')throw new ProjectTaskError('PROJECT_AGENT_STOP_UNCONFIRMED',409,'Agent stop could not be confirmed. Refresh its status.');
     // Retain the observed carrier receipt for workspace recovery and the frozen native session for resume.
     const latest=store().get(roleId);
     const saved=latest && sessionForResume(latest);
     if(!latest || saved?.operationId!==expectedOperation || saved.runId!==expectedRun || saved.sessionId!==session.sessionId)throw unverified();
     if(activityAt){
      try{store().put({...latest,lastActivityAt:activityAt},latest.operationId);}
      catch{ /* The carrier has already stopped; activity is optional display metadata. */ }
     }
     // Keep the role and workspace locks across both phases. A failed resume retains the
     // same durable recovery source as a manual stop; never fall back to a new conversation.
     if(restartRequestId && pids){
      if(!await waitForPaneProcessesToExit(pids))throw new ProjectTaskError('PROJECT_AGENT_STOP_UNCONFIRMED',409,'Previous processes are still exiting. Check the Agent status before resuming.');
      return await startLocked(projectId,roleId,expectedVersion,restartRequestId,'resume',expectedOperation);
     }
     return nextLaunchEligibility(await reconcile(latest,false,observed),role,latest);
    } finally {release?.();}
   }));
 }
 async function prepareAgentStop(intent:ProjectAgentLaunchIntent,check:()=>Promise<void>):Promise<()=>Promise<void>>{
   const observed=await options.carrier.read(intent);
   assertRequestAuthority();
   if(observed.kind!=='owned'){
    if(intent.adoption?.operationId===intent.operationId && !intent.target && await options.carrier.adoption?.discardStaging(intent))
     return async()=>{};
    assertAgentGone(intent,observed);
    return async()=>{};
   }
   const checkRun=()=>{
    const lease=options.currentRun(observed.target.paneId);
    if(lease && (lease.signal.aborted || lease.ref.agentId!==intent.agentId || !lease.process
     || (intent.process && !sameProcess(lease.process,intent.process))))
     throw new ProjectTaskError('PROJECT_AGENT_IDENTITY_MISMATCH',409,'Agent process identity changed; refresh before deleting');
   };
   checkRun();
   const current=()=>{
    const latest=store().get(intent.roleId);
    if(!latest || latest.operationId!==intent.operationId || latest.ownerToken!==intent.ownerToken)
     throw new ProjectTaskError('VERSION_CONFLICT',409,'Project Agent launch changed');
    return latest;
   };
   // Freeze even a recovered create response before any destruction. Preserve it on unknown stop.
   const pinned={...current(),target:observed.target};
   store().put(pinned,intent.operationId);
   return async()=>{
    const result=await options.carrier.destroy(pinned,async()=>{
     await check();assertRequestAuthority();current();checkRun();
    });
    assertRequestAuthority();
    assertAgentGone(pinned,result);
   };
 }
 function assertAgentGone(intent:ProjectAgentLaunchIntent,observed:CarrierObservation):void{
   if(observed.kind==='mismatch')throw new ProjectTaskError('PROJECT_AGENT_IDENTITY_MISMATCH',409,'Agent terminal identity changed; refresh its status before deleting');
   if(observed.kind==='missing' && !intent.target && intent.phase==='dispatched'){
    // A never-observed dispatched create can still be in flight outside this server after a crash.
    throw new ProjectTaskError('PROJECT_AGENT_LAUNCH_UNCONFIRMED',409,'Agent launch was never confirmed. Check the original tmux server before retrying deletion.');
   }
   if(observed.kind!=='missing'){
    throw new ProjectTaskError('PROJECT_AGENT_STOP_UNCONFIRMED',409,'Agent stop could not be confirmed; configuration is kept. Retry reading its status');
   }
 }
 async function remove(projectId:string,roleId:string,input:Record<string,unknown>):Promise<void>{
   const expectedVersion=requireExpectedVersion(input.expectedVersion,'PROJECT_AGENT_VALIDATION');
   const configOnly=input.configOnly;
   if(configOnly!==undefined && configOnly!==true)throw new ProjectTaskError('PROJECT_AGENT_VALIDATION',400,'configOnly must be true when provided');
   return serial(roleId,()=>options.lock.withLock({operationId:`project-agent-${roleId}`},async()=>{
    const check=async()=>{
     assertRequestAuthority();const {role}=await config(projectId,roleId);assertRequestAuthority();
     if(pendingTaskDelivery(roleId))throw new ProjectTaskError('TASK_TRANSITION_INVALID',409,'Cancel or reconcile pending task messages before deleting this Agent');
     if(role.version!==expectedVersion)throw new ProjectTaskError('VERSION_CONFLICT',409,'Agent role changed; refresh before deleting');
    };
    await check();assertRequestAuthority();
    const intent=store().get(roleId);
    const pendingAdoption=intent && intent.adoption?.operationId===intent.operationId && !intent.target;
    // A pending move may still own a staging pane. Keep the reservation until it is reconciled.
    if(configOnly && pendingAdoption)throw new ProjectTaskError('PROJECT_AGENT_ADOPTION_PENDING',409,'Finish the pending Agent move or use normal deletion first');
    if(intent && !configOnly){
     const stop=await prepareAgentStop(intent,check);
     await stop();
    }
    await check();assertRequestAuthority();
    await options.runtime.requireStore().deleteProjectAgent(projectId,roleId,expectedVersion);
   }));
 }
 async function start(projectId:string,roleId:string,input:Record<string,unknown>):Promise<ProjectAgentRuntimeState>{
   const expectedVersion=requireExpectedVersion(input.expectedVersion,'PROJECT_AGENT_VALIDATION');
   const requestId=requireTrimmedString(input.requestId,'requestId',128,'PROJECT_AGENT_VALIDATION');
   const mode=input.mode??'new';
   if(mode!=='new' && mode!=='resume')throw new ProjectTaskError('PROJECT_AGENT_VALIDATION',400,'Invalid launch mode');
   const expectedOperationId=mode==='new' && (input.expectedOperationId===undefined || input.expectedOperationId===null)
    ? input.expectedOperationId
    : requireTrimmedString(input.expectedOperationId,'expectedOperationId',128,'PROJECT_AGENT_VALIDATION');
   return serial(roleId,()=>options.lock.withLock({operationId:`project-agent-${roleId}`},
    ()=>startLocked(projectId,roleId,expectedVersion,requestId,mode,expectedOperationId)));
 }
 async function startLocked(projectId:string,roleId:string,expectedVersion:number,requestId:string,mode:'new'|'resume',expectedOperationId?:string|null):Promise<ProjectAgentRuntimeState>{
    assertRequestAuthority();const {role,project}=await config(projectId,roleId);assertRequestAuthority();
    let previous=store().get(roleId);
    if(mode==='new' && expectedOperationId!==undefined && previous?.requestId!==requestId
     && (previous?.operationId??null)!==expectedOperationId)
     throw new ProjectTaskError('VERSION_CONFLICT',409,'Agent launch changed; refresh before starting');
    let missingWorkspaceTargets = previous?.missingWorkspaceTargets ?? [];
    if(previous){
     const state=nextLaunchEligibility(await reconcile(previous,true),role,previous);assertRequestAuthority();
     if(previous.requestId===requestId){
      if((previous.mode??'new')!==mode)throw new ProjectTaskError('PROJECT_AGENT_VALIDATION',409,'Launch request mode changed');
      return state;
     }
     if(!state.canStart && !state.canResume)return state;
     if(mode==='resume' && previous.operationId!==expectedOperationId)
      throw new ProjectTaskError('VERSION_CONFLICT',409,'Conversation changed; refresh before restoring');
     if(mode==='resume' ? !state.canResume : !state.canStart)return state;
     // A replacement must not let an older workspace checkpoint recreate the vanished carrier.
     // Keep a live or retained shell eligible for ordinary recovery when it was actually released.
     if (previous.target && !state.target && !state.carrierDead) {
      missingWorkspaceTargets = [...missingWorkspaceTargets, previous.target];
     }
     previous=store().get(roleId);
    }
    if(role.version!==expectedVersion)throw new ProjectTaskError('VERSION_CONFLICT',409,'Agent role changed; refresh before starting');
    const signal=new AbortController().signal;
    if(mode==='resume' && previous){
     if((previous.projectRoot??previous.cwd)!==project.rootPath)
      throw new ProjectTaskError('PROJECT_AGENT_VALIDATION',409,'The prior conversation cannot be restored in this project');
     previous=await normalizeLegacyAdoption(previous,signal,true);
    }
    const initial=mode==='resume' && previous?.historyRequestId && previous.expectedSession
     ? {...previous.expectedSession,cwd:previous.cwd,instructions:''} : undefined;
    const recovery=initial ?? (mode==='resume' && previous ? sessionForResume(previous) : undefined);
    if(mode==='resume' && !recovery)throw new ProjectTaskError('PROJECT_AGENT_VALIDATION',409,'No verified conversation is available to restore');
    const launch=options.launchFor(recovery?.agentId??role.agentId);
    if(!launch)return {status:'unavailable',canStart:false,agentId:role.agentId,roleVersion:role.version,continuity:'new',error:'launch-unsupported'};
    if(recovery && !launch.prepareResume)
     throw new ProjectTaskError('PROJECT_AGENT_VALIDATION',409,'The prior conversation cannot be restored in this project');
    let verified: VerifiedHistoryEntry | undefined;
    if(recovery && (initial || launch.verifyHistoryBeforeResume)){
     if(!options.history)throw new ProjectTaskError('PROJECT_AGENT_RECOVERY_UNVERIFIED',409,'History is unavailable');
     verified=await options.history.verify({agentId:recovery.agentId,sessionId:recovery.sessionId},recovery.cwd,signal,roleId,true);
    }
    try{
     assertRequestAuthority();const beforePrepare=await config(projectId,roleId);assertRequestAuthority();
     if(mode==='new' && (beforePrepare.project.version!==project.version || beforePrepare.role.version!==expectedVersion))throw new ProjectTaskError('VERSION_CONFLICT',409,'Project or Agent changed; refresh before starting');
     const roleInstructions=`${role.name}\n\n${role.responsibilities}`;
     const operationId=randomUUID();const intent:ProjectAgentLaunchIntent={roleId,projectId,operationId,requestId,mode,ownerToken:randomUUID(),agentId:recovery?.agentId??role.agentId,roleVersion:role.version,cwd:recovery?.cwd??project.rootPath,instructions:recovery?.instructions??roleInstructions,sessionName:`hm-a-${operationId}`,phase:'prepared',
      ...(previous?.adoption?{adoption:previous.adoption}:{}),
      ...(initial && previous?.historyRequestId?{historyRequestId:previous.historyRequestId}:{}),
      ...(missingWorkspaceTargets.length ? { missingWorkspaceTargets } : {}),
      ...(previous && observedLaunch(previous) ? { previouslyStarted: true } : {}),
      projectRoot:project.rootPath,
      ...(previous?.nativeSession && !blockedRecovery.has(previous.operationId)?{nativeSession:previous.nativeSession}:{}),
      ...(mode==='new' && previous?.nativeSession?{excludedSession:{agentId:previous.nativeSession.agentId,sessionId:previous.nativeSession.sessionId}}:{}),
      ...(recovery?{expectedSession:{agentId:recovery.agentId,sessionId:recovery.sessionId}}:{})};
     store().put(intent,previous?.operationId??null);
     let prepared:PreparedAgentLaunch;
     try{
      prepared=recovery
      ? await launch.prepareResume!({cwd:intent.cwd,instructions:intent.instructions,sessionId:recovery.sessionId},signal)
      : await launch.prepare({cwd:intent.cwd,instructions:intent.instructions},signal);
     }catch{
      assertRequestAuthority();
      return nextLaunchEligibility({status:'unavailable',canStart:true,operationId,agentId:intent.agentId,roleVersion:role.version,continuity:'new',error:'process-unavailable'},role,intent);
     }
     assertRequestAuthority();const fresh=await config(projectId,roleId);assertRequestAuthority();
     if(mode==='new' && (fresh.role.version!==expectedVersion || fresh.project.version!==project.version))throw new ProjectTaskError('VERSION_CONFLICT',409,'Project or Agent changed; refresh before starting');
     intent.phase='dispatched';store().put(intent,operationId);
     let creation:CarrierObservation|undefined;
     try{creation=await options.carrier.create(intent,prepared,async()=>{
      assertRequestAuthority();const checked=await config(projectId,roleId);assertRequestAuthority();
      if(mode==='new' && (checked.role.version!==expectedVersion || checked.project.version!==project.version))throw new ProjectTaskError('VERSION_CONFLICT',409,'Project or Agent changed; refresh before starting');
     })}catch(error){
      assertRequestAuthority();
      if(error instanceof ProjectTaskError){intent.phase='prepared';if(store().get(roleId)?.operationId===operationId)store().put(intent,operationId);throw error;}
      if(error instanceof AgentLaunchNotCreatedError){intent.phase='prepared';store().put(intent,operationId);
       return nextLaunchEligibility({status:'unavailable',canStart:true,operationId,agentId:intent.agentId,roleVersion:role.version,continuity:'new',error:'process-unavailable'},role,intent);
      }
      // Unknown outcome must be reconciled; never blindly replay create.
     }
     // Persist the first verified carrier before a restart can interrupt the next read.
     if(creation?.kind==='owned')rememberObservedTarget(intent,creation.target);
     const latest=store().get(roleId)??intent;
     const state=nextLaunchEligibility(await reconcile(latest,true),role,latest);return {...state,continuity:'new'};
    }finally{verified?.release()}
 }
}
export type ProjectAgentLaunchService=ReturnType<typeof createProjectAgentLaunchService>;
