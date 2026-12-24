import { insertAt } from '../components/desktopNavigationOrder.js';
import {projectListReads, useProjectListDemand} from './projectListReads.js';
import {useCallback, useEffect, useRef, useState} from 'react';
import {listProjectAgents} from './api.js';
import type {ProjectAgentRole} from './contracts.js';
import {moveTarget} from '../windowOrder.js';

export const PROJECT_AGENT_CHANGE_EVENT = 'handmux-project-agent-change';
const CHANGE_KEY = 'handmux.project-agent-change';
const ORDER_PREFIX = 'handmux.project-agent-order.';
export type ProjectAgentChange = {kind:'saved'; role:ProjectAgentRole} | {kind:'removed'; projectId:string; roleId:string} | {kind:'order'; projectId:string} | {kind:'projectRemoved'; projectId:string};
function publish(change:ProjectAgentChange):void {
  window.dispatchEvent(new CustomEvent(PROJECT_AGENT_CHANGE_EVENT,{detail:change}));
  try { localStorage.setItem(CHANGE_KEY,JSON.stringify({...change,nonce:Math.random()})); } catch { /* device storage unavailable */ }
}
export const removeProjectLists = (projectId: string): void => {
  try { localStorage.removeItem(ORDER_PREFIX + projectId); } catch { /* optional preference */ }
  publish({kind: 'projectRemoved', projectId});
};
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
    try {const value=JSON.parse(event.newValue) as ProjectAgentChange;if(['saved','removed','order','projectRemoved'].includes(value.kind))listener(value);}catch{/* ignore malformed preference */}
  };
  window.addEventListener(PROJECT_AGENT_CHANGE_EVENT,local);window.addEventListener('storage',external);
  return()=>{window.removeEventListener(PROJECT_AGENT_CHANGE_EVENT,local);window.removeEventListener('storage',external);};
}

export interface ProjectAgentsState {
  roles: ProjectAgentRole[];
  loaded: boolean;
  initialReadSettled: boolean;
  loading: boolean;
  error: string | null;
}
const empty = (): ProjectAgentsState => ({roles: [], loaded: false, initialReadSettled: false, loading: false, error: null});

const displayLists = projectListReads(id => listProjectAgents(id));

export function useProjectAgents(projectIds: readonly string[], active: boolean) {
  const [states, setStates] = useState<Record<string, ProjectAgentsState>>({});
  // Only an outstanding list can race a local save. Its overlay also identifies the current request.
  const pending = useRef(new Map<string, Map<string, ProjectAgentRole>>());
  const tombstones = useRef(new Set<string>());
  const removed = useRef(new Set<string>());
  const [,setOrderRevision] = useState(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const read = useCallback(async (projectId: string, display: boolean): Promise<void> => {
    if (tombstones.current.has(projectId)) return;
    const saved = new Map<string, ProjectAgentRole>();
    pending.current.set(projectId, saved);
    const current = () => mounted.current && pending.current.get(projectId) === saved;
    setStates(rows => ({...rows, [projectId]: {...rows[projectId] ?? empty(), loading: true, error: null}}));
    try {
      const roles = display
        ? await displayLists.read(projectId, pending)
        : await listProjectAgents(projectId);
      if (!current()) return;
      const merged = new Map(roles.filter(role=>!removed.current.has(role.id)).map(role => [role.id, role]));
      for (const [id, role] of saved) {
        if ((merged.get(id)?.version ?? 0) <= role.version) merged.set(id, role);
      }
      setStates(rows => ({...rows, [projectId]: {roles: [...merged.values()], loaded: true, initialReadSettled: true, loading: false, error: null}}));
    } catch (cause) {
      if (current()) setStates(rows => ({...rows, [projectId]: {...rows[projectId] ?? empty(), initialReadSettled: true, loading: false, error: cause instanceof Error ? cause.message : String(cause)}}));
    } finally {
      if (current()) pending.current.delete(projectId);
    }
  }, []);
  const refresh = useCallback((id: string) => {
    displayLists.invalidate(id);
    return read(id, false);
  }, [read]);
  const load = useCallback((id: string) => read(id, true), [read]);
  const release = useCallback((id: string) => {
    pending.current.delete(id);
    displayLists.release(id, pending);
  }, []);
  useProjectListDemand(projectIds, active, load, release);

  const recordLocal = (role: ProjectAgentRole): void => {
    if (!mounted.current || tombstones.current.has(role.projectId) || removed.current.has(role.id)) return;
    const saved = pending.current.get(role.projectId);
    if (saved && (saved.get(role.id)?.version ?? 0) <= role.version) saved.set(role.id, role);
    setStates(rows => {
      const state = rows[role.projectId] ?? empty();
      const roles = state.roles.some(row => row.id === role.id) ? state.roles.map(row => row.id === role.id && row.version <= role.version ? role : row) : [...state.roles, role];
      // A successful save is not proof that the complete list has loaded.
      return {...rows, [role.projectId]: {...state, roles}};
    });
  };
  useEffect(()=>subscribeProjectAgents(change=>{
    if(change.kind==='order'){setOrderRevision(value=>value+1);return;}
    displayLists.invalidate(change.kind === 'saved' ? change.role.projectId : change.projectId);
    if(change.kind==='saved'){recordLocal(change.role);return;}
    if (change.kind === 'projectRemoved') {
      tombstones.current.add(change.projectId);
      pending.current.delete(change.projectId);
      setStates(rows => {
        if (!rows[change.projectId]) return rows;
        const next = {...rows};
        delete next[change.projectId];
        return next;
      });
      return;
    }
    removed.current.add(change.roleId);
    pending.current.get(change.projectId)?.delete(change.roleId);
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
  const orderedStates=Object.fromEntries(Object.entries(states).map(([projectId,state])=>[projectId,{...state,roles:orderedProjectAgents(projectId,state.roles)}]));
  const isProjectRemoved = (projectId: string): boolean => tombstones.current.has(projectId);
  return {states:orderedStates, refresh, record, remove, move, removeProject: removeProjectLists, isProjectRemoved};
}

export function reorderProjectItems(projectId: string, visible: string[], id: string, destination: number): boolean {
  try {
    const key = ORDER_PREFIX + projectId;
    const saved: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    const ids = Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string') : [];
    const all = [...new Set([...ids, ...visible])];
    const order = insertAt(all, visible, id, destination);
    if (!order) return false;
    localStorage.setItem(key, JSON.stringify(order));
  } catch { return false; }
  publish({kind:'order',projectId});
  return true;
}

export function moveProjectItem(projectId:string,items:readonly {id:string}[],id:string,direction:'left'|'right'):boolean {
  const ordered = orderedProjectAgents(projectId, items);
  const target = moveTarget(ordered, id, direction);
  return !target || reorderProjectItems(projectId, ordered.map(row => row.id), id, ordered.indexOf(target));
}
