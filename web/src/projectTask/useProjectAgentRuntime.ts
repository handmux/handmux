import {useCallback,useEffect,useRef,useState} from 'react';
import {getProject,getProjectAgent,getProjectAgentRuntime,startProjectAgent} from './api.js';
import type {Project,ProjectAgentRole,ProjectAgentRuntimeState} from './contracts.js';
import {t} from '../i18n';
import {readRoute} from '../hashRoute.js';
const KEY='handmux.project-agent-selection';
interface Selection {projectId:string;roleId:string}
function persistSelection(next:Selection|null):void {
 try{if(next)localStorage.setItem(KEY,JSON.stringify(next));else localStorage.removeItem(KEY)}catch{/* device storage unavailable */}
}
function remembered():Selection|null {
 const route=readRoute();if(route.projectId && route.roleId)return {projectId:route.projectId,roleId:route.roleId};
 try{const value=JSON.parse(localStorage.getItem(KEY)||'null');return value && typeof value.projectId==='string' && typeof value.roleId==='string'?value:null}catch{return null}
}
export function useProjectAgentRuntime() {
 const [selection,setSelection]=useState<Selection|null>(remembered);
 const [project,setProject]=useState<Project|null>(null);const [role,setRole]=useState<ProjectAgentRole|null>(null);
 const [runtime,setRuntime]=useState<ProjectAgentRuntimeState|null>(null);const [error,setError]=useState<string|null>(null);
 const [loading,setLoading]=useState(false);const [starting,setStarting]=useState(false);
 const current=useRef(selection);const generation=useRef(0);const request=useRef(0);const busy=useRef(false);
 const change=useCallback((next:Selection|null,p:Project|null=null,r:ProjectAgentRole|null=null)=>{
  generation.current++;request.current++;busy.current=false;current.current=next;
  setSelection(next);setProject(p);setRole(r);setRuntime(null);setError(null);setStarting(false);setLoading(!!next);
  persistSelection(next);
 },[]);
 const refresh=useCallback(async()=>{
  const selected=current.current;if(!selected || busy.current)return;
  const epoch=generation.current;const seq=++request.current;
  try{
   const [p,r,state]=await Promise.all([getProject(selected.projectId),getProjectAgent(selected.projectId,selected.roleId),getProjectAgentRuntime(selected.projectId,selected.roleId)]);
   if(epoch!==generation.current || seq!==request.current)return;
   setProject(p);setRole(r);setRuntime(state);setError(null);
  }catch{if(epoch===generation.current && seq===request.current)setError(t('project.agent.runtimeReadFailed'))}
  finally{if(epoch===generation.current && seq===request.current)setLoading(false)}
 },[]);
 useEffect(()=>{
  if(!selection)return;
  let cancelled=false;let timer:ReturnType<typeof setTimeout>;
  const poll=async()=>{await refresh();if(!cancelled)timer=setTimeout(()=>void poll(),2000)};void poll();
  return()=>{cancelled=true;clearTimeout(timer)};
 },[selection,refresh]);
 useEffect(()=>()=>{generation.current++;request.current++},[]);
 const start=useCallback(async()=>{
  const selected=current.current;if(!selected || !role || busy.current || !runtime?.canStart)return;
  const epoch=generation.current;const seq=++request.current;busy.current=true;setStarting(true);setError(null);
  try{
   const state=await startProjectAgent(selected.projectId,selected.roleId,{expectedVersion:role.version,requestId:globalThis.crypto?.randomUUID?.() ?? `role-${Date.now()}-${Math.random().toString(36).slice(2)}`});
   if(epoch===generation.current && seq===request.current)setRuntime(state);
  }catch{if(epoch===generation.current && seq===request.current){setError(t('project.agent.startUnconfirmed'));setRuntime(previous=>previous?{...previous,status:'unavailable',canStart:false}:null)}}
  finally{if(epoch===generation.current){busy.current=false;setStarting(false)}}
 },[role,runtime]);
 return {selection,project,role,runtime,error,loading,starting,refresh,start,
  select:useCallback((p:Project,r:ProjectAgentRole)=>{
   const next={projectId:p.id,roleId:r.id};
   // A cold deep link can already be selected without being remembered. Persist a resolved entry
   // without resetting its runtime or a user's current Surface/lens on same-role re-entry.
   if(current.current?.projectId===next.projectId && current.current.roleId===next.roleId){persistSelection(next);return;}
   change(next,p,r);
  },[change]),
  clear:useCallback(()=>change(null),[change])};
}
