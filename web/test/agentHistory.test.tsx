import {afterEach, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {AgentCatalogProvider} from '../src/agentCatalog.js';
import NewWindowModal from '../src/components/NewWindowModal.js';
import BindSession from '../src/components/BindSession.js';
import ProjectAgentSheet from '../src/components/ProjectAgentSheet.js';
import {readStartup,rememberStartup} from '../src/terminalStartup.js';
import {createWindow,getAgentCatalog} from '../src/api.js';
import type {Project} from '../src/projectTask/contracts.js';

const descriptor = (id: string, enabled = true) => ({id, label:id, capabilities:{
  sessionHistory:enabled, cliLaunch:true, inbox:false, interaction:false, conversation:true, subscriptionUsage:false,
}});
const adapters = [
  {...descriptor('claude'), label:'Claude Code', capabilityMetadata:{terminalLaunch:{command:'claude',legacyCommand:'claude --continue'}}},
  {...descriptor('codex'), capabilityMetadata:{terminalLaunch:{command:'handmux codex',preferred:true}}},
  {...descriptor('pi',false), label:'Pi', capabilityMetadata:{terminalLaunch:{command:'pi'}}},
  {...descriptor('codebuddy'), label:'CodeBuddy', capabilityMetadata:{terminalLaunch:{command:'codebuddy'}}},
];
const row = {sessionId:'chosen',title:'Latest',cwd:'/work',updatedAt:2000,state:'available'};
const sessions = [
  {...row,sessionId:'old',title:'Older',updatedAt:1000}, row,
  ...['pending','running','bound'].map(state=>({...row,state,sessionId:state,title:state,updatedAt:500})),
];
const response = (value: unknown,status=200) => ({status,ok:status===200,json:async()=>value});
const history = {agentId:'codex',sessionId:'chosen'};
const click = (name:string|RegExp) => fireEvent.click(screen.getByRole('button',{name}));
afterEach(()=>{cleanup(); vi.unstubAllGlobals(); localStorage.clear();});

it('loads project history on demand, sorts, reserves occupied rows for explanations, searches locally and retries the same creation',async()=>{
  const save=vi.fn(), requests: Record<string,unknown>[]=[];
  const fetch=vi.fn(async(path:string,options:RequestInit)=>{
    if(path==='/api/agents/capabilities')return response({adapters});
    const body=JSON.parse(String(options.body));
    if(path==='/api/agents/history'){
      expect(body).toEqual({agentId:'codex',projectId:'p'});
      return response({sessions});
    }
    expect(path).toBe('/api/projects/p/agents');
    requests.push(body);
    if(requests.length===1)return response({error:'conflict',code:'AGENT_HISTORY_CONFLICT'},409);
    return response({...body,projectId:'p',id:'role',version:1,createdAt:'now',updatedAt:'now'});
  });
  vi.stubGlobal('fetch',fetch);
  render(<ProjectAgentSheet project={{id:'p',rootPath:'/work'} as Project} role={null} onSaved={save} onClose={()=>{}}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Agent 类型'}));
  fireEvent.click(screen.getByRole('option',{name:'codex'}));
  expect(fetch).toHaveBeenCalledTimes(1);
  click(/选历史/);
  await screen.findByText('Latest');
  expect(screen.getByRole('searchbox',{name:/最近 100 条/})).toBeTruthy();
  expect(screen.getAllByRole('listitem').map(node=>node.querySelector('strong')?.textContent)).toEqual(['Latest','Older','pending','running','bound']);
  for(const name of ['pending','running','bound'])expect(screen.getByText(name).closest('button')?.getAttribute('aria-expanded')).toBe('false');
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'lat'}});
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  click(/Latest/);
  fireEvent.change(screen.getByDisplayValue('Latest'),{target:{value:'Edited'}});
  click('继续对话');
  expect((await screen.findByRole('alert')).textContent).toContain('此对话已变化或被占用，请刷新后重新选择。');
  click('继续对话');
  await waitFor(()=>expect(save).toHaveBeenCalledWith(expect.objectContaining({name:'Edited'}),history));
  expect(requests[0]).toEqual({agentId:'codex',name:'Edited',responsibilities:'',history,requestId:expect.any(String)});
  expect(requests[1]).toEqual(requests[0]);
});

it('migrates the old continue preset, drops stale lists on launcher change and sends only the selected reference',async()=>{
  let signal:AbortSignal|null|undefined;
  const fetch=vi.fn(async(path:string,options:RequestInit)=>{
    const body=JSON.parse(String(options.body));
    if(body.agentId==='claude'){
      signal=options.signal;
      return new Promise(()=>{});
    }
    if(path==='/api/agents/history'){
      expect(body).toEqual({agentId:'codex',cwd:'',backend:'tmux',tmuxSession:'$1'});
      return response({sessions});
    }
    return response({id:'@1'});
  });
  vi.stubGlobal('fetch',fetch);
  localStorage.setItem('tw_startup_cmd','claude --continue');
  const create=vi.fn(async(name:string,cwd?:string,cmd?:import('../src/agentHistory.js').Startup)=>{
    await createWindow({id:'$1',name:'window-target',epoch:'1:2'},'%2',name,cwd,cmd);
  });
  const view=(open:boolean,id='$1')=><AgentCatalogProvider descriptors={adapters} loaded>
    <NewWindowModal open={open} session={{id,name:'window-target'}} onClose={()=>{}} onCreate={create}/>
  </AgentCatalogProvider>;
  const {rerender}=render(view(true));
  click(/选历史/);
  fireEvent.keyDown(screen.getByRole('searchbox'),{key:'Enter'});
  click('返回');
  expect(create).not.toHaveBeenCalled();
  click('Agent 类型');
  fireEvent.click(screen.getByRole('option',{name:'Pi'}));
  expect(signal?.aborted).toBe(true);
  expect(screen.queryByText('选历史')).toBeNull();
  click('Agent 类型');
  fireEvent.click(screen.getByRole('option',{name:/codex/i}));
  click(/选历史/);
  await screen.findByText('Latest');
  click(/Latest/);
  const name=screen.getByRole('textbox');
  name.focus();
  fireEvent.keyDown(name,{key:'Enter'});
  expect(document.activeElement).not.toBe(name);
  expect(create).not.toHaveBeenCalled();
  click('继续对话');
  await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(3));
  const [path,options]=fetch.mock.calls[2]!;
  expect(path).toBe('/api/windows');
  expect(JSON.parse(String(options.body))).toEqual({name:'',session:'$1',expected:{id:'$1',name:'window-target',epoch:'1:2'},pane:'%2',cwd:'/work',history});
  expect(readStartup()).toEqual({kind:'agent',agent:'handmux codex',terminal:''});
  rerender(view(true,'$2'));
  expect(screen.queryByText('Latest')).toBeNull();
  expect(screen.queryByText('继续对话')).toBeNull();
  rerender(view(false));rerender(view(true));
  expect(screen.queryByText('Latest')).toBeNull();
  expect(screen.getByRole('button',{name:'新对话',pressed:true})).toBeTruthy();
  expect(screen.getByRole('button',{name:'选历史',pressed:false})).toBeTruthy();
});

it('clears the choice on backend change and uses the selected home directory for Rex',async()=>{
  const binding='rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
  const onBound=vi.fn();
  const fetch=vi.fn(async(path:string,options:RequestInit)=>{
    if(path==='/api/agents/history')return response({sessions});
    return response(options.body?{binding,backend:'rex'}:[]);
  });
  vi.stubGlobal('fetch',fetch);
  localStorage.setItem('tw_startup_cmd','handmux codex');
  render(<AgentCatalogProvider descriptors={adapters} loaded>
    <BindSession open canCreateRex onBound={onBound} bound={[]} onClose={()=>{}}/>
  </AgentCatalogProvider>);
  click('新建 Agent');
  fireEvent.change(screen.getByRole('textbox',{name:'名称'}),{target:{value:'test'}});
  click(/选历史/);
  await screen.findByText('Latest');click(/Latest/);
  click('Rex');
  expect(screen.queryByText('Latest')).toBeNull();
  click(/选历史/);
  await screen.findByText('Latest');click(/Latest/);
  const name=screen.getByRole('textbox',{name:'名称'});
  name.focus();
  fireEvent.keyDown(name,{key:'Enter'});
  expect(document.activeElement).not.toBe(name);
  expect(fetch).toHaveBeenCalledTimes(3);
  click('继续对话');
  await waitFor(()=>expect(onBound).toHaveBeenCalledWith(binding));
  expect(fetch.mock.calls.slice(1).map(([,opt])=>JSON.parse(String(opt.body)))).toEqual([
    {agentId:'codex',cwd:'',backend:'tmux'},{agentId:'codex',cwd:'',backend:'rex'},
    {name:'test',cwd:'/work',backend:'rex',history},
  ]);
});

it('keeps manual names and responsibilities across replacing, backing out and clearing a choice',async()=>{
  const save=vi.fn(), close=vi.fn();
  const yesterday=new Date();
  yesterday.setDate(yesterday.getDate()-1);
  const rows=[...sessions,{...row,sessionId:'now',title:'Today',updatedAt:Date.now()},
    {...row,sessionId:'previous',title:'Yesterday',updatedAt:yesterday.getTime()}];
  const fetch=vi.fn(async(path:string)=>response(path==='/api/agents/capabilities'?{adapters}:{sessions:rows}));
  vi.stubGlobal('fetch',fetch);
  render(<ProjectAgentSheet project={{id:'p',rootPath:'/work'} as Project} role={null} onSaved={save} onClose={close}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Agent 类型'}));
  fireEvent.click(screen.getByRole('option',{name:'codex'}));
  const description=document.querySelector('textarea')!;
  fireEvent.change(description,{target:{value:'Preserved'}});
  click(/选历史/);
  await screen.findByText('Today');
  expect(screen.getByRole('dialog',{name:'codex 历史对话'})).toBeTruthy();
  expect(screen.getByText('来自 codex · 当前目录')).toBeTruthy();
  expect(screen.getByTitle('/work').textContent).toContain('/work');
  expect(screen.getByRole('searchbox')).not.toBe(document.activeElement);
  expect(screen.getAllByRole('heading').map(node=>node.textContent)).toEqual(['今天','昨天','更早']);
  expect(screen.getByRole('button',{name:/Today/}).textContent).toContain('刚刚');
  expect(screen.queryByRole('textbox')).toBeNull();
  click(/Today/);
  fireEvent.change(screen.getByDisplayValue('Today'),{target:{value:'Custom'}});
  click(/Today/);
  await screen.findByRole('button',{name:/Today/,pressed:true});
  click('返回');
  expect(screen.getByDisplayValue('Custom')).toBeTruthy();
  click(/Today/);
  await screen.findByRole('button',{name:/Yesterday/});
  click(/Yesterday/);
  expect(screen.getByDisplayValue('Custom')).toBeTruthy();
  expect(screen.queryByDisplayValue('Preserved')).toBeNull();
  expect(screen.getByRole('button',{name:'选历史',pressed:true})).toBeTruthy();
  click('新对话');
  expect(screen.getByRole('button',{name:'新对话',pressed:true})).toBeTruthy();
  expect(screen.getByDisplayValue('Preserved')).toBeTruthy();
  expect(screen.getByDisplayValue('Custom')).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it('refreshes failed Agent window history without replacing the draft',async()=>{
  const create=vi.fn();
  const fetch=vi.fn().mockResolvedValueOnce(response({error:'bad',code:'AGENT_HISTORY_UNAVAILABLE'},503))
    .mockResolvedValueOnce(response({sessions:[]})).mockResolvedValueOnce(response({sessions}));
  vi.stubGlobal('fetch',fetch);
  rememberStartup('agent','handmux codex');
  render(<AgentCatalogProvider descriptors={adapters} loaded>
    <NewWindowModal open session={{id:'$1', name:'dev'}} onClose={()=>{}} onCreate={create}/>
  </AgentCatalogProvider>);
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'proj'}});
  click(/选历史/);
  await screen.findByRole('alert');
  click('重试');
  await screen.findByText('此目录暂无历史对话');
  click('刷新');
  await screen.findByText('Older');
  click(/Older/);
  expect(create).not.toHaveBeenCalled();
  click('继续对话');
  await waitFor(()=>expect(create).toHaveBeenCalledWith('proj','/work',{agentId:'codex',sessionId:'old'}));
  expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({agentId:'codex',cwd:'',backend:'tmux',tmuxSession:'$1'});
});

it('shows separate modes, elapsed time and distinct occupancy badges, and only fetches on history selection',async()=>{
  const now=Date.now();
  const rows=[
    {...row,title:'Recent',updatedAt:now-5*60_000},
    {...row,title:'Active',sessionId:'active',updatedAt:now-2*3_600_000,state:'running'},
    {...row,title:'Assigned',sessionId:'assigned',updatedAt:now-3*86_400_000,state:'bound'},
    {...row,title:'Checking',sessionId:'checking',updatedAt:now-5*86_400_000,state:'pending'},
  ];
  const fetch=vi.fn(async()=>response({sessions:rows}));
  vi.stubGlobal('fetch',fetch);
  const create=vi.fn();
  rememberStartup('agent','handmux codex');
  render(<AgentCatalogProvider descriptors={adapters} loaded>
    <NewWindowModal open session={{id:'$1', name:'dev'}} onClose={()=>{}} onCreate={create}/>
  </AgentCatalogProvider>);
  const mode=screen.getByRole('group',{name:'对话'});
  expect(mode.querySelectorAll('button')).toHaveLength(2);
  click('新对话');
  expect(fetch).not.toHaveBeenCalled();
  click('选历史');
  await screen.findByText('Recent');
  const recent=screen.getByRole('button',{name:/Recent.*5\s*分钟前/});
  const stamp=recent.querySelector('time')!;
  expect(stamp.title).toContain(':');
  expect(stamp.dateTime).toBe(new Date(now-5*60_000).toISOString());
  expect(screen.getByRole('button',{name:/Active.*2\s*小时前/})).toBeTruthy();
  expect(screen.getByRole('button',{name:/Assigned.*3\s*天前/})).toBeTruthy();
  for(const [state,label] of [['bound','项目占用'],['pending','正在确认'],['running','运行中']] as const){
    const badge=screen.getByText(label);
    expect(badge.classList.contains(state)).toBe(true);
    expect(badge.closest('button')?.hasAttribute('aria-pressed')).toBe(false);
  }
  fireEvent.click(recent);
  expect(screen.getByRole('button',{name:/Recent.*5\s*分钟前/}).querySelector('time')?.title).toBe(stamp.title);
  expect(screen.getByRole('button',{name:'新对话',pressed:false})).toBeTruthy();
  click('新对话');
  expect(screen.queryByText('Recent')).toBeNull();
  expect(screen.queryByText('继续对话')).toBeNull();
  expect(create).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
});

it('explains one occupied conversation at a time without changing the choice or creating a session',async()=>{
  const fetch=vi.fn(async()=>response({sessions}));
  vi.stubGlobal('fetch',fetch);
  const create=vi.fn();
  rememberStartup('agent','handmux codex');
  render(<AgentCatalogProvider descriptors={adapters} loaded>
    <NewWindowModal open session={{id:'$1', name:'dev'}} onClose={()=>{}} onCreate={create}/>
  </AgentCatalogProvider>);
  click('选历史');
  fireEvent.click(await screen.findByRole('button',{name:/Latest/}));
  click('选历史');
  const bound=await screen.findByRole('button',{name:/项目占用/,expanded:false});
  expect(bound.querySelector('svg')).toBeTruthy();
  fireEvent.click(bound);
  const reason=screen.getByRole('status');
  expect(bound.getAttribute('aria-controls')).toBe(reason.id);
  expect(reason.textContent).toContain('原项目');
  expect(bound.getAttribute('aria-expanded')).toBe('true');
  click(/运行中/);
  expect(screen.getByRole('status').textContent).toContain('原终端');
  expect(bound.getAttribute('aria-expanded')).toBe('false');
  click(/正在确认/);
  expect(screen.getByRole('status').textContent).toContain('稍后刷新');
  click(/正在确认/);
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(bound);
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'bound'}});
  expect(screen.getByRole('button',{name:/项目占用/,expanded:false})).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
  click(/项目占用/);
  expect(fetch).toHaveBeenCalledTimes(2);
  click('刷新');
  await screen.findByRole('button',{name:/项目占用/,expanded:false});
  expect(screen.queryByRole('status')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(3);
  click('返回');
  expect(screen.getByRole('button',{name:/Latest/})).toBeTruthy();
  expect(screen.getByRole('button',{name:'继续对话'})).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
});

it('separates terminal and Agent creation above existing sessions and preserves only the selected launcher',async()=>{
  const fetch=vi.fn(async(_path:string,options:RequestInit)=>response(options.body?{}:[{id:'session',name:'existing'}]));
  vi.stubGlobal('fetch',fetch);
  localStorage.setItem('tw_startup_cmd','npm start');
  const onBound=vi.fn();
  render(<AgentCatalogProvider descriptors={adapters} loaded>
    <BindSession open onBound={onBound} bound={[]} onClose={()=>{}}/>
  </AgentCatalogProvider>);
  await screen.findByText('existing');
  const buttons=screen.getAllByRole('button').map(button=>button.textContent);
  expect(buttons.indexOf('新建 Agent')).toBeLessThan(buttons.indexOf('existing'));
  click('新建终端');
  expect(screen.getByDisplayValue('npm start')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Agent 类型'})).toBeNull();
  fireEvent.change(screen.getByRole('textbox',{name:'启动命令（可选）'}),{target:{value:''}});
  click('返回');
  click('新建 Agent');
  expect(screen.getByRole('dialog',{name:'新建 Agent'})).toBeTruthy();
  expect(screen.queryByDisplayValue('npm start')).toBeNull();
  click('Agent 类型');
  expect(screen.getAllByRole('option').map(option=>option.querySelector('.dd-option-label')?.textContent)).toEqual(['Claude Code','codex','Pi','CodeBuddy']);
  fireEvent.click(screen.getByRole('option',{name:'Claude Code'}));
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'dev'}});
  click('新建并打开');
  await waitFor(()=>expect(onBound).toHaveBeenCalledWith('dev'));
  expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toMatchObject({name:'dev',cmd:'claude'});
  expect(readStartup()).toEqual({kind:'agent',terminal:'npm start',agent:'claude'});
});

it('drops history on window category changes even when custom text matches a launcher',async()=>{
  rememberStartup('agent','handmux codex');
  rememberStartup('terminal','claude');
  const create=vi.fn();
  vi.stubGlobal('fetch',vi.fn(async()=>response({sessions})));
  render(<AgentCatalogProvider descriptors={adapters} loaded>
    <NewWindowModal open onClose={()=>{}} onCreate={create}/>
  </AgentCatalogProvider>);
  expect(screen.getByDisplayValue('claude')).toBeTruthy();
  expect(screen.queryByText('选历史')).toBeNull();
  click('Agent');
  click('选历史');
  await screen.findByText('Latest');
  click(/Latest/);
  click('终端');
  expect(screen.queryByText('继续对话')).toBeNull();
  click('Agent');
  expect(screen.getByRole('button',{name:'新对话',pressed:true})).toBeTruthy();
  click('终端');
  click('新建');
  expect(create).toHaveBeenCalledWith('',undefined,'claude');
  expect(readStartup()).toEqual({kind:'terminal',terminal:'claude',agent:'handmux codex'});
});

it('keeps project terminals independent of both launcher preferences, even for a literal Agent command',async()=>{
  rememberStartup('terminal','npm start');
  rememberStartup('agent','handmux codex');
  const fetch=vi.fn(async()=>response({shell:'zsh'}));
  vi.stubGlobal('fetch',fetch);
  const create=vi.fn();
  render(<AgentCatalogProvider descriptors={adapters} loaded>
    <NewWindowModal open projectCwd="/work" onClose={()=>{}} onCreate={create}/>
  </AgentCatalogProvider>);
  await screen.findByText('zsh');
  expect(screen.queryByRole('button',{name:'Agent'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Agent 类型'})).toBeNull();
  const input=screen.getByRole('textbox',{name:'启动命令（可选）'});
  expect(input).toHaveProperty('value','');
  fireEvent.change(input,{target:{value:'handmux codex'}});
  expect(screen.queryByText('选历史')).toBeNull();
  click('新建');
  expect(create).toHaveBeenCalledWith('','/work','handmux codex');
  expect(readStartup()).toEqual({kind:'agent',terminal:'npm start',agent:'handmux codex'});
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith('/api/default-shell',expect.anything());
});

it('reads the target tmux session shell only for a terminal and never sends its name as a command',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(response({shell:'fish'})).mockReturnValueOnce(new Promise(()=>{}));
  vi.stubGlobal('fetch',fetch);
  const create=vi.fn();
  render(<NewWindowModal open session={{id:'$2',name:'dev'}} onClose={()=>{}} onCreate={create}/>);
  await screen.findByText('fish');
  click('Agent');
  expect(screen.queryByText('fish')).toBeNull();
  expect(screen.queryByRole('textbox',{name:/启动命令/})).toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith('/api/default-shell?session=%242',expect.anything());
  click('终端');
  click('新建');
  expect(create).toHaveBeenCalledWith('',undefined,undefined);
});

it('uses only valid launchers from discovery and keeps the terminal form available without a catalog', async () => {
  const extra = {...descriptor('extra',false),label:'Extra Agent',capabilityMetadata:{terminalLaunch:{command:'extra run'}}};
  const unsafe = {...descriptor('unsafe'), capabilityMetadata:{terminalLaunch:{command:'unsafe; echo x'}}};
  vi.stubGlobal('fetch', vi.fn(async () => response({adapters:[extra,descriptor('project-only'),unsafe]})));
  const loaded = await getAgentCatalog();
  const create = vi.fn();
  const view = (ready:boolean) => <AgentCatalogProvider descriptors={ready ? loaded : []} loaded={ready}>
    <NewWindowModal open onClose={()=>{}} onCreate={create}/>
  </AgentCatalogProvider>;
  const form = render(view(false));
  click('Agent');
  expect(screen.getByRole('button',{name:'新建'})).toHaveProperty('disabled',true);
  fireEvent.keyDown(screen.getByRole('textbox'),{key:'Enter'});
  expect(create).not.toHaveBeenCalled();
  click('终端');
  expect(screen.getByRole('button',{name:'新建'})).toHaveProperty('disabled',false);
  click('Agent');
  form.rerender(view(true));
  click('Agent 类型');
  expect(screen.getAllByRole('option')).toHaveLength(1);
  fireEvent.click(screen.getByRole('option',{name:'Extra Agent'}));
  expect(screen.queryByText('选历史')).toBeNull();
  click('新建');
  expect(create).toHaveBeenCalledWith('',undefined,'extra run');
});

it('requires a deliberate new conversation if a selected Agent disappears during discovery', async () => {
  rememberStartup('agent','handmux codex');
  vi.stubGlobal('fetch',vi.fn(async()=>response({sessions})));
  const create=vi.fn();
  const view=(all:boolean)=><AgentCatalogProvider loaded descriptors={all ? adapters : adapters.slice(0,1)}>
    <NewWindowModal open onCreate={create} onClose={()=>{}}/>
  </AgentCatalogProvider>;
  const form=render(view(true));
  click('选历史');
  await screen.findByText('Latest');
  click(/Latest/);
  form.rerender(view(false));
  expect(screen.getByRole('alert').textContent).toContain('此对话已不可用');
  expect(screen.getByRole('button',{name:'继续对话'})).toHaveProperty('disabled',true);
  expect(create).not.toHaveBeenCalled();
  click('新对话');
  click('新建');
  expect(create).toHaveBeenCalledWith('',undefined,'claude');
});
