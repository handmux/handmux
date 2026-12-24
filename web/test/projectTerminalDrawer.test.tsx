import {readFileSync} from 'node:fs';
import {act,cleanup,fireEvent,render,renderHook,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const api=vi.hoisted(()=>({listProjects:vi.fn(),listProjectAgents:vi.fn(),listProjectTerminals:vi.fn()}));
vi.mock('../src/projectTask/api.js',async original=>({...await original<typeof import('../src/projectTask/api.js')>(),...api}));
vi.mock('../src/api.js',async original=>({...await original<typeof import('../src/api.js')>(),getSessions:vi.fn(async()=>[]),getSessionTopology:vi.fn(async()=>[]),getPanes:vi.fn(async()=>[])}));
vi.mock('../src/push.js',async original=>({...await original<typeof import('../src/push.js')>(),reportBound:vi.fn(async()=>{})}));
import Drawer from '../src/components/Drawer.js';
import {useProjectTerminals} from '../src/projectTask/useProjectTerminals.js';
import {moveProjectItem,useProjectAgents} from '../src/projectTask/useProjectAgents.js';
import {inboxRows,projectInboxViews,applyTerminalReads} from '../src/inbox.js';
const project:any={id:'p',name:'Product',rootPath:'/work',version:1};
const roles:any[]=[{id:'r1',projectId:'p',name:'Builder',agentId:'pi',version:1},{id:'r2',projectId:'p',name:'Reviewer',agentId:'claude',version:1}];
const terminal:any={terminal:{id:'t',projectId:'p',name:'debug',cwd:'/work',version:1,createdAt:'now',updatedAt:'now'},runtime:{status:'running',operationId:'op'}};
const props={open:true,rootView:'project' as const,bound:[],onSelectSession:vi.fn(),onUnbind:vi.fn(),onBind:vi.fn(),onClose:vi.fn(),currentProjectId:'p',currentProjectTerminalId:'t'};
beforeEach(()=>{localStorage.clear();localStorage.setItem('tw_lang','zh');localStorage.setItem('handmux.drawer.bound-projects','["p"]');api.listProjects.mockReset().mockResolvedValue([project]);api.listProjectAgents.mockReset().mockResolvedValue(roles);api.listProjectTerminals.mockReset().mockResolvedValue([terminal])});afterEach(cleanup);
it('shows existing Inbox dots on project and mixed members, retaining aggregate status when collapsed and clearing after reading',async()=>{
 const identity={projectId:project.id,projectName:project.name};
 const states={
  '%1':{kind:'error',terminalUnread:true,terminalNotificationId:'n-agent',projectAgent:{...identity,roleId:'r1',roleName:'Builder'}},
  '%2':{kind:'done',terminalUnread:true,terminalNotificationId:'n-terminal',projectTerminal:{...identity,terminalId:'t',terminalName:'debug'}},
  '%3':{kind:'permission',projectAgent:{projectId:'other',projectName:project.name,roleId:'r2',roleName:'Reviewer'}},
 };
 const view=render(<Drawer {...props} projectInboxViews={projectInboxViews(inboxRows(states))}/>);await screen.findByText('debug');
 const section=view.container.querySelector('[data-project-id="p"]')!;
 expect(section.querySelector('.session-section-icon .session-inbox-dot.error')?.getAttribute('aria-label')).toBe('出错');
 expect(section.querySelector('[data-project-agent-id="r1"] .session-window-inbox-dot.error')?.getAttribute('aria-label')).toBe('出错');
 expect(section.querySelector('[data-project-terminal-id="t"] .session-window-inbox-dot.done')?.getAttribute('aria-label')).toBe('已完成');
 expect(section.querySelector('[data-project-agent-id="r2"] .session-window-inbox-dot')).toBeNull();
 fireEvent.click(section.querySelector('.session-section-title')!);expect(section.querySelector('.session-section-body')?.getAttribute('aria-hidden')).toBe('true');expect(section.querySelector('.session-section-icon .session-inbox-dot.error')).toBeTruthy();
 view.rerender(<Drawer {...props} projectInboxViews={projectInboxViews(inboxRows(applyTerminalReads(states,new Set(['n-agent','n-terminal']))))}/>);
 expect(section.querySelector('.session-inbox-dot')).toBeNull();expect(section.querySelector('.session-window-inbox-dot')).toBeNull();
});
it('renders one ordered mixed list, preserving existing role order and terminal selection',async()=>{
 localStorage.setItem('handmux.project-agent-order.p','["r2","r1"]');const select=vi.fn(),manage=vi.fn();const {container}=render(<Drawer {...props} onSelectProjectTerminal={select} onManageProjectTerminal={manage}/>);
 await screen.findByText('debug');expect(Array.from(container.querySelectorAll('.session-window-label')).map(row=>row.textContent)).toEqual(['Reviewer','Builder','debug']);const row=container.querySelector('[data-project-terminal-id="t"]')!;expect(row.getAttribute('aria-current')).toBe('page');
 fireEvent.click(row.querySelector('.session-window-menu')!);expect(select).not.toHaveBeenCalled();expect(manage).toHaveBeenCalledWith(project,terminal,expect.arrayContaining([expect.objectContaining({kind:'agent',id:'r1'}),expect.objectContaining({kind:'terminal',id:'t'})]));
 fireEvent.click(row);expect(select).toHaveBeenCalledWith(project,terminal);
 act(()=>{moveProjectItem('p',[{id:'r2'},{id:'r1'},{id:'t'}],'t','left')});expect(Array.from(container.querySelectorAll('.session-window-label')).map(row=>row.textContent)).toEqual(['Reviewer','debug','Builder']);
});
it.each([false, true])('keeps distinct drawer spacing and project actions (desktop=%s)', async desktop => {
 const stylesheet = document.createElement('style');
 stylesheet.textContent = ['src/styles.css', 'src/components/drawerNavigation.css'].map(file => readFileSync(file, 'utf8')).join('\n');
 document.head.appendChild(stylesheet);
 try {
  const add = vi.fn();
  const {container} = render(<Drawer {...props} desktopNavigation={desktop} onSelectProject={vi.fn()}
    onAddProjectItem={add} onCreateProjectTerminal={vi.fn()} onAdoptProjectItem={vi.fn()} />);
  await screen.findByText('debug');
  const row = getComputedStyle(container.querySelector('[data-project-terminal-id="t"]')!);
  expect(row.minHeight).toBe(desktop ? '44px' : '38px');
  expect(row.gap).toBe(desktop ? '6px' : '10px');
  const buttons = [...container.querySelectorAll('.session-section-header .session-window-actions button')];
  expect(buttons.map(button => button.getAttribute('title'))).toEqual(desktop
   ? ['添加', '打开项目主页', '更多操作'] : ['打开项目主页', '添加', '更多操作']);
  fireEvent.click(buttons[desktop ? 0 : 1]!);
  expect(add).toHaveBeenCalledWith(project);
  fireEvent.click(buttons[2]!);
  expect(!!screen.queryByRole('button',{name:'新建终端'})).toBe(desktop);
  expect(screen.getByRole('button',{name:'重命名'})).toBeTruthy();
 } finally {
  stylesheet.remove();
 }
});

it('offers creation and adoption before project management without selecting the project',async()=>{
 const agent=vi.fn(),terminal=vi.fn(),adopt=vi.fn(),select=vi.fn();
 const {container}=render(<Drawer {...props} rootView="session" onSelectProject={select}
   onCreateProjectAgent={agent} onCreateProjectTerminal={terminal} onAdoptProjectItem={adopt}/>);
 await screen.findByText('debug');
 for (let index=0;index<4;index++) {
   fireEvent.click(screen.getByRole('button',{name:'Product 更多操作'}));
   expect(screen.getByText('Agent 2 · 终端 1')).toBeTruthy();
   const actions = [...container.querySelectorAll('.sheet-action')];
   expect(actions.slice(0,2).map(node=>node.textContent?.trim())).toEqual(['新建 Agent','新建终端']);
   fireEvent.click(actions[index]!);
 }
 expect(agent).toHaveBeenCalledWith(project);
 expect(terminal).toHaveBeenCalledWith(project);
 expect(adopt.mock.calls).toEqual([[project,'agent'],[project,'terminal']]);
 expect(select).not.toHaveBeenCalled();
});
it('keeps the shared skeleton until the first mixed terminal list settles',async()=>{
 let resolve!:(value:any)=>void;api.listProjectAgents.mockResolvedValue([]);api.listProjectTerminals.mockReturnValue(new Promise(r=>{resolve=r}));const {container}=render(<Drawer {...props}/>);await waitFor(()=>expect(api.listProjectTerminals).toHaveBeenCalled());await act(async()=>{});expect(container.querySelector('.session-window-skeleton')).toBeTruthy();
 await act(async()=>{resolve([terminal])});expect(screen.getByText('debug')).toBeTruthy();expect(container.querySelector('.session-window-skeleton')).toBeNull();
});
it('keeps dead and unknown entries and filters only confirmed exits',async()=>{
 api.listProjectTerminals.mockResolvedValue([terminal,{...terminal,terminal:{...terminal.terminal,id:'dead',name:'dead'},runtime:{status:'dead',operationId:'dead'}},{...terminal,terminal:{...terminal.terminal,id:'gone',name:'gone'},runtime:{status:'exited',operationId:'gone'}},{...terminal,terminal:{...terminal.terminal,id:'unknown',name:'unknown'},runtime:{status:'unavailable',operationId:'unknown'}}]);render(<Drawer {...props}/>);await screen.findByText('debug');expect(screen.getByText('dead')).toBeTruthy();expect(screen.getByText('unknown')).toBeTruthy();expect(screen.queryByText('gone')).toBeNull();
});

it.each(['t', null])('bounds the Drawer terminal icon while preserving its name and menu (selected=%s)', async selected => {
 const stylesheet = document.createElement('style');
 stylesheet.textContent = readFileSync('src/styles.css', 'utf8');
 document.head.appendChild(stylesheet);
 try {
  const {container} = render(<Drawer {...props} currentProjectTerminalId={selected}/>);
  await screen.findByText('debug');
  const row = container.querySelector('[data-project-terminal-id="t"]')!;
  const icon = row.querySelector(':scope > .terminal-mark')!;
  expect(icon).not.toBeNull();
  expect(row.querySelector('.agent-mark')).toBeNull();
  expect(row.querySelector('.session-window-label')?.textContent).toBe('debug');
  const menu = screen.getByRole('button', {name: 'debug 更多操作'});
  expect(menu).not.toBeNull();
  expect(getComputedStyle(menu.querySelector('svg')!).width).toBe('20px');
  expect(getComputedStyle(menu.querySelector('svg')!).height).toBe('20px');
  expect(row.getAttribute('aria-current')).toBe(selected ? 'page' : null);
  const style = getComputedStyle(icon);
  expect(style.width).toBe('20px');
  expect(style.height).toBe('15px');
  expect(style.flexGrow).toBe('0');
  expect(style.flexShrink).toBe('0');
  for (const agent of container.querySelectorAll('[data-project-agent-id] > .agent-mark')) {
   expect(getComputedStyle(agent).width).toBe('20px');
   expect(getComputedStyle(agent).height).toBe('15px');
   expect(agent.querySelector('svg')?.getAttribute('preserveAspectRatio')).not.toBe('none');
  }
  expect(getComputedStyle(icon.querySelector('svg')!).width).toBe('100%');
  expect(getComputedStyle(icon.querySelector('svg')!).height).toBe('100%');
  expect(icon.querySelector('svg')!.getAttribute('preserveAspectRatio')).not.toBe('none');
 } finally {
  stylesheet.remove();
 }
});

it('updates saved project details while hidden and does not let an older catalog read roll them back',async()=>{
 let resolve!:(rows:any[])=>void;api.listProjects.mockReturnValueOnce(new Promise(r=>{resolve=r}));const view=render(<Drawer {...props}/>);await waitFor(()=>expect(api.listProjects).toHaveBeenCalled());
 const saved={...project,name:'Saved project',version:2};
 view.rerender(<Drawer {...props} open={false} savedProject={saved}/>);await act(async()=>{resolve([project])});view.rerender(<Drawer {...props} savedProject={saved}/>);
 await screen.findByRole('button',{name:/^Saved project 更多操作/});expect(screen.queryByRole('button',{name:/^Product 更多操作/})).toBeNull();
 view.rerender(<Drawer {...props} open={false} savedProject={project}/>);view.rerender(<Drawer {...props} savedProject={project}/>);await screen.findByRole('button',{name:/^Saved project 更多操作/});await act(async()=>{});expect(screen.queryByRole('button',{name:/^Product 更多操作/})).toBeNull();
});

it.each([0,1,5,10])('only reads the project catalog for %i collapsed projects in a session', async count => {
 const projects = Array.from({length:count}, (_, i) => ({...project,id:'p'+i,name:'Project '+i}));
 localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify(projects.map(row=>row.id)));
 localStorage.setItem('handmux.drawer.expanded-projects',JSON.stringify(Object.fromEntries(projects.map(row=>[row.id,false]))));
 api.listProjects.mockResolvedValue(projects);
 const {container}=render(<Drawer {...props} rootView="session"/>);
 await act(async()=>{});
 expect(container.querySelectorAll('[data-project-id]')).toHaveLength(count);
 expect(api.listProjects).toHaveBeenCalledTimes(count ? 1 : 0);
 expect(api.listProjectAgents).not.toHaveBeenCalled();
 expect(api.listProjectTerminals).not.toHaveBeenCalled();
 expect(container.querySelector('.session-window-skeleton')).toBeNull();
});

it('reads each newly expanded project without restarting earlier pending lists or rereading siblings on retry', async () => {
 localStorage.setItem('handmux.drawer.bound-projects','["p","q"]');
 localStorage.setItem('handmux.drawer.expanded-projects','{"p":false,"q":false}');
 api.listProjects.mockResolvedValue([project,{...project,id:'q',name:'Other'}]);
 let finish!:(rows:typeof roles)=>void;
 api.listProjectAgents.mockReturnValueOnce(new Promise(resolve=>{finish=resolve})).mockResolvedValue([]);
 api.listProjectTerminals.mockResolvedValueOnce([terminal]).mockRejectedValueOnce(Error('offline')).mockResolvedValue([]);
 const {container}=render(<Drawer {...props}/>);
 await act(async()=>{});
 const toggle=(id:string)=>fireEvent.click(container.querySelector(`[data-project-id="${id}"] .session-section-title`)!);
 toggle('p');
 expect(api.listProjectAgents.mock.calls).toEqual([['p']]);
 toggle('q');
 await act(async()=>{finish(roles)});
 expect(screen.getByText('Builder')).toBeTruthy();
 expect(screen.getByText('offline')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'重试'}));
 await act(async()=>{});
 expect(screen.queryByText('offline')).toBeNull();
 expect(api.listProjectAgents.mock.calls).toEqual([['p'],['q']]);
 expect(api.listProjectTerminals.mock.calls).toEqual([['p'],['q'],['q']]);
 toggle('q');
 expect(api.listProjectAgents).toHaveBeenCalledTimes(2);
 expect(api.listProjectTerminals).toHaveBeenCalledTimes(3);
});

it('loads counts for a collapsed project menu without expanding it or treating a pending count as zero',async()=>{
 localStorage.setItem('handmux.drawer.expanded-projects','{"p":false}');
 let finish!:(rows:typeof roles)=>void;
 api.listProjectAgents.mockReturnValueOnce(new Promise(resolve=>{finish=resolve}));
 const {container}=render(<Drawer {...props}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Product 更多操作'}));
 await screen.findByText('Agent — · 终端 1');
 await act(async()=>finish(roles));
 expect(screen.getByText('Agent 2 · 终端 1')).toBeTruthy();
 expect(container.querySelector('.session-section-body')?.getAttribute('aria-hidden')).toBe('true');
 expect(api.listProjectAgents.mock.calls).toEqual([['p']]);
 expect(api.listProjectTerminals.mock.calls).toEqual([['p']]);
});

it('shares only outstanding display reads and lets the workspace finish when the drawer closes',async()=>{
 let agents!:(rows:typeof roles)=>void;
 let terminals!:(rows:typeof terminal[])=>void;
 api.listProjectAgents.mockReturnValueOnce(new Promise(resolve=>{agents=resolve}));
 api.listProjectTerminals.mockReturnValueOnce(new Promise(resolve=>{terminals=resolve}));
 const workspace=renderHook(()=>({
   agents:useProjectAgents(['p'],true),
   terminals:useProjectTerminals(['p'],true),
 }));
 const view=render(<Drawer {...props}/>);
 await screen.findByText('Product');
 await act(async()=>{});
 expect(api.listProjectAgents).toHaveBeenCalledTimes(1);
 expect(api.listProjectTerminals).toHaveBeenCalledTimes(1);
 view.rerender(<Drawer {...props} open={false}/>);
 await act(async()=>{agents(roles);terminals([terminal])});
 expect(workspace.result.current.agents.states.p?.roles).toEqual(roles);
 expect(workspace.result.current.terminals.states.p?.snapshots).toEqual([terminal]);
 expect(screen.queryByText('debug')).toBeNull();
 view.rerender(<Drawer {...props}/>);
 await screen.findByText('debug');
 expect(api.listProjectAgents).toHaveBeenCalledTimes(2);
 expect(api.listProjectTerminals).toHaveBeenCalledTimes(2);
});

it('keeps a pre-mutation result out of new display readers',async()=>{
 let agents!:(rows:typeof roles)=>void;
 let terminals!:(rows:typeof terminal[])=>void;
 api.listProjectAgents.mockReturnValueOnce(new Promise(resolve=>{agents=resolve})).mockResolvedValue([]);
 api.listProjectTerminals.mockReturnValueOnce(new Promise(resolve=>{terminals=resolve})).mockResolvedValue([]);
 const workspace=renderHook(()=>({
   agents:useProjectAgents(['p'],true),
   terminals:useProjectTerminals(['p'],true),
 }));
 act(()=>{
   workspace.result.current.agents.remove('p','r1');
   workspace.result.current.terminals.remove('p','t');
 });
 const view=render(<Drawer {...props}/>);
 await act(async()=>{});
 expect(api.listProjectAgents).toHaveBeenCalledTimes(2);
 expect(api.listProjectTerminals).toHaveBeenCalledTimes(2);
 await act(async()=>{agents(roles);terminals([terminal])});
 expect(workspace.result.current.agents.states.p?.roles).toEqual([roles[1]]);
 expect(workspace.result.current.terminals.states.p?.snapshots).toEqual([]);
 expect(view.container.querySelector('[data-project-agent-id],[data-project-terminal-id]')).toBeNull();
});

it('does not reuse an abandoned list after collapsing and reopening the last consumer',async()=>{
 let resolve!:(rows:typeof roles)=>void;
 api.listProjectAgents.mockReturnValueOnce(new Promise(done=>{resolve=done})).mockResolvedValue([]);
 const {container}=render(<Drawer {...props}/>);
 await screen.findByText('debug');
 const title=container.querySelector('.session-section-title')!;
 fireEvent.click(title);
 fireEvent.click(title);
 await act(async()=>resolve(roles));
 expect(api.listProjectAgents).toHaveBeenCalledTimes(2);
 expect(screen.queryByText('Builder')).toBeNull();
});

it('retries only the failed count in a collapsed menu and ignores late responses after project removal',async()=>{
 localStorage.setItem('handmux.drawer.expanded-projects','{"p":false}');
 let resolve!:(rows:typeof roles)=>void;
 api.listProjectAgents.mockRejectedValueOnce(Error('Cannot read agents')).mockReturnValueOnce(new Promise(done=>{resolve=done}));
 const view=render(<Drawer {...props}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Product 更多操作'}));
 const menu=within(screen.getByRole('dialog'));
 await menu.findByText('Agent — · 终端 1');
 fireEvent.click(menu.getByRole('button',{name:'重试'}));
 expect(api.listProjectAgents).toHaveBeenCalledTimes(2);
 expect(api.listProjectTerminals).toHaveBeenCalledTimes(1);
 act(()=>window.dispatchEvent(new StorageEvent('storage',{key:'handmux.project-agent-change',
   newValue:JSON.stringify({kind:'projectRemoved',projectId:'p'})})));
 await act(async()=>resolve(roles));
 expect(view.container.querySelector('[data-project-id],[role="dialog"]')).toBeNull();
});

it.each([
  ['terminal', 't', null, '.session-window-row.is-current', 290, 50],
  ['agent', null, 'r1', '.session-window-row.is-current', 80, -20],
  ['home', null, null, '.session-section-header', 150, 0],
] as const)('reveals the project %s only when clipped on opening', async (_, terminalId, roleId, selector, top, delta) => {
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.drawer-scroll')) return new DOMRect(0, 100, 300, 180);
    if (this.matches(selector)) return new DOMRect(0, top, 300, 40);
    return new DOMRect();
  });
  try {
    const selected = {...props, currentProjectTerminalId: terminalId, currentProjectRoleId: roleId};
    const view = render(<Drawer {...selected}/>);
    await screen.findByText('debug');
    const scroll = view.container.querySelector('.drawer-scroll')!;
    await waitFor(() => expect(scroll.scrollTop).toBe(delta));
    scroll.scrollTop = 100;
    view.rerender(<Drawer {...selected}/>);
    expect(scroll.scrollTop).toBe(100);
    view.rerender(<Drawer {...selected} open={false}/>);
    view.rerender(<Drawer {...selected}/>);
    await waitFor(() => expect(scroll.scrollTop).toBe(100 + delta));
  } finally {
    rect.mockRestore();
  }
});

it('keeps desktop row actions independent from tree selection and supports keyboard navigation',async()=>{
 const select=vi.fn(), manage=vi.fn(), add=vi.fn();
 const {container}=render(<Drawer {...props} desktopNavigation onSelectProject={select}
   onManageProjectAgent={manage} onAddProjectItem={add} />);
 const label = await screen.findByText('Builder');
 const header = screen.getByRole('button',{name:'Product'});
 header.focus();
 fireEvent.keyDown(header,{key:'ArrowDown'});
 expect(document.activeElement).toBe(label.closest('[role=button]'));
 fireEvent.contextMenu(label);
 expect(manage).toHaveBeenCalledOnce();
 fireEvent.keyDown(label.closest('[role=button]')!,{key:'ArrowLeft'});
 expect(document.activeElement).toBe(header);
 fireEvent.keyDown(header,{key:'ArrowLeft'});
 expect(header.getAttribute('aria-expanded')).toBe('false');
 fireEvent.click(container.querySelector('.drawer-add-item')!);
 expect(add).toHaveBeenCalledWith(project);
 expect(header.getAttribute('aria-expanded')).toBe('false');
 expect(select).not.toHaveBeenCalled();
});

it('inserts dragged items across a mixed list and leaves unrelated groups untouched', async()=>{
 const {container}=render(<Drawer {...props} desktopNavigation/>);
 await screen.findByText('Builder');
 const before=container.querySelector('[data-project-agent-id="r1"]')!;
 const last=container.querySelector('[data-project-terminal-id="t"]')!;
 fireEvent.dragStart(before);fireEvent.dragOver(last);fireEvent.drop(last);
 expect([...container.querySelectorAll('.session-window-label')].map(i=>i.textContent)).toEqual(['Reviewer','debug','Builder']);
 expect(last.getAttribute('aria-current')).toBe('page');
});
