import { describe, it, expect, vi } from 'vitest';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import { createProjectAgentLaunchService } from '../src/projectTask/agentLaunch.js';
import { tmpHome } from './tmphome.js';
import { withRequestAuthority } from '../src/requestAuthority.js';
async function fixture() {
 const home=tmpHome('hm-launch-'); const runtime=await createProjectTaskRuntime({home});
 const project=await runtime.requireStore().createProject({name:'Project',rootPath:home});
 const role=await runtime.requireStore().createProjectAgent(project.id,{name:'Builder',agentId:'codex',responsibilities:'Keep "quotes"\n职责'});
 let observed:any={kind:'missing'};
 const carrier={destroy:vi.fn(async()=>({kind:'unknown' as const})),read:vi.fn(async()=>observed),create:vi.fn(async(intent:any)=>{observed={kind:'owned',target:{epoch:'epoch',sessionId:'$1',sessionName:intent.sessionName,windowId:'@1',paneId:'%1'}};return observed;})};
 const prepare=vi.fn(async()=>({executable:'/fixed/runner',args:['arg']}));
 const deps={runtime,carrier,lock:{withLock:async(_owner:any,fn:any)=>fn()},launchFor:()=>({apiVersion:1 as const,prepare}),currentRun:()=>null};
 return {runtime,project,role,carrier,prepare,deps,setObserved:(value:any)=>{observed=value},service:createProjectAgentLaunchService(deps)};
}
describe('project Agent launch',()=>{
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
