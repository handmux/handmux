import { expect, it, vi } from 'vitest';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import { createProjectAgentLaunchService } from '../src/projectTask/agentLaunch.js';
import { createOwnedAgentTmux } from '../src/agent-runtime/ownedTmux.js';
import { withRequestAuthority } from '../src/requestAuthority.js';
import { tmpHome } from './tmphome.js';

async function fixture(nativeSession = true) {
 const home=tmpHome('hm-epoch-recovery-');const runtime=await createProjectTaskRuntime({home});
 const project=await runtime.requireStore().createProject({name:'Project',rootPath:home});
 const role=await runtime.requireStore().createProjectAgent(project.id,{name:'Builder',agentId:'codex',responsibilities:'Original duty'});
 let rows='',epoch='12:100',creations=0,dead=false,lockWait:Promise<void>|undefined;
 let lease:any=nativeSession?{ref:{agentId:'codex',paneId:'%1',runId:'original-run',sessionId:'trusted-native'},signal:new AbortController().signal,process:{pid:100,startedAt:200,tty:'tty1'}}:null;
 const run=vi.fn(async(args:string[])=>{
  if(args[0]==='list-panes')return rows;
  if(args[0]!=='new-session')throw Error(`Unexpected mutation: ${args[0]}`);
  creations++;
  const env=args.filter((value,index)=>args[index-1]==='-e');
  const marker=(name:string)=>env.find(value=>value.startsWith(`${name}=`))!.slice(name.length+1);
  const name=args[args.indexOf('-s')+1]!;
  rows=[...epoch.split(':'),`$${creations}`,name,`@${creations}`,`%${creations}`,dead?'1':'0',String(creations*20),'1','1','0',marker('HANDMUX_PROJECT_OWNER'),marker('HANDMUX_PROJECT_ROLE'),marker('HANDMUX_PROJECT_OPERATION')].join('|');
  return '';
 });
 const prepare=vi.fn(async()=>({executable:'/fixed/runner',args:['new']}));
 const prepareResume=vi.fn(async()=>({executable:'/fixed/runner',args:['resume']}));
 const service=createProjectAgentLaunchService({runtime,carrier:createOwnedAgentTmux(run),lock:{withLock:async(_owner,fn)=>{await lockWait;return fn()}},
  launchFor:id=>id==='codex'?{apiVersion:1,prepare,prepareResume}:null,currentRun:pane=>lease?.ref.paneId===pane?lease:null});
 const record=()=>JSON.parse(String(runtime.requireDatabase().prepare('SELECT record_json FROM project_agent_launches WHERE role_id=?').get(role.id)!.record_json));
 return {runtime,project,role,run,prepare,prepareResume,service,record,rows:()=>rows,
  createDead:(value=true)=>{dead=value;},
  forgetProcess:()=>{const intent=record();delete intent.process;runtime.requireDatabase().prepare('UPDATE project_agent_launches SET record_json=? WHERE role_id=?').run(JSON.stringify(intent),role.id);},
  associate:(sessionId:string,process={pid:100,startedAt:200,tty:'tty1'},paneId='%1')=>{
   lease={ref:{agentId:'codex',paneId,runId:`run-${sessionId}`,sessionId},signal:new AbortController().signal,process};return lease;
  },
  holdLock:()=>{let release!:()=>void;lockWait=new Promise<void>(resolve=>{release=resolve});return()=>{lockWait=undefined;release()};},
  replace:(value='30|200|$1|unrelated|@1|%1|0|20|1|1|0|other|other-role|other-operation',nextEpoch='30:200')=>{epoch=nextEpoch;rows=value;lease=null;}};
}

it('restores only the trusted native session in a new owned carrier after the old epoch disappears',async()=>{
 const f=await fixture();try{
  const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  expect(first.status).toBe('running');const original=f.record();
  await f.runtime.requireStore().updateProjectAgent(f.project.id,f.role.id,{expectedVersion:1,name:'Changed',responsibilities:'Replacement duty',agentId:'pi'});
  f.replace();
  const stopped=await f.service.read(f.project.id,f.role.id);
  expect(stopped).toMatchObject({status:'unavailable',canStart:false,canResume:true,error:'launch-unsupported'});
  expect(stopped.target).toBeUndefined();expect(stopped.run).toBeUndefined();expect(f.record()).toEqual(original);
  const resumed=await f.service.start(f.project.id,f.role.id,{expectedVersion:2,requestId:'restore',mode:'resume',expectedOperationId:first.operationId});
  expect(resumed.status).toBe('starting');expect(resumed.operationId).not.toBe(first.operationId);
  expect(resumed.target).toMatchObject({epoch:'30:200',sessionId:'$2',paneId:'%2'});
  const current=f.record();expect(current.ownerToken).not.toBe(original.ownerToken);expect(current.sessionName).not.toBe(original.sessionName);
  expect(current.expectedSession).toEqual({agentId:'codex',sessionId:'trusted-native'});
  expect(f.prepareResume).toHaveBeenCalledWith({cwd:f.project.rootPath,instructions:'Builder\n\nOriginal duty',sessionId:'trusted-native'},expect.any(AbortSignal));
  expect(f.prepare).toHaveBeenCalledTimes(1);
  const writes=f.run.mock.calls.map(([args])=>args).filter(args=>args[0]!=='list-panes');
  expect(writes).toHaveLength(2);expect(writes.every(args=>args[0]==='new-session')).toBe(true);
  expect(writes[1]).toContain(`HANDMUX_PROJECT_OWNER=${current.ownerToken}`);
  expect(writes[1]).toContain(`HANDMUX_PROJECT_OPERATION=${current.operationId}`);
  expect(writes[1]?.slice(-2)).toEqual(['/fixed/runner','resume']);
 }finally{await f.runtime.close()}
});

it('resumes the saved conversation in a fresh carrier when tmux 3.8 clears the dead pane PID',async()=>{
 const f=await fixture();try{
  const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  const original=f.record();
  f.replace(f.rows().replace('|0|20|','|1||'),'12:100');
  expect(await f.service.read(f.project.id,f.role.id)).toMatchObject({
   status:'interrupted',carrierDead:true,canResume:true,target:first.target,
  });
  expect(f.record()).toEqual(original);
  const resumed=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'resume',mode:'resume',expectedOperationId:first.operationId});
  expect(resumed).toMatchObject({status:'starting',target:{paneId:'%2'}});
  expect(f.prepareResume).toHaveBeenCalledWith(expect.objectContaining({sessionId:'trusted-native'}),expect.any(AbortSignal));
  expect(f.run.mock.calls.map(([args])=>args[0]).filter(command=>command!=='list-panes')).toEqual(['new-session','new-session']);
 }finally{await f.runtime.close()}
});

it.each(['new','delete','resume'] as const)('pins the first owned dead carrier and permits %s after an epoch change',async(action)=>{
 const f=await fixture(action==='resume');try{
  if(action==='resume'){
   await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'trusted'});
   f.replace();
  }
  f.createDead();
  const input={expectedVersion:1,requestId:'dead'};
  const first=await f.service.start(f.project.id,f.role.id,input);
  expect(first).toMatchObject({status:'interrupted',carrierDead:true});
  expect(f.record()).toMatchObject({phase:'observed',target:first.target});
  f.replace('50|300|$1|unrelated|@1|%1|0|20|1|1|0|other|other-role|other-operation','50:300');
  expect(await f.service.read(f.project.id,f.role.id)).toMatchObject({status:'interrupted',canStart:true,canResume:action==='resume'});
  const writes=()=>f.run.mock.calls.map(([args])=>args[0]).filter(command=>command!=='list-panes');
  if(action==='delete'){
   await f.service.remove(f.project.id,f.role.id,{expectedVersion:1});
   expect(await f.runtime.requireStore().listProjectAgents(f.project.id)).toEqual([]);
   expect(writes()).toEqual(['new-session']);
  }else{
   expect((await f.service.start(f.project.id,f.role.id,input)).operationId).toBe(first.operationId);
   f.createDead(false);
   const next=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'next',
    ...(action==='resume'?{mode:'resume',expectedOperationId:first.operationId}:{mode:'new'})});
   expect(next.operationId).not.toBe(first.operationId);
   expect(next.target?.epoch).toBe('50:300');
   expect(writes()).toEqual(action==='resume'?['new-session','new-session','new-session']:['new-session','new-session']);
   if(action==='resume')expect(f.prepareResume).toHaveBeenCalledWith(expect.objectContaining({sessionId:'trusted-native'}),expect.any(AbortSignal));
  }
 }finally{await f.runtime.close()}
});

it.each([false,true])('keeps the dead target returned by create when reconciliation races a restart (read fails: %s)',async(readFails)=>{
 const f=await fixture(false);try{
  f.createDead();
  let reads=0;
  const readTmux=f.run.getMockImplementation()!;
  f.run.mockImplementation(async(args)=>{
   if(args[0]==='list-panes' && ++reads===2){
    f.replace();
    if(readFails)throw Error('tmux read unavailable');
   }
   return readTmux(args);
  });
  const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'dead'});
  expect(first.status).toBe(readFails?'unavailable':'interrupted');
  expect(first.target).toBeUndefined();
  expect(f.record()).toMatchObject({phase:'observed',target:{epoch:'12:100',paneId:'%1'}});
  expect(await f.service.read(f.project.id,f.role.id)).toMatchObject({status:'interrupted',canStart:true});
  f.createDead(false);
  const next=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'next'});
  expect(next.target?.epoch).toBe('30:200');
  expect(f.run.mock.calls.map(([args])=>args[0]).filter(command=>command!=='list-panes')).toEqual(['new-session','new-session']);
 }finally{await f.runtime.close()}
});

it.each(['new epoch','no server'])('can delete a live creation lost during reconciliation (%s)',async(restart)=>{
 const f=await fixture();try{
  const readTmux=f.run.getMockImplementation()!;
  let reads=0;
  f.run.mockImplementation(async args=>{
   if(args[0]==='list-panes' && ++reads>=2){
    f.replace();
    if(restart==='no server')throw Error('error connecting to /tmp/tmux-test/default (No such file or directory)');
   }
   return readTmux(args);
  });
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  await f.service.remove(f.project.id,f.role.id,{expectedVersion:1});
  expect(await f.runtime.requireStore().listProjectAgents(f.project.id)).toEqual([]);
  expect(f.run.mock.calls.map(([args])=>args[0]).filter(command=>command!=='list-panes')).toEqual(['new-session']);
 }finally{await f.runtime.close()}
});

it('leaves a first dead observation read-only on GET and after write authority is revoked',async()=>{
 const f=await fixture(false);try{
  f.createDead();
  const readTmux=f.run.getMockImplementation()!;
  f.run.mockImplementation(async(args)=>{if(args[0]==='list-panes')throw Error('read unavailable');return readTmux(args);});
  const input={expectedVersion:1,requestId:'dead'};
  const first=await f.service.start(f.project.id,f.role.id,input);
  expect(first.status).toBe('unavailable');
  const original=f.record();expect(original.target).toBeUndefined();
  f.run.mockImplementation(readTmux);
  const state=await f.service.read(f.project.id,f.role.id);
  expect(state).toMatchObject({status:'interrupted',carrierDead:true});
  expect(f.record()).toEqual(original);
  let authorized=true;
  f.run.mockImplementationOnce(async(args)=>{authorized=false;return readTmux(args);});
  await expect(withRequestAuthority(()=>{if(!authorized)throw Error('revoked');},()=>f.service.start(f.project.id,f.role.id,input))).rejects.toThrow('revoked');
  expect(f.record()).toEqual(original);
  expect(await f.service.start(f.project.id,f.role.id,input)).toEqual(state);
  expect(f.record()).toMatchObject({phase:'observed',target:state.target});
 }finally{await f.runtime.close()}
});

it('offers only a new conversation when the old epoch disappears without a trusted native ID',async()=>{
 const f=await fixture(false);try{
  const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});f.replace();
  expect(await f.service.read(f.project.id,f.role.id)).toMatchObject({status:'interrupted',canStart:true,canResume:false});
  const refused=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'resume',mode:'resume',expectedOperationId:first.operationId});
  expect(refused.operationId).toBe(first.operationId);expect(f.prepareResume).not.toHaveBeenCalled();
  const next=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'new'});
  expect(next.operationId).not.toBe(first.operationId);expect(next.target).toMatchObject({epoch:'30:200',paneId:'%2'});
  expect(f.record().nativeSession).toBeUndefined();expect(f.prepare).toHaveBeenCalledTimes(2);
 }finally{await f.runtime.close()}
});

it.each([
 ['same epoch reused identity','12|100|$1|unrelated|@1|%1|0|20|1|1|0|other|other-role|other-operation'],
 ['new epoch same name',null],
 ['unknown epoch','invalid|200|$9|unrelated|@9|%9|0|90|1|1|0|other|other-role|other-operation'],
])('does not restore or create through %s',async(_label,rows)=>{
 const f=await fixture();try{
  const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});const original=f.record();
  f.replace(rows??`30|200|$9|${original.sessionName}|@9|%9|0|90|1|1|0|${original.ownerToken}|${f.role.id}|${original.operationId}`);
  const state=await f.service.read(f.project.id,f.role.id);expect(state.canStart).toBe(false);expect(state.canResume).not.toBe(true);expect(state.target).toBeUndefined();
  const refused=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'resume',mode:'resume',expectedOperationId:first.operationId});
  expect(refused.operationId).toBe(first.operationId);expect(f.record()).toEqual(original);expect(f.prepareResume).not.toHaveBeenCalled();
  expect(f.run.mock.calls.filter(([args])=>args[0]==='new-session')).toHaveLength(1);
 }finally{await f.runtime.close()}
});

it('does not repeat an unobserved create after an epoch change',async()=>{
 const f=await fixture(false);try{
  f.run.mockRejectedValueOnce(Error('creation response lost'));
  const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  expect(first.status).toBe('unavailable');expect(f.record().target).toBeUndefined();
  f.replace();
  const state=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'second'});
  expect(state).toMatchObject({status:'unavailable',canStart:false,operationId:first.operationId,error:'launch-unknown'});
  expect(state.canResume).not.toBe(true);expect(f.prepare).toHaveBeenCalledTimes(1);
  const remove=()=>f.service.remove(f.project.id,f.role.id,{expectedVersion:1});
  await expect(remove()).rejects.toMatchObject({code:'PROJECT_AGENT_LAUNCH_UNCONFIRMED'});
  f.run.mockRejectedValueOnce(Error('no server running on /tmp/tmux-test/default'));
  await expect(remove()).rejects.toMatchObject({code:'PROJECT_AGENT_LAUNCH_UNCONFIRMED'});
  f.run.mockRejectedValueOnce(Error('error connecting to /tmp/tmux-test/default (Permission denied)'));
  await expect(remove()).rejects.toMatchObject({code:'PROJECT_AGENT_STOP_UNCONFIRMED'});
  expect(f.record()).toMatchObject({phase:'dispatched',operationId:first.operationId});
  expect(f.run.mock.calls.filter(([args])=>args[0]==='new-session')).toHaveLength(1);
  f.run.mockClear();
  await f.service.remove(f.project.id,f.role.id,{expectedVersion:1,configOnly:true});
  expect(f.run).not.toHaveBeenCalled();
  expect(await f.runtime.requireStore().listProjectAgents(f.project.id)).toEqual([]);
 }finally{await f.runtime.close()}
});

it('rechecks config-only deletion authority after waiting for the workspace lock',async()=>{
 const f=await fixture();try{
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  const original=f.record(),release=f.holdLock();
  let authorized=true;
  f.run.mockClear();
  const deletion=withRequestAuthority(()=>{if(!authorized)throw Error('revoked')},
   ()=>f.service.remove(f.project.id,f.role.id,{expectedVersion:1,configOnly:true}));
  await new Promise(resolve=>setImmediate(resolve));
  authorized=false;release();
  await expect(deletion).rejects.toThrow('revoked');
  expect(f.record()).toEqual(original);
  expect(f.run).not.toHaveBeenCalled();
 }finally{await f.runtime.close()}
});

it.each([true,false])('keeps the trusted session when a foreign new-epoch Agent reuses its pane (frozen process: %s)',async(frozen)=>{
 const f=await fixture();try{
  const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  if(!frozen)f.forgetProcess();const original=f.record();
  f.replace();const unrelated=f.associate('foreign-native',{pid:900,startedAt:900,tty:'tty9'});
  await f.service.rememberSession(unrelated,new AbortController().signal);
  expect(f.record()).toEqual(original);
  const state=await f.service.read(f.project.id,f.role.id);
  expect(state).toMatchObject({status:'interrupted',canStart:true,canResume:true});expect(state.target).toBeUndefined();
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'restore',mode:'resume',expectedOperationId:first.operationId});
  expect(f.prepareResume).toHaveBeenCalledWith({cwd:f.project.rootPath,instructions:'Builder\n\nOriginal duty',sessionId:'trusted-native'},expect.any(AbortSignal));
 }finally{await f.runtime.close()}
});

it('revokes a same-process native replacement synchronously before a blocked lock and never writes after cancellation',async()=>{
 const f=await fixture();try{
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  const next=f.associate('next-native'),controller=new AbortController(),release=f.holdLock();f.run.mockClear();
  const remembered=f.service.rememberSession(next,controller.signal);
  expect(f.record().nativeSession).toBeUndefined();expect(f.run).not.toHaveBeenCalled();
  controller.abort();release();await remembered;
  expect(f.record().nativeSession).toBeUndefined();f.replace();
  expect(await f.service.read(f.project.id,f.role.id)).toMatchObject({canStart:true,canResume:false});
 }finally{await f.runtime.close()}
});

it('keeps same-process revocation effective when later owned reads are unavailable',async()=>{
 const f=await fixture();try{
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  const next=f.associate('next-native');f.run.mockRejectedValue(Error('read timed out'));
  await f.service.rememberSession(next,new AbortController().signal);
  expect(f.record().nativeSession).toBeUndefined();
 }finally{await f.runtime.close()}
});

it('verifies ownership before revoking an unfrozen process without waiting for the workspace lock',async()=>{
 const f=await fixture();try{
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});f.forgetProcess();
  const next=f.associate('next-native'),controller=new AbortController(),release=f.holdLock();
  const remembered=f.service.rememberSession(next,controller.signal);
  await vi.waitFor(()=>expect(f.record().nativeSession).toBeUndefined());
  controller.abort();release();await remembered;
  expect(f.record().nativeSession).toBeUndefined();expect(f.record().process).toBeUndefined();
 }finally{await f.runtime.close()}
});

it.each(['unreadable','cancelled'])('does not revoke an unfrozen session when the ownership read is %s',async(failure)=>{
 const f=await fixture();try{
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});f.forgetProcess();const original=f.record();
  const next=f.associate('next-native'),controller=new AbortController(),rows=f.rows();
  f.run.mockImplementation(async()=>{if(failure==='unreadable')throw Error('read timed out');controller.abort();return rows;});
  await f.service.rememberSession(next,controller.signal);
  expect(f.record()).toEqual(original);
 }finally{await f.runtime.close()}
});

it.each([true,false])('persists a native replacement only on the same owned carrier (frozen process: %s)',async(frozen)=>{
 const f=await fixture();try{
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  if(!frozen)f.forgetProcess();const next=f.associate('next-native');
  await f.service.rememberSession(next,new AbortController().signal);
  expect(f.record().nativeSession).toMatchObject({sessionId:'next-native',runId:'run-next-native'});
  expect(f.record().process).toEqual(next.process);
 }finally{await f.runtime.close()}
});

it('revokes an owned replacement process without accepting its new association through the frozen-process guard',async()=>{
 const f=await fixture();try{
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});const original=f.record();
  const next=f.associate('next-native',{pid:101,startedAt:201,tty:'tty1'});
  await f.service.rememberSession(next,new AbortController().signal);
  expect(f.record().nativeSession).toBeUndefined();expect(f.record().process).toEqual(original.process);
 }finally{await f.runtime.close()}
});

it.each(['new','resume'] as const)('keeps the old retry source when the first %s association violates its session constraint',async(mode)=>{
 const f=await fixture();try{
  const first=await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});const original=f.record();f.replace();
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'second',mode,...(mode==='resume'?{expectedOperationId:first.operationId}:{})});
  const unexpected=f.associate(mode==='resume'?'wrong-native':'trusted-native',{pid:300,startedAt:400,tty:'tty2'},'%2');
  await f.service.rememberSession(unexpected,new AbortController().signal);
  expect(f.record().nativeSession).toEqual(original.nativeSession);
 }finally{await f.runtime.close()}
});

it.each(['revoke','capture'])('blocks old recovery after a %s metadata write fails',async(stage)=>{
 const f=await fixture();try{
  await f.service.start(f.project.id,f.role.id,{expectedVersion:1,requestId:'first'});
  f.runtime.requireDatabase().exec(`CREATE TRIGGER reject_metadata BEFORE UPDATE OF record_json ON project_agent_launches ${stage==='capture'?"WHEN json_extract(NEW.record_json, '$.nativeSession.sessionId') IS NOT NULL":''} BEGIN SELECT RAISE(FAIL, 'metadata blocked'); END`);
  const next=f.associate('next-native');
  await expect(f.service.rememberSession(next,new AbortController().signal)).rejects.toThrow('metadata blocked');
  f.replace();expect(await f.service.read(f.project.id,f.role.id)).toMatchObject({canStart:true,canResume:false});
  f.runtime.requireDatabase().exec('DROP TRIGGER reject_metadata');
 }finally{await f.runtime.close()}
});
