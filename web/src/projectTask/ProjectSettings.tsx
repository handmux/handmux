import {useEffect,useId,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {ChevronRightIcon,FileTextIcon,XIcon} from '../components/icons.jsx';
import {joinPath} from '../docPath.js';
import {ApiError} from '../apiErrors.js';
import {t} from '../i18n';
import {useBackButton} from '../hooks/useBackButton.js';
import {useModalFocusTrap} from '../hooks/useModalFocusTrap.js';
import {OverlayPortal} from '../overlays/OverlayHost.js';
import {getProject,updateProject} from './api.js';
import type {Project} from './contracts.js';

export const PROJECT_GUIDELINE_FILES = ['AGENTS.md','CLAUDE.md'] as const;

interface Props {project:Project;active:boolean;onSaved:(project:Project)=>void;onNotice:(text:string)=>void;onOpenDoc:(path:string,button:HTMLButtonElement)=>void|Promise<void>}
const draftOf=(project:Project)=>({name:project.name,description:project.description});
const errorText=(error:unknown)=>error instanceof ApiError?error.serverError||error.message:error instanceof Error?error.message:String(error);
function SettingsForm({project,active,onSaved,onNotice,onOpenDoc}:Props){
 const id=useId();
 useLayoutEffect(() => {
  if (!active || !/Android/i.test(navigator.userAgent)) return;
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!viewport) return;

  // Let the browser resize the layout before bringing the focused field into view. The settings
  // panel can then scroll to the field without panning the whole page over already-shrunken content.
  const original = viewport.content;
  const directives = original.split(',').map(part => part.trim())
   .filter(part => part && !/^interactive-widget\s*=/i.test(part));
  const content = [...directives, 'interactive-widget=resizes-content'].join(', ');
  if (content === original) return;
  viewport.content = content;
  return () => {
   if (viewport.content === content) viewport.content = original;
  };
 }, [active]);
 const [baseline,setBaseline]=useState(project),[draft,setDraft]=useState(()=>draftOf(project));
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[conflict,setConflict]=useState(false);
 const alive=useRef(true),busyRef=useRef(false);
 const dirty=JSON.stringify(draft)!==JSON.stringify(draftOf(baseline));
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 useEffect(()=>{
  // External metadata must not lift the expectedVersion beneath an edited draft.
  if(!busyRef.current && !dirty && project.version>baseline.version){setBaseline(project);setDraft(draftOf(project));}
 },[project,dirty,baseline.version]);
 const save=async()=>{
  if(!active||busyRef.current||conflict||!dirty||!draft.name.trim())return;
  busyRef.current=true;setBusy(true);setError('');
  try{
   const saved=await updateProject(project.id,{...draft,name:draft.name.trim()},baseline.version);
   if(!alive.current)return;
   setBaseline(saved);setDraft(draftOf(saved));onSaved(saved);onNotice(t('project.settings.saved'));
  }catch(error){if(alive.current){const changed=error instanceof ApiError&&error.status===409;setConflict(changed);setError(changed?t('project.settings.conflict'):errorText(error));}}
  finally{busyRef.current=false;if(alive.current)setBusy(false);}
 };
 const reload=async()=>{
  if(!active||busyRef.current)return;
  busyRef.current=true;setBusy(true);
  try{const latest=await getProject(project.id);if(!alive.current)return;setBaseline(latest);setDraft(draftOf(latest));setConflict(false);setError('');onSaved(latest);}
  catch(error){if(alive.current)setError(errorText(error));}
  finally{busyRef.current=false;if(alive.current)setBusy(false);}
 };
 return <form className="project-settings" aria-busy={busy||undefined} onSubmit={event=>{event.preventDefault();void save();}}>
  <div className="bind-sheet-body project-settings-body">
   <div className="project-settings-section">
    <div className="opt"><label className="settings-label" htmlFor={`${id}-name`}>{t('project.name')}</label><input id={`${id}-name`} className="bind-input" maxLength={120} value={draft.name} disabled={busy} onChange={event=>setDraft({...draft,name:event.target.value})}/></div>
    <div className="opt"><label className="settings-label" htmlFor={`${id}-description`}>{t('project.description')}</label><textarea id={`${id}-description`} className="bind-input" rows={3} value={draft.description} disabled={busy} onChange={event=>setDraft({...draft,description:event.target.value})}/></div>
    <div className="opt project-settings-directory"><div className="settings-label">{t('project.settings.directory')}</div><p className="project-settings-path">{project.rootPath}</p></div>
   </div>
   {error&&<div className="workspace-load-error" role="alert"><span>{error}</span>{conflict&&<button type="button" disabled={busy||!active} onClick={()=>void reload()}>{t('project.settings.reload')}</button>}</div>}
   <section className="project-settings-section" aria-labelledby={`${id}-guidelines`}>
    <h2 id={`${id}-guidelines`}>{t('project.settings.guidelines')}</h2>
    <div className="project-settings-guideline-list">
     {PROJECT_GUIDELINE_FILES.map(name=><button key={name} type="button" className="project-settings-guideline-row" disabled={!active} onClick={event=>{
      event.currentTarget.focus({preventScroll:true});
      void onOpenDoc(joinPath(project.rootPath,name),event.currentTarget);
     }}><FileTextIcon/><span>{name}</span><ChevronRightIcon/></button>)}
    </div>
   </section>
  </div>
  <button type="submit" className="fontbtn bind-confirm project-settings-save" disabled={busy||!active||conflict||!dirty||!draft.name.trim()}>{t(busy?'project.tasks.saving':'common.save')}</button>
 </form>;
}
export default function ProjectSettings(props:Props){return <SettingsForm key={props.project.id} {...props}/>;}

interface SheetProps extends Omit<Props, 'active' | 'onOpenDoc'> {
  open: boolean;
  covered: boolean;
  returnFocusRef: RefObject<HTMLButtonElement>;
  onClose: () => void;
  onOpenDoc: (path: string) => void | Promise<void>;
}

export function ProjectSettingsSheet({open, covered, returnFocusRef, onClose, onOpenDoc, ...form}: SheetProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const initialFocusRef = useRef<HTMLButtonElement | null>(null);
  const active = open && !covered;
  const title = t('project.page.settings');
  // Keep the Sheet's Back entry and form mounted while the file viewer is above it.
  useBackButton(open, onClose);
  useLayoutEffect(() => {
    if (!open || !initialFocusRef.current) initialFocusRef.current = closeRef.current;
  }, [open]);
  useModalFocusTrap({active, dialogRef, initialFocusRef, preventFocusScroll: true});
  useEffect(() => {
    if (!open) return;
    const trigger = returnFocusRef.current;
    return () => {
      if (trigger?.isConnected) trigger.focus({preventScroll:true});
    };
  }, [open, returnFocusRef]);
  return <OverlayPortal>
    <div hidden={!open}>
      <div className="settings-backdrop bind-session-backdrop" onClick={onClose} />
      <div ref={dialogRef} className="settings-card bind-session-sheet project-management-dialog project-settings-sheet"
        role="dialog" aria-label={title} aria-modal={active || undefined} aria-hidden={covered || undefined}
        {...(covered ? {inert: ''} : {})}>
        <div className="bind-sheet-grabber" aria-hidden="true"><i /></div>
        <div className="settings-head">
          <span aria-hidden="true" />
          <span className="settings-title">{title}</span>
          <button type="button" ref={closeRef} className="settings-close" aria-label={t('common.close')} onClick={onClose}>
            <XIcon />
          </button>
        </div>
        <ProjectSettings {...form} active={active} onOpenDoc={(path, button) => {
          initialFocusRef.current = button;
          return onOpenDoc(path);
        }} />
      </div>
    </div>
  </OverlayPortal>;
}
