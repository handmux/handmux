import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {t} from '../i18n';
import {ChevronDownIcon, ChevronRightIcon, PlusIcon} from '../components/icons.jsx';
import type {ProjectAgentRole} from './contracts.js';
import {useProjectTasks} from './useProjectTasks.js';
import ProjectTaskSheet from './ProjectTaskSheet.js';
const groups = ['in-review','in-progress','ready','ended'] as const;
type TaskGroup = typeof groups[number];
const preferenceKey = (projectId: string) => `handmux.project-basic-task-groups.${projectId}`;
function readCollapsed(projectId: string): Record<TaskGroup,boolean> {
  const defaults = {'in-review':false,'in-progress':false,ready:false,ended:true};
  try {
    const value: unknown = JSON.parse(localStorage.getItem(preferenceKey(projectId)) ?? 'null');
    if (value && typeof value === 'object') for (const status of groups) {
      const record = value as Record<string,unknown>;
      const saved = status === 'ended' ? record.ended ?? record.completed : record[status];
      if (typeof saved === 'boolean') defaults[status] = saved;
    }
  } catch { /* Device preferences are optional. */ }
  return defaults;
}
export default function ProjectTasks({projectId, active, roles, rolesError, onRetryRoles, onLoaded}: {
  projectId: string; active: boolean; roles: readonly ProjectAgentRole[];
  rolesError: string | null; onRetryRoles: () => void; onLoaded: () => void;
}) {
  const data = useProjectTasks(projectId,active);
  const [sheet,setSheet] = useState<{taskId:string|null}|null>(null);
  const [collapsed,setCollapsed] = useState(()=>readCollapsed(projectId));
  const rows = useRef(new Map<string,HTMLButtonElement>());
  const reveal = useRef<string | null>(null);
  useEffect(()=>{if(data.loaded)onLoaded();},[data.loaded,onLoaded]);
  useEffect(()=>{if(!active)setSheet(null);},[active]);
  const collapse = (status: TaskGroup, value: boolean) => {
    setCollapsed(previous => {
      const next = {...previous,[status]:value};
      try {localStorage.setItem(preferenceKey(projectId),JSON.stringify(next));} catch { /* Keep this visit's preference. */ }
      return next;
    });
  };
  useLayoutEffect(()=>{
    if (!reveal.current) return;
    const row = rows.current.get(reveal.current);
    if (row) {row.scrollIntoView({block:'nearest'});reveal.current=null;}
  },[data.tasks,collapsed]);
  const tasks = [...data.tasks].sort((a,b)=>a.createdAt===b.createdAt ? (a.id<b.id?-1:a.id>b.id?1:0) : a.createdAt>b.createdAt?-1:1);
  return <div className="project-tasks">
    <div className="project-resource-section-head project-basic-task-toolbar"><h2>{t('project.tasks')} {data.loaded && <span className="project-resource-count">{data.tasks.length}</span>}</h2>
      <button type="button" className="project-resource-add" onClick={()=>setSheet({taskId:null})}><PlusIcon/>{t('project.tasks.newAction')}</button>
    </div>
    {data.error && <div className="workspace-load-error" role="alert"><span>{data.error}</span><button type="button" onClick={()=>void data.refresh()}>{t('common.retry')}</button></div>}
    {!data.loaded && !data.error && <div className="bind-session-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">{[0,1,2].map(row=><div key={row} className="bind-session-skeleton-row" aria-hidden="true"><i/><i/><i/></div>)}</div>}
    {data.loaded && groups.map(status=>{
      const entries = tasks.filter(task=>status === 'ended' ? task.status === 'completed' || task.status === 'archived' : task.status===status);
      return <section className={`project-basic-task-group${status==='ended'?' is-ended':''}`} key={status}>
        <button type="button" className="project-basic-task-group-toggle" aria-expanded={!collapsed[status]} aria-controls={`project-basic-task-group-${status}`} onClick={()=>collapse(status,!collapsed[status])}>
          <span><span className="project-basic-task-status" data-status={status}>{t(status === 'ended' ? 'project.tasks.ended' : `project.tasks.status.${status}`)}</span> <span className="project-resource-count">{entries.length}</span></span>{collapsed[status]?<ChevronRightIcon/>:<ChevronDownIcon/>}
        </button>
        {!collapsed[status] && <div className={entries.length ? 'project-basic-task-rows' : undefined} id={`project-basic-task-group-${status}`}>{entries.map(task=><button type="button" className="project-basic-task-row" key={task.id}
          ref={row=>{if(row)rows.current.set(task.id,row);else rows.current.delete(task.id);}} onClick={()=>setSheet({taskId:task.id})}><span>{task.description}</span>{status === 'ended' && <small className="project-basic-task-outcome"><span className="project-basic-task-status" data-status={task.status}>{t(`project.tasks.status.${task.status}`)}</span></small>}</button>)}</div>}
      </section>;
    })}
    {sheet && active && <ProjectTaskSheet key={sheet.taskId??'new'} projectId={projectId} taskId={sheet.taskId} roles={roles} rolesError={rolesError} onRetryRoles={onRetryRoles}
      onClose={()=>setSheet(null)} onSaved={(task,mutation=true)=>{
        data.record(task,mutation);
        if (!sheet.taskId) {collapse('ready',false);reveal.current=task.id;}
      }} onDeleted={data.remove}/>}
  </div>;
}
