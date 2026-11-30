import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import request from 'supertest';
import {describe,expect,it} from 'vitest';
import {createApiRouter} from '../src/httpApi.js';
import {createProjectTaskRuntime} from '../src/projectTask/runtime.js';
import {verifyProjectBackup} from '../src/projectTask/backup.js';
import {tmpHome} from './tmphome.js';
const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const allData=(db:import('node:sqlite').DatabaseSync)=>Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row=>[String(row.name),db.prepare(`SELECT * FROM ${row.name} ORDER BY rowid`).all()]));

describe('project settings persistence',()=>{
 it('patches only supplied fields, keeps multiline bodies, clears optional text and preserves CAS',async()=>{
  const home=tmpHome('hm-settings-api-'),runtime=await createProjectTaskRuntime({home});try{
   const project=await runtime.requireStore().createProject({name:'Project',rootPath:home,description:'Original\nDescription'});const db=runtime.requireDatabase();
   db.prepare('UPDATE projects SET instructions = ? WHERE id = ?').run('Legacy rules',project.id);
   const app=express();app.use('/api',createApiRouter({token:'good',projectTask:runtime}));const url='/api/projects/'+project.id;
   const patch=(body:Record<string,unknown>)=>request(app).patch(url).set('Authorization','Bearer good').send(body);
   const text=await patch({description:' Line one\nLine two ',expectedVersion:1}).expect(200);
   expect(text.body).toMatchObject({name:'Project',description:' Line one\nLine two ',version:2});
   const renamed=await patch({name:'Renamed',expectedVersion:2}).expect(200);expect(renamed.body).toMatchObject({description:text.body.description,version:3});
   await patch({description:'wrong',expectedVersion:2}).expect(409);
   await patch({instructions:'obsolete',expectedVersion:3}).expect(400);
   await request(app).get(url).set('Authorization','Bearer good').expect(200,renamed.body);
   const cleared=await patch({description:'',expectedVersion:3}).expect(200);expect(cleared.body).toMatchObject({name:'Renamed',description:'',version:4});
   for(const description of [null,42,{}])await patch({description,expectedVersion:4}).expect(400);
   await patch({rootPath:'/changed',expectedVersion:4}).expect(400);
   await request(app).get('/api/projects').set('Authorization','Bearer good').expect(200,[cleared.body]);
   expect(text.body).not.toHaveProperty('instructions');
   expect(cleared.body).not.toHaveProperty('instructions');
   expect(db.prepare('SELECT instructions FROM projects WHERE id = ?').get(project.id)?.instructions).toBe('Legacy rules');
  }finally{await runtime.close()}
 });
 it.each([4,13])('upgrades real schema %i with verified backup and preserves every existing row',async version=>{
  const home=tmpHome('hm-settings-upgrade-'),directory=path.join(home,'.handmux');fs.mkdirSync(directory);
  const file=path.join(directory,'handmux.sqlite'),old=new DatabaseSync(file);old.exec(fs.readFileSync(new URL(`./fixtures/project-task/schema-v${version}.sql`,import.meta.url),'utf8'));
  old.prepare("INSERT INTO projects(id,name,root_path,execution_mode,created_at,updated_at) VALUES('p','Project',?,'project-root','then','then')").run(fs.realpathSync(home));
  old.exec("INSERT INTO tasks(id,project_id,title,objective,status,created_at,updated_at) VALUES('t','p','Task','Keep','ready','then','then'); INSERT INTO task_events VALUES('e','t','task.created','user',1,1,'{}','then'); INSERT INTO auth_meta VALUES('keep','auth')");
  if(version===13)old.exec("INSERT INTO project_agent_roles VALUES('r','p','Role','codex','Duty',1,'then','then'); INSERT INTO project_agent_launches VALUES('r','op','{\"keep\":true}'); INSERT INTO project_task_executions VALUES('x','t','p','r','request','accepted',NULL,'{\"phase\":\"accepted\",\"keep\":true}'); INSERT INTO project_task_execution_requests VALUES('t','request','x')");
  const before=allData(old);old.close();const runtime=await createProjectTaskRuntime({home});try{
   expect(runtime.status()).toEqual({status:'ready',schemaVersion:14});const db=runtime.requireDatabase();
   const after=allData(db);expect(after.projects).toEqual(before.projects!.map(row=>({description:'',...row,instructions:''})));
   if(version===13)expect({...after,projects:before.projects}).toEqual(before);
   else {expect(after.tasks).toEqual(before.tasks!.map(row=>({...row,type:'task',assignee_role_id:null,result:'',return_reason:'',progress_note:'',continuation_pending:0})));for(const table of ['auth_devices','auth_sessions','auth_meta','task_events'])expect(after[table]).toEqual(before[table]);}
   expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);expect(await runtime.requireStore().getProject('p')).not.toHaveProperty('instructions');
   const backups=fs.readdirSync(path.join(directory,'backups','project-task')).filter(name=>name.startsWith('pre-v14-'));expect(backups).toHaveLength(1);const backupFile=path.join(directory,'backups','project-task',backups[0]!);expect(verifyProjectBackup(backupFile)).toBe(true);
   const backup=new DatabaseSync(backupFile,{readOnly:true});try{expect(Object.values(backup.prepare('PRAGMA user_version').get()!)[0]).toBe(version);expect(allData(backup)).toEqual(before)}finally{backup.close()}
  }finally{await runtime.close()}
 });
});
