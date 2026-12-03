import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
import express from 'express';
import request from 'supertest';
import {describe,it,expect,vi} from 'vitest';
import {createApiRouter} from '../src/httpApi.js';
import {createProjectTaskRuntime} from '../src/projectTask/runtime.js';
import {createProjectTaskExecutionService} from '../src/projectTask/taskExecution.js';
import {createProjectAgentLaunchService, type CarrierObservation} from '../src/projectTask/agentLaunch.js';
import {createProjectAgentLaunchStore} from '../src/projectTask/agentLaunchStore.js';
import {AgentRunRuntime} from '../src/agent-runtime/run.js';
import {ConversationService} from '../src/agent-runtime/conversation.js';
import {MemoryConversationStateStore} from '../src/agent-runtime/conversationStore.js';
import type {AgentRuntime} from '../src/agent-runtime/runtime.js';
import type {ConversationActivitySnapshot,ConversationDispatchReceipt} from '../src/agent-runtime/conversationTypes.js';
import {tmpHome} from './tmphome.js';

async function fixture(legacy=false){
 const home=tmpHome('hm-task-continue-');
 if(legacy){
  fs.mkdirSync(path.join(home,'.handmux'));
  const old=new DatabaseSync(path.join(home,'.handmux','handmux.sqlite'));
  old.exec(fs.readFileSync(new URL('./fixtures/project-task/schema-v12.sql',import.meta.url),'utf8'));
  old.prepare("INSERT INTO projects(id,name,root_path,execution_mode,created_at,updated_at) VALUES('project','Legacy',?,'project-root','then','then')").run(fs.realpathSync(home));
  for(const id of ['builder','repair'])old.prepare("INSERT INTO project_agent_roles(id,project_id,name,agent_id,created_at,updated_at) VALUES(?,'project',?,'codex','then','then')").run(id,id);
  for(const id of ['task','manual','queued','unknown','not-returned']){
   old.prepare("INSERT INTO tasks(id,project_id,title,objective,status,assignee_role_id,result,return_reason,created_at,updated_at) VALUES(?,'project','','Original task','in-progress','builder','Legacy result',?,'then','returned-at')").run(id,id==='not-returned'?'':'Legacy feedback');
   if(id==='manual')continue;
   const phase=['queued','unknown'].includes(id)?id:'accepted';
   old.prepare("INSERT INTO project_task_executions(id,task_id,project_id,role_id,request_id,phase,record_json) VALUES(?,?,'project','builder',?,?,?)").run('old-'+id,id,'old-request-'+id,phase,JSON.stringify({id:'old-'+id,taskId:id,projectId:'project',roleId:'builder',requestId:'old-request-'+id,text:'Original task',phase}));
   old.prepare('INSERT INTO project_task_execution_requests VALUES(?,?,?)').run(id,'old-request-'+id,'old-'+id);
  }
  old.exec("INSERT INTO task_events VALUES('legacy-event','task','task.updated','user',1,1,'{}','returned-at')");old.close();
 }
 const runtime=await createProjectTaskRuntime({home}),store=runtime.requireStore();
 const project=legacy?await store.getProject('project'):await store.createProject({name:'Project',rootPath:home});
 const roles=legacy?[await store.getProjectAgent(project.id,'builder'),await store.getProjectAgent(project.id,'repair')]:await Promise.all(['Builder','Repair'].map(name=>store.createProjectAgent(project.id,{name,agentId:'codex'})));
 const runs=new AgentRunRuntime(),controller=runs.controller('codex',async()=>true);
 const lease=await controller.attach({paneId:'%1',attachmentId:'owned',sessionId:'native',process:{pid:101,startedAt:100,tty:'test-tty'}});
 const target={epoch:'123:456',sessionId:'$1',sessionName:'hm-a-owned',windowId:'@1',paneId:'%1',runnerPid:100};
 const launches=createProjectAgentLaunchStore(runtime.requireDatabase(),()=>runtime.successfulWrite());
 for(const role of roles)launches.put({roleId:role.id,operationId:'op-'+role.id,ownerToken:'owner',requestId:'role-'+role.id,agentId:'codex',roleVersion:1,cwd:project.rootPath,instructions:'Build',sessionName:target.sessionName,phase:'observed',target,process:lease.process!,nativeSession:{agentId:'codex',sessionId:'native',runId:lease.ref.runId,operationId:'op-'+role.id,cwd:project.rootPath,instructions:'Build'}},null);
 const readCarrier = vi.fn(async (): Promise<CarrierObservation> => ({kind:'owned',target}));
 const launch=createProjectAgentLaunchService({runtime,currentRun:()=>lease,launchFor:()=>null,lock:{withLock:async(_owner,fn)=>fn()},carrier:{read:readCarrier,create:async()=>({kind:'unknown'}),destroy:async()=>({kind:'unknown'})}});
 let activity:ConversationActivitySnapshot={activity:'idle',activeTurn:{state:'none'},revision:1,epoch:lease.ref.runId};
 const sent:Array<{id:string;text:string}>=[];let outcome:ConversationDispatchReceipt={outcome:'accepted'};
 let refusedGuardOutcome: ConversationDispatchReceipt = {outcome:'busy',nativeMutation:false};
 const coreStore=new MemoryConversationStateStore();
 const readActivity=vi.fn(async()=>structuredClone(activity));
 const makeCore=()=>new ConversationService({runs,store:coreStore,activitySource:{read:readActivity},adapters:{codex:{apiVersion:1,discoverNative:async()=>({session:{agentId:'codex',sessionId:'native'},sourceViewId:'view',capabilities:{history:true,live:'poll',sendable:true}}),readNativePage:async()=>({sessionId:'native',sourceViewId:'view',sourceHistoryToken:'history',items:[],hasMore:false}),dispatchPrompt:async(_run,prompt,options)=>{if(!await options!.validate())return refusedGuardOutcome;sent.push({id:prompt.clientRequestId,text:prompt.text});return outcome;}}}});
 const core=makeCore();
 const agentRuntime={conversation:core,scheduledTarget:async()=>({agentId:'codex',sessionId:'native',paneId:'%1',tmuxSession:target.sessionName}),activeRuns:()=>[lease.ref],interactionLive:{subscribe:async()=>({checkpoint:{epoch:'obs',revision:0,pending:[]},close(){}}),currentCheckpoint:()=>({epoch:'obs',revision:0,pending:[]})}} as unknown as AgentRuntime;
 const execution=createProjectTaskExecutionService({runtime,agentLaunch:launch,agentRuntime});
 const app=express();app.use('/api',createApiRouter({token:'good',projectTask:runtime,projectAgentLaunch:launch,projectTaskExecution:execution}));
 const task=legacy?await store.getProjectTask(project.id,'task'):await store.createProjectTask(project.id,{description:'Original task',assigneeRoleId:roles[0]!.id});
 const read=()=>store.getProjectTask(project.id,task.id);
 const action=(name:string,expectedVersion:number,extra:Record<string,unknown>={})=>request(app).post(`/api/projects/${project.id}/tasks/${task.id}/actions`).set('Authorization','Bearer good').send({action:name,expectedVersion,...extra});
 const finish=async()=>{activity={...activity,activity:'working',activeTurn:{state:'active',nativeTurnId:'turn'},revision:activity.revision+1};await core.queueSnapshot(lease);activity={...activity,activity:'idle',activeTurn:{state:'none'},revision:activity.revision+1};await core.queueSnapshot(lease);};
 const returned=async()=>{const started=await action('start',1,{requestId:'start-1'}).expect(response=>{if(response.status!==200)throw new Error(JSON.stringify(response.body))}).expect(200);expect(started.body.status).toBe('in-progress');await finish();const review=await action('submit',started.body.version,{result:'First result'}).expect(200);return (await action('return',review.body.version,{reason:'Fix the edge case'}).expect(200)).body;};
 return {runtime,store,project,roles,task,lease,runs,core,coreStore,sent,execution,agentRuntime,read,action,finish,returned,readCarrier,readActivity,restart:()=>createProjectTaskExecutionService({runtime,agentLaunch:launch,agentRuntime:{...agentRuntime,conversation:makeCore()} as AgentRuntime}),setOutcome:(next:ConversationDispatchReceipt)=>{outcome=next},setRefusedGuardOutcome:(next:ConversationDispatchReceipt)=>{refusedGuardOutcome=next},setBusy:()=>{activity={...activity,activity:'working',activeTurn:{state:'active',nativeTurnId:'other'},revision:activity.revision+1}},close:async()=>{await runs.shutdown();await runtime.close()}};
}

describe('project task queue source', () => {
 it.each(['SQLite read exception', 'inconclusive carrier lookup', 'inconclusive final carrier guard'])('resumes one queued task after %s', async (fault) => {
  const f = await fixture();
  const readDatabase = f.runtime.requireDatabase.bind(f.runtime);
  const readCarrier = f.readCarrier.getMockImplementation()!;
  const database = vi.spyOn(f.runtime, 'requireDatabase');
  try {
   f.setBusy();
   const queued = await f.execution.start(f.project.id, f.task.id, {expectedVersion: 1, requestId: 'queued-task'});
   expect(queued.execution?.phase).toBe('queued');
   const itemId = 'project-task:' + queued.execution!.id;
   const ordinary = {clientRequestId: 'ordinary-prompt', text: 'Ordinary message', delivery: 'prompt'} as const;
   expect((await f.core.send(f.lease, ordinary)).status).toBe('queued');
   let observations = 0;
   if (fault === 'SQLite read exception') database.mockImplementation(() => {
    observations += 1;
    throw Object.assign(new Error('database is locked'), {code: 'SQLITE_BUSY'});
   });
   else f.readCarrier.mockImplementation(async () => {
    observations += 1;
    return fault === 'inconclusive final carrier guard' && observations % 2 === 1
     ? readCarrier() : {kind: 'unknown'};
   });

   await f.finish();
   await vi.waitFor(async () => {
    expect(observations).toBeGreaterThanOrEqual(fault === 'inconclusive final carrier guard' ? 2 : 1);
    const queue = await f.core.queueSnapshot(f.lease);
    expect(queue.items.map(({id, state, autoDispatchBlockedReason}) => [id, state, autoDispatchBlockedReason]))
     .toEqual([[itemId, 'queued', undefined], [ordinary.clientRequestId, 'queued', undefined]]);
   });
   expect(f.sent).toEqual([]);

   database.mockImplementation(readDatabase);
   f.readCarrier.mockImplementation(readCarrier);
   await vi.waitFor(async () => {
    await f.execution.refresh(f.project.id);
    expect((await f.read()).execution).toMatchObject({id: queued.execution!.id, phase: 'accepted'});
   });
   const duplicate = await f.execution.start(f.project.id, f.task.id, {expectedVersion: 1, requestId: 'queued-task'});
   expect(duplicate.execution?.id).toBe(queued.execution!.id);
   expect(f.sent).toEqual([{id: itemId, text: 'Original task'}]);
   await f.finish();
   await vi.waitFor(() => expect(f.sent).toEqual([
    {id: itemId, text: 'Original task'}, {id: ordinary.clientRequestId, text: ordinary.text},
   ]));
  } finally {
   database.mockRestore();
   await f.close();
  }
 });

 it.each([
  ['pre-dispatch', 'unknown'], ['pre-dispatch', 'throw'],
  ['final', 'unknown'], ['final', 'throw'], ['final', 'a newer idle revision'],
 ] as const)('resumes after the %s native activity read returns %s', async (stage, fault) => {
  const f = await fixture();
  try {
   f.setBusy();
   const queued = await f.execution.start(f.project.id, f.task.id, {expectedVersion: 1, requestId: 'activity-outage'});
   const itemId = 'project-task:' + queued.execution!.id;
   const failNextActivity = () => {
    f.readActivity.mockImplementationOnce(async () => {
     if (fault === 'throw') throw new Error('Activity temporarily unavailable');
     if (fault === 'a newer idle revision') return {activity: 'idle', activeTurn: {state: 'none'}, revision: 10, epoch: f.lease.ref.runId};
     return {activity: 'unknown', activeTurn: {state: 'unknown'}, revision: 10, epoch: f.lease.ref.runId};
    });
   };
   if (stage === 'pre-dispatch') {
    const save = f.coreStore.save.bind(f.coreStore);
    let injected = false;
    vi.spyOn(f.coreStore, 'save').mockImplementation(state => {
     save(state);
     if (!injected && state.version === 2 && state.submissions.some(item => item.clientRequestId === itemId && item.state === 'dispatching')) {
      injected = true;
      failNextActivity();
     }
    });
   } else {
    const readCarrier = f.readCarrier.getMockImplementation()!;
    f.readCarrier.mockImplementationOnce(readCarrier).mockImplementationOnce(async () => {
     failNextActivity();
     return readCarrier();
    });
   }

   await f.finish();
   await vi.waitFor(async () => {
    await f.execution.refresh(f.project.id);
    expect((await f.read()).execution).toMatchObject({id: queued.execution!.id, phase: 'accepted'});
   });
   expect(f.sent).toEqual([{id: itemId, text: 'Original task'}]);
  } finally { await f.close(); }
 });

 it.each(['preliminary', 'final'] as const)('resumes a source-bound queue after a pause during the %s source check', async (stage) => {
  const f = await fixture();
  let release: (() => void) | undefined;
  try {
   f.setBusy();
   const queued = await f.execution.start(f.project.id, f.task.id, {expectedVersion: 1, requestId: 'paused-source'});
   const itemId = 'project-task:' + queued.execution!.id;
   const readCarrier = f.readCarrier.getMockImplementation()!;
   let pause: Promise<() => void> | undefined;
   if (stage === 'final') f.readCarrier.mockImplementationOnce(readCarrier);
   f.readCarrier.mockImplementationOnce(async () => {
    pause = f.core.pauseSessionDelivery({agentId: 'codex', sessionId: 'native'});
    return readCarrier();
   });
   await f.finish();
   await vi.waitFor(() => expect(pause).toBeDefined());
   release = await pause!;
   expect((await f.core.queueSnapshot(f.lease)).items).toEqual([expect.objectContaining({id: itemId, state: 'queued'})]);
   expect(f.sent).toEqual([]);

   release();
   await vi.waitFor(() => expect(f.sent).toEqual([{id: itemId, text: 'Original task'}]));
  } finally {
   release?.();
   await f.close();
  }
 });

 it('preserves an ambiguous native receipt even when the final source check failed', async () => {
  const f = await fixture();
  try {
   f.setBusy();
   const queued = await f.execution.start(f.project.id, f.task.id, {expectedVersion: 1, requestId: 'unknown-guard'});
   const itemId = 'project-task:' + queued.execution!.id;
   const readCarrier = f.readCarrier.getMockImplementation()!;
   f.readCarrier.mockImplementationOnce(readCarrier).mockResolvedValue({kind: 'unknown'});
   f.setRefusedGuardOutcome({outcome: 'unknown', nativeMutation: 'unknown'});
   await f.finish();
   await vi.waitFor(async () => {
    await f.execution.refresh(f.project.id);
    expect((await f.read()).execution).toMatchObject({id: queued.execution!.id, phase: 'unknown'});
   });

   f.readCarrier.mockImplementation(readCarrier);
   const duplicate = await f.restart().start(f.project.id, f.task.id, {expectedVersion: 1, requestId: 'retry-unknown'});
   expect(duplicate.execution).toMatchObject({id: queued.execution!.id, phase: 'unknown'});
   expect(await f.core.queueSnapshot(f.lease)).toMatchObject({
    items: [], submissions: [expect.objectContaining({id: itemId, state: 'unknown'})],
   });
   expect(f.sent).toEqual([]);
  } finally { await f.close(); }
 });

 it('does not replay a queued task after an authoritative carrier mismatch', async () => {
  const f = await fixture();
  try {
   f.setBusy();
   const queued = await f.execution.start(f.project.id, f.task.id, {expectedVersion: 1, requestId: 'old-owner'});
   const itemId = 'project-task:' + queued.execution!.id;
   const readCarrier = f.readCarrier.getMockImplementation()!;
   f.readCarrier.mockResolvedValue({kind: 'mismatch'});
   await f.finish();
   await vi.waitFor(async () => {
    const queue = await f.core.queueSnapshot(f.lease);
    expect(queue.items.find(({id}) => id === itemId)).toMatchObject({state: 'queued', autoDispatchBlockedReason: 'provider_rejected'});
   });
   f.readCarrier.mockImplementation(readCarrier);
   await f.core.send(f.lease, {clientRequestId: 'ordinary-prompt', text: 'Ordinary message', delivery: 'prompt'});
   await vi.waitFor(() => expect(f.sent).toEqual([{id: 'ordinary-prompt', text: 'Ordinary message'}]));
   const queue = await f.core.queueSnapshot(f.lease);
   expect(queue.items.find(({id}) => id === itemId)?.autoDispatchBlockedReason).toBe('provider_rejected');
  } finally { await f.close(); }
 });
});

describe('explicit project task repair cycle',()=>{
 it('migrates a real schema 12 returned execution conservatively and continues a new attempt',async()=>{
  const f=await fixture(true);try{
   expect(f.task).toMatchObject({status:'in-progress',needsContinuation:true,result:'Legacy result',returnReason:'Legacy feedback'});expect(f.task.execution).toBeUndefined();
   const db=f.runtime.requireDatabase();
   const old=db.prepare("SELECT closed_at,record_json FROM project_task_executions WHERE id='old-task'").get()!;
   expect(old.closed_at).toBe('returned-at');expect(JSON.parse(String(old.record_json))).toMatchObject({text:'Original task',phase:'accepted',closedAt:'returned-at',closedBy:'return',result:'Legacy result',reviewReturnReason:'Legacy feedback'});
   expect(db.prepare("SELECT * FROM project_task_execution_requests WHERE task_id='task'").all()).toEqual([{task_id:'task',request_id:'old-request-task',execution_id:'old-task'}]);
   expect(db.prepare("SELECT * FROM task_events WHERE id='legacy-event'").get()).toMatchObject({task_id:'task',payload_json:'{}'});
   for(const id of ['manual','queued','unknown','not-returned']){
    const unchanged=await f.store.getProjectTask(f.project.id,id);expect(unchanged.needsContinuation).toBe(false);
    if(id!=='manual'){expect(unchanged.execution?.phase).toBe(id==='not-returned'?'accepted':id);expect(db.prepare('SELECT closed_at FROM project_task_executions WHERE task_id=?').get(id)!.closed_at).toBeNull();}
   }
   await f.action('submit',f.task.version,{result:'Unsent legacy repair'}).expect(409);
   const edited=await f.store.updateProjectTask(f.project.id,f.task.id,{description:'Updated legacy task',assigneeRoleId:f.roles[1]!.id,expectedVersion:f.task.version});
   const next=await f.action('continue',edited.version,{requestId:'new-repair'}).expect(200);expect(next.body.needsContinuation).toBe(false);expect(next.body.execution.id).not.toBe('old-task');
   expect(f.sent.map(row=>row.text)).toEqual(['Updated legacy task\n\nRequested changes:\nLegacy feedback']);expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  }finally{await f.close()}
 });
 it('seals return without sending, then executes two explicit repair rounds with current description and feedback',async()=>{
  const f=await fixture();try{
   const returned=await f.returned();expect(returned).toMatchObject({status:'in-progress',needsContinuation:true});
   expect(returned.execution).toBeUndefined();expect(f.sent).toHaveLength(1);
   const changed=await f.store.updateProjectTask(f.project.id,f.task.id,{description:'Updated task',assigneeRoleId:f.roles[1]!.id,expectedVersion:returned.version});
   const continued=await f.action('continue',changed.version,{requestId:'repair-1'}).expect(200);
   expect(continued.body).toMatchObject({status:'in-progress',needsContinuation:false,execution:{phase:'accepted',roleId:f.roles[1]!.id}});
   expect(f.sent.map(row=>row.text)).toEqual(['Original task','Updated task\n\nRequested changes:\nFix the edge case']);
   expect(f.sent[1]!.id).not.toBe(f.sent[0]!.id);await f.finish();
   const review=await f.action('submit',continued.body.version,{result:'Fixed first issue'}).expect(200);
   const again=await f.action('return',review.body.version,{reason:'Also cover empty input'}).expect(200);expect(f.sent).toHaveLength(2);
   const second=await f.action('continue',again.body.version,{requestId:'repair-2'}).expect(200);
   expect(second.body.needsContinuation).toBe(false);expect(f.sent[2]!.text).toBe('Updated task\n\nRequested changes:\nAlso cover empty input');
   const old=f.runtime.requireDatabase().prepare('SELECT phase,closed_at FROM project_task_executions ORDER BY rowid').all();
   expect(old).toHaveLength(3);expect(old.slice(0,2).every(row=>row.phase==='accepted' && typeof row.closed_at==='string')).toBe(true);
   const snapshot=JSON.parse(String(f.runtime.requireDatabase().prepare('SELECT record_json FROM project_task_executions ORDER BY rowid LIMIT 1 OFFSET 1').get()!.record_json));
   expect(snapshot.returnReason).toBe('Fix the edge case');expect(snapshot.reviewReturnReason).toBe('Also cover empty input');
  }finally{await f.close()}
 });
 it('keeps repair pending when queued/canceled and rejects review before an explicitly accepted repair',async()=>{
  const f=await fixture();try{
   const returned=await f.returned();await f.action('submit',returned.version,{result:'Did not send repair'}).expect(409);
   f.setBusy();const queued=await f.action('continue',returned.version,{requestId:'repair-queue'}).expect(200);
   expect(queued.body).toMatchObject({needsContinuation:true,execution:{phase:'queued'}});expect(f.sent).toHaveLength(1);
   const stale=await f.action('start',1,{requestId:'start-1'}).expect(200);expect(stale.body.execution.id).toBe(queued.body.execution.id);expect(stale.body.needsContinuation).toBe(true);
   await f.core.queueAction(f.lease,{action:'remove',itemId:'project-task:'+queued.body.execution.id});
   const canceled=await f.read();expect(canceled).toMatchObject({needsContinuation:true,execution:{phase:'canceled'}});
   await f.action('submit',canceled.version,{result:'Canceled repair'}).expect(409);
   const retry=await f.action('continue',canceled.version,{requestId:'repair-new'}).expect(200);
   expect(retry.body.execution.id).not.toBe(queued.body.execution.id);expect(retry.body.needsContinuation).toBe(true);
   await f.core.queueAction(f.lease,{action:'remove',itemId:'project-task:'+retry.body.execution.id});
  }finally{await f.close()}
 });
 it('deduplicates repair requests before stale versions and does not replay unknown delivery',async()=>{
  const f=await fixture();try{
   const returned=await f.returned();f.setOutcome({outcome:'unknown',nativeMutation:'unknown'});
   const first=await f.action('continue',returned.version,{requestId:'repair-unknown'}).expect(200);
   expect(first.body).toMatchObject({needsContinuation:true,execution:{phase:'unknown'}});
   for(const requestId of ['repair-unknown','other-device']){const duplicate=await f.action('continue',returned.version,{requestId}).expect(200);expect(duplicate.body.execution.id).toBe(first.body.execution.id);}
   const restarted=await f.restart().continue(f.project.id,f.task.id,{expectedVersion:returned.version,requestId:'after-restart'});expect(restarted.execution?.phase).toBe('unknown');
   expect(f.sent).toHaveLength(2);await f.action('submit',first.body.version,{result:'Unconfirmed'}).expect(409);
   await expect(f.store.updateProjectTask(f.project.id,f.task.id,{description:'Unsafe edit',expectedVersion:first.body.version})).rejects.toMatchObject({code:'TASK_TRANSITION_INVALID'});
  }finally{await f.close()}
 });
 it('does not expose continue on ready or manual-only tasks',async()=>{
  const f=await fixture();try{
   await f.action('continue',1,{requestId:'not-returned'}).expect(409);expect(f.sent).toEqual([]);
   f.runtime.requireDatabase().prepare("UPDATE tasks SET status='in-progress',return_reason='Manual feedback' WHERE id=?").run(f.task.id);
   const manual=await f.read();await f.action('continue',manual.version,{requestId:'manual'}).expect(409);
   const reviewed=await f.action('submit',manual.version,{result:'Manual result'}).expect(200);
   const returned=await f.action('return',reviewed.body.version,{reason:'Manual changes'}).expect(200);expect(returned.body.needsContinuation).toBe(false);
   await f.action('submit',returned.body.version,{result:'Manually repaired'}).expect(200);expect(f.sent).toEqual([]);
  }finally{await f.close()}
 });
});
