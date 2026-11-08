import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {Project} from '../src/projectTask/contracts.js';
import {ApiError} from '../src/apiErrors.js';
const api=vi.hoisted(()=>({updateProject:vi.fn(),getProject:vi.fn(),fetchDoc:vi.fn()}));
vi.mock('../src/projectTask/api.js',()=>({updateProject:api.updateProject,getProject:api.getProject}));
vi.mock('../src/api.js',()=>({fetchDoc:api.fetchDoc}));
import ProjectSettings from '../src/projectTask/ProjectSettings.js';
import ProjectPage from '../src/projectTask/ProjectPage.js';
const project:Project={id:'p',name:'Project',description:'Description',instructions:'Rules',rootPath:'/repo',repositoryRoot:null,defaultAgent:null,executionMode:'project-root',version:1,archivedAt:null,createdAt:'then',updatedAt:'then'};
const deferred=<T,>()=>{let resolve!:(x:T)=>void,reject!:(e:Error)=>void;return {promise:new Promise<T>((yes,no)=>{resolve=yes;reject=no}),resolve,reject}};
const textbox=(name:string)=>screen.getByRole('textbox',{name}) as HTMLInputElement;
beforeEach(()=>{vi.clearAllMocks();api.fetchDoc.mockImplementation(()=>new Promise(()=>{}));api.getProject.mockResolvedValue({...project,name:'Latest',version:3});api.updateProject.mockResolvedValue({...project,name:'Saved',version:2})});
afterEach(cleanup);

describe('project settings',()=>{
 it('saves explicit fields, prevents duplicate writes and preserves empty optional text',async()=>{
  const pending=deferred<Project>();api.updateProject.mockReturnValue(pending.promise);const onSaved=vi.fn(),onNotice=vi.fn();
  render(<ProjectSettings project={project} active onSaved={onSaved} onNotice={onNotice}/>);
  fireEvent.change(textbox('名称'),{target:{value:'Saved'}});fireEvent.change(textbox('描述'),{target:{value:''}});fireEvent.change(textbox('项目通用提示词'),{target:{value:''}});
  const save=screen.getByRole('button',{name:'保存'});fireEvent.click(save);fireEvent.click(save);
  expect(api.updateProject).toHaveBeenCalledTimes(1);expect(api.updateProject).toHaveBeenCalledWith('p',{name:'Saved',description:'',instructions:''},1);expect((save as HTMLButtonElement).disabled).toBe(true);
  await act(async()=>pending.resolve({...project,name:'Saved',description:'',instructions:'',version:2}));expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({name:'Saved',instructions:''}));expect(onNotice).toHaveBeenCalledTimes(1);expect(textbox('名称').value).toBe('Saved');
  expect(screen.getByText('/repo')).toBeTruthy();expect(screen.queryByRole('textbox',{name:'项目目录'})).toBeNull();
 });
 it('keeps a dirty draft across external updates and conflict until explicit reload',async()=>{
  api.updateProject.mockRejectedValue(new ApiError('Changed',409,null,'VERSION_CONFLICT'));const props={project,active:true,onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);
  fireEvent.change(textbox('名称'),{target:{value:'My draft'}});view.rerender(<ProjectSettings {...props} project={{...project,name:'Other',version:2}}/>);expect(textbox('名称').value).toBe('My draft');
  fireEvent.click(screen.getByRole('button',{name:'保存'}));await screen.findByRole('alert');expect(textbox('名称').value).toBe('My draft');expect((screen.getByRole('button',{name:'保存'}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'重新加载'}));await waitFor(()=>expect(textbox('名称').value).toBe('Latest'));expect(api.getProject).toHaveBeenCalledWith('p');expect(props.onSaved).toHaveBeenCalledWith(expect.objectContaining({version:3}));
 });
 it('retains failed drafts and does not let an old project save affect a new project',async()=>{
  const pending=deferred<Project>();api.updateProject.mockReturnValueOnce(pending.promise);const props={project,active:true,onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);
  fireEvent.change(textbox('名称'),{target:{value:'Old draft'}});fireEvent.click(screen.getByRole('button',{name:'保存'}));
  view.rerender(<ProjectSettings {...props} project={{...project,id:'other',name:'Other project',rootPath:'/other'}}/>);
  await act(async()=>pending.resolve({...project,name:'Late',version:2}));expect(textbox('名称').value).toBe('Other project');expect(props.onSaved).not.toHaveBeenCalled();expect(props.onNotice).not.toHaveBeenCalled();
  api.updateProject.mockRejectedValueOnce(new Error('Disk unavailable; retry'));fireEvent.change(textbox('名称'),{target:{value:'Keep draft'}});fireEvent.click(screen.getByRole('button',{name:'保存'}));await screen.findByText('Disk unavailable; retry');expect(textbox('名称').value).toBe('Keep draft');
 });
 it('loads inline safe guidelines only on activation and keeps drafts across capsule switches',async()=>{
  api.fetchDoc.mockResolvedValue({type:'text',name:'AGENTS.md',content:'# Guidance\nSafe **rules**'});
  const props={project,active:false,onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);expect(api.fetchDoc).not.toHaveBeenCalled();
  fireEvent.change(textbox('描述'),{target:{value:'Draft\nText'}});view.rerender(<ProjectSettings {...props} active/>);
  await waitFor(()=>expect(screen.getAllByRole('heading',{name:'Guidance'})).toHaveLength(2));expect(api.fetchDoc.mock.calls.map(row=>row[0])).toEqual(['/repo/AGENTS.md','/repo/CLAUDE.md']);expect(screen.getAllByText('rules').every(node=>node.tagName==='STRONG')).toBe(true);
  view.rerender(<ProjectSettings {...props}/>);expect(api.fetchDoc).toHaveBeenCalledTimes(2);api.fetchDoc.mockResolvedValue({type:'text',name:'AGENTS.md',content:'# Updated guidance'});view.rerender(<ProjectSettings {...props} active/>);await waitFor(()=>expect(screen.getAllByRole('heading',{name:'Updated guidance'})).toHaveLength(2));expect(textbox('描述').value).toBe('Draft\nText');expect(api.fetchDoc).toHaveBeenCalledTimes(4);
 });
 it('keeps guideline HTTP and relative link labels as plain text without navigating away from dirty drafts',async()=>{
  api.fetchDoc.mockResolvedValue({type:'text',name:'AGENTS.md',content:'[HTTP docs](https://example.com)\n\n[README](README.md)\n\n[Email](mailto:team@example.com)'});
  const onSaved=vi.fn();const view=render(<ProjectSettings project={project} active onSaved={onSaved} onNotice={()=>{}}/>);
  const agents=screen.getByRole('region',{name:'AGENTS.md'});await within(agents).findByText('HTTP docs');
  fireEvent.change(textbox('描述'),{target:{value:'Unsaved changes'}});
  expect(view.container.querySelectorAll('a,[href],[xlink\\:href]')).toHaveLength(0);expect(screen.queryByRole('link')).toBeNull();
  const location=window.location.href;fireEvent.click(within(agents).getByText('HTTP docs'));fireEvent.click(within(agents).getByText('README'));
  expect(window.location.href).toBe(location);expect(textbox('描述').value).toBe('Unsaved changes');expect(onSaved).not.toHaveBeenCalled();expect(api.updateProject).not.toHaveBeenCalled();
 });
 it('distinguishes missing, denied and empty guidelines and retries each file independently',async()=>{
  api.fetchDoc.mockImplementation((path:string)=>path.endsWith('AGENTS.md')?Promise.reject(new ApiError('Missing',404)):Promise.reject(new ApiError('Access denied',403)));
  render(<ProjectSettings project={project} active onSaved={()=>{}} onNotice={()=>{}}/>);
  const agents=screen.getByRole('region',{name:'AGENTS.md'}),claude=screen.getByRole('region',{name:'CLAUDE.md'});
  await within(agents).findByText('未找到此文件');expect(within(agents).queryByRole('alert')).toBeNull();await within(claude).findByText('Access denied');
  api.fetchDoc.mockResolvedValueOnce({type:'text',name:'CLAUDE.md',content:''});fireEvent.click(within(claude).getByRole('button',{name:'重试'}));await within(claude).findByText('文件暂无内容');expect(api.fetchDoc).toHaveBeenCalledTimes(3);
 });
 it('reads a previously missing guideline again on re-entry and retains existing content while refreshing',async()=>{
  api.fetchDoc.mockImplementation((path:string)=>path.endsWith('AGENTS.md')?Promise.reject(new ApiError('Missing',404)):Promise.resolve({type:'text',name:'CLAUDE.md',content:'# Existing content'}));
  const props={project,active:true,onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);await screen.findByText('未找到此文件');await screen.findByRole('heading',{name:'Existing content'});
  view.rerender(<ProjectSettings {...props} active={false}/>);const pending=deferred<any>();api.fetchDoc.mockReturnValue(pending.promise);view.rerender(<ProjectSettings {...props}/>);
  expect(screen.getByRole('heading',{name:'Existing content'})).toBeTruthy();expect(api.fetchDoc).toHaveBeenCalledTimes(4);
  await act(async()=>pending.resolve({type:'text',name:'Rules',content:'# Added file'}));expect(screen.queryByText('未找到此文件')).toBeNull();expect(screen.getAllByRole('heading',{name:'Added file'})).toHaveLength(2);
 });
 it('fences late guideline reads from another project and sanitizes inline HTML',async()=>{
  const pending=deferred<any>();api.fetchDoc.mockReturnValueOnce(pending.promise).mockResolvedValue({type:'text',name:'Rules',content:'New safe <script>bad()</script><img src=x onerror=bad()>'});
  const props={project,active:true,onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);view.rerender(<ProjectSettings {...props} project={{...project,id:'next',rootPath:'/next'}}/>);
  await act(async()=>pending.resolve({type:'text',name:'AGENTS.md',content:'OLD PROJECT CONTENT'}));expect(screen.queryByText('OLD PROJECT CONTENT')).toBeNull();expect(view.container.querySelector('script,[onerror]')).toBeNull();expect(screen.getAllByText(/New safe/)).toHaveLength(2);
 });
 it('restores saved settings scroll after asynchronous guidelines settle without recording the initial clamp',async()=>{
  const original=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'scrollTop'),positions=new WeakMap<HTMLElement,number>();
  Object.defineProperty(HTMLElement.prototype,'scrollTop',{configurable:true,get(){return positions.get(this)??0},set(value:number){positions.set(this,this.getAttribute('role')==='tabpanel'&&this.querySelector('[aria-busy="true"]')?0:value)}});
  const agents=deferred<any>(),claude=deferred<any>();api.fetchDoc.mockImplementation((path:string)=>path.endsWith('AGENTS.md')?agents.promise:claude.promise);
  try{
   const changed=vi.fn();const view=render(<ProjectPage tab="settings" scrollPositions={{tasks:0,resources:0,settings:500}} onTabChange={()=>{}} onScrollChange={changed} items={[]} agentsState={undefined} terminalsState={undefined} onSelectItem={()=>{}} onManageItem={()=>{}} onAddAgent={()=>{}} onAddTerminal={()=>{}} settingsContent={onContentReady=><ProjectSettings project={project} active onSaved={()=>{}} onNotice={()=>{}} onContentReady={onContentReady}/>}/>);
   const panel=screen.getByRole('tabpanel',{name:'项目设置'});expect(panel.scrollTop).toBe(0);fireEvent.scroll(panel);expect(changed).not.toHaveBeenCalled();
   await act(async()=>agents.reject(new ApiError('Missing',404)));expect(panel.scrollTop).toBe(0);
   await act(async()=>claude.resolve({type:'text',name:'CLAUDE.md',content:'# Loaded content'}));await waitFor(()=>expect(panel.scrollTop).toBe(500));view.unmount();
  }finally{if(original)Object.defineProperty(HTMLElement.prototype,'scrollTop',original);else delete (HTMLElement.prototype as any).scrollTop;}
 });
 it('keeps tasks as a placeholder without mounting the previous task producer',()=>{
  const produce=vi.fn(()=> <button>Old task CRUD</button>);const props={tab:'tasks' as const,scrollPositions:{tasks:0,resources:0,settings:0},onTabChange:vi.fn(),onScrollChange:vi.fn(),items:[],agentsState:undefined,terminalsState:undefined,onSelectItem:vi.fn(),onManageItem:vi.fn(),onAddAgent:vi.fn(),onAddTerminal:vi.fn()};
  render(<ProjectPage {...props} {...{tasksContent:produce}}/>);expect(screen.getByRole('tabpanel',{name:'任务'}).textContent).toBe('敬请期待');expect(produce).not.toHaveBeenCalled();expect(screen.queryByText('Old task CRUD')).toBeNull();
 });
});
