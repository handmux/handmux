import {useCallback, useEffect, useRef, useState} from 'react';
import {listProjectAgents} from './api.js';
import type {ProjectAgentRole} from './contracts.js';
import {moveTarget} from '../windowOrder.js';

export const PROJECT_AGENT_CHANGE_EVENT = 'handmux-project-agent-change';
const CHANGE_KEY = 'handmux.project-agent-change';
const ORDER_PREFIX = 'handmux.project-agent-order.';
export type ProjectAgentChange = {kind:'saved'; role:ProjectAgentRole} | {kind:'removed'; projectId:string; roleId:string} | {kind:'order'; projectId:string};
function publish(change:ProjectAgentChange):void {
  window.dispatchEvent(new CustomEvent(PROJECT_AGENT_CHANGE_EVENT,{detail:change}));
  try { localStorage.setItem(CHANGE_KEY,JSON.stringify({...change,nonce:Math.random()})); } catch { /* device storage unavailable */ }
}
export const removeProjectAgentRecord=(projectId:string,roleId:string):void=>publish({kind:'removed',projectId,roleId});
export function orderedProjectAgents<T extends {id:string}>(projectId:string,roles:readonly T[]):T[] {
  let ids:string[]=[];
  try { const saved:unknown=JSON.parse(localStorage.getItem(ORDER_PREFIX+projectId)||'[]');if(Array.isArray(saved))ids=saved.filter((id):id is string=>typeof id==='string'); } catch { /* use server order */ }
  const rank=new Map(ids.map((id,index)=>[id,index]));
  return [...roles].sort((a,b)=>(rank.get(a.id)??ids.length)-(rank.get(b.id)??ids.length));
}
export function subscribeProjectAgents(listener:(change:ProjectAgentChange)=>void):()=>void {
  const local=(event:Event)=>listener((event as CustomEvent<ProjectAgentChange>).detail);
  const external=(event:StorageEvent)=>{
    if(event.key?.startsWith(ORDER_PREFIX)){listener({kind:'order',projectId:event.key.slice(ORDER_PREFIX.length)});return;}
    if(event.key!==CHANGE_KEY || !event.newValue)return;
    try {const value=JSON.parse(event.newValue) as ProjectAgentChange;if(['saved','removed','order'].includes(value.kind))listener(value);}catch{/* ignore malformed preference */}
  };
  window.addEventListener(PROJECT_AGENT_CHANGE_EVENT,local);window.addEventListener('storage',external);
  return()=>{window.removeEventListener(PROJECT_AGENT_CHANGE_EVENT,local);window.removeEventListener('storage',external);};
}

export interface ProjectAgentsState {
  roles: ProjectAgentRole[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
}
const empty = (): ProjectAgentsState => ({roles: [], loaded: false, loading: false, error: null});

export function useProjectAgents(projectIds: readonly string[], active: boolean) {
  const [states, setStates] = useState<Record<string, ProjectAgentsState>>({});
  const epochs = useRef(new Map<string, number>());
  const mutations = useRef(new Map<string, {revision: number; role: ProjectAgentRole}>());
  const revision = useRef(0);
  const tombstones = useRef(new Set<string>());
  const removed = useRef(new Set<string>());
  const [,setOrderRevision] = useState(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const refresh = useCallback(async (projectId: string): Promise<void> => {
    if (tombstones.current.has(projectId)) return;
    const epoch = (epochs.current.get(projectId) ?? 0) + 1;
    epochs.current.set(projectId, epoch);
    const startedRevision = revision.current;
    const current = () => mounted.current && epochs.current.get(projectId) === epoch && !tombstones.current.has(projectId);
    setStates(rows => ({...rows, [projectId]: {...rows[projectId] ?? empty(), loading: true, error: null}}));
    try {
      const roles = await listProjectAgents(projectId);
      if (!current()) return;
      const merged = new Map(roles.filter(role=>!removed.current.has(role.id)).map(role => [role.id, role]));
      for (const mutation of mutations.current.values()) {
        if (mutation.role.projectId === projectId && !removed.current.has(mutation.role.id) && mutation.revision > startedRevision) merged.set(mutation.role.id, mutation.role);
      }
      setStates(rows => ({...rows, [projectId]: {roles: [...merged.values()], loaded: true, loading: false, error: null}}));
    } catch (cause) {
      if (current()) setStates(rows => ({...rows, [projectId]: {...rows[projectId] ?? empty(), loading: false, error: cause instanceof Error ? cause.message : String(cause)}}));
    }
  }, []);
  const idsKey = JSON.stringify(projectIds);
  useEffect(() => {
    if (!active) return;
    const ids = JSON.parse(idsKey) as string[];
    for (const id of ids) void refresh(id);
    return () => { for (const id of ids) epochs.current.set(id, (epochs.current.get(id) ?? 0) + 1); };
  }, [idsKey, active, refresh]);
  const recordLocal = (role: ProjectAgentRole): void => {
    if (!mounted.current || tombstones.current.has(role.projectId) || removed.current.has(role.id)) return;
    mutations.current.set(role.id, {revision: ++revision.current, role});
    setStates(rows => {
      const state = rows[role.projectId] ?? empty();
      const roles = state.roles.some(row => row.id === role.id) ? state.roles.map(row => row.id === role.id && row.version <= role.version ? role : row) : [...state.roles, role];
      // A successful save is not proof that the complete list has loaded.
      return {...rows, [role.projectId]: {...state, roles}};
    });
  };
  useEffect(()=>subscribeProjectAgents(change=>{
    if(change.kind==='order'){setOrderRevision(value=>value+1);return;}
    if(change.kind==='saved'){recordLocal(change.role);return;}
    removed.current.add(change.roleId);mutations.current.delete(change.roleId);
    // Keep an in-flight initial list alive; its tombstone filter removes this role on completion.
    setStates(rows=>{
      const state=rows[change.projectId];
      return state ? {...rows,[change.projectId]:{...state,roles:state.roles.filter(role=>role.id!==change.roleId)}} : rows;
    });
  }),[]);
  const record=(role:ProjectAgentRole):void=>publish({kind:'saved',role});
  const remove=removeProjectAgentRecord;
  const move=(projectId:string,roles:readonly ProjectAgentRole[],roleId:string,direction:'left'|'right'):boolean=>{
    const ordered=orderedProjectAgents(projectId,roles);const target=moveTarget(ordered,roleId,direction);if(!target)return true;
    const ids=ordered.map(role=>role.id);const index=ids.indexOf(roleId);const other=ids.indexOf(target.id);
    [ids[index],ids[other]]=[ids[other]!,ids[index]!];
    try{localStorage.setItem(ORDER_PREFIX+projectId,JSON.stringify(ids));}catch{return false;}
    publish({kind:'order',projectId});return true;
  };
  const removeProject = (projectId: string): void => {
    tombstones.current.add(projectId);
    epochs.current.set(projectId, (epochs.current.get(projectId) ?? 0) + 1);
    for (const [id, mutation] of mutations.current) if (mutation.role.projectId === projectId) mutations.current.delete(id);
    setStates(rows => {const next = {...rows}; delete next[projectId]; return next;});
  };
  const orderedStates=Object.fromEntries(Object.entries(states).map(([projectId,state])=>[projectId,{...state,roles:orderedProjectAgents(projectId,state.roles)}]));
  return {states:orderedStates, refresh, record, remove, move, removeProject};
}

export function moveProjectItem(projectId:string,items:readonly {id:string}[],id:string,direction:'left'|'right'):boolean {
 const ordered=orderedProjectAgents(projectId,items),target=moveTarget(ordered,id,direction);if(!target)return true;
 const ids=ordered.map(row=>row.id),a=ids.indexOf(id),b=ids.indexOf(target.id);[ids[a],ids[b]]=[ids[b]!,ids[a]!];
 try{localStorage.setItem(ORDER_PREFIX+projectId,JSON.stringify(ids))}catch{return false;}publish({kind:'order',projectId});return true;
}
