import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiRouter } from '../src/httpApi.js';
import { createAgentHistory } from '../src/agent-runtime/agentHistory.js';
import type { AgentRunLease } from '../src/agent-runtime/run.js';
import { createNativeProjectCliLaunch } from '../src/agents/nativeProjectLaunch.js';
import { createCodexCliLaunch } from '../src/agents/codexCliLaunch.js';
import { createProjectAgentLaunchService, type CarrierObservation } from '../src/projectTask/agentLaunch.js';
import { createProjectAgentLaunchStore } from '../src/projectTask/agentLaunchStore.js';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import { tmpHome } from './tmphome.js';

const selected = {agentId:'codex', sessionId:'8a289906-7c82-4775-9ff0-49f93a0d1311'};
const input = {history:selected,agentId:selected.agentId,name:'Original',requestId:'history-choice'};
const auth = (call:request.Test) => call.set('Authorization','Bearer good');

async function fixture() {
  const runtime = await createProjectTaskRuntime({home:tmpHome('hm-project-history-')});
  const project = await runtime.requireStore().createProject({name:'History',rootPath:tmpHome('hm-history-cwd-')});
  const store = createProjectAgentLaunchStore(runtime.requireDatabase(),()=>{});
  const entry = {sessionId:selected.sessionId,cwd:project.rootPath,title:'Original',updatedAt:1};
  const read = vi.fn(async()=>[entry]);
  const history = createAgentHistory({
    read, supports:()=>true,active:()=>[],terminalCommand:()=>'',
    bound:except=>store.list().flatMap(row=>row.roleId===except?[]:row.nativeSession?[row.nativeSession]:row.expectedSession?[row.expectedSession]:[]),
  });
  let observation:CarrierObservation = {kind:'missing'};
  let lease:AgentRunLease|null=null;
  const create = vi.fn(async intent=>(observation={kind:'owned' as const,target:{
    epoch:'1:1',sessionId:'$1',windowId:'@1',paneId:'%1',sessionName:intent.sessionName,runnerPid:1,
  }}));
  const binding=createCodexCliLaunch();
  const launcher={...binding,prepareResume:vi.fn(binding.prepareResume!)};
  const makeService=()=>createProjectAgentLaunchService({
    runtime,history,launchFor:id=>id==='pi'?createNativeProjectCliLaunch('pi'):launcher,currentRun:()=>lease,
    carrier:{read:async()=>observation,create,destroy:async()=>({kind:'missing'})},
    lock:{withLock:async(_owner,fn)=>fn()},
  });
  const service=makeService();
  const app=express();
  app.use('/api',createApiRouter({token:'good',projectTask:runtime,projectAgentLaunch:service}));
  return {runtime,project,store,read,entry,history,create,service,makeService,app,launcher,
    base:'/api/projects/'+project.id+'/agents',
    attach(sessionId:string) {
      lease={ref:{sessionId,agentId:selected.agentId,runId:'r1',paneId:'%1'},
        process:{pid:4,startedAt:8,tty:'/dev/x'},signal:new AbortController().signal};
      return lease;
    }};
}

describe('adding a project Agent from native history',()=>{
  let f:Awaited<ReturnType<typeof fixture>>;
  beforeEach(async()=>{f=await fixture()});
  afterEach(async()=>{await f.runtime.close()});
  it('reserves a selection through HTTP and waits for the exact native identity before binding',async()=>{
    const role=(await auth(request(f.app).post(f.base)).send(input).expect(201)).body;
    const retry=(await auth(request(f.app).post(f.base)).send(input).expect(201)).body;
    expect(retry.id).toBe(role.id);
    await auth(request(f.app).post(f.base)).send({...input,name:'Changed'}).expect(400);
    expect(f.store.get(role.id)?.nativeSession).toBeUndefined();
    expect(f.create).not.toHaveBeenCalled();
    const url=f.base+'/'+role.id;
    const state=(await auth(request(f.app).get(url+'/runtime')).expect(200)).body;
    expect(state).toMatchObject({canResume:true,canStart:false,pendingHistory:selected});
    await auth(request(f.app).post(url+'/start')).send({expectedVersion:1,requestId:'new'}).expect(200);
    expect(f.create).not.toHaveBeenCalled();
    const resume={expectedVersion:1,requestId:'first',expectedOperationId:state.operationId,mode:'resume'};
    await auth(request(f.app).post(url+'/start')).send(resume).expect(200);
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({expectedSession:selected,instructions:''}),
      expect.objectContaining({args:[expect.any(String),'',selected.sessionId]}),expect.any(Function));
    const restarted=f.makeService();
    await restarted.start(f.project.id,role.id,resume);
    expect(f.create).toHaveBeenCalledTimes(1);
    await restarted.rememberSession(f.attach('other'),new AbortController().signal);
    expect(f.store.get(role.id)?.nativeSession).toBeUndefined();
    expect(await restarted.read(f.project.id,role.id)).toMatchObject({error:'identity-mismatch'});
    await restarted.rememberSession(f.attach(selected.sessionId),new AbortController().signal);
    expect(f.store.get(role.id)?.nativeSession).toMatchObject({...selected,instructions:''});
    expect(f.store.get(role.id)?.historyRequestId).toBeUndefined();
    expect(f.store.get(role.id)?.expectedSession).toBeUndefined();
  });
  it('rejects a forged identity, a directory mismatch and a second claim without inserting a role',async()=>{
    for(const body of [{...input,agentId:'claude'},{...input,history:{...selected,path:'/etc/passwd'}}]){
      await auth(request(f.app).post(f.base)).send(body).expect(400);
    }
    f.read.mockResolvedValueOnce([{...f.entry,cwd:'/elsewhere'}]);
    await auth(request(f.app).post(f.base)).send(input).expect(409);
    expect(await f.runtime.requireStore().listProjectAgents(f.project.id)).toHaveLength(0);
    await f.service.createFromHistory(f.project.id,input);
    await auth(request(f.app).post(f.base)).send({...input,requestId:'duplicate'}).expect(409);
    expect(await f.runtime.requireStore().listProjectAgents(f.project.id)).toHaveLength(1);
  });
  it('rechecks Pi history and passes only the selected full UUID to the native CLI',async()=>{
    const history={...selected,agentId:'pi'};
    const role=await f.service.createFromHistory(f.project.id,{...input,history,agentId:'pi'});
    await f.makeService().start(f.project.id,role.id,{expectedVersion:1,requestId:'resume-pi',mode:'resume',
      expectedOperationId:f.store.get(role.id)!.operationId});
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({expectedSession:history}),
      expect.objectContaining({args:[expect.any(String),expect.any(String),expect.any(String),'pi','--session',history.sessionId]}),
      expect.any(Function));
  });
  it('rechecks history, retains failed choices across restarts and releases each reservation',async()=>{
    const role=await f.service.createFromHistory(f.project.id,input);
    const resume=(requestId:string)=>f.makeService().start(f.project.id,role.id,{expectedVersion:1,requestId,mode:'resume',
      expectedOperationId:f.store.get(role.id)!.operationId});
    f.read.mockResolvedValueOnce([]);
    await expect(resume('missing')).rejects.toMatchObject({code:'AGENT_HISTORY_CONFLICT'});
    expect(f.create).not.toHaveBeenCalled();
    f.launcher.prepareResume.mockRejectedValueOnce(new Error('offline'));
    expect(await resume('failed')).toMatchObject({pendingHistory:selected,canResume:true,canStart:false});
    expect(await resume('retry')).toMatchObject({status:'starting'});
    expect(f.create).toHaveBeenCalledTimes(1);
  });
});
