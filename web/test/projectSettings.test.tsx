import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {Project} from '../src/projectTask/contracts.js';
import {ApiError} from '../src/apiErrors.js';
const api=vi.hoisted(()=>({updateProject:vi.fn(),getProject:vi.fn(),fetchDoc:vi.fn()}));
vi.mock('../src/projectTask/api.js',()=>({updateProject:api.updateProject,getProject:api.getProject}));
vi.mock('../src/api.js',()=>({fetchDoc:api.fetchDoc}));
import ProjectSettings from '../src/projectTask/ProjectSettings.js';
import ProjectPage from '../src/projectTask/ProjectPage.js';
const project:Project={id:'p',name:'Project',description:'Description',rootPath:'/repo',repositoryRoot:null,defaultAgent:null,executionMode:'project-root',version:1,archivedAt:null,createdAt:'then',updatedAt:'then'};
const deferred=<T,>()=>{let resolve!:(x:T)=>void,reject!:(e:Error)=>void;return {promise:new Promise<T>((yes,no)=>{resolve=yes;reject=no}),resolve,reject}};
const textbox=(name:string)=>screen.getByRole('textbox',{name}) as HTMLInputElement;
beforeEach(()=>{vi.clearAllMocks();api.fetchDoc.mockImplementation(()=>new Promise(()=>{}));api.getProject.mockResolvedValue({...project,name:'Latest',version:3});api.updateProject.mockResolvedValue({...project,name:'Saved',version:2})});
afterEach(cleanup);
const guideline=(name='AGENTS.md')=>screen.getByRole('button',{name});

describe('project settings',()=>{
 it('shows only name and description as editable project fields',()=>{
  render(<ProjectSettings project={project} active onOpenDoc={()=>{}} onSaved={()=>{}} onNotice={()=>{}}/>);
  expect(screen.getAllByRole('textbox')).toEqual([textbox('名称'),textbox('描述')]);
 });

 it.each([
  ['Android', 'Mozilla/5.0 (Linux; Android 15) Chrome/135.0.0.0 Mobile', 'resizes-content'],
  ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Safari/604.1', 'resizes-visual'],
 ])('uses the platform keyboard viewport policy while settings is active on %s', (_platform, userAgent, policy) => {
  const userAgentMock = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  const viewport = document.createElement('meta');
  const original = 'width=device-width, initial-scale=1, interactive-widget=resizes-visual';
  viewport.name = 'viewport';
  viewport.content = original;
  document.head.append(viewport);
  const props = {project, onOpenDoc: vi.fn(), onSaved: vi.fn(), onNotice: vi.fn()};
  const view = render(<ProjectSettings {...props} active={false}/>);
  try {
   expect(viewport.content).toBe(original);
   view.rerender(<ProjectSettings {...props} active/>);
   expect(viewport.content).toBe(`width=device-width, initial-scale=1, interactive-widget=${policy}`);
   const description = textbox('描述');
   fireEvent.change(description, {target: {value: 'Unsaved description'}});
   view.rerender(<ProjectSettings {...props} active={false}/>);
   expect(viewport.content).toBe(original);
   expect(textbox('描述')).toBe(description);
   expect(description.value).toBe('Unsaved description');
   view.rerender(<ProjectSettings {...props} active/>);
   view.unmount();
   expect(viewport.content).toBe(original);
  } finally {
   view.unmount();
   viewport.remove();
   userAgentMock.mockRestore();
  }
 });

 it('saves explicit fields, prevents duplicate writes and preserves empty optional text',async()=>{
  const pending=deferred<Project>();api.updateProject.mockReturnValue(pending.promise);const onSaved=vi.fn(),onNotice=vi.fn();
  render(<ProjectSettings project={project} active onOpenDoc={()=>{}} onSaved={onSaved} onNotice={onNotice}/>);
  fireEvent.change(textbox('名称'),{target:{value:'Saved'}});fireEvent.change(textbox('描述'),{target:{value:''}});
  const save=screen.getByRole('button',{name:'保存'});fireEvent.click(save);fireEvent.click(save);
  expect(api.updateProject).toHaveBeenCalledTimes(1);expect(api.updateProject).toHaveBeenCalledWith('p',{name:'Saved',description:''},1);expect((save as HTMLButtonElement).disabled).toBe(true);
  await act(async()=>pending.resolve({...project,name:'Saved',description:'',version:2}));expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({name:'Saved'}));expect(onNotice).toHaveBeenCalledTimes(1);expect(textbox('名称').value).toBe('Saved');
  expect(screen.getByText('/repo')).toBeTruthy();expect(screen.queryByRole('textbox',{name:'项目目录'})).toBeNull();
 });
 it('keeps a dirty draft across external updates and conflict until explicit reload',async()=>{
  api.updateProject.mockRejectedValue(new ApiError('Changed',409,null,'VERSION_CONFLICT'));const props={project,active:true,onOpenDoc:vi.fn(),onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);
  fireEvent.change(textbox('名称'),{target:{value:'My draft'}});view.rerender(<ProjectSettings {...props} project={{...project,name:'Other',version:2}}/>);expect(textbox('名称').value).toBe('My draft');
  fireEvent.click(screen.getByRole('button',{name:'保存'}));await screen.findByRole('alert');expect(textbox('名称').value).toBe('My draft');expect((screen.getByRole('button',{name:'保存'}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'重新加载'}));await waitFor(()=>expect(textbox('名称').value).toBe('Latest'));expect(api.getProject).toHaveBeenCalledWith('p');expect(props.onSaved).toHaveBeenCalledWith(expect.objectContaining({version:3}));
 });
 it('retains failed drafts and does not let an old project save affect a new project',async()=>{
  const pending=deferred<Project>();api.updateProject.mockReturnValueOnce(pending.promise);const props={project,active:true,onOpenDoc:vi.fn(),onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);
  fireEvent.change(textbox('名称'),{target:{value:'Old draft'}});fireEvent.click(screen.getByRole('button',{name:'保存'}));
  view.rerender(<ProjectSettings {...props} project={{...project,id:'other',name:'Other project',rootPath:'/other'}}/>);
  await act(async()=>pending.resolve({...project,name:'Late',version:2}));expect(textbox('名称').value).toBe('Other project');expect(props.onSaved).not.toHaveBeenCalled();expect(props.onNotice).not.toHaveBeenCalled();
  api.updateProject.mockRejectedValueOnce(new Error('Disk unavailable; retry'));fireEvent.change(textbox('名称'),{target:{value:'Keep draft'}});fireEvent.click(screen.getByRole('button',{name:'保存'}));await screen.findByText('Disk unavailable; retry');expect(textbox('名称').value).toBe('Keep draft');
 });
 it.each(['/repo','/repo///','/'])('opens each guideline through the file callback from root %s without fetching or creating a Sheet',rootPath=>{
  const onOpenDoc=vi.fn();render(<ProjectSettings project={{...project,rootPath}} active onSaved={()=>{}} onNotice={()=>{}} onOpenDoc={onOpenDoc}/>);
  const draft=textbox('描述');fireEvent.change(draft,{target:{value:'Unsaved description'}});draft.focus();
  fireEvent.click(guideline());fireEvent.click(guideline('CLAUDE.md'));
  const root=rootPath==='/'?'': '/repo';expect(onOpenDoc.mock.calls).toEqual([[`${root}/AGENTS.md`],[`${root}/CLAUDE.md`]]);
  expect(api.fetchDoc).not.toHaveBeenCalled();expect(screen.queryByRole('dialog')).toBeNull();expect(textbox('描述')).toBe(draft);expect(draft.value).toBe('Unsaved description');
 });
 it('never prefetches when settings activate or hide and keeps the edited draft',()=>{
  const props={project,active:false,onOpenDoc:vi.fn(),onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);
  fireEvent.click(guideline());expect(props.onOpenDoc).not.toHaveBeenCalled();
  fireEvent.change(textbox('描述'),{target:{value:'Local description'}});view.rerender(<ProjectSettings {...props} active/>);
  expect(api.fetchDoc).not.toHaveBeenCalled();fireEvent.click(guideline());expect(props.onOpenDoc).toHaveBeenCalledWith('/repo/AGENTS.md');
  view.rerender(<ProjectSettings {...props}/>);expect(api.fetchDoc).not.toHaveBeenCalled();expect(textbox('描述').value).toBe('Local description');
 });
 it('uses the current project root when another project replaces the settings form',()=>{
  const props={project,active:true,onOpenDoc:vi.fn(),onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);
  view.rerender(<ProjectSettings {...props} project={{...project,id:'next',rootPath:'/next'}}/>);fireEvent.click(guideline('CLAUDE.md'));
  expect(props.onOpenDoc).toHaveBeenCalledWith('/next/CLAUDE.md');expect(api.fetchDoc).not.toHaveBeenCalled();
 });
 it('reports synchronous settings ready without any guideline reads',()=>{
  const ready=vi.fn();const props={project,active:false,onOpenDoc:vi.fn(),onSaved:vi.fn(),onNotice:vi.fn(),onContentReady:ready};const view=render(<ProjectSettings {...props}/>);expect(ready).not.toHaveBeenCalled();
  view.rerender(<ProjectSettings {...props} active/>);expect(ready).toHaveBeenCalledTimes(1);expect(api.fetchDoc).not.toHaveBeenCalled();
 });
 it('restores settings scroll synchronously and leaves its position to the original ProjectPage owner',()=>{
  const onOpenDoc=vi.fn(),changed=vi.fn();render(<ProjectPage projectId={project.id} tab="settings" scrollPositions={{tasks:0,resources:0,settings:500}} onTabChange={()=>{}} onScrollChange={changed} items={[]} agentsState={undefined} terminalsState={undefined} onSelectItem={()=>{}} onManageItem={()=>{}} onAddAgent={()=>{}} onAddTerminal={()=>{}} settingsContent={onContentReady=><ProjectSettings project={project} active onOpenDoc={onOpenDoc} onSaved={()=>{}} onNotice={()=>{}} onContentReady={onContentReady}/>}/>);
  const panel=screen.getByRole('tabpanel',{name:'项目设置'});expect(panel.scrollTop).toBe(500);panel.scrollTop=320;fireEvent.scroll(panel);expect(changed).toHaveBeenLastCalledWith('settings',320);
  fireEvent.click(guideline());expect(onOpenDoc).toHaveBeenCalledWith('/repo/AGENTS.md');expect(panel.scrollTop).toBe(320);expect(api.fetchDoc).not.toHaveBeenCalled();
 });
 it('keeps tasks as a placeholder without mounting the previous task producer',()=>{
  const produce=vi.fn(()=> <button>Old task CRUD</button>);const props={projectId:project.id,tab:'tasks' as const,scrollPositions:{tasks:0,resources:0,settings:0},onTabChange:vi.fn(),onScrollChange:vi.fn(),items:[],agentsState:undefined,terminalsState:undefined,onSelectItem:vi.fn(),onManageItem:vi.fn(),onAddAgent:vi.fn(),onAddTerminal:vi.fn()};
  render(<ProjectPage {...props} {...{tasksContent:produce}}/>);expect(screen.getByRole('tabpanel',{name:'任务'}).textContent).toBe('敬请期待');expect(produce).not.toHaveBeenCalled();expect(screen.queryByText('Old task CRUD')).toBeNull();
 });
});
