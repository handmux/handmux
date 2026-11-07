import {createProjectAgentLaunchService} from '../src/projectTask/agentLaunch.js';
import express from 'express';
import fsp from 'node:fs/promises';
import path from 'node:path';
import request, { type Test } from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApiRouter } from '../src/httpApi.js';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import type { ProjectTaskRuntime } from '../src/projectTask/runtime.js';
import {PROJECT_TASK_SCHEMA_VERSION} from '../src/projectTask/schema.js';
import { tmpHome } from './tmphome.js';

const auth = (value: Test): Test => value.set('Authorization', 'Bearer good');

function appWith(projectTask: Awaited<ReturnType<typeof createProjectTaskRuntime>>) {
  const app = express();
  app.use('/api', createApiRouter({ token: 'good', projectTask }));
  return app;
}

describe('Project Task API', () => {
  it('persists project Agent roles through authenticated API and runtime reopen', async () => {
    const home = tmpHome('hm-role-api-'); const root = path.join(home, 'repo'); await fsp.mkdir(root);
    let runtime = await createProjectTaskRuntime({home});
    try {
      let app = appWith(runtime);
      const project = (await auth(request(app).post('/api/projects')).send({name:'Product',rootPath:root}).expect(201)).body;
      const url = `/api/projects/${project.id}/agents`;
      await request(app).get(url).expect(401);
      await request(app).post(url).send({name:'Dev',agentId:'codex'}).expect(401);
      const created = (await auth(request(app).post(url)).send({name:' 研发 ',agentId:'codex',responsibilities:'Build\nreview'}).expect(201)).body;
      expect(created).toMatchObject({projectId:project.id,name:'研发',agentId:'codex',responsibilities:'Build\nreview',version:1});
      expect(created.id).not.toBe('codex');
      await request(app).get(`${url}/${created.id}`).expect(401);
      await request(app).patch(`${url}/${created.id}`).send({name:'Unauthorized',expectedVersion:1}).expect(401);
      await auth(request(app).post(url)).send({name:'Runtime override',agentId:'pi',cwd:'/tmp'}).expect(400);
      await auth(request(app).get(url)).expect(200,[created]);
      await auth(request(app).get(`${url}/${created.id}`)).expect(200,created);
      const edited = (await auth(request(app).patch(`${url}/${created.id}`)).send({name:'评审',agentId:'pi',responsibilities:'',expectedVersion:1}).expect(200)).body;
      expect(edited).toMatchObject({id:created.id,name:'评审',agentId:'pi',responsibilities:'',version:2});
      await auth(request(app).patch(`${url}/${created.id}`)).send({name:'stale',expectedVersion:1}).expect(409);
      for (const input of [{name:'',agentId:'codex'}, {name:'x'.repeat(121),agentId:'codex'}, {name:'x',agentId:'unknown'}, {name:'x',agentId:'claude',responsibilities:42}]) {
        await auth(request(app).post(url)).send(input).expect(400);
      }
      await auth(request(app).post(url)).send({name:'Other',agentId:'claude'}).expect(201);
      await auth(request(app).get(`/api/projects/missing/agents/${created.id}`)).expect(404);
      await auth(request(app).patch(`/api/projects/missing/agents/${created.id}`)).send({name:'wrong',expectedVersion:2}).expect(404);
      await runtime.close(); runtime = await createProjectTaskRuntime({home}); app = appWith(runtime);
      await auth(request(app).get(`${url}/${created.id}`)).expect(200,edited);
      expect((await auth(request(app).get(url))).body).toHaveLength(2);
      await auth(request(app).post(`/api/projects/${project.id}/archive`)).send({expectedVersion:1}).expect(200);
      await auth(request(app).get(url)).expect(404);
      await auth(request(app).get(`${url}/${created.id}`)).expect(404);
      await auth(request(app).post(url)).send({name:'late',agentId:'codex'}).expect(404);
      await auth(request(app).patch(`${url}/${created.id}`)).send({name:'late',expectedVersion:2}).expect(404);
    } finally { await runtime.close(); }
  });

  it('optionally resolves canonical duplicates without modifying the project', async () => {
    const home=tmpHome('hm-project-duplicate-'); const root=path.join(home,'repo'); const alias=path.join(home,'alias');
    await fsp.mkdir(root); await fsp.symlink(root,alias); const runtime=await createProjectTaskRuntime({home});
    try {
      const app=appWith(runtime);
      const created=await auth(request(app).post('/api/projects')).send({name:'Original',rootPath:root,description:'Original description'}).expect(201);
      await auth(request(app).post('/api/projects')).send({name:'Other',rootPath:alias}).expect(409);
      const existing=await auth(request(app).post('/api/projects')).send({name:'Other',rootPath:alias+'/',description:'Do not overwrite',reuseExisting:true}).expect(200);
      expect(existing.body).toEqual(created.body);
      await auth(request(app).get('/api/projects')).expect(200,[created.body]);
      const concurrentRoot = path.join(home, 'concurrent'); await fsp.mkdir(concurrentRoot);
      const concurrent = await Promise.all([1, 2].map(() => auth(request(app).post('/api/projects'))
        .send({name:'Concurrent', rootPath:concurrentRoot, reuseExisting:true})));
      expect(concurrent.map(result => result.status).sort()).toEqual([200, 201]);
      expect(concurrent[0]!.body).toEqual(concurrent[1]!.body);
    } finally { await runtime.close(); }
  });
  it('keeps status and Project persistence behind existing authentication', async () => {
    const home = tmpHome('hm-project-api-');
    const root = path.join(home, 'repo');
    await fsp.mkdir(root);
    const runtime = await createProjectTaskRuntime({ home });
    const app = appWith(runtime);

    await request(app).get('/api/project-task/status').expect(401);
    await auth(request(app).get('/api/project-task/status')).expect(200, {
      status: 'ready',
      schemaVersion: PROJECT_TASK_SCHEMA_VERSION,
    });
    const created = await auth(request(app).post('/api/projects'))
      .send({ name: 'handmux', rootPath: root, description: 'Persistent project details' })
      .expect(201);
    expect(created.body).toMatchObject({ name: 'handmux', description: 'Persistent project details', rootPath: await fsp.realpath(root), version: 1 });
    await auth(request(app).get('/api/projects')).expect(200, [created.body]);
    await auth(request(app).get(`/api/projects/${created.body.id}`)).expect(200, created.body);
    for (const description of [null, 42, {}]) {
      await auth(request(app).post('/api/projects')).send({name:'Invalid',rootPath:root,description}).expect(400);
    }

    const renamed = await auth(request(app).patch(`/api/projects/${created.body.id}`))
      .send({ name: 'handmux Next', expectedVersion: 1 })
      .expect(200);
    expect(renamed.body).toMatchObject({ name: 'handmux Next', version: 2 });
    const stale = await auth(request(app).patch(`/api/projects/${created.body.id}`))
      .send({ name: 'Old page', expectedVersion: 1 })
      .expect(409);
    expect(stale.body).toMatchObject({ code: 'VERSION_CONFLICT', requestId: expect.any(String) });

    const quickTask = await auth(request(app).post('/api/tasks'))
      .send({
        projectId: created.body.id,
        title: 'Fix conversation loading',
        objective: 'Fix conversation loading and add regression coverage',
        status: 'ready',
      })
      .expect(201);
    expect(quickTask.body).toMatchObject({ status: 'ready', acceptanceCriteria: [] });

    const draft = await auth(request(app).post('/api/tasks'))
      .send({ projectId: created.body.id, title: 'Login copy', status: 'draft' })
      .expect(201);
    const edited = await auth(request(app).patch(`/api/tasks/${draft.body.id}`))
      .send({ objective: 'Explain the failure', acceptanceCriteria: ['Message is actionable'], expectedVersion: 1 })
      .expect(200);
    const promoted = await auth(request(app).post(`/api/tasks/${draft.body.id}/promote`))
      .send({ expectedVersion: edited.body.version })
      .expect(200);
    expect(promoted.body).toMatchObject({ id: draft.body.id, status: 'ready', version: 3 });
    const ready = await auth(request(app).get(`/api/tasks?projectId=${created.body.id}&bucket=tasks`)).expect(200);
    expect(ready.body).toEqual(expect.arrayContaining([quickTask.body, promoted.body]));
    const events = await auth(request(app).get(`/api/tasks/${draft.body.id}/events`)).expect(200);
    expect(events.body.map((event: { type: string }) => event.type)).toEqual([
      'task.created', 'task.updated', 'task.promoted',
    ]);

    await runtime.close();
  });

  it('rejects generic status mutation and leaves Session routes reachable when the store is locked', async () => {
    const home = tmpHome('hm-project-api-lock-');
    const root = path.join(home, 'repo');
    await fsp.mkdir(root);
    const owner = await createProjectTaskRuntime({ home });
    const locked = await createProjectTaskRuntime({ home });
    const app = appWith(locked);

    const status = await auth(request(app).get('/api/project-task/status')).expect(200);
    expect(status.body).toMatchObject({ status: 'unavailable', error: { code: 'PROJECT_STORE_LOCKED' } });
    const unavailable = await auth(request(app).get('/api/projects')).expect(503);
    expect(unavailable.body).toMatchObject({ code: 'PROJECT_STORE_LOCKED' });
    await auth(request(app).get('/api/sessions')).expect(200);

    const project = await owner.requireStore().createProject({ name: 'Owner', rootPath: root });
    const mutation = await auth(request(appWith(owner)).patch(`/api/projects/${project.id}`))
      .send({ status: 'ready', expectedVersion: 1 })
      .expect(400);
    expect(mutation.body).toMatchObject({ code: 'PROJECT_VALIDATION' });
    const task = await owner.requireStore().createTask({ projectId: project.id, title: 'Draft', status: 'draft' });
    const taskMutation = await auth(request(appWith(owner)).patch(`/api/tasks/${task.id}`))
      .send({ status: 'ready', expectedVersion: 1 })
      .expect(400);
    expect(taskMutation.body).toMatchObject({ code: 'TASK_VALIDATION' });

    await locked.close();
    await owner.close();
  });

  it.each([
    ['SQLITE_FULL', 507, 'PROJECT_STORE_FULL'],
    ['EACCES', 503, 'PROJECT_STORE_PERMISSION'],
  ])('maps %s writes to an actionable public error without hiding Session routes', async (code, status, publicCode) => {
    const runtime = {
      status: () => ({ status: 'ready' as const, schemaVersion: 1 }),
      requireStore: () => ({
        createProject: async () => { throw Object.assign(new Error(code), { code }); },
      }),
      close: async () => {},
    } as unknown as ProjectTaskRuntime;
    const app = appWith(runtime);
    const response = await auth(request(app).post('/api/projects'))
      .send({ name: 'Project', rootPath: '/tmp/project' })
      .expect(status);
    expect(response.body).toMatchObject({ code: publicCode, requestId: expect.any(String) });
    await auth(request(app).get('/api/sessions')).expect(200);
  });
});

it('authenticates launch/read, rejects browser commands and returns only navigation target',async()=>{
 const home=tmpHome('hm-role-launch-api-');const runtime=await createProjectTaskRuntime({home});
 try{
  const project=await runtime.requireStore().createProject({name:'Project',rootPath:home});
  const role=await runtime.requireStore().createProjectAgent(project.id,{name:'Builder',agentId:'codex'});
  let observed:any={kind:'missing'};let creates=0;
  const service=createProjectAgentLaunchService({runtime,lock:{withLock:async(_o,fn)=>fn()},launchFor:()=>({apiVersion:1,prepare:async()=>({executable:'/fixed',args:[]})}),currentRun:()=>null,
   carrier:{destroy:async()=>({kind:'unknown' as const}),read:async()=>observed,create:async intent=>{creates++;return observed={kind:'owned' as const,target:{epoch:'secret-epoch',runnerPid:777,sessionId:'$1',sessionName:intent.sessionName,windowId:'@1',paneId:'%1'}}}}});
  const app=express();app.use('/api',createApiRouter({token:'good',projectTask:runtime,projectAgentLaunch:service,
   events:{getStates:async(allowed:string[])=>allowed.includes(observed.target?.sessionName)?{'%1':{kind:'working',agent:'codex',session:observed.target.sessionName,window:'@1',windowName:'private'}}:{}} as never}));
  const url=`/api/projects/${project.id}/agents/${role.id}`;
  await request(app).get(url+'/runtime').expect(401);await request(app).post(url+'/start').send({expectedVersion:1,requestId:'a'}).expect(401);
  for(const field of ['command','args','cwd','payload'])await auth(request(app).post(url+'/start')).send({expectedVersion:1,requestId:'a',[field]:'bad'}).expect(400);
  await auth(request(app).post(url+'/start')).send({expectedVersion:2,requestId:'stale'}).expect(409);
  const started=(await auth(request(app).post(url+'/start')).send({expectedVersion:1,requestId:'a'}).expect(200)).body;
  expect(started.target).toEqual({sessionId:'$1',sessionName:expect.any(String),windowId:'@1',paneId:'%1'});
  expect(JSON.stringify(started)).not.toMatch(/runnerPid|ownerToken|secret-epoch|instructions|executable/);
  expect((await auth(request(app).get(url+'/runtime')).expect(200)).body.target).toEqual(started.target);
  await auth(request(app).post(url+'/start')).send({expectedVersion:1,requestId:'b'}).expect(200);expect(creates).toBe(1);
  await auth(request(app).get('/api/states?sessions=')).expect(200,{});
  const inbox=(await auth(request(app).get(`/api/states?sessions=&projects=${project.id}`)).expect(200)).body;
  expect(inbox['%1'].projectAgent).toEqual({projectId:project.id,roleId:role.id,projectName:'Project',roleName:'Builder'});

 }finally{await runtime.close()}
});
