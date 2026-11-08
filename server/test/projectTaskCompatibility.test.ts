import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { configureProjectDatabase, migrateProjectDatabase, pragmaValue } from '../src/projectTask/migrations.js';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import { verifyProjectBackup } from '../src/projectTask/backup.js';
import {PROJECT_TASK_SCHEMA_VERSION} from '../src/projectTask/schema.js';
import { tmpHome } from './tmphome.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const schema4 = fs.readFileSync(new URL('./fixtures/project-task/schema-v4.sql', import.meta.url), 'utf8');
const additions8 = fs.readFileSync(new URL('./fixtures/project-task/schema-v8-additions.sql', import.meta.url), 'utf8');

function seedVersion4(db: import('node:sqlite').DatabaseSync, root: string): void {
  db.exec(schema4);
  db.prepare(`INSERT INTO projects
    (id, name, root_path, execution_mode, created_at, updated_at)
    VALUES ('project', 'Existing project', ?, 'project-root', 'then', 'then')`).run(root);
  db.exec(`
    INSERT INTO tasks (id, project_id, title, objective, status, created_at, updated_at)
    VALUES ('task', 'project', 'Existing task', 'Keep this task', 'in-progress', 'then', 'then');
    INSERT INTO task_events (id, task_id, type, actor, task_version, brief_version, payload_json, created_at)
    VALUES ('event', 'task', 'task.created', 'user', 1, 1, '{}', 'then');
    INSERT INTO auth_meta (key, value) VALUES ('token_generation', 'must-survive');
    INSERT INTO auth_devices (id, pairing_request_id, name, browser_summary, authorized_at, last_used_at)
    VALUES ('device', 'pairing', 'Existing phone', 'Safari', 1, 1);
    INSERT INTO auth_sessions (id, device_id, secret_hash, origin, transport, created_at, last_used_at)
    VALUES ('session', 'device', 'existing-hash', 'http://localhost:19999', 'http', 1, 1);
  `);
}

function schema(db: import('node:sqlite').DatabaseSync): unknown[] {
  return db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all()
    .map((row) => ({ ...row, sql: String(row.sql).replace(/\s+/g, ' ').trim() }));
}

function seedVersion7(db: import('node:sqlite').DatabaseSync): void {
  db.exec(additions8.slice(0, additions8.indexOf('CREATE TABLE project_terminals')));
  db.exec(`
    PRAGMA user_version = 7;
    UPDATE projects SET description = 'Worktree project description';
    INSERT INTO project_agent_roles (id, project_id, name, agent_id, responsibilities, created_at, updated_at)
    VALUES ('role', 'project', 'Reviewer', 'codex', 'Review changes', 'then', 'then');
    INSERT INTO project_agent_launches (role_id, operation_id, record_json)
    VALUES ('role', 'operation', '{"windowId":"@743","paneId":"%1192","state":"ready"}');
  `);
}

function data(db: import('node:sqlite').DatabaseSync): Record<string, unknown[]> {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
  return Object.fromEntries(tables.map(({ name }) => [String(name), db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
}

// Every historical field remains exact; only additive current fields/tables get defaults.
function upgradedData(before:Record<string,unknown[]>):Record<string,unknown[]>{return {
 ...before,projects:before.projects!.map(project=>({description:'',...(project as object),instructions:''})),
 tasks:before.tasks!.map(task=>({...task as object,type:'task',assignee_role_id:null,result:'',return_reason:'',progress_note:'',continuation_pending:0})),
 project_agent_roles:before.project_agent_roles??[],project_agent_launches:before.project_agent_launches??[],project_terminals:before.project_terminals??[],
 project_task_executions:[],project_task_execution_requests:[],
};}

describe('known worktree Project database compatibility', () => {
  it.each([5, 6])('upgrades an intermediate worktree schema %i without reapplying earlier additions', (version) => {
    const db = new DatabaseSync(':memory:');
    try {
      seedVersion4(db, '/repo');
      const nextMigration = version === 5 ? 'CREATE TABLE project_agent_roles' : 'CREATE TABLE project_agent_launches';
      db.exec(additions8.slice(0, additions8.indexOf(nextMigration)));
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec("UPDATE projects SET description = 'Keep the existing description'");
      expect(migrateProjectDatabase(db)).toBe(PROJECT_TASK_SCHEMA_VERSION);
      expect(db.prepare('SELECT description FROM projects').get()).toEqual({ description: 'Keep the existing description' });
      expect(db.prepare('SELECT * FROM project_agent_launches').all()).toEqual([]);
      expect(db.prepare('SELECT * FROM project_terminals').all()).toEqual([]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it.each([4, 7])('upgrades schema %i to the exact current schema after a verified backup', async (version) => {
    const home = tmpHome(`hm-project-v${version}-current-`);
    const root = path.join(home, 'repo');
    const directory = path.join(home, '.handmux');
    await fsp.mkdir(root);
    await fsp.mkdir(directory);
    const database = path.join(directory, 'handmux.sqlite');
    const old = new DatabaseSync(database);
    seedVersion4(old, root);
    if (version === 7) seedVersion7(old);
    const beforeSchema = schema(old);
    const beforeData = data(old);
    old.close();

    const runtime = await createProjectTaskRuntime({ home });
    try {
      expect(runtime.status()).toEqual({ status: 'ready', schemaVersion: PROJECT_TASK_SCHEMA_VERSION });
      const db = runtime.requireDatabase();
      expect(data(db)).toEqual(upgradedData(beforeData));
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      const reference = new DatabaseSync(':memory:');
      try {
        migrateProjectDatabase(reference);
        expect(schema(db)).toEqual(schema(reference));
      } finally { reference.close(); }
      const backupDir = path.join(directory, 'backups', 'project-task');
      const backups = (await fsp.readdir(backupDir)).filter((file) => file.startsWith(`pre-v${PROJECT_TASK_SCHEMA_VERSION}-`));
      expect(backups).toHaveLength(1);
      const backupPath = path.join(backupDir, backups[0]!);
      expect(verifyProjectBackup(backupPath)).toBe(true);
      const backup = new DatabaseSync(backupPath, { readOnly: true });
      try {
        expect(pragmaValue(backup, 'user_version')).toBe(version);
        expect(schema(backup)).toEqual(beforeSchema);
        expect(data(backup)).toEqual(beforeData);
      } finally { backup.close(); }
    } finally { await runtime.close(); }
  });

  it('opens existing schema 8, preserves launch configuration during ordinary writes and removes it on archive', async () => {
    const home = tmpHome('hm-project-existing-v8-');
    const root = path.join(home, 'repo');
    const directory = path.join(home, '.handmux');
    await fsp.mkdir(root);
    await fsp.mkdir(directory);
    const old = new DatabaseSync(path.join(directory, 'handmux.sqlite'));
    seedVersion4(old, root);
    seedVersion7(old);
    old.exec(additions8.slice(additions8.indexOf('CREATE TABLE project_terminals')));
    old.exec(`
      INSERT INTO project_terminals (id, project_id, request_id, record_json, closed_at) VALUES
      ('terminal-open', 'project', 'request-open', '{"windowId":"@744","paneId":"%1193","state":"ready","extension":{"keep":true}}', NULL),
      ('terminal-closed', 'project', 'request-closed', '{"windowId":"@745","paneId":"%1194","state":"closed"}', 'then');
    `);
    const before = data(old);
    const role = before.project_agent_roles?.[0];
    const binding = before.project_agent_launches?.[0];
    old.close();

    let afterWrites: Record<string, unknown[]> = {};
    const newRoot = path.join(home, 'new-repo');
    let createdId = '';
    const runtime = await createProjectTaskRuntime({ home });
    try {
      expect(runtime.status()).toEqual({ status: 'ready', schemaVersion: PROJECT_TASK_SCHEMA_VERSION });
      expect(data(runtime.requireDatabase())).toEqual(upgradedData(before));
      const store = runtime.requireStore();
      expect(await store.getProject('project')).toMatchObject({ name: 'Existing project' });
      await store.updateProject('project', { name: 'Renamed on master', expectedVersion: 1 });
      await store.applyProjectTaskAction('project','task',{action:'submit',result:'Reviewed existing task',expectedVersion:1});
      await store.applyProjectTaskAction('project','task',{action:'complete',expectedVersion:2});
      const db = runtime.requireDatabase();
      expect(db.prepare('SELECT description FROM projects WHERE id = ?').get('project'))
        .toEqual({ description: 'Worktree project description' });
      expect(db.prepare('SELECT * FROM project_agent_roles WHERE id = ?').get('role')).toEqual(role);
      expect(db.prepare('SELECT * FROM project_agent_launches WHERE role_id = ?').get('role')).toEqual(binding);
      await store.archiveProject('project', { expectedVersion: 2 });
      await fsp.mkdir(newRoot);
      const created = await store.createProject({ name: 'Created on master', rootPath: newRoot });
      createdId = created.id;
      expect(db.prepare('SELECT description FROM projects WHERE id = ?').get('project'))
        .toEqual({ description: 'Worktree project description' });
      expect(db.prepare('SELECT description FROM projects WHERE id = ?').get(created.id)).toEqual({ description: '' });
      afterWrites = data(db);
      for (const table of ['auth_devices', 'auth_sessions', 'auth_meta', 'project_terminals']) {
        expect(afterWrites[table]).toEqual(before[table]);
      }
      expect(db.prepare("SELECT * FROM projects WHERE id = 'project'").get()).toEqual({
        ...(upgradedData(before).projects?.[0] as object), name: 'Renamed on master', version: 3,
        archived_at: expect.any(String), updated_at: expect.any(String),
      });
      expect(db.prepare("SELECT * FROM task_events WHERE id = 'event'").all()).toEqual(before.task_events);
      expect(db.prepare("SELECT * FROM tasks WHERE id = 'task'").get()).toEqual({
        ...(upgradedData(before).tasks?.[0] as object), status: 'completed', result:'Reviewed existing task', version: 3, updated_at: expect.any(String),
      });
      expect(db.prepare('SELECT * FROM project_agent_roles WHERE project_id = ?').all('project')).toEqual([]);
      expect(db.prepare('SELECT * FROM project_agent_launches WHERE role_id = ?').get('role')).toBeUndefined();
      expect(await store.getProject('project')).toMatchObject({
        name: 'Renamed on master', rootPath: root, version: 3, archivedAt: expect.any(String),
      });
      expect(await store.getTask('task')).toMatchObject({ status: 'completed', version: 3 });
      expect((await fsp.stat(root)).isDirectory()).toBe(true);
      expect(await store.getProject(created.id)).toMatchObject({ rootPath: await fsp.realpath(newRoot), archivedAt: null });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(pragmaValue(db, 'user_version')).toBe(PROJECT_TASK_SCHEMA_VERSION);
    } finally { await runtime.close(); }

    const reopened = await createProjectTaskRuntime({ home });
    try {
      expect(reopened.status()).toEqual({ status: 'ready', schemaVersion: PROJECT_TASK_SCHEMA_VERSION });
      expect(await reopened.requireStore().getTask('task')).toMatchObject({ status: 'completed', version: 3 });
      expect(data(reopened.requireDatabase())).toEqual(afterWrites);
      expect(reopened.requireDatabase().prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      const db = reopened.requireDatabase();
      expect(db.prepare('SELECT * FROM project_agent_roles WHERE project_id = ?').all('project')).toEqual([]);
      expect(db.prepare('SELECT * FROM project_agent_launches WHERE role_id = ?').get('role')).toBeUndefined();
      expect(db.prepare('SELECT description FROM projects WHERE id = ?').get('project'))
        .toEqual({ description: 'Worktree project description' });
      expect(await reopened.requireStore().getProject('project')).toMatchObject({
        name: 'Renamed on master', rootPath: root, version: 3, archivedAt: expect.any(String),
      });
      expect(await reopened.requireStore().getProject(createdId)).toMatchObject({
        name: 'Created on master', rootPath: await fsp.realpath(newRoot), archivedAt: null,
      });
      expect((await fsp.stat(root)).isDirectory()).toBe(true);
      expect((await fsp.stat(newRoot)).isDirectory()).toBe(true);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(pragmaValue(db, 'user_version')).toBe(PROJECT_TASK_SCHEMA_VERSION);
      const backupDir = path.join(directory, 'backups', 'project-task');
      const backups=(await fsp.readdir(backupDir)).filter(file=>file.startsWith(`pre-v${PROJECT_TASK_SCHEMA_VERSION}-`));expect(backups).toHaveLength(1);expect(verifyProjectBackup(path.join(backupDir,backups[0]!))).toBe(true);
    } finally { await reopened.close(); }
  });

  it.each([4, 7])('rolls back schema %i when the new terminal table cannot be created', (version) => {
    const db = new DatabaseSync(':memory:');
    try {
      configureProjectDatabase(db);
      seedVersion4(db, '/repo');
      if (version === 7) seedVersion7(db);
      db.exec('CREATE TABLE project_terminals (conflict TEXT)');
      const beforeSchema = schema(db);
      const beforeData = data(db);
      expect(() => migrateProjectDatabase(db)).toThrow('already exists');
      expect(pragmaValue(db, 'user_version')).toBe(version);
      expect(pragmaValue(db, 'foreign_keys')).toBe(1);
      expect(schema(db)).toEqual(beforeSchema);
      expect(data(db)).toEqual(beforeData);
    } finally { db.close(); }
  });

  it('refuses a schema newer than current without downgrading or changing existing data', async () => {
    const home = tmpHome('hm-project-future-');
    const directory = path.join(home, '.handmux');
    await fsp.mkdir(directory);
    const database = path.join(directory, 'handmux.sqlite');
    const future = new DatabaseSync(database);
    seedVersion4(future, '/repo');
    future.exec(additions8 + `CREATE TABLE future_data (value TEXT); INSERT INTO future_data VALUES ('retain'); PRAGMA user_version = ${PROJECT_TASK_SCHEMA_VERSION+1}`);
    const before = schema(future);
    const beforeData = data(future);
    future.close();
    const runtime = await createProjectTaskRuntime({ home });
    try {
      expect(runtime.status()).toMatchObject({
        status: 'unavailable', schemaVersion: PROJECT_TASK_SCHEMA_VERSION+1, error: { code: 'PROJECT_STORE_TOO_NEW' },
      });
    } finally { await runtime.close(); }
    const checked = new DatabaseSync(database, { readOnly: true });
    try {
      expect(pragmaValue(checked, 'user_version')).toBe(PROJECT_TASK_SCHEMA_VERSION+1);
      expect(schema(checked)).toEqual(before);
      expect(data(checked)).toEqual(beforeData);
      expect(checked.prepare('SELECT value FROM future_data').get()).toEqual({ value: 'retain' });
    } finally { checked.close(); }
  });
});
