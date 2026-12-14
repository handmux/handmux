import { createRequestId } from '../requestId.js';
import { usePollingLoop } from '../hooks/usePollingLoop.js';
import {useCallback,useEffect,useRef,useState} from 'react';
import {getProject,getProjectAgent,getProjectAgentRuntime,startProjectAgent,restartProjectAgent,listProjectAgents} from './api.js';
import type {Project,ProjectAgentRole,ProjectAgentRuntimeState} from './contracts.js';
import {t} from '../i18n';
import {ApiError} from '../apiErrors.js';
import {orderedProjectAgents,subscribeProjectAgents,removeProjectAgentRecord} from './useProjectAgents.js';
const KEY='handmux.project-agent-selection';
interface Selection {projectId:string;roleId:string|null}
function launchSettled(state:ProjectAgentRuntimeState):boolean {
 return state.carrierDead===true || state.status==='running' || state.status==='stopped' || state.status==='interrupted'
  || (state.status==='unavailable' && state.error!==undefined && state.error!=='launch-unknown');
}
function persistSelection(next:Selection|null):void {
 try{if(next)localStorage.setItem(KEY,JSON.stringify(next));else localStorage.removeItem(KEY)}catch{/* device storage unavailable */}
}
export function getLastProjectAgentSelection():Selection|null {
 try{const value=JSON.parse(localStorage.getItem(KEY)||'null');return value && typeof value.projectId==='string' && (typeof value.roleId==='string' || value.roleId===null)?value:null}catch{return null}
}
export function useProjectAgentRuntime() {
 const [selection,setSelection]=useState<Selection|null>(null);
 const [project,setProject]=useState<Project|null>(null);const [role,setRole]=useState<ProjectAgentRole|null>(null);
 const [runtime,setRuntime]=useState<ProjectAgentRuntimeState|null>(null);const [error,setError]=useState<string|null>(null);
 const [readFailed,setReadFailed]=useState(false);
 const [verified,setVerified]=useState(false);
 const [loading,setLoading]=useState(false);const [launchStartedAt,setLaunchStartedAt]=useState<number|null>(null);
 const starting=launchStartedAt!==null;
 const held=useRef<symbol|null>(null);
 const removed=useRef(new Set<string>());
 const isRemoved=useCallback((projectId:string,roleId:string)=>removed.current.has(`${projectId}:${roleId}`),[]);
 const current=useRef(selection);const generation=useRef(0);const request=useRef(0);const busy=useRef(false);
 const change=useCallback((next:Selection|null,p:Project|null=null,r:ProjectAgentRole|null=null,remember=true,initial:ProjectAgentRuntimeState|null=null)=>{
  generation.current++;request.current++;held.current=null;busy.current=false;current.current=next;
  setVerified(initial!==null);
  setSelection(next);setProject(p);setRole(r);setRuntime(initial);
  setError(initial?.status==='unavailable' && initial.error!=='launch-unsupported'?t('project.agent.runtimeReadFailed'):null);
  setReadFailed(initial?.status==='unavailable' && initial.error!=='launch-unsupported');
  setLaunchStartedAt(null);setLoading(!!next && !initial);
  if(remember)persistSelection(next);
 },[]);
 const reading=useRef(0);
 const refresh=useCallback(async(previous?:ProjectAgentRuntimeState)=>{
  const selected=current.current;if(!selected || busy.current || held.current)return;
  const epoch=generation.current;const seq=++request.current;
  reading.current=seq;
  let failed=false;
  const active=()=>!failed && epoch===generation.current && seq===request.current;
  try{
   if(!selected.roleId){const p=await getProject(selected.projectId);if(epoch===generation.current && seq===request.current){setProject(previous=>previous?.id===p.id && previous.version>p.version?previous:p);setError(null);setReadFailed(false);}return;}
   const [p,r,state]=await Promise.all([
    getProject(selected.projectId),getProjectAgent(selected.projectId,selected.roleId),
    getProjectAgentRuntime(selected.projectId,selected.roleId,previous).then(state=>{
     // Runtime validates the project/role itself. Its verified carrier can open
     // while display metadata is still loading, under the same request owner.
     if(active()){
      setRuntime(state);setError(state.status==='unavailable' && state.error!=='launch-unsupported'?t('project.agent.runtimeReadFailed'):null);setVerified(true);
      if(launchSettled(state))setLaunchStartedAt(null);
     }
     return state;
    }),
   ]);
   if(!active())return;
   setReadFailed(state.status==='unavailable' && state.error!=='launch-unsupported');
   setProject(previous=>previous?.id===p.id && previous.version>p.version?previous:p);setRole(r);
  }catch(cause){
   failed=true;
   if(epoch!==generation.current || seq!==request.current)return;
   setVerified(false);
   if(cause instanceof ApiError && cause.code==='PROJECT_NOT_FOUND'){
    change(null);return;
   }
   if(cause instanceof ApiError && cause.code==='PROJECT_AGENT_NOT_FOUND'){
    try{
     const [p,roles]=await Promise.all([getProject(selected.projectId),listProjectAgents(selected.projectId)]);
     if(epoch!==generation.current || seq!==request.current)return;
     const next=orderedProjectAgents(p.id,roles.filter(row=>row.id!==selected.roleId && !isRemoved(p.id,row.id)))[0]??null;
     change({projectId:p.id,roleId:next?.id??null},p,next);
     if(selected.roleId)removeProjectAgentRecord(p.id,selected.roleId);
    }catch{if(epoch===generation.current && seq===request.current){setError(t('project.agent.runtimeReadFailed'));setReadFailed(true);}}
   }else {setError(t('project.agent.runtimeReadFailed'));setReadFailed(true);}
  }
  finally{
   if(reading.current===seq)reading.current=0;
   if(epoch===generation.current && seq===request.current)setLoading(false);
  }
 },[change,isRemoved]);
 usePollingLoop({
  fetch: refresh, apply: () => {},
  fetchInterval: async () => {
   if(reading.current)return;
   await refresh(verified && !error && !starting && runtime ? runtime : undefined);
  },
  intervalMs: 2_000, enabled: !!selection, repeat: !!selection?.roleId, deps: [selection],
 });
 useEffect(()=>()=>{generation.current++;request.current++},[]);
 const launch=useCallback(async(role:ProjectAgentRole,runtime:ProjectAgentRuntimeState,mode:'new'|'resume'|'restart',guardOperation=false)=>{
  const selected=current.current;
  if(!selected?.roleId || role.id!==selected.roleId || role.projectId!==selected.projectId || held.current || busy.current
   || (mode==='restart' ? !runtime.canStop || !runtime.operationId || !runtime.run?.sessionId || !runtime.run.runId
    : mode==='resume' ? !runtime.canResume || !runtime.operationId : !runtime.canStart))return;
  const epoch=generation.current;const seq=++request.current;busy.current=true;setLaunchStartedAt(Date.now());setError(null);
  if(guardOperation){setRuntime(runtime);setVerified(true);setLoading(false);setReadFailed(false);}
  if(mode==='restart'){
   // The project replaces its pane. Release the old target and use the normal launch guide and readback.
   const {target:_,run:__,canStop:___,...pending}=runtime;
   setRuntime(pending);
  }
  try{
   const requestId=createRequestId('role');
   const state=mode==='restart'
    ? await restartProjectAgent(selected.projectId,selected.roleId,{expectedVersion:role.version,requestId,
      expectedOperationId:runtime.operationId!,expectedRunId:runtime.run!.runId})
    : await startProjectAgent(selected.projectId,selected.roleId,{expectedVersion:role.version,requestId,
    ...(mode==='resume'?{mode,expectedOperationId:runtime.operationId!}
     :guardOperation?{expectedOperationId:runtime.operationId??null}:{}),
   });
   if(epoch===generation.current && seq===request.current){setRuntime(state);if(launchSettled(state))setLaunchStartedAt(null);}
  }catch(cause){
   if(epoch!==generation.current || seq!==request.current)return;
   if(mode==='restart')throw cause;
   setError(t('project.agent.startUnconfirmed'));
   setRuntime(previous=>previous?{...previous,status:'unavailable',canStart:false}:null);
  }
  // POST acknowledgement (or a lost response) does not end the launch. Only an authoritative
  // settled runtime or leaving the role ends its presentation and its original reminder budget.
  finally{if(epoch===generation.current)busy.current=false}
 },[]);
 const start=useCallback(async(mode:'new'|'resume'='new')=>{
  if(role && runtime && verified && !error && !starting)await launch(role,runtime,mode);
 },[role,runtime,verified,error,starting,launch]);
 useEffect(()=>subscribeProjectAgents(changeEvent=>{
  if(changeEvent.kind!=='removed')return;
  removed.current.add(`${changeEvent.projectId}:${changeEvent.roleId}`);
  if(current.current?.projectId===changeEvent.projectId && current.current.roleId===changeEvent.roleId){
   change({projectId:changeEvent.projectId,roleId:null},project);
   const epoch=generation.current;
   void Promise.all([getProject(changeEvent.projectId),listProjectAgents(changeEvent.projectId)]).then(([p,roles])=>{
    if(epoch!==generation.current)return;
    const next=orderedProjectAgents(p.id,roles.filter(row=>!isRemoved(p.id,row.id)))[0]??null;
    change({projectId:p.id,roleId:next?.id??null},p,next);
   }).catch(()=>{if(epoch===generation.current){setError(t('project.agent.runtimeReadFailed'));setReadFailed(true);}});
  }
 }),[change,project,isRemoved]);
 const recordProject=useCallback((saved:Project)=>{
  if(current.current?.projectId===saved.id)setProject(previous=>previous?.id===saved.id && previous.version>saved.version?previous:saved);
 },[]);
 return {recordProject,selection,project,role,runtime,verified,error,readFailed,loading,starting,launchStartedAt,refresh,start,launch,isRemoved,
  hold:useCallback((projectId:string,roleId:string,revokeAccess=false)=>{
   if(current.current?.projectId!==projectId || current.current.roleId!==roleId)return()=>{};
   const token=Symbol();held.current=token;request.current++;
   if(revokeAccess)setVerified(false);
   return(state?:ProjectAgentRuntimeState)=>{
    if(held.current!==token)return;
    held.current=null;
    if(state){
     setRuntime(state);setVerified(true);setError(null);setReadFailed(false);setLoading(false);setLaunchStartedAt(null);
    }
   };
  },[]),
  selectProject:useCallback((p:Project)=>change({projectId:p.id,roleId:null},p),[change]),
  select:useCallback((p:Project,r:ProjectAgentRole,initial?:ProjectAgentRuntimeState)=>{
   if(isRemoved(p.id,r.id))return;
   const next={projectId:p.id,roleId:r.id};
   // App resolves bookmarks/deep links before activating. Same-role entry preserves its runtime and lens.
   if(current.current?.projectId===next.projectId && current.current.roleId===next.roleId){persistSelection(next);return;}
   change(next,p,r,true,initial??null);
  },[change,isRemoved]),
  clear:useCallback(()=>change(null,null,null,false),[change])};
}
