import { createRequestId } from '../requestId.js';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {t} from '../i18n';
import {useHistoryLayer} from '../hooks/useBackButton.js';
import {ChevronDownIcon, ChevronRightIcon, XIcon} from '../components/icons.jsx';
import Dropdown from '../components/Dropdown.js';
import UsageActionMenu from '../components/UsageActionMenu.js';
import {useModalFocusTrap} from '../hooks/useModalFocusTrap.js';
import {useDesktopPanelFocus} from '../hooks/usePanelFocus.js';
import {OverlayPortal} from '../overlays/OverlayHost.js';
import {applyProjectTaskAction, createProjectTask, deleteProjectTask, getProjectAgent, getProjectTask, updateProjectTask} from './api.js';
import type {ProjectAgentRole, ProjectTaskAction, ProjectTaskInput, ProjectTaskRecord} from './contracts.js';
import {taskError} from './useProjectTasks.js';

type Mode = 'detail' | 'edit' | 'submit' | 'return';
type Confirmation = {message: string; label: string; action: () => void};
const emptyDraft = (): ProjectTaskInput => ({description:'', title:'', type:'task', assigneeRoleId:null});
const draftOf = (task: ProjectTaskRecord): ProjectTaskInput => ({description:task.description, title:task.title, type:task.type, assigneeRoleId:task.assigneeRoleId});

export default function ProjectTaskSheet({projectId, taskId, roles, rolesError, rolesLoaded=true, rolesLoading=false, onRetryRoles, onClose, onSaved, onDeleted, onViewExecution}: {
  onViewExecution?:(roleId:string,role?:ProjectAgentRole)=>void;
  rolesLoaded?:boolean;rolesLoading?:boolean;
  projectId: string; taskId: string | null; roles: readonly ProjectAgentRole[];
  rolesError: string | null; onRetryRoles: () => void;
  onClose: () => void; onSaved: (task: ProjectTaskRecord, mutation?: boolean) => void; onDeleted: (id: string) => void;
}) {
  const viewAfterStart=useRef(false);
  const startRequest=useRef<{id:string;executionId?:string;kind:'start'|'continue'}|null>(null);
  const taskSnapshot=useRef<ProjectTaskRecord|null>(null);
  const [missingRole,setMissingRole]=useState<string|null>(null);
  const [task,setTask] = useState<ProjectTaskRecord | null>(null);
  const [mode,setMode] = useState<Mode>(taskId ? 'detail' : 'edit');
  const panel = useDesktopPanelFocus<HTMLDivElement>(true, mode);
  const [draft,setDraft] = useState<ProjectTaskInput>(emptyDraft);
  const [text,setText] = useState('');
  const [menu,setMenu] = useState<HTMLButtonElement | null>(null);
  const [confirm,setConfirm] = useState<Confirmation | null>(null);
  const [error,setError] = useState('');
  const [conflict,setConflict] = useState(false);
  const [busy,setBusy] = useState(false);
  const [loading,setLoading] = useState(!!taskId);
  const alive = useRef(true), busyRef = useRef(false), readEpoch = useRef(0);
  const modeRef = useRef(mode); modeRef.current = mode;
  const canRefresh = useRef(false); canRefresh.current = mode === 'detail' && !conflict && !menu && !confirm;
  const historyDepth = useRef(0);
  const initialText = useRef('');
  const bodyRef = useRef<HTMLDivElement>(null);
  const confirmDialogRef = useRef<HTMLDivElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const confirmReturnFocusRef = useRef<HTMLElement | null>(null);
  const navigationReturnFocus = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (busy || !navigationReturnFocus.current) return;
    const target=navigationReturnFocus.current;navigationReturnFocus.current=null;
    if(alive.current && target.isConnected && !target.disabled)target.focus({preventScroll:true});
  },[busy]);
  useLayoutEffect(() => {if (bodyRef.current) bodyRef.current.scrollTop=0;},[mode]);
  const dirty = mode === 'edit' ? JSON.stringify(draft) !== JSON.stringify(task ? draftOf(task) : emptyDraft())
    : mode === 'submit' || mode === 'return' ? text !== initialText.current : false;
  const pushLevel = () => {
    const depth = ++historyDepth.current;
    history.push(() => window.history.pushState({projectTask:true,depth},''));
  };
  const dropLevel = () => {if (historyDepth.current > 0) {historyDepth.current--; history.unwind(1);}};
  const dismissConfirm = () => {dropLevel();setConfirm(null);};
  const ask = (value: Confirmation, returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null) => {
    confirmReturnFocusRef.current=returnFocus;pushLevel();setConfirm(value);
  };
  const leave = (action: () => void) => {
    if (busyRef.current) return;
    if (dirty) ask({message:t('project.tasks.discard'),label:t('project.tasks.discardAction'),action});
    else action();
  };
  const close = () => leave(onClose);
  const backToDetail = () => leave(() => {dropLevel();setMode('detail');setError('');setConflict(false);});
  // This Sheet owns its internal detail/editor/menu/confirmation levels, as ScheduledMessagesSheet
  // does. Dropdown retains its own top layer. One Back therefore consumes exactly one visible level.
  const history = useHistoryLayer(true, () => {
    historyDepth.current = Math.max(0,historyDepth.current-1);
    if (confirm) {setConfirm(null);return;}
    if (menu) {setMenu(null);return;}
    if (busyRef.current) {pushLevel();return;}
    if (mode !== 'detail' && taskId) {
      if (dirty) {pushLevel();leave(() => {dropLevel();setMode('detail');setError('');setConflict(false);});}
      else {setMode('detail');setError('');setConflict(false);}
    } else if (dirty) {pushLevel();close();} else onClose();
  });
  useModalFocusTrap({active:!!confirm,dialogRef:confirmDialogRef,initialFocusRef:confirmCancelRef,
    returnFocusRef:confirmReturnFocusRef,onClose:dismissConfirm});
  useEffect(() => {
    alive.current = true; pushLevel();
    return () => {alive.current=false;readEpoch.current++;history.unwind(historyDepth.current);historyDepth.current=0;};
  }, []);

  const rememberSnapshot = (next:ProjectTaskRecord) => {
    const previous=taskSnapshot.current;
    // A newer authoritative ready record with the prior attempt closed proves a new cycle,
    // including a reopen whose response was lost. Pending/unknown attempts always retain identity.
    if((next.status==='ready' || next.needsContinuation) && !next.execution && previous && next.version>previous.version
      && (previous.execution || previous.status==='completed' || previous.status==='archived'))startRequest.current=null;
    taskSnapshot.current=next;
  };
  const reload = async (): Promise<void> => {
    if (!taskId || busyRef.current) return;
    const epoch = ++readEpoch.current;
    setLoading(true);
    try {
      const latest = await getProjectTask(projectId,taskId);
      if (!alive.current || epoch !== readEpoch.current) return;
      rememberSnapshot(latest);setTask(latest);setDraft(draftOf(latest));setError('');setConflict(false);
      onSaved(latest,false);
      if (modeRef.current !== 'detail') {dropLevel();setMode('detail');setText('');}
    } catch (cause) {if (alive.current && epoch === readEpoch.current) setError(taskError(cause));}
    finally {if (alive.current && epoch === readEpoch.current) setLoading(false);}
  };
  useEffect(() => {
    void reload();
    const resume = () => {if (document.visibilityState !== 'hidden' && canRefresh.current) void reload();};
    window.addEventListener('focus',resume);document.addEventListener('visibilitychange',resume);
    return () => {readEpoch.current++;window.removeEventListener('focus',resume);document.removeEventListener('visibilitychange',resume);};
  }, [projectId,taskId]);

  const begin = (next: Exclude<Mode,'detail'>) => {
    if (!task || busyRef.current || loading || conflict || task.status === 'completed' || task.status === 'archived') return;
    readEpoch.current++;
    setDraft(draftOf(task));
    initialText.current = next === 'submit' ? task.result : '';
    setText(initialText.current);setMode(next);setError('');setConflict(false);pushLevel();
  };
  const navigateExecution = async (roleId:string):Promise<boolean> => {
    if(!onViewExecution)return false;
    try{
      const role=await getProjectAgent(projectId,roleId);
      if(!alive.current)return false;
      onClose();onViewExecution(roleId,role);return true;
    }catch(cause){
      if(!alive.current)return false;
      if(cause && typeof cause==='object' && (('code' in cause && cause.code==='PROJECT_AGENT_NOT_FOUND') || ('status' in cause && cause.status===404)))setMissingRole(roleId);
      else setError(taskError(cause));
      return false;
    }
  };
  const viewExecution = async (returnFocus?:HTMLButtonElement) => {
    if(!viewRoleId || viewDisabled || busyRef.current)return;
    busyRef.current=true;setBusy(true);setError('');
    try{if(!await navigateExecution(viewRoleId) && alive.current && returnFocus)navigationReturnFocus.current=returnFocus;}
    finally{busyRef.current=false;if(alive.current)setBusy(false)}
  };
  const perform = async (operation: () => Promise<ProjectTaskRecord | void>): Promise<void> => {
    if (busyRef.current || loading || conflict) return;
    busyRef.current=true;setBusy(true);setLoading(false);setError('');readEpoch.current++;
    try {
      const saved = await operation();
      if (!alive.current) return;
      if (!saved) {onDeleted(taskId!);onClose();return;}
      rememberSnapshot(saved);setTask(saved);setDraft(draftOf(saved));onSaved(saved);
      if(viewAfterStart.current && saved.execution && ['queued','accepted'].includes(saved.execution.phase) && onViewExecution){viewAfterStart.current=false;await navigateExecution(saved.execution.roleId);return;}
      viewAfterStart.current=false;
      if (!taskId) {onClose();return;}
      if (mode !== 'detail') {dropLevel();setMode('detail');setText('');}
    } catch (cause) {
      if (!alive.current) return;
      if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'VERSION_CONFLICT') {
        // Never lift a stale draft's expectedVersion. Reload is an explicit, destructive choice.
        setConflict(true);setError(t('project.tasks.conflict'));
      } else setError(taskError(cause));
    } finally {busyRef.current=false;if (alive.current) setBusy(false);}
  };
  const action = (value: ProjectTaskAction) => {
    if (!task) return;
    viewAfterStart.current=value==='start' || value==='continue';
    if((value==='start' || value==='continue') && (!startRequest.current || startRequest.current.kind!==value || (task.execution && ['rejected','canceled'].includes(task.execution.phase) && startRequest.current.executionId!==task.execution.id))) {
      startRequest.current={kind:value,id:createRequestId('task'),...(task.execution?{executionId:task.execution.id}:{})};
    }
    void perform(async()=>{
      const saved=await applyProjectTaskAction(projectId,task.id,value,task.version,
        value==='start' || value==='continue'?{requestId:startRequest.current!.id}:value==='submit'?{result:text}:value==='return'?{reason:text}:undefined);
      if((value==='reopen' || value==='return') && (saved.status==='ready' || saved.needsContinuation) && !saved.execution)startRequest.current=null;
      return saved;
    });
  };
  const save = () => {
    if (!draft.description.trim()) return;
    void perform(() => taskId && task ? updateProjectTask(projectId,taskId,
      locked ? {title:draft.title,type:draft.type} : draft,task.version)
      : createProjectTask(projectId,draft));
  };
  const closeMenu = () => {dropLevel();setMenu(null);};
  const reloadExplicitly = () => {
    if (dirty) ask({message:t('project.tasks.reloadDiscard'),label:t('project.tasks.reload'),action:()=>void reload()});
    else void reload();
  };
  const executionPending=!!task?.execution && ['queued','dispatching','unknown'].includes(task.execution.phase);
  const locked = task?.status === 'in-review' || (!!task?.execution && !['rejected','canceled'].includes(task.execution.phase));
  const ended = task?.status === 'completed' || task?.status === 'archived';
  const blocked = busy || loading || conflict;
  const title = t(!taskId ? 'project.tasks.new' : mode === 'detail' ? 'project.tasks.detail'
    : mode === 'edit' ? 'project.tasks.edit' : mode === 'submit' ? 'project.tasks.submit' : 'project.tasks.return');
  const roleListReady=rolesLoaded && !rolesLoading && !rolesError;
  const viewRoleId=task?.assigneeRoleId ?? task?.execution?.roleId;
  const viewRole=roles.find(role=>role.id===viewRoleId);
  const roleRemoved=!!viewRoleId && (missingRole===viewRoleId || (roleListReady && !viewRole));
  const viewDisabled=blocked || !roleListReady || !viewRole || roleRemoved;
  const needsContinuation=task?.status==='in-progress' && !!task.needsContinuation;
  const missingRoleLabel=t(rolesError?'project.tasks.roleUnavailable':!roleListReady?'project.tasks.rolesLoading':'project.tasks.roleRemoved');
  const unavailableRole = !!draft.assigneeRoleId && !roles.some(role=>role.id===draft.assigneeRoleId);

  return <OverlayPortal>
    <div className="settings-backdrop bind-session-backdrop" onClick={close}/>
    <div {...panel} className="settings-card bind-session-sheet project-basic-task-sheet project-management-dialog" role="dialog" aria-modal="true" aria-label={title} aria-busy={busy || undefined}>
      <div className="bind-sheet-grabber" aria-hidden="true"><i/></div>
      <div className={`settings-head project-basic-task-head${mode === 'detail' ? ' is-detail' : ''}`}>
        {mode !== 'detail' && (taskId ? <button type="button" className="bind-sheet-back" disabled={busy} onClick={backToDetail} aria-label={t('common.back')}><ChevronRightIcon/></button>
          : <span className="bind-sheet-back is-hidden" aria-hidden="true"/>)}
        <span className="settings-title">{title}</span>
        <div className="project-basic-task-head-actions">
          {mode === 'detail' && task && <>
            {!ended && <button type="button" className="project-task-head-action" disabled={blocked} onClick={()=>begin('edit')}>{t('project.tasks.editAction')}</button>}
            <button type="button" className="project-task-head-action project-basic-task-more" disabled={blocked} onClick={event=>{pushLevel();setMenu(event.currentTarget);}} aria-haspopup="menu" aria-expanded={!!menu}>{t('project.tasks.more')}<ChevronDownIcon/></button>
          </>}
          <button type="button" className="settings-close" disabled={busy} onClick={close} aria-label={t('common.close')}><XIcon/></button>
        </div>
      </div>
      <div ref={bodyRef} className="bind-sheet-body bind-sheet-page bind-sheet-form-body project-basic-task-body">
        {error && <div className="bind-error" role="alert">{error}
          {taskId && (conflict || !task || mode === 'detail') ? <button type="button" className="fontbtn" disabled={busy || loading} onClick={reloadExplicitly}>{t(conflict?'project.tasks.reload':'common.retry')}</button> : null}
        </div>}
        {loading && !task && <div className="bind-session-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">{[0,1].map(row=><div key={row} className="bind-session-skeleton-row"><i/><i/><i/></div>)}</div>}
        {mode === 'edit' && <>
          <div className="opt"><label className="settings-label" htmlFor="project-basic-task-description">{t('project.tasks.description')}</label>
            <textarea id="project-basic-task-description" className="bind-input" rows={6} maxLength={100000} value={draft.description} disabled={busy || loading || locked} onChange={event=>setDraft({...draft,description:event.target.value})}/></div>
          <div className="opt"><div className="settings-label" id="project-basic-task-type">{t('project.tasks.type')}</div>
            <div className="project-basic-task-types" role="group" aria-labelledby="project-basic-task-type">{(['feature','bug','task'] as const).map(value=><button type="button" className="fontbtn" key={value} disabled={busy || loading} aria-pressed={draft.type===value} onClick={()=>setDraft({...draft,type:value})}>{t(`project.tasks.type.${value}`)}</button>)}</div></div>
          <div className="opt"><div className="settings-label">{t('project.tasks.assignee')}</div>
            <Dropdown disabled={busy || loading || locked} value={draft.assigneeRoleId??''} ariaLabel={t('project.tasks.assignee')} options={[
              {value:'',label:t('project.tasks.unassigned')},...roles.map(role=>({value:role.id,label:role.name})),
              ...(unavailableRole?[{value:draft.assigneeRoleId!,label:missingRoleLabel}]:[]),
            ]} onChange={value=>setDraft({...draft,assigneeRoleId:value||null})}/>
            {rolesError && <div className="workspace-load-error" role="alert"><span>{rolesError}</span><button type="button" disabled={busy} onClick={onRetryRoles}>{t('common.retry')}</button></div>}
          </div>
          <div className="opt"><label className="settings-label" htmlFor="project-basic-task-title">{t('project.tasks.optionalTitle')}</label>
            <input id="project-basic-task-title" className="bind-input" maxLength={240} value={draft.title} disabled={busy || loading} onChange={event=>setDraft({...draft,title:event.target.value})}/></div>
        </>}
        {(mode === 'submit' || mode === 'return') && <div className="opt"><label className="settings-label" htmlFor="project-basic-task-action-text">{t(mode==='submit'?'project.tasks.result':'project.tasks.reason')}</label>
          <textarea id="project-basic-task-action-text" className="bind-input" rows={7} maxLength={100000} value={text} disabled={busy || loading} onChange={event=>setText(event.target.value)}/></div>}
        {mode === 'detail' && task && <>
          <p className="project-basic-task-description">{task.description}</p>
          {task.title && <p className="project-basic-task-secondary">{task.title}</p>}
          <div className="project-basic-task-meta">
            <span className="project-basic-task-tag">{t(`project.tasks.type.${task.type}`)}</span>
            <span className="project-basic-task-tag" title={roles.find(role=>role.id===task.assigneeRoleId)?.name ?? (task.assigneeRoleId?missingRoleLabel:t('project.tasks.unassigned'))}>{roles.find(role=>role.id===task.assigneeRoleId)?.name ?? (task.assigneeRoleId?missingRoleLabel:t('project.tasks.unassigned'))}</span>
            {task.status !== 'in-review' && <span className="project-basic-task-status" data-status={task.status}>{needsContinuation?t('project.tasks.needsContinuation'):t(`project.tasks.status.${task.status}`)}</span>}
          </div>
          {!task.assigneeRoleId && !ended && !locked && <Dropdown disabled={blocked || locked} value="" ariaLabel={t('project.tasks.assignee')} options={[{value:'',label:t('project.tasks.unassigned')},...roles.map(role=>({value:role.id,label:role.name}))]}
            onChange={roleId=>{if(roleId)void perform(()=>updateProjectTask(projectId,task.id,{assigneeRoleId:roleId},task.version));}}/>}
          {roleRemoved && <p className="project-basic-task-secondary" role="status">{t('project.tasks.executionRoleRemoved')}</p>}
          {viewRoleId && !roleRemoved && !roleListReady && <p className="project-basic-task-secondary" role="status">{t(rolesError?'project.tasks.roleUnavailable':'project.tasks.rolesLoading')}</p>}
          {rolesError && <div className="workspace-load-error" role="alert"><span>{rolesError}</span><button type="button" disabled={busy} onClick={onRetryRoles}>{t('common.retry')}</button></div>}
          {needsContinuation && <p className="project-basic-task-secondary" role="status">{t(executionPending?'project.tasks.repairWaiting':'project.tasks.repairPending')}</p>}
          {task.execution && <p className="project-basic-task-secondary" role="status">{t(`project.tasks.execution.${task.execution.phase}`)}</p>}
          <section className="project-basic-task-text project-basic-task-progress"><h3>{t('project.tasks.progress')}</h3><p className={task.progressNote ? undefined : 'is-empty'}>{task.progressNote || t('project.tasks.noProgress')}</p></section>
          {task.result && <section className="project-basic-task-text"><h3>{t('project.tasks.lastResult')}</h3><p>{task.result}</p></section>}
          {task.returnReason && <section className="project-basic-task-text"><h3>{t('project.tasks.reason')}</h3><p>{task.returnReason}</p></section>}
          {task.status === 'in-review' && <div className="project-basic-task-review"><span>{t('project.tasks.acceptance')}</span><span className="project-basic-task-status" data-status="in-review">{t('project.tasks.status.in-review')}</span></div>}
        </>}
      </div>
      {(mode !== 'detail' || task) && <div className="project-basic-task-actions" role="group" aria-label={t('project.tasks.actions')}>
        {mode !== 'detail' ? <>
          <button type="button" className="fontbtn" disabled={busy} onClick={taskId?backToDetail:close}>{t('common.cancel')}</button>
          <button type="button" className="fontbtn bind-confirm" disabled={blocked || (mode==='edit'?!draft.description.trim():!text.trim())} onClick={()=>{if(mode==='edit')save();else action(mode);}}>{busy?t('project.tasks.saving'):t(mode==='edit'?(taskId?'common.save':'project.tasks.create'):mode==='submit'?'project.tasks.submit':'project.tasks.return')}</button>
        </> : task && <>
          {task.status === 'ready' && <button type="button" className="fontbtn bind-confirm" disabled={blocked || !task.assigneeRoleId || executionPending || !roleListReady || !roles.some(role=>role.id===task.assigneeRoleId)} onClick={()=>action('start')}>{t('project.tasks.start')}</button>}
          {needsContinuation && <button type="button" className="fontbtn bind-confirm" disabled={blocked || executionPending || !task.assigneeRoleId || !roleListReady || !roles.some(role=>role.id===task.assigneeRoleId)} onClick={()=>action('continue')}>{t('project.tasks.continue')}</button>}
          {task.status!=='in-review' && viewRoleId && onViewExecution && <button type="button" className="fontbtn" disabled={viewDisabled} onClick={()=>void viewExecution()}>{t('project.tasks.viewExecution')}</button>}
          {task.status === 'in-progress' && !needsContinuation && <button type="button" className="fontbtn bind-confirm" disabled={blocked} onClick={()=>begin('submit')}>{t('project.tasks.submit')}</button>}
          {task.status === 'in-review' && <><button type="button" className="fontbtn" disabled={blocked} onClick={()=>begin('return')}>{t('project.tasks.return')}</button><button type="button" className="fontbtn bind-confirm" disabled={blocked} onClick={()=>action('complete')}>{t('project.tasks.complete')}</button></>}
          {ended && <button type="button" className="fontbtn bind-confirm" disabled={blocked} onClick={()=>action('reopen')}>{t('project.tasks.reopen')}</button>}
        </>}
      </div>}
    </div>
    {menu && task && <UsageActionMenu className="project-management-menu" anchor={menu} label={t('project.tasks.actions')} onClose={closeMenu} actions={[
      ...(task.status==='in-review' && viewRoleId && onViewExecution ? [{key:'view-execution',label:t('project.tasks.viewExecution'),disabled:viewDisabled,restoreFocusOnSelect:false,onClick:()=>void viewExecution(menu)}] : []),
      ...(!ended ? [{key:'archive',label:t('project.tasks.archive'),disabled:blocked,onClick:()=>action('archive')}] : []),
      {key:'delete',label:t('project.tasks.delete'),danger:true,disabled:blocked,restoreFocusOnSelect:false,
        onClick:()=>ask({message:t('project.tasks.deleteConfirm'),label:t('project.tasks.delete'),action:()=>void perform(()=>deleteProjectTask(projectId,task.id,task.version))},menu)},
    ]}/>}
    {confirm && <div className="settings-confirm-backdrop project-basic-task-confirm" onClick={dismissConfirm}>
      <div ref={confirmDialogRef} className="settings-confirm" role="alertdialog" aria-modal="true" aria-label={confirm.message} onClick={event=>event.stopPropagation()}><p>{confirm.message}</p><div className="settings-confirm-actions">
        <button ref={confirmCancelRef} type="button" onClick={dismissConfirm}>{t('common.cancel')}</button><button type="button" className="danger" onClick={()=>{const apply=confirm.action;dismissConfirm();apply();}}>{confirm.label}</button>
      </div></div>
    </div>}
  </OverlayPortal>;
}
