import {useEffect,useId,useLayoutEffect,useMemo,useRef,useState,type RefObject} from 'react';
import {OverlayPortal} from '../overlays/OverlayHost.js';
import {useBackButton} from '../hooks/useBackButton.js';
import {useModalFocusTrap} from '../hooks/useModalFocusTrap.js';
import {ChevronRightIcon,FileTextIcon,XIcon} from '../components/icons.jsx';
import {fetchDoc} from '../api.js';
import {ApiError} from '../apiErrors.js';
import {renderMarkdown} from '../markdown.js';
import {t} from '../i18n';
import {getProject,updateProject} from './api.js';
import type {Project} from './contracts.js';

interface Props {project:Project;active:boolean;onSaved:(project:Project)=>void;onNotice:(text:string)=>void;onContentReady?:()=>void}
const draftOf=(project:Project)=>({name:project.name,description:project.description,instructions:project.instructions});
const errorText=(error:unknown)=>error instanceof ApiError?error.serverError||error.message:error instanceof Error?error.message:String(error);
type GuidelineName='AGENTS.md'|'CLAUDE.md';
type GuidelineState={status:'loading'|'missing'}|{status:'ready';content:string}|{status:'error';error:string};
function GuidelineSheet({rootPath,name,onClose,returnFocusRef}:{rootPath:string;name:GuidelineName;onClose:()=>void;returnFocusRef:RefObject<HTMLButtonElement>}){
 const [state,setState]=useState<GuidelineState>({status:'loading'}),[retry,setRetry]=useState(0);
 const dialogRef=useRef<HTMLDivElement>(null),closeRef=useRef<HTMLButtonElement>(null);
 useBackButton(true,onClose);
 useModalFocusTrap({active:true,dialogRef,initialFocusRef:closeRef,returnFocusRef,onClose});
 const content=state.status==='ready'?state.content:'';
 const html=useMemo(()=>{
  if(!content)return '';
  const body=document.createElement('div');body.innerHTML=renderMarkdown(content);
  // Guidelines are read-only prose. Keep labels without navigation or link styling.
  for(const link of body.querySelectorAll('a'))link.replaceWith(document.createTextNode(link.textContent??''));
  return body.innerHTML;
 },[content]);
 useEffect(()=>{
  let alive=true;setState({status:'loading'});
  void fetchDoc(`${rootPath.replace(/\/+$/,'')}/${name}`).then(result=>{
   if(!alive)return;
   if('notModified' in result || typeof result.content!=='string')throw new Error(t('project.settings.fileInvalid'));
   setState({status:'ready',content:result.content});
  }).catch(error=>{
   if(!alive)return;
   if(error instanceof ApiError && error.status===404)setState({status:'missing'});
   else setState({status:'error',error:errorText(error)});
  });
  return()=>{alive=false;};
 },[rootPath,name,retry]);
 return <OverlayPortal className="project-ui">
  <div className="settings-backdrop bind-session-backdrop project-settings-guideline-backdrop" onClick={onClose}/>
  <div ref={dialogRef} className="settings-card bind-session-sheet project-management-dialog project-settings-guideline-sheet" role="dialog" aria-label={name} aria-modal="true" aria-busy={state.status==='loading'||undefined}>
   <div className="bind-sheet-grabber" aria-hidden="true"><i/></div>
   <div className="settings-head">
    <span className="bind-sheet-back is-hidden" aria-hidden="true"/>
    <span className="settings-title">{name}</span>
    <button ref={closeRef} type="button" className="settings-close" onClick={onClose} aria-label={t('common.close')}><XIcon/></button>
   </div>
   <div className="bind-sheet-body project-settings-guideline-body">
    {state.status==='loading'&&<p className="project-settings-note" role="status">{t('common.loading')}</p>}
    {state.status==='missing'&&<p className="project-settings-note">{t('project.settings.fileMissing')}</p>}
    {state.status==='error'&&<div className="workspace-load-error" role="alert"><span>{state.error}</span><button type="button" onClick={()=>setRetry(value=>value+1)}>{t('common.retry')}</button></div>}
    {state.status==='ready'&&(state.content.trim()?<div className="doc-md project-settings-markdown" dangerouslySetInnerHTML={{__html:html}}/>:<p className="project-settings-note">{t('project.settings.fileEmpty')}</p>)}
   </div>
  </div>
 </OverlayPortal>;
}

function SettingsForm({project,active,onSaved,onNotice,onContentReady}:Props){
 const id=useId();
 const [guideline,setGuideline]=useState<GuidelineName|null>(null);
 const guidelineReturnFocus=useRef<HTMLButtonElement|null>(null);
 useLayoutEffect(()=>{if(active)onContentReady?.();},[active,onContentReady]);
 useEffect(()=>{if(!active)setGuideline(null);},[active]);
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
    {(['AGENTS.md','CLAUDE.md'] as const).map(name=><button key={name} type="button" className="project-settings-guideline-row" disabled={!active} aria-haspopup="dialog" onClick={event=>{
     guidelineReturnFocus.current=event.currentTarget;
     if(document.activeElement instanceof HTMLElement)document.activeElement.blur();
     setGuideline(name);
    }}><FileTextIcon/><span>{name}</span><ChevronRightIcon/></button>)}
   </div>
  </section>
  {active&&guideline&&<GuidelineSheet key={`${project.rootPath}/${guideline}`} rootPath={project.rootPath} name={guideline} onClose={()=>setGuideline(null)} returnFocusRef={guidelineReturnFocus}/>}
 </div>;
}
export default function ProjectSettings(props:Props){return <SettingsForm key={props.project.id} {...props}/>;}
