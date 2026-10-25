import {useCallback,useEffect,useRef,useState} from 'react';
import {getProject,getProjectAgent,getProjectAgentRuntime,startProjectAgent,listProjectAgents} from './api.js';
import type {Project,ProjectAgentRole,ProjectAgentRuntimeState} from './contracts.js';
import {t} from '../i18n';
import {ApiError} from '../apiErrors.js';
import {orderedProjectAgents,subscribeProjectAgents,removeProjectAgentRecord} from './useProjectAgents.js';
import {readRoute} from '../hashRoute.js';
const KEY='handmux.project-agent-selection';
interface Selection {projectId:string;roleId:string|null}
function persistSelection(next:Selection|null):void {
 try{if(next)localStorage.setItem(KEY,JSON.stringify(next));else localStorage.removeItem(KEY)}catch{/* device storage unavailable */}
}
function remembered():Selection|null {
 const route=readRoute();if(route.projectId && route.roleId)return {projectId:route.projectId,roleId:route.roleId};
 try{const value=JSON.parse(localStorage.getItem(KEY)||'null');return value && typeof value.projectId==='string' && (typeof value.roleId==='string' || value.roleId===null)?value:null}catch{return null}
}
export function useProjectAgentRuntime() {
 const [selection,setSelection]=useState<Selection|null>(remembered);
 const [project,setProject]=useState<Project|null>(null);const [role,setRole]=useState<ProjectAgentRole|null>(null);
 const [runtime,setRuntime]=useState<ProjectAgentRuntimeState|null>(null);const [error,setError]=useState<string|null>(null);
 const [loading,setLoading]=useState(false);const [starting,setStarting]=useState(false);
 const held=useRef<symbol|null>(null);
 const removed=useRef(new Set<string>());
 const isRemoved=useCallback((projectId:string,roleId:string)=>removed.current.has(`${projectId}:${roleId}`),[]);
 const current=useRef(selection);const generation=useRef(0);const request=useRef(0);const busy=useRef(false);
 const change=useCallback((next:Selection|null,p:Project|null=null,r:ProjectAgentRole|null=null)=>{
  generation.current++;request.current++;held.current=null;busy.current=false;current.current=next;
  setSelection(next);setProject(p);setRole(r);setRuntime(null);setError(null);setStarting(false);setLoading(!!next);
  persistSelection(next);
 },[]);
 const refresh=useCallback(async()=>{
  const selected=current.current;if(!selected || busy.current || held.current)return;
  const epoch=generation.current;const seq=++request.current;
  try{
   if(!selected.roleId){const p=await getProject(selected.projectId);if(epoch===generation.current && seq===request.current){setProject(p);setError(null);}return;}
   const [p,r,state]=await Promise.all([getProject(selected.projectId),getProjectAgent(selected.projectId,selected.roleId),getProjectAgentRuntime(selected.projectId,selected.roleId)]);
   if(epoch!==generation.current || seq!==request.current)return;
   setProject(p);setRole(r);setRuntime(state);setError(null);
  }catch(cause){
   if(epoch!==generation.current || seq!==request.current)return;
   if(cause instanceof ApiError && cause.code==='PROJECT_AGENT_NOT_FOUND'){
    try{
     const [p,roles]=await Promise.all([getProject(selected.projectId),listProjectAgents(selected.projectId)]);
     if(epoch!==generation.current || seq!==request.current)return;
     const next=orderedProjectAgents(p.id,roles.filter(row=>row.id!==selected.roleId && !isRemoved(p.id,row.id)))[0]??null;
     change({projectId:p.id,roleId:next?.id??null},p,next);
     if(selected.roleId)removeProjectAgentRecord(p.id,selected.roleId);
    }catch{if(epoch===generation.current && seq===request.current)setError(t('project.agent.runtimeReadFailed'));}
   }else setError(t('project.agent.runtimeReadFailed'));
  }
  finally{if(epoch===generation.current && seq===request.current)setLoading(false)}
 },[change,isRemoved]);
 useEffect(()=>{
  if(!selection)return;
  let cancelled=false;let timer:ReturnType<typeof setTimeout>;
  const poll=async()=>{await refresh();if(!cancelled && selection.roleId)timer=setTimeout(()=>void poll(),2000)};void poll();
  return()=>{cancelled=true;clearTimeout(timer)};
 },[selection,refresh]);
 useEffect(()=>()=>{generation.current++;request.current++},[]);
 const start=useCallback(async()=>{
  const selected=current.current;if(!selected?.roleId || !role || held.current || busy.current || !runtime?.canStart)return;
  const epoch=generation.current;const seq=++request.current;busy.current=true;setStarting(true);setError(null);
  try{
   const state=await startProjectAgent(selected.projectId,selected.roleId,{expectedVersion:role.version,requestId:globalThis.crypto?.randomUUID?.() ?? `role-${Date.now()}-${Math.random().toString(36).slice(2)}`});
   if(epoch===generation.current && seq===request.current)setRuntime(state);
  }catch{if(epoch===generation.current && seq===request.current){setError(t('project.agent.startUnconfirmed'));setRuntime(previous=>previous?{...previous,status:'unavailable',canStart:false}:null)}}
  finally{if(epoch===generation.current){busy.current=false;setStarting(false)}}
 },[role,runtime]);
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
   }).catch(()=>{if(epoch===generation.current)setError(t('project.agent.runtimeReadFailed'));});
  }
 }),[change,project,isRemoved]);
 return {selection,project,role,runtime,error,loading,starting,refresh,start,isRemoved,
  hold:useCallback((projectId:string,roleId:string)=>{
   if(current.current?.projectId!==projectId || current.current.roleId!==roleId)return()=>{};
   const token=Symbol();held.current=token;request.current++;
   return()=>{if(held.current===token)held.current=null;};
  },[]),
  selectProject:useCallback((p:Project)=>change({projectId:p.id,roleId:null},p),[change]),
  select:useCallback((p:Project,r:ProjectAgentRole)=>{
   if(isRemoved(p.id,r.id))return;
   const next={projectId:p.id,roleId:r.id};
   // A cold deep link can already be selected without being remembered. Persist a resolved entry
   // without resetting its runtime or a user's current Surface/lens on same-role re-entry.
   if(current.current?.projectId===next.projectId && current.current.roleId===next.roleId){persistSelection(next);return;}
   change(next,p,r);
  },[change,isRemoved]),
  clear:useCallback(()=>change(null),[change])};
}
