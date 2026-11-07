import {useCallback, useEffect, useRef, useState} from 'react';
import {t} from '../i18n';
import {ChevronDownIcon, ChevronRightIcon, ListFilterIcon, PlusIcon, SearchIcon, SquareKanbanIcon, XIcon} from '../components/icons.jsx';
import {useBackButton} from '../hooks/useBackButton.js';
import type {ProjectAgentRole} from './contracts.js';
import {useProjectTasks} from './useProjectTasks.js';
import ProjectTaskSheet from './ProjectTaskSheet.js';
import ProjectTaskFilterPopover from './ProjectTaskFilterPopover.js';
import {defaultTaskFilters, hasTaskFilters, normalizeTaskFilters, readTaskFilters, saveTaskFilters, taskMatchesFilters, type ProjectTaskFilters} from './taskFilters.js';
const groups = ['in-review','in-progress','ready','ended'] as const;
type TaskGroup = typeof groups[number];
export default function ProjectTasks({projectId, active, roles, rolesError, rolesLoaded=true, rolesLoading=false, onRetryRoles, onLoaded, onNotice, onViewExecution}: {
  onViewExecution?:(roleId:string,role?:ProjectAgentRole)=>void;
  rolesLoaded?:boolean;rolesLoading?:boolean;
  projectId: string; active: boolean; roles: readonly ProjectAgentRole[];
  rolesError: string | null; onRetryRoles: () => void; onLoaded: () => void; onNotice?: (message: string) => void;
}) {
  const pendingNavigation=useRef<{id:string;role?:ProjectAgentRole}|null>(null);
  const data = useProjectTasks(projectId,active);
  const [sheet,setSheet] = useState<{taskId:string|null}|null>(null);
  useEffect(()=>{if(!sheet && pendingNavigation.current){const roleId=pendingNavigation.current;pendingNavigation.current=null;onViewExecution?.(roleId.id,roleId.role);}},[sheet,onViewExecution]);
  const [filterAnchor,setFilterAnchor] = useState<HTMLButtonElement | null>(null);
  const [filters,setFilters] = useState(()=>readTaskFilters(projectId));
  const filtersRef = useRef(filters);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [searchOpen,setSearchOpen] = useState(()=>!!filters.query);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusSearch = useRef(false);
  const [collapsed,setCollapsed] = useState<Record<TaskGroup,boolean>>(()=>({'in-review':false,'in-progress':false,ready:false,ended:true}));
  const rows = useRef(new Map<string,HTMLButtonElement>());
  const resultsRef = useRef<HTMLDivElement>(null);
  const reveal = useRef<string | null>(null);
  const scrollToResults = useRef(false);
  const [scrollReady,setScrollReady] = useState(false);
  // Let ProjectPage finish its delayed initial scroll restoration before an explicit apply/create
  // reveal gets the final say. Both readiness updates share the same React effect batch.
  useEffect(()=>{if(data.loaded){onLoaded();setScrollReady(true);}},[data.loaded,onLoaded]);
  const flushFilters = () => {
    if (saveTimer.current === null) return;
    clearTimeout(saveTimer.current);saveTimer.current=null;
    saveTaskFilters(projectId,filtersRef.current);
  };
  useEffect(()=>()=>flushFilters(),[projectId]);
  useEffect(()=>{if(!active){setSheet(null);setFilterAnchor(null);flushFilters();}},[active]);
  useEffect(()=>{
    if (searchOpen && focusSearch.current) {focusSearch.current=false;searchRef.current?.focus();}
  },[searchOpen]);
  const applyFilters = (next: ProjectTaskFilters, revealResults = true) => {
    const applied = normalizeTaskFilters(next);
    if (saveTimer.current !== null) {clearTimeout(saveTimer.current);saveTimer.current=null;}
    filtersRef.current=applied;
    setFilters(applied);saveTaskFilters(projectId,applied);
    if (revealResults) scrollToResults.current=true;
  };
  const updateQuery = (query: string) => {
    const next = {...filtersRef.current,query};
    filtersRef.current=next;setFilters(next);
    if (saveTimer.current !== null) clearTimeout(saveTimer.current);
    saveTimer.current=setTimeout(()=>{saveTimer.current=null;saveTaskFilters(projectId,filtersRef.current);},350);
  };
  const closeSearch = () => {setSearchOpen(false);applyFilters({...filtersRef.current,query:''},false);};
  // Keep this level registered while details or filters open above it. Re-registering on their close
  // would move search above the Sheet/Dropdown history owner.
  useBackButton(active && searchOpen,closeSearch);
  const closeFilters = useCallback(()=>setFilterAnchor(null),[]);
  const collapse = (status: TaskGroup, value: boolean) => {
    setCollapsed(previous => ({...previous,[status]:value}));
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
  if (filters.type !== 'all') summary.push(t(`project.tasks.type.${filters.type}`));
  if (filters.assignee !== 'all') summary.push(t('project.tasks.filterAgentSummary',{name:filters.assignee === 'unassigned' ? t('project.tasks.unassigned') : roles.find(role=>role.id===filters.roleId)?.name ?? t('project.tasks.roleRemoved')}));
  if (!filters.showEnded) summary.push(t('project.tasks.filterEndedHidden'));
  const clearFilters = () => {setSearchOpen(false);applyFilters(defaultTaskFilters());};

  return <div className="project-tasks">
    <div className="doc-toolbar project-basic-task-toolbar">
      <div className="doc-find">
        {!searchOpen && <button type="button" className="doc-zoom-btn doc-zoom-icon" aria-label={t('project.tasks.filterSearch')} aria-expanded={false}
          onClick={()=>{focusSearch.current=true;setSearchOpen(true);}}><SearchIcon/></button>}
        {searchOpen && <><SearchIcon/><input ref={searchRef} className="doc-find-input" type="search" value={filters.query}
          onChange={event=>updateQuery(event.target.value)} onBlur={flushFilters} placeholder={t('project.tasks.filterSearchHint')}
          aria-label={t('project.tasks.filterSearch')} enterKeyHint="search" autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}/>
          <button type="button" className="doc-zoom-btn doc-zoom-icon" onClick={closeSearch} aria-label={t('common.close')}><XIcon/></button></>}
      </div>
      <button type="button" className="doc-zoom-btn doc-zoom-icon" aria-label={t('project.tasks.filter')} title={t('project.tasks.filter')} aria-haspopup="dialog" aria-expanded={!!filterAnchor}
        onClick={event=>{const anchor=event.currentTarget;setFilterAnchor(previous=>previous?null:anchor);}}><ListFilterIcon/></button>
      <button type="button" className="doc-zoom-btn doc-zoom-icon" aria-label={t('project.tasks.board')} title={t('project.tasks.board')} disabled><SquareKanbanIcon/></button>
      <button type="button" className="doc-zoom-btn doc-zoom-icon project-task-add" aria-label={t('project.tasks.new')} title={t('project.tasks.new')}
        onClick={()=>setSheet({taskId:null})}><PlusIcon/></button>
    </div>
    {!!summary.length && <div className="project-basic-task-filter-summary"><span>{summary.join(' · ')}</span><button type="button" onClick={clearFilters}>{t('project.tasks.filterClear')}</button></div>}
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
            const assigneeName = task.assigneeRoleId === null ? t('project.tasks.unassigned') : roles.find(role=>role.id===task.assigneeRoleId)?.name ?? t(rolesError ? 'project.tasks.roleUnavailable' : !rolesLoaded || rolesLoading ? 'project.tasks.rolesLoading' : 'project.tasks.roleRemoved');
            const pendingExecution = (status==='ready' || task.needsContinuation) && task.execution && ['queued','dispatching','unknown'].includes(task.execution.phase) ? task.execution : null;
            return <button type="button" className="project-basic-task-row" key={task.id}
              ref={row=>{if(row)rows.current.set(task.id,row);else rows.current.delete(task.id);}} onClick={()=>setSheet({taskId:task.id})}>
              <span className="project-basic-task-row-description">{task.description}</span>
              <span className="project-basic-task-tags"><span className="project-basic-task-tag">{t(`project.tasks.type.${task.type}`)}</span><span className="project-basic-task-tag" title={assigneeName}>{assigneeName}</span></span>
              {pendingExecution ? <small className="project-basic-task-outcome">{t(`project.tasks.executionLabel.${pendingExecution.phase}`)}</small> : task.status==='in-progress' && task.needsContinuation && <small className="project-basic-task-outcome">{t('project.tasks.needsContinuation')}</small>}
              {status === 'ended' && <small className="project-basic-task-outcome">{t(`project.tasks.status.${task.status}`)}</small>}
            </button>;
          })}</div>}
        </section>;
      })}
    </div>
    {filterAnchor && active && <ProjectTaskFilterPopover anchor={filterAnchor} filters={filters} roles={roles} rolesError={rolesError} onRetryRoles={onRetryRoles}
      onClose={closeFilters} onApply={next=>{applyFilters({...next,query:filtersRef.current.query});setFilterAnchor(null);}}/>}
    {sheet && active && <ProjectTaskSheet key={sheet.taskId??'new'} projectId={projectId} taskId={sheet.taskId} roles={roles} rolesError={rolesError} onRetryRoles={onRetryRoles}
      rolesLoaded={rolesLoaded} rolesLoading={rolesLoading}
      onClose={()=>setSheet(null)} onViewExecution={(roleId,role)=>{setSheet(null);pendingNavigation.current={id:roleId,...(role?{role}:{})};}} onSaved={(task,mutation=true)=>{
        if (!sheet.taskId) {
          reveal.current=task.id;scrollToResults.current=false;
          if (!taskMatchesFilters(task,filters)) {
            setSearchOpen(false);applyFilters(defaultTaskFilters(),false);onNotice?.(t('project.tasks.filterClearedForNew'));
          }
          collapse('ready',false);
        }
        data.record(task,mutation);
      }} onDeleted={data.remove}/>}
  </div>;
}
