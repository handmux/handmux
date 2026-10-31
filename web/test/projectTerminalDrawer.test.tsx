import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const api=vi.hoisted(()=>({listProjects:vi.fn(),listProjectAgents:vi.fn(),listProjectTerminals:vi.fn()}));
vi.mock('../src/projectTask/api.js',async original=>({...await original<typeof import('../src/projectTask/api.js')>(),...api}));
vi.mock('../src/api.js',async original=>({...await original<typeof import('../src/api.js')>(),getSessions:vi.fn(async()=>[]),getSessionTopology:vi.fn(async()=>[]),getPanes:vi.fn(async()=>[])}));
vi.mock('../src/push.js',async original=>({...await original<typeof import('../src/push.js')>(),reportBound:vi.fn(async()=>{})}));
import Drawer from '../src/components/Drawer.js';
import {moveProjectItem} from '../src/projectTask/useProjectAgents.js';
const project:any={id:'p',name:'Product',rootPath:'/work',version:1};
const roles:any[]=[{id:'r1',projectId:'p',name:'Builder',agentId:'pi',version:1},{id:'r2',projectId:'p',name:'Reviewer',agentId:'claude',version:1}];
const terminal:any={terminal:{id:'t',projectId:'p',name:'debug',cwd:'/work',version:1,createdAt:'now',updatedAt:'now'},runtime:{status:'running',operationId:'op'}};
const props={open:true,rootView:'project' as const,bound:[],onSelectSession:vi.fn(),onUnbind:vi.fn(),onBind:vi.fn(),onClose:vi.fn(),currentProjectId:'p',currentProjectTerminalId:'t'};
beforeEach(()=>{localStorage.clear();localStorage.setItem('tw_lang','zh');localStorage.setItem('handmux.drawer.bound-projects','["p"]');api.listProjects.mockReset().mockResolvedValue([project]);api.listProjectAgents.mockReset().mockResolvedValue(roles);api.listProjectTerminals.mockReset().mockResolvedValue([terminal])});afterEach(cleanup);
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
