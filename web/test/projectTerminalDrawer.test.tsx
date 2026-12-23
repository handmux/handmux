import {readFileSync} from 'node:fs';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const api=vi.hoisted(()=>({listProjects:vi.fn(),listProjectAgents:vi.fn(),listProjectTerminals:vi.fn()}));
vi.mock('../src/projectTask/api.js',async original=>({...await original<typeof import('../src/projectTask/api.js')>(),...api}));
vi.mock('../src/api.js',async original=>({...await original<typeof import('../src/api.js')>(),getSessions:vi.fn(async()=>[]),getSessionTopology:vi.fn(async()=>[]),getPanes:vi.fn(async()=>[])}));
vi.mock('../src/push.js',async original=>({...await original<typeof import('../src/push.js')>(),reportBound:vi.fn(async()=>{})}));
import Drawer from '../src/components/Drawer.js';
import {moveProjectItem} from '../src/projectTask/useProjectAgents.js';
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
it('uses the same add menu callback for a background project and true mixed counts',async()=>{
 const add=vi.fn();const {container}=render(<Drawer {...props} onAddProjectItem={add}/>);await screen.findByText('debug');expect(screen.getByRole('button', {name: 'Product 添加'}).title).toBe('添加');fireEvent.click(container.querySelector('.session-section-new')!);expect(add).toHaveBeenCalledWith(project);
 fireEvent.click(container.querySelector('.session-section-menu')!);expect(screen.getByText('Agent 2 · 终端 1')).toBeTruthy();expect(container.textContent).not.toContain('hm-t-');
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
 await screen.findByRole('button',{name:/^Saved project 添加/});expect(screen.queryByRole('button',{name:/^Product 添加/})).toBeNull();
 view.rerender(<Drawer {...props} open={false} savedProject={project}/>);view.rerender(<Drawer {...props} savedProject={project}/>);await screen.findByRole('button',{name:/^Saved project 添加/});await act(async()=>{});expect(screen.queryByRole('button',{name:/^Product 添加/})).toBeNull();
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
