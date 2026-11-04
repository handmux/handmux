import {useState} from 'react';
import {t} from '../i18n';
import {useBackButton} from '../hooks/useBackButton.js';
import {OverlayPortal} from '../overlays/OverlayHost.js';
import {XIcon} from '../components/icons.jsx';
import Dropdown from '../components/Dropdown.js';
import type {ProjectAgentRole} from './contracts.js';
import {defaultTaskFilters, normalizeTaskFilters, type ProjectTaskFilters} from './taskFilters.js';

export default function ProjectTaskFilterSheet({filters,roles,rolesError,onRetryRoles,onApply,onClose}: {
  filters: ProjectTaskFilters; roles: readonly ProjectAgentRole[]; rolesError: string | null;
  onRetryRoles: () => void; onApply: (filters: ProjectTaskFilters) => void; onClose: () => void;
}) {
  const [draft,setDraft] = useState<ProjectTaskFilters>(()=>({...filters}));
  // View preferences have no server draft. Back discards them; Dropdown owns its own top layer.
  useBackButton(true,onClose);
  const missingRole = draft.assignee === 'role' && !roles.some(role=>role.id===draft.roleId);
  const assigneeValue = draft.assignee === 'role' ? `role:${draft.roleId}` : draft.assignee;
  return <OverlayPortal>
    <div className="settings-backdrop bind-session-backdrop" onClick={onClose}/>
    <div className="settings-card bind-session-sheet project-task-filter-sheet" role="dialog" aria-modal="true" aria-label={t('project.tasks.filterTitle')}>
      <div className="bind-sheet-grabber" aria-hidden="true"><i/></div>
      <div className="settings-head project-task-filter-head">
        <button type="button" className="project-task-head-action" onClick={()=>setDraft(defaultTaskFilters())}>{t('project.tasks.filterReset')}</button>
        <span className="settings-title">{t('project.tasks.filterTitle')}</span>
        <button type="button" className="settings-close" onClick={onClose} aria-label={t('common.close')}><XIcon/></button>
      </div>
      <div className="bind-sheet-body bind-sheet-page bind-sheet-form-body">
        <div className="opt"><label className="settings-label" htmlFor="project-task-filter-query">{t('project.tasks.filterSearch')}</label>
          <input id="project-task-filter-query" className="bind-input" type="search" autoComplete="off" value={draft.query} placeholder={t('project.tasks.filterSearchHint')} onChange={event=>setDraft({...draft,query:event.target.value})}/></div>
        <div className="opt"><div className="settings-label" id="project-task-filter-type">{t('project.tasks.type')}</div>
          <div className="project-task-filter-types" role="group" aria-labelledby="project-task-filter-type">{(['all','feature','bug','task'] as const).map(type=><button type="button" className="fontbtn" key={type} aria-pressed={draft.type===type} onClick={()=>setDraft({...draft,type})}>{t(type==='all'?'project.tasks.filterAll':`project.tasks.type.${type}`)}</button>)}</div></div>
        <div className="opt"><div className="settings-label">{t('project.tasks.assignee')}</div>
          <Dropdown value={assigneeValue} ariaLabel={t('project.tasks.assignee')} options={[
            {value:'all',label:t('project.tasks.filterAllAgents')},{value:'unassigned',label:t('project.tasks.unassigned')},
            ...roles.map(role=>({value:`role:${role.id}`,label:role.name})),
            ...(missingRole ? [{value:`role:${draft.roleId}`,label:t('project.tasks.roleRemoved')}] : []),
          ]} onChange={value=>setDraft({...draft,assignee:value==='all'?'all':value==='unassigned'?'unassigned':'role',roleId:value==='all'||value==='unassigned'?'':value.slice(5)})}/>
          {rolesError && <div className="workspace-load-error" role="alert"><span>{rolesError}</span><button type="button" onClick={onRetryRoles}>{t('common.retry')}</button></div>}
        </div>
        <label className="project-task-filter-switch"><span>{t('project.tasks.filterShowEnded')}</span><span className="cmd-switch">
          <input type="checkbox" checked={draft.showEnded} onChange={event=>setDraft({...draft,showEnded:event.target.checked})}/>
          <span className="cmd-switch-track" aria-hidden="true"/><span className="cmd-switch-knob" aria-hidden="true"/>
        </span></label>
      </div>
      <div className="settings-btns bind-actions project-task-filter-actions">
        <button type="button" className="fontbtn bind-confirm" onClick={()=>onApply(normalizeTaskFilters(draft))}>{t('project.tasks.filterApply')}</button>
      </div>
    </div>
  </OverlayPortal>;
}
