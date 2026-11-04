import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {t} from '../i18n';
import {useBackButton} from '../hooks/useBackButton.js';
import {OverlayPortal} from '../overlays/OverlayHost.js';
import {XIcon} from '../components/icons.jsx';
import Dropdown from '../components/Dropdown.js';
import type {ProjectAgentRole} from './contracts.js';
import {defaultTaskFilters, type ProjectTaskFilters} from './taskFilters.js';

type StructuredFilters = Omit<ProjectTaskFilters,'query'>;
const structured = (filters: ProjectTaskFilters): StructuredFilters => ({
  type:filters.type,assignee:filters.assignee,roleId:filters.roleId,showEnded:filters.showEnded,
});

export default function ProjectTaskFilterPopover({anchor,filters,roles,rolesError,onRetryRoles,onApply,onClose}: {
  anchor: HTMLButtonElement; filters: ProjectTaskFilters; roles: readonly ProjectAgentRole[]; rolesError: string | null;
  onRetryRoles: () => void; onApply: (filters: StructuredFilters) => void; onClose: () => void;
}) {
  const [draft,setDraft] = useState(()=>structured(filters));
  const popoverRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const focused = useRef(false);
  const restoreFocus = useRef(true);
  const [position,setPosition] = useState<{left:number;top:number;maxHeight:number;maxWidth:number} | null>(null);
  // View preferences have no server draft. Back discards them; Dropdown owns its own top layer.
  useBackButton(true,onClose);
  const place = useCallback(()=>{
    const popover = popoverRef.current;
    if (!popover) return;
    if (!anchor.isConnected) {onClose();return;}
    const viewport = window.visualViewport;
    const inset = Number.parseFloat(getComputedStyle(popover).getPropertyValue('--overlay-keyboard-inset')) || 0;
    const leftEdge = (viewport?.offsetLeft ?? 0) + 8;
    const topEdge = (viewport?.offsetTop ?? 0) + 8;
    const rightEdge = leftEdge + (viewport?.width ?? window.innerWidth) - 16;
    const bottomEdge = Math.min((viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight),window.innerHeight-inset) - 8;
    const rect = anchor.getBoundingClientRect();
    if (rect.bottom < topEdge || rect.top > bottomEdge || rect.right < leftEdge || rect.left > rightEdge) {onClose();return;}
    const maxHeight = Math.max(0,bottomEdge-topEdge);
    const maxWidth = Math.max(0,rightEdge-leftEdge);
    const width = Math.min(popover.offsetWidth,maxWidth);
    const height = Math.min(popover.offsetHeight,maxHeight);
    const left = Math.max(leftEdge,Math.min(rect.right-width,rightEdge-width));
    let top = rect.bottom+6;
    if (top+height>bottomEdge) top=rect.top-6-height;
    top=Math.max(topEdge,Math.min(top,bottomEdge-height));
    setPosition(previous=>previous && previous.left===left && previous.top===top && previous.maxHeight===maxHeight && previous.maxWidth===maxWidth
      ? previous : {left,top,maxHeight,maxWidth});
  },[anchor,onClose]);
  useLayoutEffect(()=>{place();},[place]);
  useEffect(()=>{
    const reflow = () => place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reflow);
    if (popoverRef.current) observer?.observe(popoverRef.current);
    window.addEventListener('scroll',reflow,true);window.addEventListener('resize',reflow);
    window.visualViewport?.addEventListener('resize',reflow);window.visualViewport?.addEventListener('scroll',reflow);
    return ()=>{
      observer?.disconnect();window.removeEventListener('scroll',reflow,true);window.removeEventListener('resize',reflow);
      window.visualViewport?.removeEventListener('resize',reflow);window.visualViewport?.removeEventListener('scroll',reflow);
    };
  },[place]);
  useEffect(()=>{
    if (position && !focused.current) {focused.current=true;closeRef.current?.focus({preventScroll:true});}
  },[position]);
  useEffect(()=>{
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && (popoverRef.current?.contains(event.target) || anchor.contains(event.target))) return;
      // Preserve the target of an outside click, including the toolbar search input.
      restoreFocus.current=false;onClose();
    };
    document.addEventListener('pointerdown',outside,true);
    return ()=>{
      document.removeEventListener('pointerdown',outside,true);
      if (restoreFocus.current && anchor.isConnected) anchor.focus({preventScroll:true});
    };
  },[anchor,onClose]);
  const missingRole = draft.assignee === 'role' && !roles.some(role=>role.id===draft.roleId);
  const assigneeValue = draft.assignee === 'role' ? `role:${draft.roleId}` : draft.assignee;
  return <OverlayPortal>
    <div ref={popoverRef} className="doc-info-pop project-task-filter-popover" role="dialog" aria-label={t('project.tasks.filterTitle')}
      style={position ? position : {left:0,top:0,visibility:'hidden'}}>
      <div className="project-task-filter-head">
        <button type="button" className="doc-zoom-btn" onClick={()=>setDraft(structured(defaultTaskFilters()))}>{t('project.tasks.filterReset')}</button>
        <span className="doc-info-title">{t('project.tasks.filterTitle')}</span>
        <button ref={closeRef} type="button" className="doc-zoom-btn doc-zoom-icon" onClick={onClose} aria-label={t('common.close')}><XIcon/></button>
      </div>
      <div className="project-task-filter-body">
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
      <div className="project-task-filter-actions">
        <button type="button" className="doc-zoom-btn" onClick={()=>onApply(draft)}>{t('project.tasks.filterApply')}</button>
      </div>
    </div>
  </OverlayPortal>;
}
