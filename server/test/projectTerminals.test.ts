import express from 'express';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import request from 'supertest';
import {expect,it,vi} from 'vitest';
import {createProjectTaskRuntime} from '../src/projectTask/runtime.js';
import {createApiRouter} from '../src/httpApi.js';
import {createProjectTerminalTmux} from '../src/projectTask/terminalTmux.js';
import {createProjectTerminalStore} from '../src/projectTask/terminals.js';
import {AgentRunRuntime} from '../src/agent-runtime/run.js';
import {InboxService} from '../src/agent-runtime/inbox.js';
import {tmpHome} from './tmphome.js';

it('creates and reconnects an independent project terminal through the authenticated API',async()=>{
 const runtime=await createProjectTaskRuntime({home:tmpHome('hm-term-')});
 try {
  const project=await runtime.requireStore().createProject({name:'Project',rootPath:tmpHome('hm-term-root-')});
  let observed:any={kind:'missing'};
  const carrier={read:vi.fn(async()=>observed),readMany:vi.fn(async(intents:any[])=>intents.map(()=>observed)),
   create:vi.fn(async(intent:any)=>{observed={kind:'owned',target:{epoch:'12:100',sessionId:'$1',sessionName:intent.sessionName,windowId:'@1',paneId:'%1',runnerPid:20}};return observed}),
   destroy:vi.fn(async()=>{observed={kind:'missing'};return observed}),rename:vi.fn(async()=>{}),command:vi.fn(async()=>{})};
  // The API must register the real terminal service; the only substituted boundary is tmux.
  const module=await import('../src/projectTask/terminalRuntime.js');
  const deps={runtime,carrier,lock:{withLock:async(_owner:any,fn:any)=>fn()},resolveCwd:async(cwd:string)=>({real:cwd})};
  let terminals=module.createProjectTerminalRuntime(deps);
  const app=()=>{const app=express();app.use('/api',createApiRouter({token:'good',projectTask:runtime,projectTerminals:terminals}));return app};
  const url=`/api/projects/${project.id}/terminals`;
  await request(app()).get(url).expect(401);
  const first=await request(app()).post(url).set('Authorization','Bearer good').send({name:'debug',requestId:'one'}).expect(201);
  expect(first.body).toMatchObject({terminal:{projectId:project.id,name:'debug',cwd:project.rootPath,version:1},runtime:{status:'running',target:{paneId:'%1'}}});
  expect(JSON.stringify(first.body)).not.toMatch(/ownerToken|runnerPid|epoch|agentId|nativeSession/);
  terminals=module.createProjectTerminalRuntime(deps);
  const again=await request(app()).post(url).set('Authorization','Bearer good').send({name:'debug',requestId:'one'}).expect(201);
  expect(again.body.terminal.id).toBe(first.body.terminal.id);expect(carrier.create).toHaveBeenCalledTimes(1);
  const list=await request(app()).get(url).set('Authorization','Bearer good').expect(200);
  expect(list.body).toEqual([first.body]);
  expect(carrier.readMany).toHaveBeenLastCalledWith(expect.any(Array), { fresh: false });
  carrier.read.mockClear();
  const detail=url+'/'+first.body.terminal.id;
  const status='/api/projects/'+project.id+'/resource-status';
  const get=(path:string)=>request(app()).get(path).set('Authorization','Bearer good');
  for(const suffix of ['', '?poll=1', '?fresh=0']) {
   await get(status+suffix).expect(200);
   expect(carrier.readMany).toHaveBeenLastCalledWith(expect.any(Array), { resourceStatus: true, fresh: false });
   await get(detail+suffix).expect(200);
   expect(carrier.readMany).toHaveBeenLastCalledWith(expect.any(Array));
  }
  expect(carrier.read).not.toHaveBeenCalled();
  await get(url+'?fresh=1').expect(200,[first.body]);
  expect(carrier.readMany).toHaveBeenLastCalledWith(expect.any(Array), { fresh: true });
  await get(status+'?fresh=1').expect(200);
  expect(carrier.readMany).toHaveBeenLastCalledWith(expect.any(Array), { resourceStatus: true, fresh: true });
  await get(detail+'?fresh=1').expect(200);
  expect(carrier.read).toHaveBeenCalledTimes(1);
  const projectRead=vi.spyOn(runtime.requireStore(),'getProject');
  carrier.readMany.mockClear();
  await request(app()).get(detail+'?include=selection').expect(401);
  await get(detail+'?include=selection').expect(200,{project,...first.body});
  expect(projectRead).toHaveBeenCalledTimes(1);
  expect(carrier.readMany).toHaveBeenCalledTimes(1);
  await get(detail+'?include=selection&fresh=1').expect(200,{project,...first.body});
  expect(carrier.read).toHaveBeenCalledTimes(2);
  expect(await runtime.requireStore().listProjectAgents(project.id)).toEqual([]);
 } finally {await runtime.close()}
});

async function fixture({ loseCreateReply = false } = {}){
 const home=tmpHome('hm-terminal-runtime-');const runtime=await createProjectTaskRuntime({home});
 const project=await runtime.requireStore().createProject({name:'Project',rootPath:home});
 let observed:any={kind:'missing'};
 const carrier={read:vi.fn(async()=>observed),readMany:vi.fn(async(intents:any[])=>intents.map(()=>observed)),
  create:vi.fn(async(intent:any,before:()=>Promise<void>)=>{await before();observed={kind:'owned',target:{epoch:'12:100',sessionId:'$1',sessionName:intent.sessionName,windowId:'@1',paneId:'%1',runnerPid:20}};return observed}),
  destroy:vi.fn(async(_intent:any,before:()=>Promise<void>)=>{await before();observed={kind:'missing'};return observed}),rename:vi.fn(async(_i:any,_n:any,before:()=>Promise<void>)=>{await before()}),command:vi.fn(async(_i:any,_n:any,before:()=>Promise<void>)=>{await before()})};
 if (loseCreateReply) {
  const createShell = carrier.create.getMockImplementation()!;
  carrier.create.mockImplementationOnce(async (intent, before) => {
   await createShell(intent, before);
   throw new Error('lost new-session response');
  });
 }
 let serial=Promise.resolve();
 const deps={runtime,carrier,lock:{withLock:async<T>(_owner:any,fn:()=>Promise<T>)=>{const previous=serial;let release!:()=>void;serial=new Promise<void>(resolve=>{release=resolve});await previous;try{return await fn()}finally{release()}}},resolveCwd:async(cwd:string)=>({real:cwd})};
 const {createProjectTerminalRuntime}=await import('../src/projectTask/terminalRuntime.js');
 return {runtime,project,carrier,deps,service:createProjectTerminalRuntime(deps),restart:()=>createProjectTerminalRuntime(deps),setObserved:(next:any)=>{observed=next}};
}
it('converges simultaneous retries and rejects changed create parameters',async()=>{
 const f=await fixture();try{const input={requestId:'same',name:'debug'};const [a,b]=await Promise.all([f.service.create(f.project.id,input),f.service.create(f.project.id,input)]);expect(a.terminal.id).toBe(b.terminal.id);expect(f.carrier.create).toHaveBeenCalledTimes(1);
 await expect(f.service.create(f.project.id,{...input,name:'other'})).rejects.toMatchObject({status:409});
 }finally{await f.runtime.close()}
});
it('reports a directory lost before tmux dispatch and creates exactly once when the same request is retried',async()=>{
 const f=await fixture();try{
  const cwd=join(f.project.rootPath,'restored-cwd');
  const foreign='12|100|$1|foreign|@1|%1|0|20|1|1|0|||';
  let rows=foreign;
  const run=vi.fn(async(args:string[])=>{
   if(args[0]==='list-panes')return rows;
   if(args[0]==='display-message' && args.at(-1)==='#{pane_in_mode}')return '0';
   if(args[0]!=='new-session')throw Error(`Unexpected mutation: ${args[0]}`);
   const env=args.filter((_arg,index)=>args[index-1]==='-e');
   const marker=(name:string)=>env.find(arg=>arg.startsWith(`${name}=`))!.slice(name.length+1);
   rows+=`\n12|100|$2|${args[args.indexOf('-s')+1]}|@2|%2|0|40|1|1|0|${marker('HANDMUX_PROJECT_OWNER')}|${marker('HANDMUX_PROJECT_TERMINAL')}|${marker('HANDMUX_PROJECT_OPERATION')}`;
   return '';
  });
  const command=vi.fn(async(_pane:string,_cmd:string,before?:()=>Promise<void>)=>{await before?.();});
  const {createProjectTerminalRuntime}=await import('../src/projectTask/terminalRuntime.js');
  const service=createProjectTerminalRuntime({...f.deps,carrier:createProjectTerminalTmux(run,command)});
  const app=express();app.use('/api',createApiRouter({token:'good',projectTask:f.runtime,projectTerminals:service}));
  const url=`/api/projects/${f.project.id}/terminals`;
  const post=()=>request(app).post(url).set('Authorization','Bearer good').send({requestId:'retry',name:'debug',cwd,cmd:'printf hello'});
  const failure=await post().expect(400);
  expect(failure.body).toMatchObject({code:'PROJECT_TERMINAL_VALIDATION',error:expect.stringMatching(/directory.*(choose|restore).*retry/i)});
  await request(app).get(url).set('Authorization','Bearer good').expect(200,[]);
  expect(run).not.toHaveBeenCalled();expect(command).not.toHaveBeenCalled();
  await mkdir(cwd);
  const [first,second]=await Promise.all([post().expect(201),post().expect(201)]);
  expect(first.body).toEqual(second.body);
  expect(first.body).toMatchObject({terminal:{name:'debug',cwd},runtime:{status:'running',target:{paneId:'%2'}}});
  expect(run.mock.calls.map(([args])=>args[0]).filter(cmd=>cmd!=='list-panes' && cmd!=='display-message')).toEqual(['new-session']);
  expect(command).toHaveBeenCalledTimes(1);
  expect(command).toHaveBeenCalledWith('%2','printf hello',expect.any(Function));
  expect(rows.split('\n')[0]).toBe(foreign);
 }finally{await f.runtime.close()}
});
it('never replays unknown creation after restart and does not write observations from GET',async()=>{
 const f=await fixture();try{f.carrier.create.mockRejectedValueOnce(Error('lost response'));const first=await f.service.create(f.project.id,{requestId:'lost'});expect(first.runtime.status).toBe('unavailable');
 const row=()=>f.runtime.requireDatabase().prepare('SELECT record_json FROM project_terminals').get()?.record_json;
 const persisted=row();f.setObserved({kind:'owned',target:{epoch:'12:100',sessionId:'$1',sessionName:'recovered',windowId:'@1',paneId:'%1',runnerPid:20}});
 expect((await f.service.read(f.project.id,first.terminal.id)).runtime.status).toBe('running');expect(row()).toBe(persisted);
 f.setObserved({kind:'missing'});expect((await f.service.list(f.project.id))[0]!.runtime.status).toBe('unavailable');
 await f.restart().create(f.project.id,{requestId:'lost'});expect(f.carrier.create).toHaveBeenCalledTimes(1);
 }finally{await f.runtime.close()}
});
it('reconnects a recovered shell without submitting its startup command even when the shell is idle', async () => {
 const f = await fixture({ loseCreateReply: true });
 try {
  const input = { requestId: 'lost', cmd: 'printf hello' };
  const store = createProjectTerminalStore(f.runtime.requireDatabase(), () => {});
  const receipt = () => store.byRequest(f.project.id, input.requestId);
  const first = await f.service.create(f.project.id, input);
  expect(first.runtime.status).toBe('unavailable');
  expect(receipt()?.cmdPhase).toBe('prepared');

  // A shell with an unsubmitted draft still looks idle to the foreground-process probe.
  f.setObserved({ ...await f.carrier.read(), foregroundStatus: 'idle' });
  const restarted = f.restart();
  expect((await restarted.read(f.project.id, first.terminal.id)).runtime).toMatchObject({ status: 'running', commandUnconfirmed: true });
  await expect(restarted.create(f.project.id, { ...input, cmd: 'printf changed' })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });

  const retries = await Promise.all([restarted.create(f.project.id, input), restarted.create(f.project.id, input)]);
  expect(f.carrier.command).not.toHaveBeenCalled();
  for (const retry of retries) {
   expect(retry.terminal.id).toBe(first.terminal.id);
   expect(retry.runtime).toMatchObject({ status: 'running', commandUnconfirmed: true, target: { paneId: '%1' } });
  }
  expect(receipt()?.cmdPhase).toBe('prepared');
  expect(f.carrier.create).toHaveBeenCalledTimes(1);
 } finally {
  await f.runtime.close();
 }
});
it('distinguishes exited, owned dead, unknown and replaced carrier without granting writes',async()=>{
 const f=await fixture();try{const first=await f.service.create(f.project.id,{requestId:'one'});for(const [observation,status] of [[{kind:'missing'},'exited'],[{kind:'owned',target:first.runtime.target,dead:true},'dead'],[{kind:'unknown'},'unavailable'],[{kind:'mismatch'},'unavailable']] as const){f.setObserved(observation);expect((await f.service.read(f.project.id,first.terminal.id)).runtime.status).toBe(status)}
 f.setObserved({kind:'missing'});expect((await f.restart().create(f.project.id,{requestId:'one'})).runtime.status).toBe('exited');expect(f.carrier.create).toHaveBeenCalledTimes(1);
 }finally{await f.runtime.close()}
});
it('reads foreground jobs once per project status request and reports a shell prompt as idle', async () => {
 const f = await fixture();
 try {
  const activityAt = 1712345676000;
  const terminals = [
   { id: 'prompt', pid: 20, tty: 'ttys001', dead: false },
   { id: 'silent-job', pid: 21, tty: 'ttys002', dead: false },
   { id: 'shell-script', pid: 22, tty: 'ttys003', dead: false },
   { id: 'different-runner', pid: 23, tty: 'ttys004', dead: false },
   { id: 'stopped', pid: 24, tty: 'ttys005', dead: true },
   { id: 'exec-script', pid: 25, tty: 'ttys006', dead: false },
   { id: 'missing-tty', pid: 26, tty: '', dead: false },
  ];
  const store = createProjectTerminalStore(f.runtime.requireDatabase(), () => {});
  const now = new Date(activityAt).toISOString();
  const rows = terminals.map(({ id, pid, tty, dead }) => {
   const sessionName = `hm-t-${id}`;
   const target = { epoch: '12:100', sessionId: `$${pid}`, sessionName, windowId: `@${pid}`, paneId: `%${pid}`, runnerPid: pid };
   store.put({ terminal: { id, projectId: f.project.id, name: id, description: '', cwd: f.project.rootPath, version: 1, createdAt: now, updatedAt: now },
    requestId: id, ownerToken: `owner-${id}`, operationId: id, sessionName, cwd: f.project.rootPath, cmd: '', phase: 'observed', cmdPhase: 'complete', target });
   return [`12|100|${target.sessionId}|${sessionName}|${target.windowId}|${target.paneId}|${dead ? 1 : 0}|${pid}|1|1|0|owner-${id}|${id}|${id}`, `|1712345676|${tty ? `/dev/${tty}` : ''}`] as const;
  });
  const runTmux = async (args: string[]) => {
   if (args[0] !== 'list-panes') throw new Error('Expected a read-only tmux request');
   return rows.map(([base, activity]) => base + (args.at(-1)?.includes('pane_tty') ? activity : '')).join('\n');
  };
  const prompts = [
   '20 12 Ss+ 30:00 ttys001 -zsh',
   '79 20 S 00:40 ttys001 sleep 60',
   '22 12 Ss+ 30:00 ttys003 -zsh',
   '81 22 S+ 00:02 ttys003 /bin/bash ./server.sh',
   '23 12 Ss+ 30:00 ttys007 -zsh',
   '84 12 Ss+ 30:00 ttys004 -zsh',
   '25 12 Ss+ 00:05 ttys006 /bin/bash ./server.sh',
  ];
  let processes = [...prompts, '21 12 Ss 30:00 ttys002 -zsh', '80 21 S+ 00:03 ttys002 sleep 90'];
  const runProcesses = vi.fn(async (_command: string, _args: string[]) => processes.join('\n'));
  const { createProjectTerminalRuntime } = await import('../src/projectTask/terminalRuntime.js');
  const service = createProjectTerminalRuntime({ ...f.deps, carrier: createProjectTerminalTmux(runTmux, undefined, runProcesses) });
  const app = express();
  app.use('/api', createApiRouter({ token: 'good', projectTask: f.runtime, projectTerminals: service }));
  const get = (path: string) => request(app).get(`/api/projects/${f.project.id}/${path}`).set('Authorization', 'Bearer good');
  await get('terminals').expect(200);
  expect(runProcesses).not.toHaveBeenCalled();
  const first = await get('resource-status').expect(200);
  expect(first.body.terminals).toEqual({
   prompt: { status: 'idle', activityAt },
   'silent-job': { status: 'running', activityAt },
   'shell-script': { status: 'running', activityAt },
   'different-runner': { activityAt },
   stopped: { status: 'stopped', activityAt },
   'exec-script': { status: 'running', activityAt },
   'missing-tty': { activityAt },
  });
  expect(runProcesses).toHaveBeenCalledTimes(1);
  expect(runProcesses).toHaveBeenCalledWith('ps', expect.arrayContaining(['ttys001,ttys002,ttys003,ttys004,ttys006']));
  processes = [...prompts, '21 12 Ss+ 30:00 ttys002 -zsh'];
  const second = await get('resource-status').expect(200);
  expect(second.body.terminals['silent-job']).toEqual({ status: 'idle', activityAt });
  expect(runProcesses).toHaveBeenCalledTimes(2);
  runProcesses.mockRejectedValueOnce(new Error('ps unavailable'));
  const unavailable = await get('resource-status').expect(200);
  expect(unavailable.body.terminals.prompt).toEqual({ activityAt });
  runProcesses.mockResolvedValueOnce('');
  const empty = await get('resource-status').expect(200);
  expect(empty.body.terminals.prompt).toEqual({ activityAt });
 } finally {
  await f.runtime.close();
 }
});
it('shows unread completion and returns to idle for the exact Agent in a live terminal',async()=>{
 const f=await fixture();try{
  const {createProjectTerminalRuntime}=await import('../src/projectTask/terminalRuntime.js');
  const runs=new AgentRunRuntime();
  const controller=runs.controller('pi',async()=>true);
  const inbox=new InboxService({runs,adapterIds:['pi'],now:()=>1712345680000});
  const lease=await controller.attach({paneId:'%1',attachmentId:'first',sessionId:'native-one',
   process:{pid:80,startedAt:200,tty:'/dev/tty123'}});
  const service=createProjectTerminalRuntime({...f.deps,currentRun:paneId=>runs.currentForPane(paneId)});
  const terminal=await service.create(f.project.id,{requestId:'one'});
  const windowActivity=1712345676000;
  const sourceOccurredAt=1712345678000;
  const target=terminal.runtime.target!;
  f.setObserved({kind:'owned',target,activityAt:windowActivity,paneTty:'/dev/tty123',foregroundStatus:'running'});
  const status=()=>service.resourceStatuses(f.project.id,ref=>inbox.currentActivity(ref));
  const projector=inbox.projectorFor('pi').forRun(lease);
  expect(await projector.submit({kind:'set',state:'done',source:{sourceId:'pi.test',cursor:'1'},
   eventId:'done-first',sourceOccurredAt})).toMatchObject({accepted:true});
  const first=inbox.read().terminalNotifications[0]!.id;
  expect((await status())[terminal.terminal.id]).toEqual({status:'done',activityAt:sourceOccurredAt});
  await inbox.markTerminalRead([first]);
  expect((await status())[terminal.terminal.id]).toEqual({status:'idle',activityAt:sourceOccurredAt});
  await projector.submit({kind:'set',state:'waiting',source:{sourceId:'pi.test',cursor:'2'},eventId:'waiting'});
  f.setObserved({kind:'owned',target,activityAt:windowActivity,paneTty:'/dev/tty123',foregroundStatus:'idle'});
  expect((await status())[terminal.terminal.id]?.status).toBe('running');
  await projector.submit({kind:'set',state:'done',source:{sourceId:'pi.test',cursor:'3'},eventId:'done-next'});
  await inbox.markTerminalRead([first]);
  expect((await status())[terminal.terminal.id]?.status).toBe('done');
  // Another carrier can reuse the numeric pane ID.
  f.setObserved({kind:'owned',target,activityAt:windowActivity,paneTty:'/dev/tty456',foregroundStatus:'running'});
  expect((await status())[terminal.terminal.id]).toEqual({status:'running',activityAt:windowActivity});
  f.setObserved({kind:'owned',target,activityAt:windowActivity,paneTty:'/dev/tty123',foregroundStatus:'running'});
  await controller.replaceSession(lease,'native-two');
  expect((await status())[terminal.terminal.id]).toEqual({status:'running',activityAt:windowActivity});
  f.setObserved({kind:'missing'});
  expect((await status())[terminal.terminal.id]).toEqual({status:'stopped'});
 }finally{await f.runtime.close()}
});
it('closes only an exact owned terminal and keeps request tombstones after success',async()=>{
 const f=await fixture();try{const first=await f.service.create(f.project.id,{requestId:'one'});
 f.setObserved({kind:'mismatch'});await expect(f.service.close(f.project.id,first.terminal.id,{expectedVersion:1})).rejects.toMatchObject({status:409});expect(f.carrier.destroy).not.toHaveBeenCalled();
 f.setObserved({kind:'owned',target:first.runtime.target});await f.service.close(f.project.id,first.terminal.id,{expectedVersion:1});expect(f.carrier.destroy).toHaveBeenCalledTimes(1);expect(await f.service.list(f.project.id)).toEqual([]);
 expect((await f.restart().create(f.project.id,{requestId:'one'})).runtime.status).toBe('exited');expect(f.carrier.create).toHaveBeenCalledTimes(1);
 }finally{await f.runtime.close()}
});
it('uses version checks for rename and prevents cross-project or archived access without stopping terminals',async()=>{
 const f=await fixture();try{const first=await f.service.create(f.project.id,{requestId:'one'});await expect(f.service.rename(f.project.id,first.terminal.id,{expectedVersion:2,name:'renamed'})).rejects.toMatchObject({status:409});
 expect(await f.service.rename(f.project.id,first.terminal.id,{expectedVersion:1,name:'renamed'})).toMatchObject({name:'renamed',version:2});
 const other=await f.runtime.requireStore().createProject({name:'Other',rootPath:tmpHome('hm-other-')});await expect(f.service.read(other.id,first.terminal.id)).rejects.toMatchObject({status:404});
 await f.runtime.requireStore().archiveProject(f.project.id,{expectedVersion:1});await expect(f.service.list(f.project.id)).rejects.toMatchObject({status:404});await expect(f.service.create(f.project.id,{requestId:'two'})).rejects.toMatchObject({status:404});expect(f.carrier.destroy).not.toHaveBeenCalled();expect(f.runtime.requireDatabase().prepare('SELECT count(*) AS n FROM project_terminals').get()?.n).toBe(1);
 }finally{await f.runtime.close()}
});
it('dispatches an explicit startup command once and never replays an uncertain command after restart',async()=>{
 const f=await fixture();try{f.carrier.command.mockRejectedValueOnce(Error('lost Enter response'));const first=await f.service.create(f.project.id,{requestId:'one',cmd:'printf hello'});expect(first.runtime.status).toBe('running');expect(first.runtime.commandUnconfirmed).toBe(true);expect(f.carrier.command).toHaveBeenCalledTimes(1);
 await f.restart().create(f.project.id,{requestId:'one',cmd:'printf hello'});expect(f.carrier.command).toHaveBeenCalledTimes(1);
 const record=JSON.parse(f.runtime.requireDatabase().prepare('SELECT record_json FROM project_terminals').get()!.record_json as string);expect(record.cmdPhase).toBe('dispatched');
 }finally{await f.runtime.close()}
});
it('rechecks archive and request authority before shell creation and each command write',async()=>{
 const f=await fixture();try{f.carrier.create.mockImplementationOnce(async(_intent:any,before:any)=>{await f.runtime.requireStore().archiveProject(f.project.id,{expectedVersion:1});await before();throw Error('must not create')});
 await expect(f.service.create(f.project.id,{requestId:'one'})).rejects.toMatchObject({code:'PROJECT_NOT_FOUND'});
 }finally{await f.runtime.close()}
});
it('reads subscribed terminals in one scan across projects and omits dead panes',async()=>{
 const f=await fixture();try{
  const other=await f.runtime.requireStore().createProject({name:'Other',rootPath:tmpHome('hm-other-')});
  await f.service.create(f.project.id,{requestId:'one',name:'debug'});
  f.setObserved({kind:'missing'});
  const second=await f.service.create(other.id,{requestId:'two',name:'build'});
  f.carrier.readMany.mockImplementationOnce(async intents=>intents.map(intent=>({
   kind:'owned',target:intent.target,dead:intent.terminal.projectId===f.project.id,
  })));
  expect(await f.service.roster([])).toEqual([]);
  const roster=await f.service.roster([f.project.id,other.id]);
  expect(f.carrier.readMany).toHaveBeenCalledWith(expect.any(Array));
  expect(f.carrier.readMany).toHaveBeenCalledTimes(1);
  expect(f.carrier.readMany.mock.calls[0]![0]).toHaveLength(2);
  expect(roster).toMatchObject([{projectTerminal:{projectName:'Other',terminalId:second.terminal.id}}]);
 }finally{await f.runtime.close()}
});
it('maps notifications and device project rosters only through exact current terminal ownership',async()=>{
 const f=await fixture();try{const first=await f.service.create(f.project.id,{requestId:'one',name:'debug'});
 const identity={projectId:f.project.id,terminalId:first.terminal.id,projectName:'Project',terminalName:'debug'};
 expect(await f.service.notificationLocation('%1',first.runtime.target!.sessionName)).toEqual(identity);expect(await f.service.roster([f.project.id])).toEqual([{paneId:'%1',sessionName:first.runtime.target!.sessionName,projectTerminal:identity}]);
 f.setObserved({kind:'mismatch'});expect(await f.service.notificationLocation('%1',first.runtime.target!.sessionName)).toBeNull();expect(await f.service.roster([f.project.id])).toEqual([]);expect(await f.service.notificationLocation('%1','ordinary')).toBeUndefined();
 }finally{await f.runtime.close()}
});
it('reports a locally pending create as creating but keeps a restarted unknown intent unavailable',async()=>{
 const f=await fixture();try{let release!:(value:any)=>void;f.carrier.create.mockImplementationOnce(async()=>new Promise(resolve=>{release=resolve}));const create=f.service.create(f.project.id,{requestId:'pending'});
 while(!release)await Promise.resolve();expect((await f.service.list(f.project.id))[0]!.runtime.status).toBe('creating');expect((await f.restart().list(f.project.id))[0]!.runtime.status).toBe('unavailable');
 release({kind:'unknown'});await create;
 }finally{await f.runtime.close()}
});
it('preserves a terminal when destruction cannot be confirmed and refuses never-observed missing creates',async()=>{
 const f=await fixture();try{const first=await f.service.create(f.project.id,{requestId:'one'});f.carrier.destroy.mockResolvedValueOnce({kind:'unknown'});await expect(f.service.close(f.project.id,first.terminal.id,{expectedVersion:1})).rejects.toMatchObject({status:409});expect(await f.service.list(f.project.id)).toHaveLength(1);
 f.carrier.create.mockRejectedValueOnce(Error('lost'));const second=await f.service.create(f.project.id,{requestId:'two'});f.setObserved({kind:'missing'});await expect(f.service.close(f.project.id,second.terminal.id,{expectedVersion:1})).rejects.toMatchObject({status:409});
 }finally{await f.runtime.close()}
});
it('keeps terminal API mutations authenticated, versioned and confined to supported fields',async()=>{
 const f=await fixture();try{const app=express();app.use('/api',createApiRouter({token:'good',projectTask:f.runtime,projectTerminals:f.service}));const url=`/api/projects/${f.project.id}/terminals`;const auth=(test:request.Test)=>test.set('Authorization','Bearer good');
 for(const body of [{requestId:'bad',owner:'forged'},{requestId:'bad',target:{paneId:'%1'}},{requestId:'bad',name:'bad space'},{requestId:'bad',cmd:'echo\nunsafe'},{requestId:'bad',cwd:42}])await auth(request(app).post(url)).send(body).expect(400);
 const first=(await auth(request(app).post(url)).send({requestId:'one',name:'debug'}).expect(201)).body;
 await request(app).patch(`${url}/${first.terminal.id}`).send({name:'other',expectedVersion:1}).expect(401);
 const changed=await auth(request(app).patch(`${url}/${first.terminal.id}`)).send({name:'other',expectedVersion:1}).expect(200);expect(changed.body).toMatchObject({name:'other',version:2});
 await auth(request(app).delete(`${url}/${first.terminal.id}`)).send({expectedVersion:1}).expect(409);await auth(request(app).delete(`${url}/${first.terminal.id}`)).send({expectedVersion:2}).expect(200);await auth(request(app).get(url)).expect(200,[]);
 }finally{await f.runtime.close()}
});
