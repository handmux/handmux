import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import AdoptProjectItemSheet from '../src/components/AdoptProjectItemSheet.js';
import ActionSheet from '../src/components/ActionSheet.js';
import {OverlayProvider} from '../src/overlays/OverlayHost.js';
import {useDesktopMenuAnchor} from '../src/overlays/desktopMenu.js';
import {AgentCatalogProvider} from '../src/agentCatalog.js';
import {adoptProjectAgent,listProjectAgentCandidates,adoptProjectTerminal,listProjectTerminalCandidates} from '../src/projectTask/api.js';
import type {Project,ProjectAgentCandidate,ProjectAgentRole} from '../src/projectTask/contracts.js';
import {useBackButton} from '../src/hooks/useBackButton.js';
vi.mock('../src/projectTask/api.js',()=>({adoptProjectAgent:vi.fn(),listProjectAgentCandidates:vi.fn(),adoptProjectTerminal:vi.fn(),listProjectTerminalCandidates:vi.fn()}));
const project={id:'p1',name:'Product'} as Project;
const role={id:'r1',projectId:'p1',name:'Review',agentId:'new-provider'} as ProjectAgentRole;
const candidate={paneId:'%12',runId:'run-12',sourceToken:'source-token',agentId:'new-provider',sessionName:'work',windowName:'review',windowIndex:2,paneIndex:0} satisfies ProjectAgentCandidate;
const capabilities={inbox:true,conversation:false,interaction:false,subscriptionUsage:false};
const catalog=[{id:'new-provider',label:'New Provider',capabilities}];
const deferred=<T,>()=>{let resolve!:(value:T)=>void;let reject!:(error:Error)=>void;return {promise:new Promise<T>((a,b)=>{resolve=a;reject=b;}),resolve,reject};};
afterEach(async()=>{cleanup();vi.unstubAllGlobals();await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));});});
beforeEach(()=>{vi.resetAllMocks();vi.mocked(listProjectAgentCandidates).mockResolvedValue([candidate]);vi.mocked(adoptProjectAgent).mockResolvedValue(role);});
function sheet(props:Partial<Extract<Parameters<typeof AdoptProjectItemSheet>[0],{kind?:'agent'}>>={}) {
 return <AgentCatalogProvider descriptors={catalog} loaded><AdoptProjectItemSheet project={project} onClose={()=>{}} onAdopted={()=>{}} {...props}/></AgentCatalogProvider>;
}
function confirmMove() {
 const dialog = screen.getByRole('alertdialog',{name:'移入项目「Product」？'});
 fireEvent.click(within(dialog).getByRole('button',{name:'移入项目'}));
}
describe('Project Agent adoption picker',()=>{
 it.each(['agent', 'terminal'] as const)('keeps desktop %s focus in the picker and returns to the project menu trigger',async kind=>{
  vi.mocked(listProjectTerminalCandidates).mockResolvedValue([{...candidate,currentCommand:'zsh'}]);
  function ProjectActions() {
   useDesktopMenuAnchor(true);
   const [stage,setStage]=useState('closed');
   const close=()=>setStage('closed');
   return <OverlayProvider device="desktop"><div className="app" data-device="desktop">
    <button onClick={()=>setStage('menu')}>更多</button>
    <ActionSheet management open={stage==='menu'} title="管理" onClose={close}
      actions={[{key:'adopt',label:'移入',onClick:()=>setStage('picker')}]}/>
    {stage==='picker' && (kind==='agent' ? sheet({onClose:close})
      : <AdoptProjectItemSheet project={project} kind="terminal" onClose={close} onAdopted={()=>{}}/>)}
   </div></OverlayProvider>;
  }
  render(<ProjectActions/>);
  const more=screen.getByRole('button',{name:'更多'});
  more.focus();
  fireEvent.keyDown(more,{key:'Enter'});
  fireEvent.click(more);
  fireEvent.click(screen.getByRole('button',{name:'移入'}));
  const row=await screen.findByRole('button',{name:/分屏 0/});
  const close=screen.getByRole('button',{name:'关闭'});
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close,{key:'Tab',shiftKey:true});
  expect(document.activeElement).toBe(row);
  fireEvent.click(row);
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button',{name:'取消'}));
  expect(document.activeElement).toBe(row);
  fireEvent.keyDown(row,{key:'Tab'});
  expect(document.activeElement).toBe(close);
  fireEvent.click(close);
  await waitFor(()=>expect(document.activeElement).toBe(more));
 });
 it('cancels without moving the pane or closing the picker and retires the prompt on project change',async()=>{
  const onClose=vi.fn();
  const view=render(sheet({onClose}));
  const row=await screen.findByRole('button',{name:/New Provider.*分屏 0/});
  fireEvent.click(row);
  const confirm=screen.getByRole('alertdialog',{name:'移入项目「Product」？'});
  expect(confirm.textContent).toContain('work · 2: review · 分屏 0');
  expect(confirm.textContent).toContain('移走最后一个分屏时，原窗口会关闭。');
  fireEvent.click(within(confirm).getByRole('button',{name:'取消'}));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(document.activeElement).toBe(row);
  fireEvent.click(row);
  view.rerender(sheet({project:{...project,id:'p2',name:'Other'}}));
  await screen.findByText('Other');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(adoptProjectAgent).not.toHaveBeenCalled();
 });
 it('Back dismisses only the confirmation',async()=>{
  const onClose=vi.fn();
  render(sheet({onClose}));
  fireEvent.click(await screen.findByRole('button',{name:/New Provider.*分屏 0/}));
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  await act(async()=>{history.back();await new Promise(resolve=>setTimeout(resolve,50));});
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  expect(adoptProjectAgent).not.toHaveBeenCalled();
 });
 it('loads with the existing skeleton and distinguishes two agents in one window by pane',async()=>{
  const loading=deferred<ProjectAgentCandidate[]>();vi.mocked(listProjectAgentCandidates).mockReturnValueOnce(loading.promise);
  render(sheet());expect(screen.getByRole('status',{name:'加载中…'}).className).toBe('bind-session-skeleton');
  await act(async()=>loading.resolve([candidate,{...candidate,paneId:'%13',runId:'run-13',paneIndex:1}]));
  expect(screen.getAllByText('New Provider')).toHaveLength(2);
  expect(screen.getAllByText('2: review')).toHaveLength(2);expect(screen.getAllByText('work')).toHaveLength(1);expect(screen.getByRole('region',{name:'work'})).toBeTruthy();expect(screen.getByText('· 分屏 0')).toBeTruthy();expect(screen.getByText('· 分屏 1')).toBeTruthy();
  expect(screen.getAllByRole('img',{name:'New Provider'})).toHaveLength(2);
 });
 it('keeps pane identifiers separate from long source names that can truncate',async()=>{
  const long={...candidate,sessionName:'very-long-session-name'.repeat(8),windowName:'very-long-window-name'.repeat(8)};
  vi.mocked(listProjectAgentCandidates).mockResolvedValueOnce([long,{...long,paneId:'%13',runId:'run-13',paneIndex:1}]);
  render(sheet());const first=await screen.findByRole('button',{name:/New Provider.*分屏 0/}),second=screen.getByRole('button',{name:/New Provider.*分屏 1/});
  expect(screen.getAllByText(long.sessionName)).toHaveLength(1);expect(screen.getByRole('region',{name:long.sessionName})).toBeTruthy();
  const heading=screen.getByRole('heading',{name:long.sessionName,level:3});expect(heading.tagName).toBe('H3');expect(heading.getAttribute('title')).toBe(long.sessionName);
  expect(first.querySelector('.project-agent-candidate-location')?.textContent).toBe(`2: ${long.windowName}`);
  expect(first.querySelector('.project-agent-candidate-pane')?.textContent).toBe('· 分屏 0');expect(second.querySelector('.project-agent-candidate-pane')?.textContent).toBe('· 分屏 1');
 });
 it('shows quiet empty content, and retries a failed read',async()=>{
  vi.mocked(listProjectAgentCandidates).mockRejectedValueOnce(new Error('Disconnected; reconnect and retry')).mockResolvedValueOnce([]);
  render(sheet());await screen.findByRole('alert');expect(screen.queryByText('没有可移入的 Agent')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'重试'}));await screen.findByText('没有可移入的 Agent');
  expect(screen.queryByRole('alert')).toBeNull();expect(listProjectAgentCandidates).toHaveBeenCalledTimes(2);
 });
 it('adopts once per confirmation and reuses the same identity after a lost response',async()=>{
  const pending=deferred<ProjectAgentRole>();vi.mocked(adoptProjectAgent).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(role);
  const onAdopted=vi.fn();render(sheet({onAdopted}));const row=await screen.findByRole('button',{name:/New Provider.*分屏 0/});
  fireEvent.click(row);fireEvent.click(row);expect(adoptProjectAgent).not.toHaveBeenCalled();
  const move=screen.getByRole('button',{name:'移入项目'});
  fireEvent.click(move);fireEvent.click(move);expect(adoptProjectAgent).toHaveBeenCalledOnce();expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('true');
  const request=vi.mocked(adoptProjectAgent).mock.calls[0]![1];expect(request).toMatchObject({paneId:candidate.paneId,runId:candidate.runId,sourceToken:candidate.sourceToken});expect(request.requestId).toBeTruthy();
  await act(async()=>pending.reject(new Error('Lost response; retry')));
  fireEvent.click(screen.getByRole('button',{name:'重试'}));await waitFor(()=>expect(onAdopted).toHaveBeenCalledWith(role));
  expect(adoptProjectAgent).toHaveBeenLastCalledWith(project.id,request);
 });
 it('refreshes candidates after identity conflict instead of retrying a stale source',async()=>{
  vi.mocked(adoptProjectAgent).mockRejectedValueOnce(Object.assign(new Error('Source changed; refresh the list'),{status:409,code:'PROJECT_AGENT_IDENTITY_MISMATCH'}));
  render(sheet());fireEvent.click(await screen.findByRole('button',{name:/New Provider.*分屏 0/}));confirmMove();await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('Agent 或分屏位置已变化，请刷新列表后重新选择。');
  vi.mocked(listProjectAgentCandidates).mockResolvedValueOnce([{...candidate,sourceToken:'new-source',windowName:'new window'}]);
  expect((screen.getByRole('button',{name:/New Provider.*分屏 0/}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'刷新列表'}));await screen.findByText(/new window/);
  expect(adoptProjectAgent).toHaveBeenCalledOnce();fireEvent.click(screen.getByRole('button',{name:/New Provider.*new window/}));confirmMove();
  await waitFor(()=>expect(adoptProjectAgent).toHaveBeenCalledTimes(2));
  expect(vi.mocked(adoptProjectAgent).mock.calls[1]![1]).toMatchObject({sourceToken:'new-source'});
  expect(vi.mocked(adoptProjectAgent).mock.calls[1]![1].requestId).not.toBe(vi.mocked(adoptProjectAgent).mock.calls[0]![1].requestId);
 });
 it('supports LAN HTTP without crypto.randomUUID',async()=>{
  vi.stubGlobal('crypto',{});render(sheet());fireEvent.click(await screen.findByRole('button',{name:/New Provider.*分屏 0/}));confirmMove();
  await waitFor(()=>expect(adoptProjectAgent).toHaveBeenCalledWith(project.id,expect.objectContaining({requestId:expect.stringMatching(/^adopt-/)})));
 });
 it('keeps close available while adopting and ignores its late success',async()=>{
  const pending=deferred<ProjectAgentRole>();vi.mocked(adoptProjectAgent).mockReturnValueOnce(pending.promise);
  const onClose=vi.fn(),onAdopted=vi.fn(),onRecorded=vi.fn();render(sheet({onClose,onAdopted,onRecorded}));
  fireEvent.click(await screen.findByRole('button',{name:/New Provider.*分屏 0/}));confirmMove();fireEvent.click(screen.getByRole('button',{name:'关闭'}));
  expect(onClose).toHaveBeenCalledOnce();await act(async()=>pending.resolve(role));expect(onAdopted).not.toHaveBeenCalled();expect(onRecorded).toHaveBeenCalledWith(role);
 });
 it('does not publish an old project read or adoption into a new picker',async()=>{
  const old=deferred<ProjectAgentCandidate[]>();vi.mocked(listProjectAgentCandidates).mockReturnValueOnce(old.promise);
  const view=render(sheet());view.rerender(sheet({project:{...project,id:'p2'}}));await screen.findByText('2: review');
  await act(async()=>old.resolve([{...candidate,windowName:'OLD'}]));expect(screen.queryByText(/OLD/)).toBeNull();
  const pending=deferred<ProjectAgentRole>();vi.mocked(adoptProjectAgent).mockReturnValueOnce(pending.promise);const onAdopted=vi.fn();
  view.rerender(sheet({project:{...project,id:'p2'},onAdopted}));fireEvent.click(screen.getByRole('button',{name:/New Provider.*分屏 0/}));confirmMove();
  view.rerender(sheet({project:{...project,id:'p3'},onAdopted}));await act(async()=>pending.resolve({...role,projectId:'p2'}));expect(onAdopted).not.toHaveBeenCalled();
 });
 it('Back closes only the picker even with an adoption pending',async()=>{
  const pending=deferred<ProjectAgentRole>();vi.mocked(adoptProjectAgent).mockReturnValueOnce(pending.promise);const onAdopted=vi.fn();
  function Harness(){const [drawer,setDrawer]=useState(true),[open,setOpen]=useState(false);useBackButton(drawer,()=>setDrawer(false));
   return <>{drawer&&<div data-testid="drawer"><button onClick={()=>setOpen(true)}>Open</button></div>}{open&&sheet({onClose:()=>setOpen(false),onAdopted})}</>;}
  render(<Harness/>);fireEvent.click(screen.getByText('Open'));
  const row=await screen.findByRole('button',{name:/New Provider.*分屏 0/});
  const pickerId=history.state.overlayId;
  fireEvent.click(row);
  expect(history.state.overlayId).not.toBe(pickerId);
  confirmMove();
  // The confirmation dismisses its own history level asynchronously before the next Back.
  await waitFor(()=>expect(history.state.overlayId).toBe(pickerId));
  history.back();
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByTestId('drawer')).toBeTruthy();
  await act(async()=>pending.resolve(role));expect(onAdopted).not.toHaveBeenCalled();
 });
});

it.each(['agent','terminal'] as const)('groups %s candidates by first-seen session and sorts numeric window and pane indexes without changing selection identity',async kind=>{
 const sources=[
  {paneId:'%42',sourceToken:'source-42',sessionName:'zeta',windowName:'窗口 10',windowIndex:10,paneIndex:2,currentCommand:'zsh'},
  {paneId:'%51',sourceToken:'source-51',sessionName:'alpha',windowName:'窗口 1',windowIndex:1,paneIndex:0,currentCommand:'zsh'},
  {paneId:'%40',sourceToken:'source-40',sessionName:'zeta',windowName:'窗口 2',windowIndex:2,paneIndex:10,currentCommand:'zsh'},
  {paneId:'%32',sourceToken:'source-32',sessionName:'zeta',windowName:'窗口 2',windowIndex:2,paneIndex:2,currentCommand:'zsh'},
  {paneId:'%50',sourceToken:'source-50',sessionName:'alpha',windowName:'窗口 0',windowIndex:0,paneIndex:3,currentCommand:'zsh'},
  {paneId:'%41',sourceToken:'source-41',sessionName:'zeta',windowName:'窗口 10',windowIndex:10,paneIndex:0,currentCommand:'zsh'},
 ];
 if(kind==='agent'){
  vi.mocked(listProjectAgentCandidates).mockResolvedValueOnce(sources.map(({currentCommand:_,...source})=>({...source,agentId:candidate.agentId,runId:'run-'+source.paneId})));
  render(sheet());
 }else{
  vi.mocked(listProjectTerminalCandidates).mockResolvedValueOnce(sources);
  vi.mocked(adoptProjectTerminal).mockResolvedValueOnce({terminal:{id:'t',projectId:project.id,name:'窗口 2',description:'',cwd:'/repo',version:1,createdAt:'now',updatedAt:'now'},runtime:{status:'running',operationId:'op'}});
  render(<AdoptProjectItemSheet project={project} kind="terminal" onClose={()=>{}} onAdopted={()=>{}}/>);
 }
 const first=await screen.findByRole('region',{name:'zeta'}),second=screen.getByRole('region',{name:'alpha'});
 expect(screen.getAllByRole('heading',{level:3}).map(node=>node.textContent)).toEqual(['zeta','alpha']);
 expect(screen.getAllByText('zeta')).toHaveLength(1);expect(screen.getAllByText('alpha')).toHaveLength(1);
 const locations=(region:HTMLElement)=>within(region).getAllByRole('button').map(button=>button.querySelector('.project-agent-candidate-location')?.textContent);
 const panes=(region:HTMLElement)=>within(region).getAllByRole('button').map(button=>button.querySelector('.project-agent-candidate-pane')?.textContent);
 expect(locations(first)).toEqual(['2: 窗口 2','2: 窗口 2','10: 窗口 10','10: 窗口 10']);
 expect(panes(first)).toEqual(['· 分屏 2','· 分屏 10','· 分屏 0','· 分屏 2']);
 expect(locations(second)).toEqual(['0: 窗口 0','1: 窗口 1']);
 fireEvent.click(within(first).getAllByRole('button')[0]!);
 expect(screen.getByRole('alertdialog').textContent).toContain('zeta · 2: 窗口 2 · 分屏 2');
 expect(kind==='agent'?adoptProjectAgent:adoptProjectTerminal).not.toHaveBeenCalled();
 confirmMove();
 await waitFor(()=>expect(kind==='agent'?adoptProjectAgent:adoptProjectTerminal).toHaveBeenCalledOnce());
 const expected={paneId:'%32',sourceToken:'source-32',requestId:expect.any(String)};
 if(kind==='agent')expect(adoptProjectAgent).toHaveBeenCalledWith(project.id,{...expected,runId:'run-%32'});
 else expect(adoptProjectTerminal).toHaveBeenCalledWith(project.id,expected);
});

describe('Project plain terminal adoption picker',()=>{
 const terminalCandidate={paneId:'%22',sourceToken:'terminal-source',sessionName:'desktop',windowName:'开发 服务',windowIndex:3,paneIndex:1,currentCommand:'zsh'};
 const snapshot={terminal:{id:'terminal-22',projectId:'p1',name:'开发 服务',description:'',cwd:'/work',version:1,createdAt:'now',updatedAt:'now'},runtime:{status:'running' as const,operationId:'op'}};
 function terminalSheet(onAdopted=vi.fn(),onRecorded=vi.fn(),onClose=vi.fn()){
  return <AdoptProjectItemSheet kind="terminal" project={project} onClose={onClose} onAdopted={onAdopted} onRecorded={onRecorded}/>;
 }
 beforeEach(()=>{vi.mocked(listProjectTerminalCandidates).mockResolvedValue([terminalCandidate]);vi.mocked(adoptProjectTerminal).mockResolvedValue(snapshot);});
 it('allows cancelling a terminal move by tapping the backdrop',async()=>{
  const onClose=vi.fn();
  render(terminalSheet(vi.fn(),vi.fn(),onClose));
  fireEvent.click(await screen.findByRole('button',{name:/zsh.*分屏 1/}));
  const prompt=screen.getByRole('alertdialog',{name:'移入项目「Product」？'});
  expect(prompt.textContent).toContain('desktop · 3: 开发 服务 · 分屏 1');
  fireEvent.click(prompt.parentElement!);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  expect(adoptProjectTerminal).not.toHaveBeenCalled();
 });
 it('uses the same pane picker for ordinary terminals and submits no synthetic Agent identity',async()=>{
  const onAdopted=vi.fn();render(terminalSheet(onAdopted));
  fireEvent.click(await screen.findByRole('button',{name:/zsh.*开发 服务.*分屏 1/}));confirmMove();await waitFor(()=>expect(onAdopted).toHaveBeenCalledWith(snapshot));
  expect(adoptProjectTerminal).toHaveBeenCalledWith(project.id,{paneId:'%22',sourceToken:'terminal-source',requestId:expect.any(String)});
  expect(adoptProjectAgent).not.toHaveBeenCalled();
 });
 it('retries an uncertain terminal move with the original requestId',async()=>{
  vi.mocked(adoptProjectTerminal).mockRejectedValueOnce(new Error('Lost response'));
  render(terminalSheet());fireEvent.click(await screen.findByRole('button',{name:/zsh.*分屏 1/}));confirmMove();await screen.findByRole('alert');
  const request=vi.mocked(adoptProjectTerminal).mock.calls[0]![1];fireEvent.click(screen.getByRole('button',{name:'重试'}));
  await waitFor(()=>expect(adoptProjectTerminal).toHaveBeenCalledTimes(2));expect(adoptProjectTerminal).toHaveBeenLastCalledWith(project.id,request);
 });
 it('records a late terminal success after closing without opening an editor',async()=>{
  const pending=deferred<typeof snapshot>();vi.mocked(adoptProjectTerminal).mockReturnValueOnce(pending.promise);
  const onAdopted=vi.fn(),onRecorded=vi.fn();render(terminalSheet(onAdopted,onRecorded));
  fireEvent.click(await screen.findByRole('button',{name:/zsh.*分屏 1/}));confirmMove();fireEvent.click(screen.getByRole('button',{name:'关闭'}));
  await act(async()=>pending.resolve(snapshot));expect(onRecorded).toHaveBeenCalledWith(snapshot);expect(onAdopted).not.toHaveBeenCalled();
 });
 it('retires a closed adoption request and waits for an explicit selection after refreshing',async()=>{
  vi.mocked(adoptProjectTerminal).mockRejectedValueOnce(Object.assign(new Error('Closed elsewhere'),{status:404,code:'PROJECT_TERMINAL_NOT_FOUND'}));
  render(terminalSheet());fireEvent.click(await screen.findByRole('button',{name:/zsh.*分屏 1/}));confirmMove();await screen.findByRole('alert');
  const previous=vi.mocked(adoptProjectTerminal).mock.calls[0]![1].requestId;
  fireEvent.click(screen.getByRole('button',{name:'刷新列表'}));await waitFor(()=>expect(screen.queryByRole('alert')).toBeNull());expect(adoptProjectTerminal).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button',{name:/zsh.*分屏 1/}));confirmMove();await waitFor(()=>expect(adoptProjectTerminal).toHaveBeenCalledTimes(2));
  expect(vi.mocked(adoptProjectTerminal).mock.calls[1]![1].requestId).not.toBe(previous);
 });
});
