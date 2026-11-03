import {useCallback, useEffect, useRef, useState} from 'react';
import {listProjectTasks} from './api.js';
import type {ProjectTaskRecord} from './contracts.js';
export const taskError = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

export function useProjectTasks(projectId: string, active: boolean) {
  const [state,setState] = useState<{tasks: ProjectTaskRecord[]; loaded: boolean; error: string}>({tasks:[],loaded:false,error:''});
  const epoch = useRef(0), revision = useRef(0);
  const mutations = useRef(new Map<string,{revision:number; task:ProjectTaskRecord}>());
  const removed = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(() => {alive.current=true; return () => {alive.current=false; epoch.current++;};},[]);
  const refresh = useCallback(async () => {
    const request = ++epoch.current, startedRevision = revision.current;
    try {
      const tasks = await listProjectTasks(projectId);
      if (!alive.current || request !== epoch.current) return;
      setState(previous => {
        const latest = new Map(previous.tasks.map(task=>[task.id,task]));
        const merged = new Map(tasks.filter(task=>!removed.current.has(task.id)).map(task=>{
          const current = latest.get(task.id);
          return [task.id,current && current.version>task.version ? current : task];
        }));
        // Only writes made after this request began may fill a missing row. A detail read must
        // never cancel the list refresh or resurrect a task that the server list has removed.
        for (const change of mutations.current.values()) {
          if (change.revision > startedRevision && !removed.current.has(change.task.id)) {
            const current = latest.get(change.task.id);
            merged.set(change.task.id,current && current.version>change.task.version ? current : change.task);
          }
        }
        return {tasks:[...merged.values()],loaded:true,error:''};
      });
    } catch (cause) {
      if (alive.current && request === epoch.current) setState(previous=>({...previous,error:taskError(cause)}));
    }
  },[projectId]);
  useEffect(() => {
    if (!active) return;
    void refresh();
    const resume = () => {if (document.visibilityState !== 'hidden') void refresh();};
    window.addEventListener('focus',resume); document.addEventListener('visibilitychange',resume);
    return () => {epoch.current++; window.removeEventListener('focus',resume);document.removeEventListener('visibilitychange',resume);};
  },[active,refresh]);
  const record = (task: ProjectTaskRecord, mutation = true) => {
    if (!alive.current || task.projectId !== projectId || removed.current.has(task.id)) return;
    if (mutation) mutations.current.set(task.id,{revision:++revision.current,task});
    setState(previous=>{
      const current = previous.tasks.find(row=>row.id===task.id);
      if ((!mutation && !current) || (current && current.version>=task.version)) return previous;
      return {...previous,tasks:[...previous.tasks.filter(row=>row.id!==task.id),task]};
    });
  };
  const remove = (id: string) => {
    removed.current.add(id);mutations.current.delete(id);++revision.current;
    setState(previous=>({...previous,tasks:previous.tasks.filter(row=>row.id!==id)}));
  };
  return {...state,refresh,record,remove};
}
