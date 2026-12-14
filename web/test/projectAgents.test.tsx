import {useState} from 'react';
import {readFileSync} from 'node:fs';
import {useBackButton} from '../src/hooks/useBackButton.js';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import ProjectAgentSheet from '../src/components/ProjectAgentSheet.js';
import {useProjectAgents} from '../src/projectTask/useProjectAgents.js';
import type {Project,ProjectAgentRole} from '../src/projectTask/contracts.js';
import {getAgentCatalog} from '../src/api.js';
import {createProjectAgent,getProjectAgent,listProjectAgents,updateProjectAgent} from '../src/projectTask/api.js';
vi.mock('../src/api.js',()=>({getAgentCatalog:vi.fn()}));
vi.mock('../src/projectTask/api.js',()=>({createProjectAgent:vi.fn(),getProjectAgent:vi.fn(),listProjectAgents:vi.fn(),updateProjectAgent:vi.fn()}));
const project={id:'p1',name:'Project',rootPath:'/repo',description:'',version:1,archivedAt:null,createdAt:'now',updatedAt:'now',repositoryRoot:null,defaultAgent:null,executionMode:'project-root'} as Project;
const role={id:'r1',projectId:'p1',name:'Dev',agentId:'pi',responsibilities:'Build it',version:1,createdAt:'now',updatedAt:'now'} as ProjectAgentRole;
const capabilities={inbox:false,conversation:false,interaction:false,subscriptionUsage:false};
const catalog=[{id:'pi',label:'Pi',capabilities:{...capabilities,cliLaunch:false}},{id:'new-provider',label:'New Provider',capabilities:{...capabilities,cliLaunch:true}}];
const deferred=<T,>()=>{let resolve!:(x:T)=>void;let reject!:(e:Error)=>void;return {promise:new Promise<T>((a,b)=>{resolve=a;reject=b;}),resolve,reject};};
afterEach(cleanup);
beforeEach(()=>{vi.clearAllMocks();vi.mocked(getAgentCatalog).mockResolvedValue(catalog);vi.mocked(listProjectAgents).mockResolvedValue([]);});
const name=()=>screen.getByRole('textbox',{name:'名称'}) as HTMLInputElement;
const duties=()=>screen.getByRole('textbox',{name:'职责'}) as HTMLTextAreaElement;
const save=()=>fireEvent.click(screen.getByRole('button',{name:'保存'}));
describe('Project Agent configuration',()=>{
 it('confirms an adopted Agent with only name and description, retaining its type without fetching catalog',async()=>{
  vi.mocked(getAgentCatalog).mockRejectedValue(new Error('Catalog offline'));
  vi.mocked(updateProjectAgent).mockResolvedValue({...role,name:'代码审查',responsibilities:'检查改动',version:2});
  const onSaved=vi.fn();render(<ProjectAgentSheet project={project} role={role} confirmAdoption responsibilitiesLabel="描述" onClose={()=>{}} onSaved={onSaved}/>);
  expect(getAgentCatalog).not.toHaveBeenCalled();expect(screen.queryByRole('button',{name:'Agent 类型'})).toBeNull();expect(screen.queryByText(project.rootPath)).toBeNull();
  fireEvent.change(name(),{target:{value:'代码审查'}});fireEvent.change(screen.getByRole('textbox',{name:'描述'}),{target:{value:'检查改动'}});
  await act(async()=>save());expect(updateProjectAgent).toHaveBeenCalledWith(project.id,role.id,{name:'代码审查',responsibilities:'检查改动',expectedVersion:1});expect(onSaved).toHaveBeenCalledOnce();
 });
 it('does not overwrite a provider changed elsewhere when retrying adoption confirmation',async()=>{
  vi.mocked(updateProjectAgent).mockRejectedValueOnce(Object.assign(new Error('Changed elsewhere'),{status:409})).mockResolvedValueOnce({...role,agentId:'new-provider',version:4});
  vi.mocked(getProjectAgent).mockResolvedValueOnce({...role,agentId:'new-provider',version:3});
  render(<ProjectAgentSheet project={project} role={role} confirmAdoption onClose={()=>{}} onSaved={()=>{}}/>);
  fireEvent.change(name(),{target:{value:'My name'}});await act(async()=>save());await act(async()=>save());
  expect(updateProjectAgent).toHaveBeenLastCalledWith(project.id,role.id,{name:'My name',responsibilities:role.responsibilities,expectedVersion:3});
 });
 it.each([
  {mode:'create',initialRole:null,title:'添加 Agent'},
  {mode:'edit',initialRole:role,title:'Agent 配置'},
 ])('uses the shared three-slot header in $mode mode, keeping close disabled only while saving',async({initialRole,title})=>{
  const pending=deferred<ProjectAgentRole>();const onClose=vi.fn();
  if(initialRole)vi.mocked(updateProjectAgent).mockReturnValueOnce(pending.promise);
  else vi.mocked(createProjectAgent).mockReturnValueOnce(pending.promise);
  render(<ProjectAgentSheet project={project} role={initialRole} onClose={onClose} onSaved={()=>{}}/>);
  await waitFor(()=>expect(screen.queryByRole('status')).toBeNull());
  const dialog=screen.getByRole('dialog',{name:title});
  const header=dialog.querySelector('.settings-head')!;
  expect(header.children).toHaveLength(3);
  const placeholder=header.children[0]!;const heading=header.children[1]!;const close=header.children[2]!;
  expect(placeholder.matches('span.bind-sheet-back.is-hidden')).toBe(true);
  expect(placeholder.getAttribute('aria-hidden')).toBe('true');
  expect(placeholder.hasAttribute('tabindex')).toBe(false);
  expect(placeholder.querySelector('button,a,input,[tabindex]')).toBeNull();
  expect(heading.matches('.settings-title')).toBe(true);expect(heading.textContent).toBe(title);
  expect(close).toBe(screen.getByRole('button',{name:'关闭'}));
  expect(close.querySelector('svg')).toBeTruthy();expect((close as HTMLButtonElement).disabled).toBe(false);
  expect(header.querySelectorAll('button')).toHaveLength(1);
  const styles=readFileSync('src/styles.css','utf8');
  expect(styles).toMatch(/\.bind-session-sheet \.settings-head\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*44px minmax\(0, 1fr\) 44px/);
  expect(styles).toMatch(/\.bind-session-sheet \.settings-title\s*\{[^}]*text-align:\s*center/);
  expect(styles).toMatch(/\.bind-session-sheet \.settings-close\s*\{[^}]*justify-self:\s*end/);
  if(!initialRole){
   fireEvent.change(name(),{target:{value:'New role'}});
   fireEvent.click(screen.getByRole('button',{name:'Agent 类型'}));fireEvent.click(screen.getByRole('option',{name:'New Provider'}));
  }
  save();expect(dialog.getAttribute('aria-busy')).toBe('true');expect((close as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(close);expect(onClose).not.toHaveBeenCalled();
  await act(async()=>pending.reject(new Error('Please retry')));
  expect((close as HTMLButtonElement).disabled).toBe(false);fireEvent.click(close);expect(onClose).toHaveBeenCalledOnce();
 });
 it('only offers launchable types to new roles and never reassigns existing non-launchable roles',async()=>{
  vi.mocked(getAgentCatalog).mockResolvedValueOnce([...catalog,{id:'unknown',label:'Unknown',capabilities}]);
  const view=render(<ProjectAgentSheet project={project} role={null} onClose={()=>{}} onSaved={()=>{}}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Agent 类型'}));
  expect(screen.queryByRole('option',{name:'Pi'})).toBeNull();
  expect(screen.queryByRole('option',{name:'Unknown'})).toBeNull();
  expect(screen.getByRole('option',{name:'New Provider'})).toBeTruthy();
  view.unmount();
  vi.mocked(getAgentCatalog).mockResolvedValueOnce([catalog[0]!]);
  vi.mocked(updateProjectAgent).mockResolvedValueOnce(role);
  render(<ProjectAgentSheet project={project} role={role} onClose={()=>{}} onSaved={()=>{}}/>);
  expect((await screen.findByRole('button',{name:'Agent 类型'})).textContent).toContain('Pi');
  expect(screen.getByText('此 Agent 类型暂不支持从项目启动。')).toBeTruthy();
  fireEvent.change(name(),{target:{value:'Updated'}});
  await act(async()=>save());
  expect(updateProjectAgent).toHaveBeenCalledWith('p1','r1',expect.objectContaining({name:'Updated',agentId:'pi'}));
 });
 it('requires explicit name/type and creates configuration from catalog with plain responsibilities',async()=>{
  const onSaved=vi.fn();vi.mocked(createProjectAgent).mockResolvedValue(role);
  render(<ProjectAgentSheet project={project} role={null} onClose={()=>{}} onSaved={onSaved}/>);
  fireEvent.change(name(),{target:{value:' 研发 '}});expect((screen.getByRole('button',{name:'保存'}) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(()=>expect(screen.queryByRole('status')).toBeNull());
  fireEvent.click(screen.getByRole('button',{name:'Agent 类型'}));fireEvent.click(screen.getByRole('option',{name:'New Provider'}));
  fireEvent.change(duties(),{target:{value:'Build\nreview'}});await act(async()=>save());
  expect(createProjectAgent).toHaveBeenCalledWith('p1',{name:'研发',agentId:'new-provider',responsibilities:'Build\nreview'});
  expect(onSaved).toHaveBeenCalledWith(role);expect(screen.getByText('/repo')).toBeTruthy();
 });
 it('retries catalog loading, guards repeated save and retains failed fields',async()=>{
  vi.mocked(getAgentCatalog).mockRejectedValueOnce(new Error('Catalog offline; retry'));
  const pending=deferred<ProjectAgentRole>();vi.mocked(createProjectAgent).mockReturnValue(pending.promise);
  render(<ProjectAgentSheet project={project} role={null} onClose={()=>{}} onSaved={()=>{}}/>);
  fireEvent.change(name(),{target:{value:'Draft'}});await screen.findByText('Catalog offline; retry');
  fireEvent.click(screen.getByRole('button',{name:'重试'}));await waitFor(()=>expect(screen.queryByText('Catalog offline; retry')).toBeNull());
  fireEvent.click(screen.getByRole('button',{name:'Agent 类型'}));fireEvent.click(screen.getByRole('option',{name:'New Provider'}));
  const button=screen.getByRole('button',{name:'保存'});fireEvent.click(button);fireEvent.click(button);expect(createProjectAgent).toHaveBeenCalledTimes(1);
  await act(async()=>pending.reject(new Error('Disk full; retry')));expect(name().value).toBe('Draft');expect(screen.getByRole('alert').textContent).toContain('Disk full');
 });
 it('disables an already-open type menu while saving',async()=>{
  const pending=deferred<ProjectAgentRole>();vi.mocked(updateProjectAgent).mockReturnValueOnce(pending.promise);
  render(<ProjectAgentSheet project={project} role={role} onClose={()=>{}} onSaved={()=>{}}/>);
  await waitFor(()=>expect(screen.queryByRole('status')).toBeNull());fireEvent.click(screen.getByRole('button',{name:'Agent 类型'}));save();
  expect((screen.getByRole('option',{name:'New Provider'}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('option',{name:'New Provider'}));await act(async()=>pending.reject(new Error('Retry')));
  expect(screen.getByRole('button',{name:'Agent 类型'}).textContent).toContain('Pi');
 });
 it('preserves edit fields on conflict, refreshes version and waits for explicit retry',async()=>{
  vi.mocked(updateProjectAgent).mockRejectedValueOnce(Object.assign(new Error('Changed elsewhere'),{status:409})).mockResolvedValue({...role,version:4,name:'My draft'});
  vi.mocked(getProjectAgent).mockResolvedValue({...role,version:3,name:'Other device'});
  render(<ProjectAgentSheet project={project} role={role} onClose={()=>{}} onSaved={()=>{}}/>);await waitFor(()=>expect(screen.queryByRole('status')).toBeNull());
  expect(name().value).toBe('Dev');expect(duties().value).toBe('Build it');fireEvent.change(name(),{target:{value:'My draft'}});await act(async()=>save());
  expect(name().value).toBe('My draft');expect(duties().value).toBe('Build it');expect(updateProjectAgent).toHaveBeenCalledTimes(1);
  await act(async()=>save());expect(updateProjectAgent).toHaveBeenLastCalledWith('p1','r1',{name:'My draft',agentId:'pi',responsibilities:'Build it',expectedVersion:3});
 });
 it('offers retry when no provider types are available, keeping the name draft',async()=>{
  vi.mocked(getAgentCatalog).mockResolvedValueOnce([]);
  render(<ProjectAgentSheet project={project} role={null} onClose={()=>{}} onSaved={()=>{}}/>);
  fireEvent.change(name(),{target:{value:'Draft'}});await screen.findByText('暂无可用的 Agent 类型，请重试。');
  fireEvent.click(screen.getByRole('button',{name:'重试'}));await waitFor(()=>expect(screen.queryByRole('status')).toBeNull());expect(name().value).toBe('Draft');
  fireEvent.click(screen.getByRole('button',{name:'Agent 类型'}));expect(screen.getByRole('option',{name:'New Provider'})).toBeTruthy();
 });
 it('shows the preserved provider identity even if catalog refresh fails',async()=>{
  vi.mocked(getAgentCatalog).mockRejectedValueOnce(new Error('Catalog offline; retry'));
  render(<ProjectAgentSheet project={project} role={{...role,agentId:'removed'}} onClose={()=>{}} onSaved={()=>{}}/>);
  await screen.findByText('Catalog offline; retry');expect(screen.getByRole('button',{name:'Agent 类型'}).textContent).toContain('removed');
  expect(name().value).toBe('Dev');expect(duties().value).toBe('Build it');
 });
 it('retains an unavailable provider identity while editing',async()=>{
  vi.mocked(updateProjectAgent).mockResolvedValue({...role,agentId:'removed'});
  render(<ProjectAgentSheet project={project} role={{...role,agentId:'removed'}} onClose={()=>{}} onSaved={()=>{}}/>);
  await screen.findByText(/此 Agent 类型暂不可用/);expect(screen.getByRole('button',{name:'Agent 类型'}).textContent).toContain('removed');
  await act(async()=>save());expect(updateProjectAgent).toHaveBeenCalledWith('p1','r1',expect.objectContaining({agentId:'removed',responsibilities:'Build it'}));
 });
});
function Harness({ids=['p1'],savedRole=role}:{ids?:string[];savedRole?:ProjectAgentRole}) {
 const agents=useProjectAgents(ids,true);
 return <><pre data-testid="state">{JSON.stringify(agents.states)}</pre><button onClick={()=>agents.record(savedRole)}>Saved</button><button onClick={()=>agents.refresh('p1')}>Refresh</button><button onClick={()=>agents.removeProject('p1')}>Delete project</button></>;
}
describe('Project Agent async lists',()=>{
 it('overlays saves over delayed GET and retains the list on failed refresh',async()=>{
  const old=deferred<ProjectAgentRole[]>();vi.mocked(listProjectAgents).mockReturnValueOnce(old.promise);
  render(<Harness/>);fireEvent.click(screen.getByText('Saved'));await act(async()=>old.resolve([]));expect(screen.getByTestId('state').textContent).toContain('Dev');
  vi.mocked(listProjectAgents).mockRejectedValueOnce(new Error('Offline; retry'));await act(async()=>fireEvent.click(screen.getByText('Refresh')));
  expect(screen.getByTestId('state').textContent).toContain('Dev');expect(screen.getByTestId('state').textContent).toContain('Offline');
 });
 it('does not overwrite a saved edit with an older role snapshot',async()=>{
  const old=deferred<ProjectAgentRole[]>();vi.mocked(listProjectAgents).mockReturnValueOnce(old.promise);
  render(<Harness savedRole={{...role,name:'Updated',version:2}}/>);fireEvent.click(screen.getByText('Saved'));
  await act(async()=>old.resolve([role]));expect(screen.getByTestId('state').textContent).toContain('Updated');expect(screen.getByTestId('state').textContent).not.toContain('Dev');
 });
 it('does not resurrect removed projects or mix old-project responses into the next project',async()=>{
  const old=deferred<ProjectAgentRole[]>();vi.mocked(listProjectAgents).mockReturnValueOnce(old.promise);
  const view=render(<Harness/>);fireEvent.click(screen.getByText('Delete project'));view.rerender(<Harness ids={['p2']}/>);
  await act(async()=>old.resolve([role]));expect(screen.getByTestId('state').textContent).not.toContain('Dev');
 });
});

function HistoryHarness(){
 const [drawer,setDrawer]=useState(true);const [sheet,setSheet]=useState(false);
 useBackButton(drawer,()=>setDrawer(false));
 return <><div data-testid="main">%1</div>{drawer&&<div data-testid="drawer"><button onClick={()=>setSheet(true)}>Open</button></div>}
 {sheet&&<ProjectAgentSheet project={project} role={role} onClose={()=>setSheet(false)} onSaved={()=>setSheet(false)}/>}</>;
}
async function back(){await act(async()=>{history.back();await new Promise(resolve=>setTimeout(resolve,50));});}
describe('Project Agent real Back history',()=>{
 it('closes nested Dropdown, Sheet and Drawer in order, keeping the main screen',async()=>{
  render(<HistoryHarness/>);const main=screen.getByTestId('main');fireEvent.click(screen.getByText('Open'));
  await waitFor(()=>expect(screen.queryByRole('status')).toBeNull());fireEvent.click(screen.getByRole('button',{name:'Agent 类型'}));
  await back();expect(screen.queryByRole('listbox')).toBeNull();expect(screen.getByRole('dialog')).toBeTruthy();expect(name().value).toBe('Dev');
  await back();expect(screen.queryByRole('dialog')).toBeNull();expect(screen.getByTestId('drawer')).toBeTruthy();
  await back();expect(screen.queryByTestId('drawer')).toBeNull();expect(screen.getByTestId('main')).toBe(main);
 });
 it.each(['pending', 'immediate'] as const)('reclaims Sheet and keyboard-opened Dropdown history after %s save success',async timing=>{
  const pending=deferred<ProjectAgentRole>();
  if(timing==='pending')vi.mocked(updateProjectAgent).mockReturnValueOnce(pending.promise);
  else vi.mocked(updateProjectAgent).mockResolvedValueOnce(role);
  render(<HistoryHarness/>);const main=screen.getByTestId('main');const drawerEntry=history.state;
  fireEvent.click(screen.getByText('Open'));await waitFor(()=>expect(screen.queryByRole('status')).toBeNull());
  // Keyboard activation dispatches click without the outside pointerdown that normally closes menus.
  fireEvent.click(screen.getByRole('button',{name:'Agent 类型'}),{detail:0});expect(screen.getByRole('listbox')).toBeTruthy();
  await act(async()=>save());
  if(timing==='pending'){
   expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('true');
   await act(async()=>pending.resolve(role));
  }
  await waitFor(()=>expect(history.state).toEqual(drawerEntry));
  expect(screen.queryByRole('dialog')).toBeNull();expect(screen.getByTestId('drawer')).toBeTruthy();expect(screen.getByTestId('main')).toBe(main);
  await back();expect(screen.queryByTestId('drawer')).toBeNull();expect(screen.getByTestId('main')).toBe(main);
 });
 it('restores the same busy Sheet history entry, then cancellation consumes it once',async()=>{
  const pending=deferred<ProjectAgentRole>();vi.mocked(updateProjectAgent).mockReturnValue(pending.promise);
  render(<HistoryHarness/>);fireEvent.click(screen.getByText('Open'));await waitFor(()=>expect(screen.queryByRole('status')).toBeNull());
  const entry=history.state;save();await back();await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));});
  expect(history.state).toEqual(entry);expect(screen.getByRole('dialog')).toBeTruthy();expect(screen.getByTestId('drawer')).toBeTruthy();
  await act(async()=>pending.reject(new Error('Please retry')));fireEvent.click(screen.getByRole('button',{name:'取消'}));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));});expect(screen.queryByRole('dialog')).toBeNull();expect(screen.getByTestId('drawer')).toBeTruthy();
  await back();expect(screen.queryByTestId('drawer')).toBeNull();
 });
});
