import {useBackButton} from '../src/hooks/useBackButton.js';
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
afterEach(async()=>{cleanup();await act(async()=>{await new Promise(resolve=>setTimeout(resolve,30));});});
const guideline=(name='AGENTS.md')=>screen.getByRole('button',{name});
const openGuideline=(name='AGENTS.md')=>{fireEvent.click(guideline(name));return screen.getByRole('dialog',{name});};
const closeGuideline=async()=>{fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'关闭'}));await act(async()=>{await new Promise(resolve=>setTimeout(resolve,30));});};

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
 it('shows compact filenames without prefetching and reads only the selected file on every open',async()=>{
  const props={project,active:false,onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);expect(api.fetchDoc).not.toHaveBeenCalled();
  fireEvent.change(textbox('描述'),{target:{value:'Draft\nText'}});view.rerender(<ProjectSettings {...props} active/>);
  expect(guideline('AGENTS.md')).toBeTruthy();expect(guideline('CLAUDE.md')).toBeTruthy();expect(api.fetchDoc).not.toHaveBeenCalled();expect(screen.queryByRole('heading',{name:'Guidance'})).toBeNull();
  api.fetchDoc.mockResolvedValue({type:'text',name:'Rules',content:'# Guidance\nSafe **rules**'});
  const agents=openGuideline();await within(agents).findByRole('heading',{name:'Guidance'});expect(api.fetchDoc.mock.calls.map(row=>row[0])).toEqual(['/repo/AGENTS.md']);expect(within(agents).getByText('rules').tagName).toBe('STRONG');
  await closeGuideline();expect(screen.queryByRole('heading',{name:'Guidance'})).toBeNull();
  openGuideline('CLAUDE.md');await screen.findByRole('heading',{name:'Guidance'});expect(api.fetchDoc.mock.calls.map(row=>row[0])).toEqual(['/repo/AGENTS.md','/repo/CLAUDE.md']);await closeGuideline();
  api.fetchDoc.mockResolvedValue({type:'text',name:'Rules',content:'# Updated guidance'});openGuideline();await screen.findByRole('heading',{name:'Updated guidance'});expect(api.fetchDoc.mock.calls.map(row=>row[0])).toEqual(['/repo/AGENTS.md','/repo/CLAUDE.md','/repo/AGENTS.md']);
  view.rerender(<ProjectSettings {...props}/>);expect(screen.queryByRole('dialog')).toBeNull();view.rerender(<ProjectSettings {...props} active/>);expect(screen.queryByRole('dialog')).toBeNull();expect(api.fetchDoc).toHaveBeenCalledTimes(3);expect(textbox('描述').value).toBe('Draft\nText');
 });
 it('keeps safe Markdown and all link labels inert inside the selected file Sheet',async()=>{
  api.fetchDoc.mockResolvedValue({type:'text',name:'AGENTS.md',content:'[HTTP docs](https://example.com)\n\n[README](README.md)\n\n[Email](mailto:team@example.com)\n\n<script>bad()</script><img src=x onerror=bad()>'});
  const onSaved=vi.fn();render(<ProjectSettings project={project} active onSaved={onSaved} onNotice={()=>{}}/>);fireEvent.change(textbox('描述'),{target:{value:'Unsaved changes'}});
  const agents=openGuideline();await within(agents).findByText('HTTP docs');
  expect(agents.querySelectorAll('a,[href],[xlink\\:href],script,[onerror]')).toHaveLength(0);expect(within(agents).queryByRole('link')).toBeNull();expect(within(agents).getByText('Email')).toBeTruthy();
  const location=window.location.href;fireEvent.click(within(agents).getByText('HTTP docs'));fireEvent.click(within(agents).getByText('README'));
  expect(window.location.href).toBe(location);expect(textbox('描述').value).toBe('Unsaved changes');expect(onSaved).not.toHaveBeenCalled();expect(api.updateProject).not.toHaveBeenCalled();
 });
 it('distinguishes loading, missing, denied and empty files and retries only the open file',async()=>{
  const pending=deferred<any>();api.fetchDoc.mockReturnValueOnce(pending.promise);
  render(<ProjectSettings project={project} active onSaved={()=>{}} onNotice={()=>{}}/>);
  const agents=openGuideline();expect(within(agents).getByRole('status')).toBeTruthy();expect(agents.getAttribute('aria-busy')).toBe('true');
  await act(async()=>pending.reject(new ApiError('Missing',404)));expect(within(agents).getByText('未找到此文件')).toBeTruthy();expect(within(agents).queryByRole('alert')).toBeNull();await closeGuideline();
  api.fetchDoc.mockRejectedValueOnce(new ApiError('Access denied',403));const claude=openGuideline('CLAUDE.md');await within(claude).findByText('Access denied');
  api.fetchDoc.mockResolvedValueOnce({type:'text',name:'CLAUDE.md',content:''});fireEvent.click(within(claude).getByRole('button',{name:'重试'}));await within(claude).findByText('文件暂无内容');expect(api.fetchDoc.mock.calls.map(row=>row[0])).toEqual(['/repo/AGENTS.md','/repo/CLAUDE.md','/repo/CLAUDE.md']);
 });
 it('reads a previously missing file again on reopen instead of keeping stale content',async()=>{
  api.fetchDoc.mockRejectedValueOnce(new ApiError('Missing',404));render(<ProjectSettings project={project} active onSaved={()=>{}} onNotice={()=>{}}/>);openGuideline();await screen.findByText('未找到此文件');await closeGuideline();
  const pending=deferred<any>();api.fetchDoc.mockReturnValueOnce(pending.promise);const sheet=openGuideline();expect(within(sheet).getByRole('status')).toBeTruthy();expect(screen.queryByText('未找到此文件')).toBeNull();
  await act(async()=>pending.resolve({type:'text',name:'AGENTS.md',content:'# Added file'}));expect(within(sheet).getByRole('heading',{name:'Added file'})).toBeTruthy();expect(api.fetchDoc.mock.calls.map(row=>row[0])).toEqual(['/repo/AGENTS.md','/repo/AGENTS.md']);
 });
 it('rejects an unreadable response and retries with a fresh selected-file read',async()=>{
  api.fetchDoc.mockResolvedValueOnce({notModified:true});render(<ProjectSettings project={project} active onSaved={()=>{}} onNotice={()=>{}}/>);const sheet=openGuideline();await within(sheet).findByRole('alert');
  api.fetchDoc.mockResolvedValueOnce({type:'text',name:'AGENTS.md',content:'Fresh rules'});fireEvent.click(within(sheet).getByRole('button',{name:'重试'}));await within(sheet).findByText('Fresh rules');expect(api.fetchDoc.mock.calls.map(row=>row[0])).toEqual(['/repo/AGENTS.md','/repo/AGENTS.md']);
 });
 it.each(['resolve','404'] as const)('fences late %s after closing a file and opening another',async outcome=>{
  const pending=deferred<any>();api.fetchDoc.mockReturnValueOnce(pending.promise);render(<ProjectSettings project={project} active onSaved={()=>{}} onNotice={()=>{}}/>);openGuideline();await closeGuideline();
  api.fetchDoc.mockResolvedValueOnce({type:'text',name:'CLAUDE.md',content:'Current Claude rules'});const sheet=openGuideline('CLAUDE.md');await within(sheet).findByText('Current Claude rules');
  await act(async()=>{if(outcome==='resolve')pending.resolve({type:'text',name:'AGENTS.md',content:'OLD FILE CONTENT'});else pending.reject(new ApiError('Missing',404));});
  expect(within(sheet).getByText('Current Claude rules')).toBeTruthy();expect(screen.queryByText('OLD FILE CONTENT')).toBeNull();expect(within(sheet).queryByText('未找到此文件')).toBeNull();
 });
 it('closes on project change and fences its old read from the next project',async()=>{
  const pending=deferred<any>();api.fetchDoc.mockReturnValueOnce(pending.promise);const props={project,active:true,onSaved:vi.fn(),onNotice:vi.fn()};const view=render(<ProjectSettings {...props}/>);openGuideline();
  view.rerender(<ProjectSettings {...props} project={{...project,id:'next',rootPath:'/next'}}/>);expect(screen.queryByRole('dialog')).toBeNull();expect(api.fetchDoc).toHaveBeenCalledTimes(1);
  api.fetchDoc.mockResolvedValueOnce({type:'text',name:'AGENTS.md',content:'Next project rules'});const sheet=openGuideline();await within(sheet).findByText('Next project rules');await act(async()=>pending.resolve({type:'text',name:'AGENTS.md',content:'OLD PROJECT CONTENT'}));
  expect(screen.queryByText('OLD PROJECT CONTENT')).toBeNull();expect(within(sheet).getByText('Next project rules')).toBeTruthy();expect(api.fetchDoc).toHaveBeenLastCalledWith('/next/AGENTS.md');
 });
 it.each(['Back','Escape','backdrop','X'] as const)('closes only the file Sheet with %s and returns focus without losing settings',async action=>{
  const parentClose=vi.fn();function Parent(){useBackButton(true,parentClose,true);return <ProjectSettings project={project} active onSaved={()=>{}} onNotice={()=>{}}/>;}
  render(<Parent/>);const editor=textbox('项目通用提示词');fireEvent.change(editor,{target:{value:'Unsaved instructions'}});editor.focus();const trigger=guideline('CLAUDE.md');const sheet=openGuideline('CLAUDE.md');
  expect(document.activeElement).not.toBe(editor);const close=within(sheet).getByRole('button',{name:'关闭'});await waitFor(()=>expect(document.activeElement).toBe(close));
  editor.focus();fireEvent.keyDown(window,{key:'Tab'});expect(sheet.contains(document.activeElement)).toBe(true);
  editor.focus();fireEvent.keyDown(window,{key:'Tab',shiftKey:true});expect(sheet.contains(document.activeElement)).toBe(true);
  await act(async()=>{if(action==='Back')window.history.back();else if(action==='Escape')fireEvent.keyDown(window,{key:'Escape'});else if(action==='backdrop')fireEvent.click(sheet.previousElementSibling!);else fireEvent.click(close);await new Promise(resolve=>setTimeout(resolve,40));});
  expect(screen.queryByRole('dialog')).toBeNull();expect(parentClose).not.toHaveBeenCalled();expect(textbox('项目通用提示词').value).toBe('Unsaved instructions');expect(document.activeElement).toBe(trigger);
 });
 it('reports synchronous settings content ready without waiting for guideline reads',()=>{
  const ready=vi.fn();const props={project,active:false,onSaved:vi.fn(),onNotice:vi.fn(),onContentReady:ready};const view=render(<ProjectSettings {...props}/>);expect(ready).not.toHaveBeenCalled();
  view.rerender(<ProjectSettings {...props} active/>);expect(ready).toHaveBeenCalledTimes(1);expect(api.fetchDoc).not.toHaveBeenCalled();
 });
 it('restores settings scroll immediately and keeps its position while a file loads and closes',async()=>{
  const pending=deferred<any>();api.fetchDoc.mockReturnValue(pending.promise);const changed=vi.fn();
  render(<ProjectPage tab="settings" scrollPositions={{tasks:0,resources:0,settings:500}} onTabChange={()=>{}} onScrollChange={changed} items={[]} agentsState={undefined} terminalsState={undefined} onSelectItem={()=>{}} onManageItem={()=>{}} onAddAgent={()=>{}} onAddTerminal={()=>{}} settingsContent={onContentReady=><ProjectSettings project={project} active onSaved={()=>{}} onNotice={()=>{}} onContentReady={onContentReady}/>}/>);
  const panel=screen.getByRole('tabpanel',{name:'项目设置'});expect(panel.scrollTop).toBe(500);expect(api.fetchDoc).not.toHaveBeenCalled();panel.scrollTop=320;fireEvent.scroll(panel);expect(changed).toHaveBeenLastCalledWith('settings',320);
  const sheet=openGuideline();expect(panel.contains(sheet)).toBe(false);expect(within(sheet).getByRole('status')).toBeTruthy();expect(panel.scrollTop).toBe(320);await closeGuideline();expect(panel.scrollTop).toBe(320);
  await act(async()=>pending.resolve({type:'text',name:'AGENTS.md',content:'# Late content'}));expect(screen.queryByRole('heading',{name:'Late content'})).toBeNull();expect(panel.scrollTop).toBe(320);
 });
 it('keeps tasks as a placeholder without mounting the previous task producer',()=>{
  const produce=vi.fn(()=> <button>Old task CRUD</button>);const props={tab:'tasks' as const,scrollPositions:{tasks:0,resources:0,settings:0},onTabChange:vi.fn(),onScrollChange:vi.fn(),items:[],agentsState:undefined,terminalsState:undefined,onSelectItem:vi.fn(),onManageItem:vi.fn(),onAddAgent:vi.fn(),onAddTerminal:vi.fn()};
  render(<ProjectPage {...props} {...{tasksContent:produce}}/>);expect(screen.getByRole('tabpanel',{name:'任务'}).textContent).toBe('敬请期待');expect(produce).not.toHaveBeenCalled();expect(screen.queryByText('Old task CRUD')).toBeNull();
 });
});
