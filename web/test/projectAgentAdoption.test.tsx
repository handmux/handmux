import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import AdoptProjectAgentSheet from '../src/components/AdoptProjectAgentSheet.js';
import {AgentCatalogProvider} from '../src/agentCatalog.js';
import {adoptProjectAgent,listProjectAgentCandidates} from '../src/projectTask/api.js';
import type {Project,ProjectAgentCandidate,ProjectAgentRole} from '../src/projectTask/contracts.js';
import {useBackButton} from '../src/hooks/useBackButton.js';
vi.mock('../src/projectTask/api.js',()=>({adoptProjectAgent:vi.fn(),listProjectAgentCandidates:vi.fn()}));
const project={id:'p1',name:'Product'} as Project;
const role={id:'r1',projectId:'p1',name:'Review',agentId:'new-provider'} as ProjectAgentRole;
const candidate={paneId:'%12',runId:'run-12',sourceToken:'source-token',agentId:'new-provider',sessionName:'work',windowName:'review',windowIndex:2,paneIndex:0} satisfies ProjectAgentCandidate;
const capabilities={inbox:true,conversation:false,interaction:false,subscriptionUsage:false};
const catalog=[{id:'new-provider',label:'New Provider',capabilities}];
const deferred=<T,>()=>{let resolve!:(value:T)=>void;let reject!:(error:Error)=>void;return {promise:new Promise<T>((a,b)=>{resolve=a;reject=b;}),resolve,reject};};
afterEach(async()=>{cleanup();vi.unstubAllGlobals();await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));});});
beforeEach(()=>{vi.resetAllMocks();vi.mocked(listProjectAgentCandidates).mockResolvedValue([candidate]);vi.mocked(adoptProjectAgent).mockResolvedValue(role);});
function sheet(props:Partial<Parameters<typeof AdoptProjectAgentSheet>[0]>={}) {
 return <AgentCatalogProvider descriptors={catalog} loaded><AdoptProjectAgentSheet project={project} onClose={()=>{}} onAdopted={()=>{}} {...props}/></AgentCatalogProvider>;
}
describe('Project Agent adoption picker',()=>{
 it('loads with the existing skeleton and distinguishes two agents in one window by pane',async()=>{
  const loading=deferred<ProjectAgentCandidate[]>();vi.mocked(listProjectAgentCandidates).mockReturnValueOnce(loading.promise);
  render(sheet());expect(screen.getByRole('status',{name:'加载中…'}).className).toBe('bind-session-skeleton');
  await act(async()=>loading.resolve([candidate,{...candidate,paneId:'%13',runId:'run-13',paneIndex:1}]));
  expect(screen.getAllByText('New Provider')).toHaveLength(2);
  expect(screen.getAllByText('work / 2: review')).toHaveLength(2);expect(screen.getByText('· 分屏 0')).toBeTruthy();expect(screen.getByText('· 分屏 1')).toBeTruthy();
  expect(screen.getAllByRole('img',{name:'New Provider'})).toHaveLength(2);
 });
 it('keeps pane identifiers separate from long source names that can truncate',async()=>{
  const long={...candidate,sessionName:'very-long-session-name'.repeat(8),windowName:'very-long-window-name'.repeat(8)};
  vi.mocked(listProjectAgentCandidates).mockResolvedValueOnce([long,{...long,paneId:'%13',runId:'run-13',paneIndex:1}]);
  render(sheet());const first=await screen.findByRole('button',{name:/New Provider.*分屏 0/}),second=screen.getByRole('button',{name:/New Provider.*分屏 1/});
  expect(first.querySelector('.project-agent-candidate-location')?.textContent).toBe(`${long.sessionName} / 2: ${long.windowName}`);
  expect(first.querySelector('.project-agent-candidate-pane')?.textContent).toBe('· 分屏 0');expect(second.querySelector('.project-agent-candidate-pane')?.textContent).toBe('· 分屏 1');
 });
 it('shows quiet empty content, and retries a failed read',async()=>{
  vi.mocked(listProjectAgentCandidates).mockRejectedValueOnce(new Error('Disconnected; reconnect and retry')).mockResolvedValueOnce([]);
  render(sheet());await screen.findByRole('alert');expect(screen.queryByText('没有可接管的 Agent')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'重试'}));await screen.findByText('没有可接管的 Agent');
  expect(screen.queryByRole('alert')).toBeNull();expect(listProjectAgentCandidates).toHaveBeenCalledTimes(2);
 });
 it('adopts once per tap and reuses the same identity after a lost response',async()=>{
  const pending=deferred<ProjectAgentRole>();vi.mocked(adoptProjectAgent).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(role);
  const onAdopted=vi.fn();render(sheet({onAdopted}));const row=await screen.findByRole('button',{name:/New Provider.*分屏 0/});
  fireEvent.click(row);fireEvent.click(row);expect(adoptProjectAgent).toHaveBeenCalledOnce();expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('true');
  const request=vi.mocked(adoptProjectAgent).mock.calls[0]![1];expect(request).toMatchObject({paneId:candidate.paneId,runId:candidate.runId,sourceToken:candidate.sourceToken});expect(request.requestId).toBeTruthy();
  await act(async()=>pending.reject(new Error('Lost response; retry')));
  fireEvent.click(screen.getByRole('button',{name:'重试'}));await waitFor(()=>expect(onAdopted).toHaveBeenCalledWith(role));
  expect(adoptProjectAgent).toHaveBeenLastCalledWith(project.id,request);
 });
 it('refreshes candidates after identity conflict instead of retrying a stale source',async()=>{
  vi.mocked(adoptProjectAgent).mockRejectedValueOnce(Object.assign(new Error('Source changed; refresh the list'),{status:409,code:'PROJECT_AGENT_IDENTITY_MISMATCH'}));
  render(sheet());fireEvent.click(await screen.findByRole('button',{name:/New Provider.*分屏 0/}));await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('Agent 或分屏位置已变化，请刷新列表后重新选择。');
  vi.mocked(listProjectAgentCandidates).mockResolvedValueOnce([{...candidate,sourceToken:'new-source',windowName:'new window'}]);
  expect((screen.getByRole('button',{name:/New Provider.*分屏 0/}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'刷新列表'}));await screen.findByText(/new window/);
  expect(adoptProjectAgent).toHaveBeenCalledOnce();fireEvent.click(screen.getByRole('button',{name:/New Provider.*new window/}));
  await waitFor(()=>expect(adoptProjectAgent).toHaveBeenCalledTimes(2));
  expect(vi.mocked(adoptProjectAgent).mock.calls[1]![1]).toMatchObject({sourceToken:'new-source'});
  expect(vi.mocked(adoptProjectAgent).mock.calls[1]![1].requestId).not.toBe(vi.mocked(adoptProjectAgent).mock.calls[0]![1].requestId);
 });
 it('supports LAN HTTP without crypto.randomUUID',async()=>{
  vi.stubGlobal('crypto',{});render(sheet());fireEvent.click(await screen.findByRole('button',{name:/New Provider.*分屏 0/}));
  await waitFor(()=>expect(adoptProjectAgent).toHaveBeenCalledWith(project.id,expect.objectContaining({requestId:expect.stringMatching(/^adopt-/)})));
 });
 it('keeps close available while adopting and ignores its late success',async()=>{
  const pending=deferred<ProjectAgentRole>();vi.mocked(adoptProjectAgent).mockReturnValueOnce(pending.promise);
  const onClose=vi.fn(),onAdopted=vi.fn(),onRecorded=vi.fn();render(sheet({onClose,onAdopted,onRecorded}));
  fireEvent.click(await screen.findByRole('button',{name:/New Provider.*分屏 0/}));fireEvent.click(screen.getByRole('button',{name:'关闭'}));
  expect(onClose).toHaveBeenCalledOnce();await act(async()=>pending.resolve(role));expect(onAdopted).not.toHaveBeenCalled();expect(onRecorded).toHaveBeenCalledWith(role);
 });
 it('does not publish an old project read or adoption into a new picker',async()=>{
  const old=deferred<ProjectAgentCandidate[]>();vi.mocked(listProjectAgentCandidates).mockReturnValueOnce(old.promise);
  const view=render(sheet());view.rerender(sheet({project:{...project,id:'p2'}}));await screen.findByText('work / 2: review');
  await act(async()=>old.resolve([{...candidate,windowName:'OLD'}]));expect(screen.queryByText(/OLD/)).toBeNull();
  const pending=deferred<ProjectAgentRole>();vi.mocked(adoptProjectAgent).mockReturnValueOnce(pending.promise);const onAdopted=vi.fn();
  view.rerender(sheet({project:{...project,id:'p2'},onAdopted}));fireEvent.click(screen.getByRole('button',{name:/New Provider.*分屏 0/}));
  view.rerender(sheet({project:{...project,id:'p3'},onAdopted}));await act(async()=>pending.resolve({...role,projectId:'p2'}));expect(onAdopted).not.toHaveBeenCalled();
 });
 it('Back closes only the picker even with an adoption pending',async()=>{
  const pending=deferred<ProjectAgentRole>();vi.mocked(adoptProjectAgent).mockReturnValueOnce(pending.promise);const onAdopted=vi.fn();
  function Harness(){const [drawer,setDrawer]=useState(true),[open,setOpen]=useState(false);useBackButton(drawer,()=>setDrawer(false));
   return <>{drawer&&<div data-testid="drawer"><button onClick={()=>setOpen(true)}>Open</button></div>}{open&&sheet({onClose:()=>setOpen(false),onAdopted})}</>;}
  render(<Harness/>);fireEvent.click(screen.getByText('Open'));fireEvent.click(await screen.findByRole('button',{name:/New Provider.*分屏 0/}));
  await act(async()=>{history.back();await new Promise(resolve=>setTimeout(resolve,50));});
  expect(screen.queryByRole('dialog')).toBeNull();expect(screen.getByTestId('drawer')).toBeTruthy();
  await act(async()=>pending.resolve(role));expect(onAdopted).not.toHaveBeenCalled();
 });
});
