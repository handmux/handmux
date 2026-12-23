import express from 'express';
import { createWorkspaceLock } from '../src/workspace/lock.js';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAgentHistory } from '../src/agent-runtime/agentHistory.js';
import { createApiRouter, type CreateApiRouterOptions } from '../src/httpApi.js';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import { createProjectTerminalRuntime } from '../src/projectTask/terminalRuntime.js';
import { tmpHome } from './tmphome.js';

const selected = {agentId:'codex', sessionId:'abc'};
const cwd = '/project';
const target = (id:string) => ({id,name:'work',epoch:'1:2'});
function fixture() {
  const rows = [{sessionId:'abc', title:'first', cwd, updatedAt:1, path:'/private/file'},
    {sessionId:'xyz',title:'second',cwd,updatedAt:2,path:'/other/file'}];
  const read = vi.fn(async () => rows);
  const bound: typeof selected[] = [];
  const active: Array<typeof selected & {runId:string;paneId:string}> = [];
  const agentHistory = createAgentHistory({
    read, active: () => active, bound: () => bound, supports: id => id === 'codex',
    terminalCommand: entry => 'handmux codex resume ' + entry.sessionId,
  });
  const commands = {listSessions:async()=>[target('$3'),target('$1')],paneCurrentPath:async()=>cwd,newSession:vi.fn(async(_name:string,_cwd?:string,_cmd?:string,dispatch?:()=>void)=>{ dispatch?.(); return { id: '$1' }; }),
    newWindow:vi.fn(async(_session:ReturnType<typeof target>,_cwd?:string,_name?:string,_cmd?:string,dispatch?:()=>void)=>{ dispatch?.(); return { id: '@1' }; })};
  const runtime = { capabilities:()=>[{id:'codex',capabilities:{}}],health:()=>[],activeRuns:()=>active };
  const app = express();
  app.use('/api',createApiRouter({token:'good',agentHistory,
    agentRuntime:runtime as unknown as NonNullable<CreateApiRouterOptions['agentRuntime']>,
    commands:commands as unknown as typeof import('../src/tmux/commands.js'),
    docs:{resolveCwd:async (path:string)=>({real:path})} as unknown as NonNullable<CreateApiRouterOptions['docs']>,
  }));
  const post=(url:string,body:object)=>request(app).post('/api/'+url).set('Authorization','Bearer good').send(body);
  return {agentHistory,app,post,commands,read,active,bound};
}
describe('history at creation',()=>{
  it('queries only on demand, sorts recent first, keeps private launch data on the server',async()=>{
    const {app,post,read,bound,active}=fixture();
    await request(app).post('/api/agents/history').send({agentId:'codex',cwd}).expect(401);
    const meta=await request(app).get('/api/agents/capabilities').set('Authorization','Bearer good').expect(200);
    expect(meta.body.adapters[0].capabilities.sessionHistory).toBe(true);
    expect(read).not.toHaveBeenCalled();
    bound.push(selected);
    active.push({...selected,sessionId:'xyz',paneId:'%1',runId:'run'});
    const response=await post('agents/history',{agentId:'codex',cwd}).expect(200);
    expect(response.body.sessions).toEqual([
      {sessionId:'xyz',title:'second',updatedAt:2,cwd,state:'running'},
      {sessionId:'abc',title:'first',updatedAt:1,cwd,state:'bound'},
    ]);
    expect(response.headers['cache-control']).toBe('no-store');
  });
  it('rechecks in the creation directory and rejects malformed, stale and occupied targets before side effects',async()=>{
    const {post,commands,active}=fixture();
    const input={name:'test',cwd,history:selected};
    await post('sessions',{...input,cmd:'echo invalid'}).expect(400);
    await post('sessions',{...input,history:{...selected,sessionId:'abc; echo invalid'}}).expect(400);
    await post('sessions',{...input,cwd:'/other'}).expect(409);
    active.push({...selected,runId:'new',paneId:'%4'});
    await post('sessions',input).expect(409);
    expect(commands.newSession).not.toHaveBeenCalled();
  });
  it('selects the same environment during window listing and launch and isolates Rex',async()=>{
    const {post,read}=fixture();
    const query={agentId:'codex',cwd,tmuxSession:'$3'};
    await post('agents/history',{...query,tmuxSession:'invalid'}).expect(400);
    await post('agents/history',{...query,backend:'rex'}).expect(400);
    await post('agents/history',query).expect(200);
    await post('windows',{session:'$3',expected:target('$3'),pane:'%5',cwd,history:selected}).expect(201);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenNthCalledWith(1,expect.objectContaining({target:{tmuxSession:'$3'}}));
    expect(read).toHaveBeenNthCalledWith(2,expect.objectContaining({target:{tmuxSession:'$3'},sessionId:'abc'}));
    await post('agents/history',{agentId:'codex',cwd,backend:'rex'}).expect(200);
    expect(read).toHaveBeenLastCalledWith(expect.objectContaining({target:'rex'}));
  });
  it('refuses active native sessions even before runtime discovery',async()=>{
    const {post,read,commands}=fixture();
    const row={sessionId:'abc',cwd,title:'example',updatedAt:1,path:'/private',running:true};
    read.mockResolvedValue([row]);
    const res=await post('agents/history',{agentId:'codex',cwd}).expect(200);
    expect(res.body.sessions[0].state).toBe('running');
    await post('sessions',{name:'test',cwd,history:selected}).expect(409);
    expect(commands.newSession).not.toHaveBeenCalled();
  });
  it('keeps the project binding visible when the native session is also running',async()=>{
    const {post,read,bound}=fixture();
    const row={...selected,cwd,title:'example',updatedAt:1,path:'/private',running:true};
    read.mockResolvedValue([row]);
    bound.push(selected);
    const res=await post('agents/history',{agentId:'codex',cwd}).expect(200);
    expect(res.body.sessions[0].state).toBe('bound');
  });
  it('prevents two devices launching the same history across session and window creation',async()=>{
    const {post,commands}=fixture();
    const body={name:'test',cwd,history:selected};
    await post('sessions',body).expect(201);
    expect(commands.newSession).toHaveBeenCalledWith('test',cwd,'handmux codex resume abc',expect.any(Function));
    const window={...body,session:'$1',expected:target('$1'),pane:'%1'};
    await post('windows',window).expect(409);
    await post('windows',{...window,history:{...selected,sessionId:'xyz'}}).expect(201);
    expect(commands.newWindow).toHaveBeenCalledTimes(1); expect(commands.newWindow).toHaveBeenCalledWith(target('$1'),cwd,'test','handmux codex resume xyz',expect.any(Function));
  });
  it('reuses project terminal creation receipts without dispatching the history twice',async()=>{
    const runtime=await createProjectTaskRuntime({home:tmpHome('history-terminal-')});
    try {
      const {agentHistory,read}=fixture();
      const root=tmpHome('history-project-');
      const project=await runtime.requireStore().createProject({name:'Example',rootPath:root});
      read.mockResolvedValue([{sessionId:'abc',cwd:project.rootPath,title:'example',updatedAt:1,path:'/private'}]);
      const target={epoch:'12:100',sessionId:'$1',sessionName:'name',windowId:'@1',paneId:'%1',runnerPid:20};
      const command=vi.fn(async()=>{});
      const carrier={read:async()=>({kind:'owned' as const,target}),command,
        create:vi.fn(async()=>({kind:'owned' as const,target}))};
      const terminals=createProjectTerminalRuntime({runtime,history:agentHistory,
        carrier:carrier as unknown as Parameters<typeof createProjectTerminalRuntime>[0]['carrier'],
        lock:{withLock:async(_owner,fn)=>fn()},resolveCwd:async real=>({real})});
      const input={requestId:'once',history:selected};
      await terminals.create(project.id,input);
      await terminals.create(project.id,input);
      expect(command).toHaveBeenCalledTimes(1);
      expect(command.mock.calls[0]).toContain('handmux codex resume abc');
      expect(read).toHaveBeenCalledTimes(1);
      await expect(terminals.create(project.id,{...input,history:{...selected,sessionId:'xyz'}})).rejects.toMatchObject({status:409});
    } finally {await runtime.close();}
  });
});

it('releases a history read on cancellation even when its dependency ignores abort', async () => {
  const {agentHistory, read} = fixture();
  read.mockReturnValueOnce(new Promise(() => {}));
  const controller = new AbortController();
  const lock = createWorkspaceLock({dir:tmpHome('history-lock-') + '/lock'});
  const result = lock.withLock({}, async () => {
    const checking = agentHistory.verify(selected, cwd, controller.signal, undefined, true);
    controller.abort();
    return checking;
  });
  await expect(result).rejects.toMatchObject({code:'AGENT_HISTORY_UNAVAILABLE'});
  expect(read).toHaveBeenCalledOnce();
  expect(await lock.readOwner()).toBeNull();
  await expect(lock.withLock({}, () => agentHistory.verify(selected, cwd, new AbortController().signal)))
    .resolves.toMatchObject(selected);
}, 1500);

it('allows immediate retry when Rex creation failed before the command could be sent', async () => {
  const {post} = fixture();
  const body = {name:'test', cwd, history:selected};
  const failed = await post('sessions', {...body,backend:'rex'});
  expect(failed.status).toBeGreaterThanOrEqual(400);
  await post('sessions', body).expect(201);
});

it('protects an uncertain dispatch but releases a failed tmux creation immediately', async () => {
  const {post, commands} = fixture();
  const body = {name:'test', cwd, history:selected};
  commands.newSession.mockRejectedValueOnce(new Error('creation failed'));
  await post('sessions', body).expect(500);
  commands.newSession.mockImplementationOnce(async (_name,_cwd,_cmd,dispatch) => {
    dispatch?.();
    throw new Error('lost response');
  });
  await post('sessions', body).expect(500);
  await post('sessions', body).expect(409);
  expect(commands.newSession).toHaveBeenCalledTimes(2);
});
