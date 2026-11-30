import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {ChevronRightIcon,FileTextIcon} from '../components/icons.jsx';
import {joinPath} from '../docPath.js';
import {ApiError} from '../apiErrors.js';
import {t} from '../i18n';
import {getProject,updateProject} from './api.js';
import type {Project} from './contracts.js';

interface Props {project:Project;active:boolean;onSaved:(project:Project)=>void;onNotice:(text:string)=>void;onOpenDoc:(path:string)=>void|Promise<void>;onContentReady?:()=>void}
const draftOf=(project:Project)=>({name:project.name,description:project.description,instructions:project.instructions});
const errorText=(error:unknown)=>error instanceof ApiError?error.serverError||error.message:error instanceof Error?error.message:String(error);
function SettingsForm({project,active,onSaved,onNotice,onOpenDoc,onContentReady}:Props){
 const id=useId();
 useLayoutEffect(()=>{if(active)onContentReady?.();},[active,onContentReady]);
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
 return <div className="project-settings" aria-busy={busy||undefined}>
  <form onSubmit={event=>{event.preventDefault();void save();}}>
   <section className="project-settings-section" aria-labelledby={`${id}-details`}>
    <h2 id={`${id}-details`}>{t('project.settings.details')}</h2>
    <div className="opt"><label className="settings-label" htmlFor={`${id}-name`}>{t('project.name')}</label><input id={`${id}-name`} className="bind-input" maxLength={120} value={draft.name} disabled={busy} onChange={event=>setDraft({...draft,name:event.target.value})}/></div>
    <div className="opt"><label className="settings-label" htmlFor={`${id}-description`}>{t('project.description')}</label><textarea id={`${id}-description`} className="bind-input" rows={3} value={draft.description} disabled={busy} onChange={event=>setDraft({...draft,description:event.target.value})}/></div>
    <div className="opt"><div className="settings-label">{t('project.settings.directory')}</div><p className="project-settings-path">{project.rootPath}</p></div>
   </section>
   <section className="project-settings-section" aria-labelledby={`${id}-prompt`}>
    <h2 id={`${id}-prompt`}>{t('project.settings.instructions')}</h2>
    <textarea id={`${id}-instructions`} aria-labelledby={`${id}-prompt`} className="bind-input" rows={5} value={draft.instructions} disabled={busy} onChange={event=>setDraft({...draft,instructions:event.target.value})}/>
    <p className="project-settings-note">{t('project.settings.instructionsHint')}</p>
   </section>
   {error&&<div className="workspace-load-error" role="alert"><span>{error}</span>{conflict&&<button type="button" disabled={busy||!active} onClick={()=>void reload()}>{t('project.settings.reload')}</button>}</div>}
   <button type="submit" className="fontbtn bind-confirm project-settings-save" disabled={busy||!active||conflict||!dirty||!draft.name.trim()}>{t(busy?'project.tasks.saving':'common.save')}</button>
  </form>
  <section className="project-settings-section" aria-labelledby={`${id}-guidelines`}>
   <h2 id={`${id}-guidelines`}>{t('project.settings.guidelines')}</h2>
   <div className="project-settings-guideline-list">
    {(['AGENTS.md','CLAUDE.md'] as const).map(name=><button key={name} type="button" className="project-settings-guideline-row" disabled={!active} onClick={()=>{
     if(document.activeElement instanceof HTMLElement)document.activeElement.blur();
     void onOpenDoc(joinPath(project.rootPath,name));
    }}><FileTextIcon/><span>{name}</span><ChevronRightIcon/></button>)}
   </div>
  </section>
 </div>;
}
export default function ProjectSettings(props:Props){return <SettingsForm key={props.project.id} {...props}/>;}
