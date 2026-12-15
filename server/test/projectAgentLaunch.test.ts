import { describe, it, expect, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCodexCliLaunch } from '../src/agents/codexCliLaunch.js';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import { createProjectAgentLaunchService } from '../src/projectTask/agentLaunch.js';
import { InboxService } from '../src/agent-runtime/inbox.js';
import { AgentRunRuntime } from '../src/agent-runtime/run.js';
import { tmpHome } from './tmphome.js';
import { withRequestAuthority } from '../src/requestAuthority.js';
import express from 'express';
import request from 'supertest';
import { createApiRouter } from '../src/httpApi.js';
async function fixture() {
 const home=tmpHome('hm-launch-'); const runtime=await createProjectTaskRuntime({home});
 const project=await runtime.requireStore().createProject({name:'Project',rootPath:home});
 const role=await runtime.requireStore().createProjectAgent(project.id,{name:'Builder',agentId:'codex',responsibilities:'Keep "quotes"\n职责'});
 let observed:any={kind:'missing'};
 const carrier={readLaunchEnvironment:vi.fn(async()=>({})),destroy:vi.fn(async(_intent:unknown,_before:()=>Promise<void>):Promise<import('../src/projectTask/agentLaunch.js').CarrierObservation>=>({kind:'unknown'})),read:vi.fn(async()=>observed),readMany:vi.fn(async(intents:readonly unknown[])=>intents.map(()=>observed)),create:vi.fn(async(intent:any,_prepared?:unknown,validate?:()=>Promise<void>)=>{if(validate)await validate();observed={kind:'owned',target:{epoch:'epoch',sessionId:'$1',sessionName:intent.sessionName,windowId:'@1',paneId:'%1'}};return observed;})};
 const prepare=vi.fn(async()=>({executable:'/fixed/runner',args:['arg']}));
 const deps={runtime,carrier,lock:{withLock:async(_owner:any,fn:any)=>fn()},launchFor:()=>({apiVersion:1 as const,prepare}),currentRun:()=>null};
 return {runtime,project,role,carrier,prepare,deps,setObserved:(value:any)=>{observed=value},service:createProjectAgentLaunchService(deps)};
}
describe('project Agent launch',()=>{
 it.each(['____-JDQ','existing'])('normalizes a legacy adoption once before a standard resume from %s',async saved=>{
  const f=await fixture();
  try {
   const home=f.project.rootPath, cwd=join(home,'健康-JDQ'), legacy=join(home,saved);
   if(saved==='existing')await mkdir(legacy);
   const sessionId='925aaabf-e71f-41c5-8d4c-6d26a0765b86';
   await mkdir(cwd);
   await writeFile(join(home,'codex'),`#!${process.execPath}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {method,id,params}=JSON.parse(line);
 if(!id)return;
 if(method==='initialize')return console.log(JSON.stringify({id,result:{}}));
 if(method!=='thread/read'||params.threadId!=='${sessionId}'||params.includeTurns!==false)process.exit(1);
 const thread={id:params.threadId,sessionId:params.threadId,cwd:process.env.HOME+'/健康-JDQ',threadSource:'user',ephemeral:false};
 console.log(JSON.stringify({id,result:{thread}}));
});`,{mode:0o700});
   f.carrier.readLaunchEnvironment.mockResolvedValue({HOME:home,PATH:home});
   const db=f.runtime.requireDatabase();
   const nativeSession={cwd:legacy,nativeInstructions:true,sessionId,operationId:'old',runId:'old-run',agentId:'codex',instructions:''};
   db.prepare('INSERT INTO project_agent_launches(role_id,operation_id,record_json) VALUES(?,?,?)').run(f.role.id,'old',
    JSON.stringify({...nativeSession,roleId:f.role.id,projectId:f.project.id,phase:'prepared',roleVersion:1,projectRoot:home,nativeSession}));
   const record=()=>JSON.parse(String(db.prepare('SELECT record_json FROM project_agent_launches').get()!.record_json));
   const lease={ref:{agentId:'codex',sessionId,paneId:'%1',runId:'new-run'},process:{pid:1,startedAt:1,tty:'tty1'},signal:new AbortController().signal};
   let live=false;
   const service=createProjectAgentLaunchService({...f.deps,launchFor:()=>createCodexCliLaunch(),currentRun:()=>live?lease:null});
   const state=await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'resume',mode:'resume',expectedOperationId:'old'});
   expect(state.status).toBe('starting');
   expect(f.carrier.create).toHaveBeenCalledWith(expect.objectContaining({cwd}),expect.objectContaining({args:[expect.any(String),'',sessionId]}),expect.any(Function));
   expect(record().nativeSession).toMatchObject({sessionId,cwd,instructions:''});
   expect(record().nativeSession).not.toHaveProperty('nativeInstructions');
   expect(record()).not.toHaveProperty('nativeInstructions');
   live=true;
   await service.rememberSession(lease,new AbortController().signal);
   expect(record().nativeSession).toMatchObject({sessionId,cwd,instructions:''});
   f.setObserved({kind:'missing'});live=false;
   await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'again',mode:'resume',expectedOperationId:state.operationId});
   expect(f.carrier.readLaunchEnvironment).toHaveBeenCalledTimes(1);
   expect(f.carrier.create).toHaveBeenCalledTimes(2);
  }finally{await f.runtime.close()}
 });
 it('normalizes an earlier fallback session without replacing the newer project launch directory',async()=>{
  const f=await fixture();try{
   const db=f.runtime.requireDatabase();
   const cwd=f.project.rootPath;
   const nativeSession={agentId:'codex',sessionId:'old',operationId:'prior',runId:'run',cwd:'/wrong',instructions:'',nativeInstructions:true};
   db.prepare('INSERT INTO project_agent_launches(role_id,operation_id,record_json) VALUES(?,?,?)').run(f.role.id,'current',
    JSON.stringify({roleId:f.role.id,projectId:f.project.id,agentId:'codex',operationId:'current',phase:'prepared',roleVersion:1,cwd,instructions:'new',nativeSession}));
   db.exec(`CREATE TRIGGER protect_current BEFORE UPDATE ON project_agent_launches
    WHEN NEW.operation_id='current' AND (NEW.record_json ->> 'cwd' <> OLD.record_json ->> 'cwd' OR NEW.record_json ->> 'instructions' <> 'new')
    BEGIN SELECT RAISE(ABORT,'changed unrelated launch'); END`);
   const prepareResume=vi.fn(async()=>({executable:'/resume',args:[]}));
   const service=createProjectAgentLaunchService({...f.deps,launchFor:()=>({...f.deps.launchFor(),prepareResume,resolveAdoptionCwd:async()=>'/correct'})});
   await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'resume',mode:'resume',expectedOperationId:'current'});
   expect(prepareResume).toHaveBeenCalledWith({sessionId:'old',instructions:'',cwd:'/correct'},expect.any(AbortSignal));
  }finally{await f.runtime.close()}
 });
 it('persists intent before side effects and converges concurrent devices and restart',async()=>{
  const f=await fixture();try{
   f.prepare.mockImplementationOnce(async()=>{expect(f.runtime.requireDatabase().prepare('SELECT count(*) AS n FROM project_agent_launches').get()?.n).toBe(1);return {executable:'/runner',args:[]}});
   const [a,b]=await Promise.all(['a','b'].map(requestId=>f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId})));
   expect(a!.target).toEqual(b!.target);expect(f.carrier.create).toHaveBeenCalledTimes(1);
   const next=await createProjectAgentLaunchService(f.deps).start(f.project.id,f.role.id,{expectedVersion:1,requestId:'c'});
   expect(next.operationId).toBe(a!.operationId);expect(f.carrier.create).toHaveBeenCalledTimes(1);
  }finally{await f.runtime.close()}
 });
 it('never repeats an unknown create after response loss and service restart',async()=>{
  const f=await fixture();try{
   f.carrier.create.mockRejectedValueOnce(new Error('transport lost'));
   expect((await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'})).status).toBe('unavailable');
   expect((await createProjectAgentLaunchService(f.deps).start(f.project.id,f.role.id,{expectedVersion:1,requestId:'b'})).canStart).toBe(false);
   expect(f.carrier.create).toHaveBeenCalledTimes(1);
  }finally{await f.runtime.close()}
 });
 it('does not launch stale config or a revoked device after preparation',async()=>{
  const f=await fixture();try{
   await expect(f.service.start(f.project.id,f.role.id,{expectedVersion:2,requestId:'a'})).rejects.toMatchObject({code:'VERSION_CONFLICT'});
   let authorized=true;f.prepare.mockImplementationOnce(async()=>{authorized=false;return {executable:'/runner',args:[]}});
   await expect(withRequestAuthority(()=>{if(!authorized)throw new Error('revoked')},()=>f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'b'}))).rejects.toThrow('revoked');
   expect(f.carrier.create).not.toHaveBeenCalled();
  }finally{await f.runtime.close()}
 });
 it('identity mismatch and unreadable tmux never grant a target or another start',async()=>{
  const f=await fixture();try{
   await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'});
   for(const kind of ['mismatch','unknown']){f.setObserved({kind});const state=await f.service.read(f.project.id,f.role.id);expect(state.target).toBeUndefined();expect(state.canStart).toBe(false)}
   expect(f.carrier.create).toHaveBeenCalledTimes(1);
  }finally{await f.runtime.close()}
 });
 it('only a confirmed lost carrier permits an explicit new conversation',async()=>{
  const f=await fixture();try{
   const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'});f.setObserved({kind:'missing'});
   expect((await f.service.read(f.project.id,f.role.id)).canStart).toBe(true);
   const second=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'b'});expect(second.operationId).not.toBe(first.operationId);expect(second.continuity).toBe('new');
  }finally{await f.runtime.close()}
 });
});
it('requires explicit config-only deletion and releases the role without probing or destroying its live carrier',async()=>{
 const f=await fixture();try{
  const app=express();
  app.use('/api',createApiRouter({token:'good',projectTask:f.runtime,projectAgentLaunch:f.service}));
  const path=`/api/projects/${f.project.id}/agents/${f.role.id}`;
  const remove=(configOnly:unknown,expectedVersion=1)=>request(app).delete(path).set('Authorization','Bearer good').send({expectedVersion,configOnly});
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'});
  const task=await f.runtime.requireStore().createProjectTask(f.project.id,{title:'Work',description:'Keep this task',type:'task',assigneeRoleId:f.role.id});
  f.carrier.read.mockClear();
  await request(app).delete(path).send({expectedVersion:1,configOnly:true}).expect(401);
  for(const invalid of [false,null,1,'true',{},[]])await remove(invalid).expect(400);
  await remove(true,2).expect(409);
  expect(await f.runtime.requireStore().listProjectAgents(f.project.id)).toEqual([f.role]);
  await remove(true).expect(200,{deleted:true});
  expect(f.carrier.read).not.toHaveBeenCalled();expect(f.carrier.destroy).not.toHaveBeenCalled();
  expect(await f.runtime.requireStore().listProjectAgents(f.project.id)).toEqual([]);
  expect(f.runtime.requireDatabase().prepare('SELECT 1 FROM project_agent_launches WHERE role_id=?').get(f.role.id)).toBeUndefined();
  expect(f.runtime.requireDatabase().prepare('SELECT assignee_role_id FROM tasks WHERE id=?').get(task.id)?.assignee_role_id).toBeNull();
 }finally{await f.runtime.close()}
});

it('reads project resource status in a batch without changing the role list or persisted launch',async()=>{
 const f=await fixture();try{
  const app=express();
  app.use('/api',createApiRouter({token:'good',projectTask:f.runtime,projectAgentLaunch:f.service}));
  const agentsPath=`/api/projects/${f.project.id}/agents`;
  const statusPath=`/api/projects/${f.project.id}/resource-status`;
  const get=(path:string)=>request(app).get(path).set('Authorization','Bearer good');
  await request(app).get(statusPath).expect(401);
  await get(agentsPath).expect(200,[f.role]);
  await get(statusPath).expect(200,{agents:{[f.role.id]:{status:'unstarted'}},terminals:{}});
  const started=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'});
  const activityAt=1712345678000;
  f.setObserved({kind:'owned',target:started.target,activityAt});
  f.carrier.read.mockClear();
  await get(statusPath).expect(200,{agents:{[f.role.id]:{status:'running',activityAt}},terminals:{}});
  expect(f.carrier.read).not.toHaveBeenCalled();
  expect(f.carrier.readMany).toHaveBeenLastCalledWith([expect.objectContaining({roleId:f.role.id})], { resourceStatus: true, fresh: false });
  const detail=agentsPath+'/'+f.role.id+'/runtime';
  for(const suffix of ['', '?poll=1', '?fresh=0']) {
   await get(statusPath+suffix).expect(200);
   expect(f.carrier.readMany).toHaveBeenLastCalledWith(expect.any(Array), { resourceStatus: true, fresh: false });
   await get(detail+suffix).expect(200);
   expect(f.carrier.readMany).toHaveBeenLastCalledWith(expect.any(Array));
  }
  expect(f.carrier.read).not.toHaveBeenCalled();
  await get(statusPath+'?fresh=1').expect(200);
  expect(f.carrier.readMany).toHaveBeenLastCalledWith(expect.any(Array), { resourceStatus: true, fresh: true });
  await get(detail+'?fresh=1').expect(200);
  expect(f.carrier.read).toHaveBeenCalledTimes(1);
  const legacy=(await get(detail).expect(200)).body;
  const projectRead=vi.spyOn(f.runtime.requireStore(),'getProject');
  const roleRead=vi.spyOn(f.runtime.requireStore(),'getProjectAgent');
  f.carrier.readMany.mockClear();
  await request(app).get(detail+'?include=selection').expect(401);
  await get(detail+'?include=selection').expect(200,{project:f.project,role:f.role,runtime:legacy});
  expect(projectRead).toHaveBeenCalledTimes(1);
  expect(roleRead).toHaveBeenCalledTimes(1);
  expect(f.carrier.readMany).toHaveBeenCalledTimes(1);
  await get(detail+'?include=selection&fresh=1').expect(200,{project:f.project,role:f.role,runtime:legacy});
  expect(f.carrier.read).toHaveBeenCalledTimes(2);
  const persisted=()=>f.runtime.requireDatabase().prepare('SELECT record_json FROM project_agent_launches').get();
  const prior=persisted();
  f.setObserved({kind:'mismatch'});
  await get(statusPath).expect(200,{agents:{[f.role.id]:{}},terminals:{}});
  f.setObserved({kind:'unknown'});
  await get(statusPath).expect(200,{agents:{[f.role.id]:{}},terminals:{}});
  f.setObserved({kind:'missing'});
  await get(statusPath).expect(200,{agents:{[f.role.id]:{status:'stopped'}},terminals:{}});
  expect(persisted()).toEqual(prior);
 }finally{await f.runtime.close()}
});
it('shows an active Agent as idle after its exact Inbox is ready and has no activity',async()=>{
 const f=await fixture();try{
  const lease={ref:{agentId:'codex',paneId:'%1',runId:'first',sessionId:'native'},signal:new AbortController().signal,
   process:{pid:80,startedAt:200,tty:'/dev/tty123'}};
  const service=createProjectAgentLaunchService({...f.deps,currentRun:()=>lease});
  const started=await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  f.setObserved({kind:'owned',target:started.target,paneTty:lease.process.tty});
  expect((await service.resourceStatuses(f.project.id,()=>({ready:false})))[f.role.id]).toEqual({status:'running'});
  expect((await service.resourceStatuses(f.project.id,()=>({ready:true})))[f.role.id]).toEqual({status:'idle'});
 }finally{await f.runtime.close()}
});
it('keeps the exact Agent outcome time through later terminal output and Inbox reads',async()=>{
 const f=await fixture();try{
  const runs=new AgentRunRuntime();
  const process={pid:80,startedAt:200,tty:'/dev/tty123'};
  const lease=await runs.controller('codex',async()=>true).attach({
   paneId:'%1',attachmentId:'first',sessionId:'native',process,
  });
  let now=1712345680000;
  const inbox=new InboxService({runs,adapterIds:['codex'],now:()=>now});
  const projector=inbox.projectorFor('codex');
  await projector.restore({availability:'ready',snapshot:[]});
  const service=createProjectAgentLaunchService({...f.deps,currentRun:paneId=>runs.currentForPane(paneId)});
  const started=await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  const owned={kind:'owned',target:started.target,paneTty:process.tty};
  f.setObserved({...owned,activityAt:1712345690000});
  const status=async()=>(await service.resourceStatuses(f.project.id,ref=>inbox.currentActivity(ref)))[f.role.id];

  const sourceOccurredAt=1712345678000;
  await projector.forRun(lease).submit({
   kind:'set',state:'done',source:{sourceId:'codex.test',cursor:'1'},eventId:'done-first',sourceOccurredAt,
  });
  const notification=inbox.read().terminalNotifications[0]!;
  expect(await status()).toEqual({status:'done',activityAt:sourceOccurredAt});
  now=1712345700000;
  await inbox.markTerminalRead([notification.id]);
  f.setObserved({...owned,activityAt:1712345710000});
  expect(await status()).toEqual({status:'idle',activityAt:sourceOccurredAt});

  await projector.forRun(lease).submit({
   kind:'set',state:'error',source:{sourceId:'codex.test',cursor:'2'},eventId:'error-next',
  });
  expect(await status()).toEqual({status:'idle',activityAt:1712345700000});

  await projector.restore({availability:'ready',snapshot:[{
   run:lease.ref,source:{sourceId:'codex.test',cursor:'3'},state:'done',eventId:'provider-only-done',
  }]});
  expect(await status()).toEqual({status:'idle'});
 }finally{await f.runtime.close()}
});
it('rejects a direct first launch if another client already created an operation',async()=>{
 const f=await fixture();try{
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  f.setObserved({kind:'missing'});
  await expect(f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'stale-menu',expectedOperationId:null}))
   .rejects.toMatchObject({code:'VERSION_CONFLICT'});
  expect(f.carrier.create).toHaveBeenCalledTimes(1);
 }finally{await f.runtime.close()}
});
it('keeps the running provider snapshot when role configuration changes',async()=>{
 const f=await fixture();try{
  const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'});
  await f.runtime.requireStore().updateProjectAgent(f.project.id,f.role.id,{expectedVersion:1,agentId:'pi',name:'Other'});
  const state=await f.service.start(f.project.id,f.role.id,{expectedVersion:2,requestId:'b'});
  expect(state.agentId).toBe('codex');expect(state.roleVersion).toBe(1);expect(state.operationId).toBe(first.operationId);expect(f.carrier.create).toHaveBeenCalledTimes(1);
 }finally{await f.runtime.close()}
});
it('rechecks configuration and archive after async preparation, before create',async()=>{
 for(const change of ['edit','archive']){const f=await fixture();try{
  f.prepare.mockImplementationOnce(async()=>{
   if(change==='edit')await f.runtime.requireStore().updateProjectAgent(f.project.id,f.role.id,{expectedVersion:1,name:'Changed'});
   else await f.runtime.requireStore().archiveProject(f.project.id,{expectedVersion:1});
   return {executable:'/runner',args:[]};
  });
  await expect(f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'})).rejects.toBeTruthy();expect(f.carrier.create).not.toHaveBeenCalled();
 }finally{await f.runtime.close()}}
});
it('does not turn capability absence into an available default launch',async()=>{
 const f=await fixture();try{
  const service=createProjectAgentLaunchService({...f.deps,launchFor:()=>null});
  expect(await service.read(f.project.id,f.role.id)).toMatchObject({status:'unavailable',canStart:false,error:'launch-unsupported'});
  expect(await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'})).toMatchObject({status:'unavailable',canStart:false});expect(f.carrier.create).not.toHaveBeenCalled();
 }finally{await f.runtime.close()}
});
it('uses a fresh Runtime runId after restart only for the same owned process',async()=>{
 const f=await fixture();try{
  let currentLease={ref:{agentId:'codex',paneId:'%1',runId:'first',sessionId:'native-session'},signal:new AbortController().signal,process:{pid:100,startedAt:200,tty:'tty1'}};
  const currentRun=()=>currentLease;
  const deps={...f.deps,currentRun};const service=createProjectAgentLaunchService(deps);
  await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'});
  currentLease={...currentLease,ref:{...currentLease.ref,runId:'second'},signal:new AbortController().signal};
  expect((await createProjectAgentLaunchService(deps).read(f.project.id,f.role.id)).run?.runId).toBe('second');
  currentLease={...currentLease,process:{...currentLease.process,pid:101},signal:new AbortController().signal};
  expect(await service.read(f.project.id,f.role.id)).toMatchObject({status:'interrupted',canStart:false,error:'identity-mismatch'});
 }finally{await f.runtime.close()}
});
it('does not freeze a startup probe lease before the real native session is associated',async()=>{
 const f=await fixture();try{
  let ref:{agentId:string;paneId:string;runId:string;sessionId?:string}={agentId:'codex',paneId:'%1',runId:'probe'};
  let currentLease={ref,signal:new AbortController().signal,process:{pid:100,startedAt:200,tty:'tty1'}};
  const service=createProjectAgentLaunchService({...f.deps,currentRun:()=>currentLease});
  const readIntent=()=>JSON.parse(f.runtime.requireDatabase().prepare('SELECT record_json FROM project_agent_launches WHERE role_id = ?').get(f.role.id)!.record_json as string);
  expect(await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'})).toMatchObject({status:'starting',canStart:false});
  await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'b'});
  expect(readIntent().process).toBeUndefined();
  ref={...ref,runId:'native',sessionId:'native-session'};
  currentLease={ref,signal:new AbortController().signal,process:{...currentLease.process,pid:101}};
  expect(await service.read(f.project.id,f.role.id)).toMatchObject({status:'running',run:ref});
  expect(readIntent().process).toBeUndefined(); // GET remains read-only.
  expect(await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'c'})).toMatchObject({status:'running',run:ref});
  expect(readIntent().process.pid).toBe(101);expect(f.carrier.create).toHaveBeenCalledTimes(1);
  ref={...ref,runId:'replacement'};
  currentLease={ref,signal:new AbortController().signal,process:{...currentLease.process,pid:102}};
  expect(await service.read(f.project.id,f.role.id)).toMatchObject({status:'interrupted',error:'identity-mismatch',canStart:false});
 }finally{await f.runtime.close()}
});
it('allows retry for proven pre-create failures and keeps dead owned carriers inspectable',async()=>{
 const {AgentLaunchNotCreatedError}=await import('../src/agent-runtime/cliLaunch.js');const f=await fixture();try{
  f.carrier.create.mockRejectedValueOnce(new AgentLaunchNotCreatedError('cwd gone'));
  expect(await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'})).toMatchObject({status:'unavailable',canStart:true});
  const state=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'b'});expect(f.carrier.create).toHaveBeenCalledTimes(2);
  f.setObserved({kind:'owned',target:state.target,dead:true});expect(await f.service.read(f.project.id,f.role.id)).toMatchObject({status:'interrupted',canStart:true,target:state.target});
 }finally{await f.runtime.close()}
});
it('reads subscribed Agent carriers in one scan across projects and keeps each role paired with its observation',async()=>{
 const f=await fixture();try{
  const store=f.runtime.requireStore();
  const other=await store.createProject({name:'Other',rootPath:tmpHome('hm-other-')});
  const second=await store.createProjectAgent(f.project.id,{name:'Tester',agentId:'codex'});
  const third=await store.createProjectAgent(other.id,{name:'Reviewer',agentId:'codex'});
  for(const role of [f.role,second,third]) {
   f.setObserved({kind:'missing'});
   await f.service.start(role.projectId,role.id,{expectedVersion:1,requestId:role.id});
  }
  f.carrier.read.mockClear();
  f.carrier.readMany.mockImplementationOnce(async intents=>intents.map((intent:any)=>intent.roleId===second.id
   ? {kind:'mismatch'} : {kind:'owned',target:{sessionName:intent.sessionName,paneId:intent.roleId===third.id?'%3':'%1'}}));
  const ids=[f.project.id,other.id];
  expect(await f.service.roster([])).toEqual([]);
  const roster=await f.service.roster(ids);
  expect(f.carrier.readMany).toHaveBeenCalledWith(expect.any(Array));
  expect(f.carrier.readMany).toHaveBeenCalledTimes(1);
  expect(f.carrier.readMany.mock.calls[0]![0]).toHaveLength(3);
  expect(f.carrier.read).not.toHaveBeenCalled();
  expect(roster).toHaveLength(2);
  expect(roster.find(row=>row.paneId==='%3')?.projectAgent).toMatchObject({projectName:'Other',roleId:third.id});
  expect(roster.find(row=>row.paneId==='%1')?.projectAgent).toMatchObject({projectName:'Project',roleId:f.role.id});
  f.carrier.readMany.mockRejectedValueOnce(Error('unavailable'));
  expect(await f.service.roster(ids)).toEqual([]);
  expect(f.carrier.read).not.toHaveBeenCalled();
  const {readMany,...single}=f.carrier;
  expect(await createProjectAgentLaunchService({...f.deps,carrier:single}).roster([other.id])).toHaveLength(1);
  expect(f.carrier.read).toHaveBeenCalledTimes(1);
 }finally{await f.runtime.close()}
});
it('includes only owned carriers from subscribed projects in the shared inbox roster',async()=>{
 const f=await fixture();try{
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'});
  expect(await f.service.roster([])).toEqual([]);
  expect(await f.service.roster([f.project.id])).toEqual([{paneId:'%1',sessionName:expect.any(String),projectAgent:{projectId:f.project.id,roleId:f.role.id,projectName:'Project',roleName:'Builder'}}]);
  f.setObserved({kind:'mismatch'});expect(await f.service.roster([f.project.id])).toEqual([]);
 }finally{await f.runtime.close()}
});

it.each(['dead','missing'])('uses the saved role launch capability after the old carrier is %s',async(kind)=>{
 const f=await fixture();try{
  const service=createProjectAgentLaunchService({...f.deps,launchFor:id=>id==='codex'?f.deps.launchFor():null});
  const first=await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'});
  await f.runtime.requireStore().updateProjectAgent(f.project.id,f.role.id,{expectedVersion:1,agentId:'pi'});
  expect(await service.read(f.project.id,f.role.id)).toMatchObject({agentId:'codex',roleVersion:1});
  f.setObserved(kind==='dead'?{kind:'owned',target:first.target,dead:true}:{kind:'missing'});
  const stopped=await service.read(f.project.id,f.role.id);
  expect(stopped).toMatchObject({status:'unavailable',canStart:false,agentId:'pi',roleVersion:2,error:'launch-unsupported'});
  expect(stopped.target).toEqual(kind==='dead'?first.target:undefined);
  expect(await service.start(f.project.id,f.role.id,{expectedVersion:2,requestId:'b'})).toMatchObject({canStart:false,error:'launch-unsupported'});
  expect(f.carrier.create).toHaveBeenCalledTimes(1);
 }finally{await f.runtime.close()}
});

it('resolves push presentation only from a currently verified owned role',async()=>{
 const f=await fixture();try{
  expect(await f.service.notificationLocation('%external','ordinary')).toBeUndefined();
  const started=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'});
  expect(await f.service.notificationLocation('%1',started.target!.sessionName)).toEqual({projectId:f.project.id,roleId:f.role.id,projectName:'Project',roleName:'Builder'});
  f.setObserved({kind:'mismatch'});expect(await f.service.notificationLocation('%1',started.target!.sessionName)).toBeNull();
 }finally{await f.runtime.close()}
});

it('classifies notifications by exact carrier session, ignoring stale reused pane IDs',async()=>{
 const f=await fixture();try{
  const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'a'});
  f.setObserved({kind:'mismatch'});
  expect(await f.service.notificationLocation('%1','ordinary')).toBeUndefined();
  expect(await f.service.notificationLocation('%1',first.target!.sessionName)).toBeNull();
  const secondRole=await f.runtime.requireStore().createProjectAgent(f.project.id,{name:'Reviewer',agentId:'codex'});
  const second=await f.service.start(f.project.id,secondRole.id,{expectedVersion:1,requestId:'b'});
  expect(second.target!.paneId).toBe(first.target!.paneId);
  expect(await f.service.notificationLocation('%1',second.target!.sessionName)).toEqual({projectId:f.project.id,roleId:secondRole.id,projectName:'Project',roleName:'Reviewer'});
 }finally{await f.runtime.close()}
});

it('ignores legacy project instructions for new sessions and keeps same-request idempotency',async()=>{
 const f=await fixture();try{
  f.runtime.requireDatabase().prepare('UPDATE projects SET instructions = ? WHERE id = ?').run('  Global\nRules  ',f.project.id);
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'new'});
  expect(f.prepare).toHaveBeenCalledWith({cwd:f.project.rootPath,instructions:'Builder\n\nKeep "quotes"\n职责'},expect.any(AbortSignal));
  const intent=JSON.parse(String(f.runtime.requireDatabase().prepare('SELECT record_json FROM project_agent_launches').get()!.record_json));expect(intent.instructions).toBe('Builder\n\nKeep "quotes"\n职责');
  await f.runtime.requireStore().updateProject(f.project.id,{description:'Next',expectedVersion:1});
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'new'});expect(f.carrier.create).toHaveBeenCalledTimes(1);expect(f.prepare).toHaveBeenCalledTimes(1);
 }finally{await f.runtime.close()}
});
it.each(['reconcile','prepare','carrier'])('refuses a new launch when project config changes during %s',async stage=>{
 const f=await fixture();try{
  const change=()=>f.runtime.requireStore().updateProject(f.project.id,{name:'Changed',expectedVersion:1});
  if(stage==='reconcile'){
   await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'previous'});f.prepare.mockClear();f.carrier.create.mockClear();f.setObserved({kind:'missing'});
   f.carrier.read.mockImplementationOnce(async()=>{await change();return {kind:'missing'}});
  }else if(stage==='prepare')f.prepare.mockImplementationOnce(async()=>{await change();return {executable:'/runner',args:[]}});
  else f.carrier.create.mockImplementationOnce(async(_intent,_prepared,validate)=>{await change();await validate!();throw new Error('must not create')});
  await expect(f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'new'})).rejects.toMatchObject({code:'VERSION_CONFLICT'});
  if(stage!=='carrier')expect(f.carrier.create).not.toHaveBeenCalled();if(stage==='reconcile')expect(f.prepare).not.toHaveBeenCalled();
 }finally{await f.runtime.close()}
});
it('resumes a trusted session with frozen legacy instructions after project and role edits',async()=>{
 const f=await fixture();try{
  let lease:any={ref:{agentId:'codex',paneId:'%1',runId:'run',sessionId:'native'},signal:new AbortController().signal,process:{pid:1,startedAt:1,tty:'tty'}};
  const prepareResume=vi.fn(async()=>({executable:'/resume',args:[]}));
  const service=createProjectAgentLaunchService({...f.deps,currentRun:()=>lease,launchFor:agentId=>agentId==='codex'?{apiVersion:1,prepare:f.prepare,prepareResume}:null});
  const first=await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  const db=f.runtime.requireDatabase();
  const legacyInstructions='Original global\n\nBuilder\n\nKeep "quotes"\n职责';
  db.prepare("UPDATE project_agent_launches SET record_json = json_set(record_json, '$.instructions', ?, '$.nativeSession.instructions', ?) WHERE role_id = ?")
   .run(legacyInstructions,legacyInstructions,f.role.id);
  await f.runtime.requireStore().updateProject(f.project.id,{description:'Replacement',expectedVersion:1});
  await f.runtime.requireStore().updateProjectAgent(f.project.id,f.role.id,{name:'Other',agentId:'pi',responsibilities:'Other duty',expectedVersion:1});
  lease=null;f.setObserved({kind:'missing'});
  await service.start(f.project.id,f.role.id,{expectedVersion:2,requestId:'resume',mode:'resume',expectedOperationId:first.operationId});
  expect(prepareResume).toHaveBeenCalledWith({cwd:f.project.rootPath,instructions:legacyInstructions,sessionId:'native'},expect.any(AbortSignal));
 }finally{await f.runtime.close()}
});

describe('stop a project Agent while keeping its conversation',()=>{
 async function running(){
  const f=await fixture();
  let lease={ref:{agentId:'codex',paneId:'%1',runId:'run-one',sessionId:'thread-one'},signal:new AbortController().signal,
   process:{pid:2147483647,startedAt:123,tty:'tty-a'}};
  const prepareResume=vi.fn(async()=>({executable:'/resume',args:[]}));
  const verifyForegroundProcess=vi.fn(async()=>true);
  const verifyStopRecovery=vi.fn(async()=>{});
  const resolveAdoptionCwd=vi.fn(async()=>join(f.project.rootPath,'健康-JDQ'));
  const release=vi.fn();
  const conversation={pauseSessionDelivery:vi.fn(async()=>release)};
  const deps={...f.deps,conversation,verifyForegroundProcess,currentRun:()=>lease,launchFor:()=>({...f.deps.launchFor(),prepareResume,verifyStopRecovery,resolveAdoptionCwd})};
  const service=createProjectAgentLaunchService(deps);
  const state=await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'initial'});
  const choice={expectedVersion:1,expectedOperationId:state.operationId,expectedRunId:lease.ref.runId};
  const stop=()=>service.stop(f.project.id,f.role.id,choice);
  const restart=(requestId='restart')=>service.restart(f.project.id,f.role.id,{...choice,requestId});
  const read=()=>service.read(f.project.id,f.role.id);
  return {...f,service,deps,state,choice,stop,restart,read,prepareResume,verifyForegroundProcess,verifyStopRecovery,resolveAdoptionCwd,release,
   replace:(sessionId='thread-new')=>{lease={...lease,ref:{...lease.ref,runId:'run-new',sessionId}}}};
 }
 it('keeps a legacy adoption running on a failed handoff and verifies the corrected directory before restart',async()=>{
  const f=await running();try{
   const db=f.runtime.requireDatabase();
   db.prepare("UPDATE project_agent_launches SET record_json=json_set(record_json,'$.nativeInstructions',json('true'),'$.cwd','/wrong','$.nativeSession.cwd','/wrong')").run();
   const record=()=>db.prepare('SELECT record_json FROM project_agent_launches').get()!.record_json;
   const before=record();
   f.resolveAdoptionCwd.mockRejectedValueOnce(new Error('unknown'));
   await expect(f.stop()).rejects.toMatchObject({code:'PROJECT_AGENT_RECOVERY_UNVERIFIED'});
   expect(record()).toBe(before);
   expect(f.carrier.destroy).not.toHaveBeenCalled();
   f.carrier.destroy.mockImplementation(async(_intent,check)=>{
    await check();f.setObserved({kind:'missing'});return {kind:'missing'};
   });
   await f.restart();
   const cwd=join(f.project.rootPath,'健康-JDQ');
   expect(f.resolveAdoptionCwd).toHaveBeenCalledTimes(2);
   expect(f.verifyStopRecovery).toHaveBeenCalledWith({cwd,sessionId:'thread-one'},expect.any(AbortSignal),f.carrier.readLaunchEnvironment);
   expect(f.prepareResume).toHaveBeenCalledWith({cwd,sessionId:'thread-one',instructions:''},expect.any(AbortSignal));
  }finally{await f.runtime.close()}
 });
 it('restarts once under the same role lock, even when tmux reuses the old pane number',async()=>{
  const f=await running();try{
   const lock=vi.spyOn(f.deps.lock,'withLock');
   f.carrier.destroy.mockImplementation(async(_intent,before)=>{
    expect(f.deps.conversation.pauseSessionDelivery).toHaveBeenCalledWith({agentId:'codex',sessionId:'thread-one'});
    expect(f.release).not.toHaveBeenCalled();
    await before();f.setObserved({kind:'missing'});return {kind:'missing'};
   });
   const state=await f.restart();
   expect(f.release).toHaveBeenCalledTimes(1);
   expect(f.release.mock.invocationCallOrder[0]).toBeGreaterThan(f.carrier.create.mock.invocationCallOrder[1]!);
   expect(lock).toHaveBeenCalledTimes(1);
   expect(state.operationId).not.toBe(f.choice.expectedOperationId);
   expect(state.status).toBe('starting');
   expect(state.run).toBeUndefined();
   expect(f.prepareResume).toHaveBeenCalledWith({cwd:f.project.rootPath,instructions:'Builder\n\nKeep "quotes"\n职责',sessionId:'thread-one'},expect.any(AbortSignal));
   expect(f.prepare).toHaveBeenCalledTimes(1);
   expect((await f.restart()).operationId).toBe(state.operationId);
   await expect(f.restart('other')).rejects.toMatchObject({code:'VERSION_CONFLICT'});
   expect(f.carrier.destroy).toHaveBeenCalledTimes(1);
   expect(f.carrier.create).toHaveBeenCalledTimes(2);
   f.replace();
   expect(await f.read()).toMatchObject({status:'interrupted',error:'identity-mismatch'});
   f.replace('thread-one');
   await f.service.rememberSession(f.deps.currentRun(),new AbortController().signal);
   expect(await f.read()).toMatchObject({status:'running',canStop:true,run:{sessionId:'thread-one',runId:'run-new'}});
  }finally{await f.runtime.close()}
 });
 it('leaves the saved session recoverable when the previous runner has not exited',async()=>{
  const f=await running();try{
   f.setObserved({kind:'owned',target:{...f.state.target,runnerPid:process.pid}});
   f.carrier.destroy.mockImplementation(async(_intent,before)=>{
    await before();f.setObserved({kind:'missing'});return {kind:'missing'};
   });
   await expect(f.restart()).rejects.toMatchObject({code:'PROJECT_AGENT_STOP_UNCONFIRMED'});
   expect(f.release).toHaveBeenCalledTimes(1);
   expect(f.prepareResume).not.toHaveBeenCalled();
   expect((await f.read()).canResume).toBe(true);
  }finally{await f.runtime.close()}
 });
 it('never stops on a request collision, unverified history, or stale run and never launches on unknown stop',async()=>{
  const f=await running();try{
   await expect(f.restart('initial')).rejects.toMatchObject({status:409});
   f.verifyStopRecovery.mockRejectedValueOnce(new Error('missing'));
   await expect(f.restart()).rejects.toMatchObject({code:'PROJECT_AGENT_RECOVERY_UNVERIFIED'});
   expect(f.deps.conversation.pauseSessionDelivery.mock.invocationCallOrder[0]).toBeLessThan(f.verifyStopRecovery.mock.invocationCallOrder[0]!);
   expect(f.release.mock.invocationCallOrder[0]).toBeGreaterThan(f.verifyStopRecovery.mock.invocationCallOrder[0]!);
   expect(f.release).toHaveBeenCalledTimes(1);
   expect(f.carrier.destroy).not.toHaveBeenCalled();
   await expect(f.restart()).rejects.toMatchObject({code:'PROJECT_AGENT_STOP_UNCONFIRMED'});
   f.replace();
   await expect(f.restart()).rejects.toMatchObject({status:409});
   expect(f.carrier.destroy).toHaveBeenCalledTimes(1);
   expect(f.prepareResume).not.toHaveBeenCalled();
  }finally{await f.runtime.close()}
 });
 it('keeps the original session recoverable when the resume preparation fails',async()=>{
  const f=await running();try{
   f.carrier.destroy.mockImplementation(async(_intent,before)=>{
    await before();f.setObserved({kind:'missing'});return {kind:'missing'};
   });
   f.prepareResume.mockRejectedValueOnce(new Error('offline'));
   const state=await f.restart();
   expect(state).toMatchObject({status:'unavailable',canResume:true});
   const recovered=createProjectAgentLaunchService(f.deps);
   expect((await recovered.read(f.project.id,f.role.id)).canResume).toBe(true);
   await recovered.start(f.project.id,f.role.id,{mode:'resume',expectedOperationId:state.operationId,expectedVersion:1,requestId:'retry'});
   expect(f.prepareResume).toHaveBeenLastCalledWith(expect.objectContaining({sessionId:'thread-one'}),expect.any(AbortSignal));
   expect(f.prepare).toHaveBeenCalledTimes(1);
  }finally{await f.runtime.close()}
 });
 it('does not launch after authorization is revoked during restart',async()=>{
  const f=await running();try{
   let authorized=true;
   f.carrier.destroy.mockImplementation(async(_intent,before)=>{
    await before();f.setObserved({kind:'missing'});return {kind:'missing'};
   });
   f.prepareResume.mockImplementationOnce(async()=>{authorized=false;return {executable:'/resume',args:[]}});
   await expect(withRequestAuthority(()=>{if(!authorized)throw Error('revoked')},()=>f.restart())).rejects.toThrow('revoked');
   expect(f.release).toHaveBeenCalledTimes(1);
   expect(f.carrier.create).toHaveBeenCalledTimes(1);
   expect((await f.read()).canResume).toBe(true);
  }finally{await f.runtime.close()}
 });
 it('stops the chosen managed run once, retains its exact session and rejects the old choice after restore',async()=>{
  const f=await running();try{
   expect((await f.read()).canStop).toBe(true);
   f.deps.carrier.destroy.mockImplementation(async(_intent:any,before:()=>Promise<void>)=>{
    await before();f.setObserved({kind:'missing'});return {kind:'missing' as const};
   });
   const state=await f.stop();
   expect(state).toMatchObject({canStart:true,canResume:true,operationId:f.choice.expectedOperationId});
   expect(state.target).toBeUndefined();expect(state.run).toBeUndefined();
   expect(await f.runtime.requireStore().getProjectAgent(f.project.id,f.role.id)).toEqual(f.role);
   await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'resume',mode:'resume',expectedOperationId:state.operationId});
   expect(f.prepareResume).toHaveBeenCalledWith({sessionId:'thread-one',cwd:f.project.rootPath,instructions:'Builder\n\nKeep "quotes"\n职责'},expect.any(AbortSignal));
   await expect(f.stop()).rejects.toMatchObject({code:'VERSION_CONFLICT'});
   expect(f.deps.carrier.destroy).toHaveBeenCalledTimes(1);
  }finally{await f.runtime.close()}
 });
 it('retains the verified outcome time after an explicit stop following terminal activity',async()=>{
  const f=await running();try{
   const activityAt=1712345678000;
   f.setObserved({kind:'owned',target:f.state.target,activityAt});
   f.deps.carrier.destroy.mockImplementation(async(_intent:any,before:()=>Promise<void>)=>{
    await before();f.setObserved({kind:'missing'});return {kind:'missing' as const};
   });
   const sourceOccurredAt=activityAt-2_000;
   const readInbox=vi.fn(()=>({ready:true,state:'done' as const,sourceOccurredAt}));
   await f.service.stop(f.project.id,f.role.id,f.choice,readInbox);
   expect(readInbox).toHaveBeenCalledWith(expect.objectContaining({runId:f.choice.expectedRunId}));
   expect(await createProjectAgentLaunchService(f.deps).resourceStatuses(f.project.id)).toEqual({
    [f.role.id]:{status:'stopped',activityAt:sourceOccurredAt},
   });
  }finally{await f.runtime.close()}
 });
 it('withholds stop for a provider without resume and for an unrecorded replacement association',async()=>{
  const f=await running();try{
   const unsupported=createProjectAgentLaunchService({...f.deps,launchFor:()=>({apiVersion:1,prepare:f.prepare})});
   expect((await unsupported.read(f.project.id,f.role.id)).canStop).not.toBe(true);
   await expect(unsupported.stop(f.project.id,f.role.id,f.choice)).rejects.toMatchObject({status:409});
   f.replace();
   expect((await f.read()).canStop).not.toBe(true);
   await expect(f.stop()).rejects.toMatchObject({status:409});
   expect(f.carrier.destroy).not.toHaveBeenCalled();
  }finally{await f.runtime.close()}
 });
 it.each(['foreground','lease','revoked'])('rechecks %s immediately before destroying the carrier',async(boundary)=>{
  const f=await running();try{
   let dispatched=false,authorized=true;
   f.carrier.destroy.mockImplementation(async(_intent:any,before:()=>Promise<void>)=>{
    if(boundary==='foreground')f.verifyForegroundProcess.mockResolvedValueOnce(false);
    if(boundary==='lease')f.verifyForegroundProcess.mockImplementationOnce(async()=>{f.replace();return true});
    if(boundary==='revoked')authorized=false;
    await before();dispatched=true;return {kind:'unknown' as const};
   });
   await expect(withRequestAuthority(()=>{if(!authorized)throw Error('revoked')},f.stop)).rejects.toThrow();
   expect(f.carrier.destroy).toHaveBeenCalledTimes(1);expect(dispatched).toBe(false);
  }finally{await f.runtime.close()}
 });
 it('keeps the live process when its native history cannot be independently reopened',async()=>{
  const f=await running();try{
   await f.read();expect(f.verifyStopRecovery).not.toHaveBeenCalled();
   f.verifyStopRecovery.mockRejectedValueOnce(new Error('rollout unavailable'));
   await expect(f.stop()).rejects.toMatchObject({code:'PROJECT_AGENT_RECOVERY_UNVERIFIED'});
   expect(f.verifyStopRecovery).toHaveBeenCalledWith({cwd:f.project.rootPath,sessionId:'thread-one'},expect.any(AbortSignal),f.carrier.readLaunchEnvironment);
   expect(f.carrier.destroy).not.toHaveBeenCalled();
  }finally{await f.runtime.close()}
 });
 it('protects a pending task message before running the native stop probe',async()=>{
  const f=await running();try{
   const task=await f.runtime.requireStore().createProjectTask(f.project.id,{title:'Task',description:'Send once',type:'task',assigneeRoleId:f.role.id});
   f.runtime.requireDatabase().prepare("INSERT INTO project_task_executions(id,task_id,project_id,role_id,request_id,phase,record_json) VALUES('exec',?,?,?,'req','queued','{}')")
    .run(task.id,f.project.id,f.role.id);
   await expect(f.stop()).rejects.toMatchObject({code:'TASK_TRANSITION_INVALID'});
   await expect(f.service.remove(f.project.id,f.role.id,{expectedVersion:1,configOnly:true})).rejects.toMatchObject({code:'TASK_TRANSITION_INVALID'});
   expect(f.verifyStopRecovery).not.toHaveBeenCalled();expect(f.carrier.destroy).not.toHaveBeenCalled();
  }finally{await f.runtime.close()}
 });
 it('keeps an inconclusive stop retryable without replacing the carrier',async()=>{
  const f=await running();try{
   await expect(f.stop()).rejects.toMatchObject({code:'PROJECT_AGENT_STOP_UNCONFIRMED'});
   expect((await f.read()).run?.runId).toBe('run-one');
   expect(f.carrier.create).toHaveBeenCalledTimes(1);
  }finally{await f.runtime.close()}
 });
});

describe('project process handoff after rediscovery', () => {
 it.each(['saved','lost','wrong-thread','not-resume','changed-carrier','cancelled','unverified','adopted','revoked-before-lock','changed-operation'])(
  'checks the old process and current owner before rebinding (%s)', async variant => {
   const f=await fixture();
   try {
    const process={pid:14508,startedAt:1797224632000,tty:'/dev/ttys028'};
    const ref={agentId:'codex',paneId:'%1',runId:'first',sessionId:'thread'};
    let lease={ref,process,signal:new AbortController().signal};
    const abort=new AbortController();
    const verifyProcessHandoff=vi.fn(async()=>{
     if(variant==='changed-operation')db.prepare("UPDATE project_agent_launches SET operation_id='other',record_json=json_set(record_json,'$.operationId','other')").run();
     if(variant==='changed-carrier')f.setObserved({kind:'mismatch'});
     if(variant==='cancelled')abort.abort();
     return variant!=='unverified';
    });
    const service=createProjectAgentLaunchService({...f.deps,currentRun:()=>lease,
     verifyForegroundProcess:async()=>true,
     launchFor:()=>({apiVersion:1,prepare:f.prepare,prepareResume:f.prepare,verifyStopRecovery:async()=>{},verifyProcessHandoff})});
    const state=await service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
    const db=f.runtime.requireDatabase();
    const record=()=>JSON.parse(String(db.prepare('SELECT record_json FROM project_agent_launches').get()!.record_json));
    const intent=record();
    expect(intent.nativeSession.sessionId).toBe('thread');
    intent.target.runnerPid=14475;
    intent.mode=variant==='not-resume'?'new':'resume';
    if(variant==='adopted')intent.adoption={operationId:intent.operationId};
    if(variant==='lost'||variant==='not-resume')delete intent.nativeSession;
    db.prepare('UPDATE project_agent_launches SET record_json=?').run(JSON.stringify(intent));
    f.setObserved({kind:'owned',target:intent.target,paneTty:process.tty});
    lease={...lease,ref:{...ref,runId:'second',sessionId:variant==='wrong-thread'?'other':'thread'},process:{...process,pid:14513}};
    const read=()=>service.read(f.project.id,f.role.id);
    expect(await read()).toMatchObject({status:'interrupted',error:'identity-mismatch'});
    expect(record()).toEqual(intent);
    if(variant==='revoked-before-lock')f.deps.lock.withLock=async(_owner,fn)=>{
     db.prepare("UPDATE project_agent_launches SET record_json=json_remove(record_json,'$.nativeSession')").run();
     return fn();
    };
    if(variant==='unverified')f.carrier.read.mockResolvedValueOnce({kind:'unknown'});
    const attempt=service.rememberSession(lease,abort.signal);
    if(variant==='unverified')await expect(attempt).rejects.toThrow('Cannot verify project process handoff');
    else await attempt;
    if(variant==='saved'||variant==='lost'){
     expect(record()).toMatchObject({process:lease.process,nativeSession:{runId:'second',sessionId:'thread',operationId:state.operationId}});
     expect(await read()).toMatchObject({status:'running',canStop:true});
     await service.rememberSession(lease,abort.signal);
     expect(verifyProcessHandoff).toHaveBeenCalledOnce();
    }else{
     expect(record().process).toEqual(process);
     if(variant==='wrong-thread'||variant==='revoked-before-lock')expect(record().nativeSession).toBeUndefined();
     if(variant==='revoked-before-lock')expect(verifyProcessHandoff).not.toHaveBeenCalled();
     expect(await read()).not.toMatchObject({status:'running'});
     if(variant==='unverified'){
      f.setObserved({kind:'missing'});
      expect(await read()).toMatchObject({canResume:false});
     }
    }
   }finally{await f.runtime.close()}
  });
});
