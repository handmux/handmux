import {useEffect, useRef, useState} from 'react';
import {t} from '../i18n';
import {ChevronDownIcon, ChevronRightIcon, PlusIcon} from '../components/icons.jsx';
import type {ProjectAgentRole} from './contracts.js';
import {useProjectTasks} from './useProjectTasks.js';
import ProjectTaskSheet from './ProjectTaskSheet.js';
import ProjectTaskFilterSheet from './ProjectTaskFilterSheet.js';
import {defaultTaskFilters, hasTaskFilters, normalizeTaskFilters, readTaskFilters, saveTaskFilters, taskMatchesFilters, type ProjectTaskFilters} from './taskFilters.js';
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
export default function ProjectTasks({projectId, active, roles, rolesError, onRetryRoles, onLoaded, onNotice}: {
  projectId: string; active: boolean; roles: readonly ProjectAgentRole[];
  rolesError: string | null; onRetryRoles: () => void; onLoaded: () => void; onNotice?: (message: string) => void;
}) {
  const data = useProjectTasks(projectId,active);
  const [sheet,setSheet] = useState<{taskId:string|null}|null>(null);
  const [filterOpen,setFilterOpen] = useState(false);
  const [filters,setFilters] = useState(()=>readTaskFilters(projectId));
  const [collapsed,setCollapsed] = useState(()=>readCollapsed(projectId));
  const rows = useRef(new Map<string,HTMLButtonElement>());
  const resultsRef = useRef<HTMLDivElement>(null);
  const reveal = useRef<string | null>(null);
  const scrollToResults = useRef(false);
  const [scrollReady,setScrollReady] = useState(false);
  // Let ProjectPage finish its delayed initial scroll restoration before an explicit apply/create
  // reveal gets the final say. Both readiness updates share the same React effect batch.
  useEffect(()=>{if(data.loaded){onLoaded();setScrollReady(true);}},[data.loaded,onLoaded]);
  useEffect(()=>{if(!active){setSheet(null);setFilterOpen(false);}},[active]);
  const applyFilters = (next: ProjectTaskFilters, revealResults = true) => {
    const applied = normalizeTaskFilters(next);
    setFilters(applied);saveTaskFilters(projectId,applied);
    if (revealResults) scrollToResults.current=true;
  };
  const collapse = (status: TaskGroup, value: boolean) => {
    setCollapsed(previous => {
      const next = {...previous,[status]:value};
      try {localStorage.setItem(preferenceKey(projectId),JSON.stringify(next));} catch { /* Keep this visit's preference. */ }
      return next;
    });
  };
  useEffect(()=>{
    if (!scrollReady) return;
    // Creation owns the reveal even if clearing filters is part of that same save.
    if (reveal.current) {
      const row = rows.current.get(reveal.current);
      if (row) {row.scrollIntoView({block:'nearest'});reveal.current=null;scrollToResults.current=false;}
      return;
    }
    if (scrollToResults.current && data.loaded && resultsRef.current) {
      resultsRef.current.scrollIntoView({block:'start'});scrollToResults.current=false;
    }
  },[data.tasks,data.loaded,collapsed,filters,scrollReady]);
  const filtered = hasTaskFilters(filters);
  const tasks = data.tasks.filter(task=>taskMatchesFilters(task,filters))
    .sort((a,b)=>a.createdAt===b.createdAt ? (a.id<b.id?-1:a.id>b.id?1:0) : a.createdAt>b.createdAt?-1:1);
  const summary: string[] = [];
  if (filters.query) summary.push(t('project.tasks.filterSearchSummary',{query:filters.query}));
  if (filters.type !== 'all') summary.push(t(`project.tasks.type.${filters.type}`));
  if (filters.assignee !== 'all') summary.push(t('project.tasks.filterAgentSummary',{name:filters.assignee === 'unassigned' ? t('project.tasks.unassigned') : roles.find(role=>role.id===filters.roleId)?.name ?? t('project.tasks.roleRemoved')}));
  if (!filters.showEnded) summary.push(t('project.tasks.filterEndedHidden'));
  const clearFilters = () => applyFilters(defaultTaskFilters());

  return <div className="project-tasks">
    <div className="project-resource-section-head project-basic-task-toolbar"><h2>{t('project.tasks')}</h2>
      <div className="project-basic-task-toolbar-actions">
        <button type="button" className="project-resource-add" aria-haspopup="dialog" aria-expanded={filterOpen} onClick={()=>setFilterOpen(true)}>{t('project.tasks.filter')}</button>
        <button type="button" className="project-resource-add project-basic-task-board" disabled>{t('project.tasks.board')}</button>
      </div>
    </div>
    {filtered && <div className="project-basic-task-filter-summary"><span>{summary.join(' · ')}</span><button type="button" onClick={clearFilters}>{t('project.tasks.filterClear')}</button></div>}
    {data.error && <div className="workspace-load-error" role="alert"><span>{data.error}</span><button type="button" onClick={()=>void data.refresh()}>{t('common.retry')}</button></div>}
    {!data.loaded && !data.error && <div className="bind-session-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">{[0,1,2].map(row=><div key={row} className="bind-session-skeleton-row" aria-hidden="true"><i/><i/><i/></div>)}</div>}
    <div ref={resultsRef}>
      {data.loaded && filtered && !tasks.length && <p className="project-resource-empty" role="status">{t('project.tasks.filterNoMatch')}</p>}
      {data.loaded && groups.filter(status=>status !== 'ended' || filters.showEnded).map(status=>{
        const entries = tasks.filter(task=>status === 'ended' ? task.status === 'completed' || task.status === 'archived' : task.status===status);
        return <section className={`project-basic-task-group${status==='ended'?' is-ended':''}`} key={status}>
          <button type="button" className="project-basic-task-group-toggle" aria-expanded={!collapsed[status]} aria-controls={`project-basic-task-group-${status}`} onClick={()=>collapse(status,!collapsed[status])}>
            <span>{t(status === 'ended' ? 'project.tasks.ended' : `project.tasks.status.${status}`)} <span className="project-basic-task-status project-basic-task-count" data-status={status}>{entries.length}</span></span>{collapsed[status]?<ChevronRightIcon/>:<ChevronDownIcon/>}
          </button>
          {!collapsed[status] && <div className={entries.length ? 'project-basic-task-rows' : undefined} id={`project-basic-task-group-${status}`}>{entries.map(task=>{
            const assigneeName = task.assigneeRoleId === null ? t('project.tasks.unassigned') : roles.find(role=>role.id===task.assigneeRoleId)?.name ?? t('project.tasks.roleRemoved');
            return <button type="button" className="project-basic-task-row" key={task.id}
              ref={row=>{if(row)rows.current.set(task.id,row);else rows.current.delete(task.id);}} onClick={()=>setSheet({taskId:task.id})}>
              <span className="project-basic-task-row-description">{task.description}</span>
              <span className="project-basic-task-tags"><span className="project-basic-task-tag">{t(`project.tasks.type.${task.type}`)}</span><span className="project-basic-task-tag" title={assigneeName}>{assigneeName}</span></span>
              {status === 'ended' && <small className="project-basic-task-outcome">{t(`project.tasks.status.${task.status}`)}</small>}
            </button>;
          })}</div>}
        </section>;
      })}
    </div>
    <div className="project-basic-task-list-actions">
      <button type="button" className="fontbtn bind-confirm" onClick={()=>setSheet({taskId:null})}><PlusIcon/>{t('project.tasks.new')}</button>
    </div>
    {filterOpen && active && <ProjectTaskFilterSheet filters={filters} roles={roles} rolesError={rolesError} onRetryRoles={onRetryRoles}
      onClose={()=>setFilterOpen(false)} onApply={next=>{applyFilters(next);setFilterOpen(false);}}/>}
    {sheet && active && <ProjectTaskSheet key={sheet.taskId??'new'} projectId={projectId} taskId={sheet.taskId} roles={roles} rolesError={rolesError} onRetryRoles={onRetryRoles}
      onClose={()=>setSheet(null)} onSaved={(task,mutation=true)=>{
        if (!sheet.taskId) {
          reveal.current=task.id;scrollToResults.current=false;
          if (!taskMatchesFilters(task,filters)) {
            applyFilters(defaultTaskFilters(),false);onNotice?.(t('project.tasks.filterClearedForNew'));
          }
          collapse('ready',false);
        }
        data.record(task,mutation);
      }} onDeleted={data.remove}/>}
  </div>;
}
