import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {ProjectAgentRole,ProjectTaskRecord} from '../src/projectTask/contracts.js';
const api=vi.hoisted(()=>({getProjectTask:vi.fn(),updateProjectTask:vi.fn(),applyProjectTaskAction:vi.fn(),createProjectTask:vi.fn(),deleteProjectTask:vi.fn(),getProjectAgent:vi.fn(),listProjectTasks:vi.fn()}));
vi.mock('../src/projectTask/api.js',()=>api);
import ProjectTaskSheet from '../src/projectTask/ProjectTaskSheet.js';
import ProjectTasks from '../src/projectTask/ProjectTasks.js';
import {OverlayProvider} from '../src/overlays/OverlayHost.js';
const role:ProjectAgentRole={id:'role',projectId:'project',name:'Builder',agentId:'codex',responsibilities:'Build',version:1,createdAt:'now',updatedAt:'now'};
const base:ProjectTaskRecord={id:'task',projectId:'project',description:'A long task description',title:'Title',type:'task',status:'in-progress',assigneeRoleId:'role',result:'Old result',returnReason:'Fix the edge case',progressNote:'',version:5,createdAt:'now',updatedAt:'now'};
let initialHistory:unknown;
beforeEach(()=>{initialHistory=window.history.state;api.getProjectTask.mockResolvedValue(base);api.getProjectAgent.mockResolvedValue(role);api.listProjectTasks.mockResolvedValue([])});
afterEach(async()=>{cleanup();await waitFor(()=>expect(window.history.state).toEqual(initialHistory));vi.resetAllMocks()});
const props=()=>({projectId:'project',taskId:'task',roles:[role],rolesError:null,onRetryRoles:vi.fn(),onClose:vi.fn(),onSaved:vi.fn(),onDeleted:vi.fn(),onViewExecution:vi.fn()});

describe('task repair and execution entry',()=>{
 it('keeps Tab inside the desktop task form',()=>{
  render(<OverlayProvider device="desktop"><ProjectTaskSheet {...props()} taskId={null}/></OverlayProvider>);
  const dialog=screen.getByRole('dialog');
  expect(dialog.contains(document.activeElement)).toBe(true);
  const cancel=within(dialog).getByRole('button',{name:'取消'});
  cancel.focus();
  fireEvent.keyDown(cancel,{key:'Tab'});
  expect(document.activeElement).toBe(within(dialog).getByRole('button',{name:'关闭'}));
 });
 it('offers explicit continue rather than review and keeps its request identity after a lost response',async()=>{
  api.getProjectTask.mockResolvedValue({...base,needsContinuation:true});
  api.applyProjectTaskAction.mockRejectedValue(new Error('Response lost'));
  const p=props();render(<ProjectTaskSheet {...p}/>);
  const button=await screen.findByRole('button',{name:'继续执行'});
  expect(screen.queryByRole('button',{name:'提交验收'})).toBeNull();
  fireEvent.click(button);await screen.findByText('Response lost');
  fireEvent.click(screen.getByRole('button',{name:'继续执行'}));await waitFor(()=>expect(api.applyProjectTaskAction).toHaveBeenCalledTimes(2));
  expect(api.applyProjectTaskAction.mock.calls[0]![2]).toBe('continue');
  const first=api.applyProjectTaskAction.mock.calls[0]![4] as {requestId:string};
  expect(first.requestId).toEqual(expect.any(String));expect(api.applyProjectTaskAction.mock.calls[1]![4]).toEqual(first);
  expect(p.onClose).not.toHaveBeenCalled();
 });
 it('keeps a deleted-role task open and preserves the two manual review actions',async()=>{
  api.getProjectTask.mockResolvedValue({...base,status:'in-review',assigneeRoleId:null,execution:{id:'attempt',roleId:'role',phase:'accepted'}});
  const p=props();render(<ProjectTaskSheet {...p} roles={[]}/>);
  await screen.findByText('原角色已删除，可继续人工处理此任务');
  const footer=screen.getByRole('group',{name:'任务操作'});expect(within(footer).getAllByRole('button')).toHaveLength(2);
  expect(within(footer).getByRole('button',{name:'确认完成'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/更多/}));
  const view=screen.queryByRole('menuitem',{name:'查看执行'});expect(!view || view.getAttribute('aria-disabled')==='true' || (view as HTMLButtonElement).disabled).toBe(true);
  expect(p.onClose).not.toHaveBeenCalled();
 });
 it.each([{rolesLoaded:false,rolesLoading:true,rolesError:null},{rolesLoaded:false,rolesLoading:false,rolesError:'Cannot load roles'}])('does not confuse an unreadable role list with deletion: %o',async state=>{
  api.getProjectTask.mockResolvedValue({...base,execution:{id:'attempt',roleId:'role',phase:'accepted'}});
  render(<ProjectTaskSheet {...props()} roles={[]} {...state}/>);
  await screen.findByText(base.description);expect(screen.queryByText('原角色已删除，可继续人工处理此任务')).toBeNull();
  expect((screen.getByRole('button',{name:'查看执行'}) as HTMLButtonElement).disabled).toBe(true);
 });
 it.each(['deleted','network','success'])('preserves menu keyboard focus after async view outcome: %s',async outcome=>{
  api.getProjectTask.mockResolvedValue({...base,status:'in-review',execution:{id:'attempt',roleId:'role',phase:'accepted'}});
  let resolve!:(value:ProjectAgentRole)=>void,reject!:(error:Error)=>void;
  api.getProjectAgent.mockImplementation(()=>new Promise<ProjectAgentRole>((yes,no)=>{resolve=yes;reject=no}));
  const p=props();render(<ProjectTaskSheet {...p}/>);await screen.findByText(base.description);
  const trigger=screen.getByRole('button',{name:/更多/}) as HTMLButtonElement;trigger.focus();fireEvent.click(trigger,{detail:0});
  const item=await screen.findByRole('menuitem',{name:'查看执行'});await waitFor(()=>expect(document.activeElement).toBe(item));
  fireEvent.keyDown(item,{key:'Home'});fireEvent.click(item,{detail:0});
  await waitFor(()=>expect(trigger.disabled).toBe(true));expect(screen.queryByRole('menu')).toBeNull();
  const focus=vi.spyOn(trigger,'focus');
  await act(async()=>{if(outcome==='success')resolve(role);else reject(outcome==='deleted'?Object.assign(new Error('gone'),{status:404}):new Error('Network failed'))});
  if(outcome==='success'){expect(p.onClose).toHaveBeenCalled();expect(p.onViewExecution).toHaveBeenCalledWith('role',role);expect(focus).not.toHaveBeenCalled();}
  else {await waitFor(()=>expect(trigger.disabled).toBe(false));await waitFor(()=>expect(document.activeElement).toBe(trigger));expect(p.onClose).not.toHaveBeenCalled();expect(p.onViewExecution).not.toHaveBeenCalled();}
  focus.mockRestore();
 });
 it('rechecks the role at click time and reports deletion without closing the Sheet',async()=>{
  api.getProjectAgent.mockRejectedValue(Object.assign(new Error('gone'),{status:404,code:'PROJECT_AGENT_NOT_FOUND'}));
  const p=props();render(<ProjectTaskSheet {...p}/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看执行'}));
  await screen.findByText('原角色已删除，可继续人工处理此任务');
  expect(p.onClose).not.toHaveBeenCalled();expect(p.onViewExecution).not.toHaveBeenCalled();
 });
});


describe('task UI state matrix',()=>{
 it.each([
  {status:'ready'}, {status:'in-progress'}, {status:'in-review'}, {status:'completed'}, {status:'archived'},
  {status:'in-progress',needsContinuation:true},
  ...(['queued','dispatching','unknown','rejected','canceled'] as const).map(phase=>({status:'in-progress',needsContinuation:true,execution:{id:phase,roleId:'role',phase}})),
 ])('keeps at most two footer controls for %o',async state=>{
  api.getProjectTask.mockResolvedValue({...base,...state});render(<ProjectTaskSheet {...props()}/>);
  await screen.findByText(base.description);
  expect(within(screen.getByRole('group',{name:'任务操作'})).getAllByRole('button').length).toBeLessThanOrEqual(2);
  if('needsContinuation' in state){
   expect(screen.queryByRole('button',{name:'提交验收'})).toBeNull();
   const button=screen.getByRole('button',{name:'继续执行'}) as HTMLButtonElement;
   expect(button.disabled).toBe('execution' in state && ['queued','dispatching','unknown'].includes(state.execution.phase));
  }
 });
 it.each([{rolesLoaded:false,rolesLoading:true,rolesError:null},{rolesLoaded:false,rolesLoading:false,rolesError:'List failed'}])('keeps list loading/errors distinct from deleted roles: %o',async state=>{
  api.listProjectTasks.mockResolvedValue([{...base,needsContinuation:true}]);
  render(<ProjectTasks projectId="project" active roles={[]} {...state} onRetryRoles={()=>{}} onLoaded={()=>{}}/>);
  await screen.findByText(base.description);expect(screen.getByText(state.rolesLoading?'正在读取角色…':'角色信息暂不可用，请重试')).toBeTruthy();
  expect(screen.getByText('待继续执行')).toBeTruthy();
 });
 it('shows a single queued repair hint in the existing in-progress list group',async()=>{
  api.listProjectTasks.mockResolvedValue([{...base,needsContinuation:true,execution:{id:'q',roleId:'role',phase:'queued'}}]);
  render(<ProjectTasks projectId="project" active roles={[role]} rolesError={null} onRetryRoles={()=>{}} onLoaded={()=>{}}/>);
  await screen.findByText(base.description);expect(screen.getByText('已排队')).toBeTruthy();expect(screen.queryByText('待继续执行')).toBeNull();
 });
 it('distinguishes a transient navigation error from deletion and retains detail',async()=>{
  api.getProjectAgent.mockRejectedValue(new Error('Connection unavailable'));const p=props();render(<ProjectTaskSheet {...p}/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看执行'}));await screen.findByText('Connection unavailable');
  expect(screen.queryByText('原角色已删除，可继续人工处理此任务')).toBeNull();expect(p.onClose).not.toHaveBeenCalled();
 });
});
