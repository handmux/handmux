import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { configureProjectDatabase, migrateProjectDatabase, pragmaValue } from '../src/projectTask/migrations.js';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import { verifyProjectBackup } from '../src/projectTask/backup.js';
import { tmpHome } from './tmphome.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const schema4 = fs.readFileSync(new URL('./fixtures/project-task/schema-v4.sql', import.meta.url), 'utf8');
const additions7 = fs.readFileSync(new URL('./fixtures/project-task/schema-v7-additions.sql', import.meta.url), 'utf8');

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
  `);
}

function schema(db: import('node:sqlite').DatabaseSync): unknown[] {
  return db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all()
    .map((row) => ({ ...row, sql: String(row.sql).replace(/\s+/g, ' ').trim() }));
}

describe('known worktree Project database compatibility', () => {
  it.each([5, 6])('upgrades an intermediate worktree schema %i without reapplying earlier additions', (version) => {
    const db = new DatabaseSync(':memory:');
    try {
      seedVersion4(db, '/repo');
      const nextMigration = version === 5 ? 'CREATE TABLE project_agent_roles' : 'CREATE TABLE project_agent_launches';
      db.exec(additions7.slice(0, additions7.indexOf(nextMigration)));
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec("UPDATE projects SET description = 'Keep the existing description'");
      expect(migrateProjectDatabase(db)).toBe(7);
      expect(db.prepare('SELECT description FROM projects').get()).toEqual({ description: 'Keep the existing description' });
      expect(db.prepare('SELECT * FROM project_agent_launches').all()).toEqual([]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('upgrades schema 4 to the exact additive worktree schema 7 after a verified backup', async () => {
    const home = tmpHome('hm-project-v4-v7-');
    const root = path.join(home, 'repo');
    const directory = path.join(home, '.handmux');
    await fsp.mkdir(root);
    await fsp.mkdir(directory);
    const database = path.join(directory, 'handmux.sqlite');
    const old = new DatabaseSync(database);
    seedVersion4(old, root);
    const task = old.prepare('SELECT * FROM tasks').get();
    const event = old.prepare('SELECT * FROM task_events').get();
    old.close();

    const runtime = await createProjectTaskRuntime({ home });
    try {
      expect(runtime.status()).toEqual({ status: 'ready', schemaVersion: 7 });
      const db = runtime.requireDatabase();
      expect(db.prepare('SELECT * FROM tasks').get()).toEqual(task);
      expect(db.prepare('SELECT * FROM task_events').get()).toEqual(event);
      expect(db.prepare('SELECT description FROM projects').get()).toEqual({ description: '' });
      expect(db.prepare("SELECT value FROM auth_meta WHERE key = 'token_generation'").get())
        .toEqual({ value: 'must-survive' });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      const reference = new DatabaseSync(':memory:');
      try {
        reference.exec(schema4 + additions7);
        expect(schema(db)).toEqual(schema(reference));
      } finally { reference.close(); }
      const backupDir = path.join(directory, 'backups', 'project-task');
      const backups = (await fsp.readdir(backupDir)).filter((file) => file.startsWith('pre-v7-'));
      expect(backups).toHaveLength(1);
      const backupPath = path.join(backupDir, backups[0]!);
      expect(verifyProjectBackup(backupPath)).toBe(true);
      const backup = new DatabaseSync(backupPath, { readOnly: true });
      try {
        expect(pragmaValue(backup, 'user_version')).toBe(4);
        expect(backup.prepare('SELECT * FROM tasks').get()).toEqual(task);
      } finally { backup.close(); }
    } finally { await runtime.close(); }
  });

  it('opens existing schema 7 and preserves worktree descriptions, roles and launch bindings across master writes', async () => {
    const home = tmpHome('hm-project-existing-v7-');
    const root = path.join(home, 'repo');
    const directory = path.join(home, '.handmux');
    await fsp.mkdir(root);
    await fsp.mkdir(directory);
    const old = new DatabaseSync(path.join(directory, 'handmux.sqlite'));
    seedVersion4(old, root);
    old.exec(additions7);
    old.exec(`
      UPDATE projects SET description = 'Worktree project description';
      INSERT INTO project_agent_roles (id, project_id, name, agent_id, responsibilities, created_at, updated_at)
      VALUES ('role', 'project', 'Reviewer', 'codex', 'Review changes', 'then', 'then');
      INSERT INTO project_agent_launches (role_id, operation_id, record_json)
      VALUES ('role', 'operation', '{"windowId":"@743","paneId":"%1192","state":"ready"}');
    `);
    const role = old.prepare('SELECT * FROM project_agent_roles').get();
    const binding = old.prepare('SELECT * FROM project_agent_launches').get();
    old.close();

    const runtime = await createProjectTaskRuntime({ home });
    try {
      expect(runtime.status()).toEqual({ status: 'ready', schemaVersion: 7 });
      const store = runtime.requireStore();
      expect(await store.getProject('project')).toMatchObject({ name: 'Existing project' });
      await store.updateProject('project', { name: 'Renamed on master', expectedVersion: 1 });
      await store.setTaskStatus('task', { status: 'completed', expectedVersion: 1 });
      await store.archiveProject('project', { expectedVersion: 2 });
      const newRoot = path.join(home, 'new-repo');
      await fsp.mkdir(newRoot);
      const created = await store.createProject({ name: 'Created on master', rootPath: newRoot });
      const db = runtime.requireDatabase();
      expect(db.prepare('SELECT description FROM projects WHERE id = ?').get('project'))
        .toEqual({ description: 'Worktree project description' });
      expect(db.prepare('SELECT description FROM projects WHERE id = ?').get(created.id)).toEqual({ description: '' });
      expect(db.prepare('SELECT * FROM project_agent_roles').get()).toEqual(role);
      expect(db.prepare('SELECT * FROM project_agent_launches').get()).toEqual(binding);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(pragmaValue(db, 'user_version')).toBe(7);
    } finally { await runtime.close(); }

    const reopened = await createProjectTaskRuntime({ home });
    try {
      expect(reopened.status()).toEqual({ status: 'ready', schemaVersion: 7 });
      expect(await reopened.requireStore().getTask('task')).toMatchObject({ status: 'completed', version: 2 });
      expect(reopened.requireDatabase().prepare('SELECT * FROM project_agent_launches').get()).toEqual(binding);
      const backupDir = path.join(directory, 'backups', 'project-task');
      expect((await fsp.readdir(backupDir)).filter((file) => file.startsWith('pre-v'))).toEqual([]);
    } finally { await reopened.close(); }
  });

  it('rolls back all additive migrations if a later table cannot be created', () => {
    const db = new DatabaseSync(':memory:');
    try {
      configureProjectDatabase(db);
      seedVersion4(db, '/repo');
      db.exec('CREATE TABLE project_agent_launches (conflict TEXT)');
      expect(() => migrateProjectDatabase(db)).toThrow('already exists');
      expect(pragmaValue(db, 'user_version')).toBe(4);
      expect(pragmaValue(db, 'foreign_keys')).toBe(1);
      expect(db.prepare('PRAGMA table_info(projects)').all().some((column) => column.name === 'description')).toBe(false);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'project_agent_roles'").get()).toBeUndefined();
      expect(db.prepare('SELECT title FROM tasks').get()).toEqual({ title: 'Existing task' });
    } finally { db.close(); }
  });

  it('refuses unknown schema 8 without downgrading or changing existing data', async () => {
    const home = tmpHome('hm-project-future-v8-');
    const directory = path.join(home, '.handmux');
    await fsp.mkdir(directory);
    const database = path.join(directory, 'handmux.sqlite');
    const future = new DatabaseSync(database);
    seedVersion4(future, '/repo');
    future.exec(additions7 + 'CREATE TABLE future_data (value TEXT); INSERT INTO future_data VALUES (\'retain\'); PRAGMA user_version = 8');
    const before = schema(future);
    future.close();
    const runtime = await createProjectTaskRuntime({ home });
    try {
      expect(runtime.status()).toMatchObject({
        status: 'unavailable', schemaVersion: 8, error: { code: 'PROJECT_STORE_TOO_NEW' },
      });
    } finally { await runtime.close(); }
    const checked = new DatabaseSync(database, { readOnly: true });
    try {
      expect(pragmaValue(checked, 'user_version')).toBe(8);
      expect(schema(checked)).toEqual(before);
      expect(checked.prepare('SELECT value FROM future_data').get()).toEqual({ value: 'retain' });
    } finally { checked.close(); }
  });
});

describe('deploy Project schema preflight', () => {
  // Execute only the embedded read-only check, never deploy.sh or its install/restart flow.
  const deploy = fs.readFileSync(new URL('../../deploy.sh', import.meta.url), 'utf8');
  const preflight = /node --input-type=module -e '([\s\S]*?)\n    '/.exec(deploy)?.[1];

  it.each([7, 8])('checks the live WAL schema %i before a master deployment', (version) => {
    expect(preflight).toBeTruthy();
    const home = tmpHome('hm-project-deploy-preflight-');
    const database = path.join(home, 'handmux.sqlite');
    const db = new DatabaseSync(database);
    try {
      configureProjectDatabase(db);
      seedVersion4(db, '/repo');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.exec(additions7);
      db.exec(`PRAGMA user_version = ${version}`);
      // The main file still says 4: inspecting only it would miss the live schema.
      expect(fs.readFileSync(database).readUInt32BE(60)).toBe(4);
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', preflight!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          HANDMUX_PROJECT_SCHEMA_SOURCE: fileURLToPath(new URL('../src/projectTask/schema.ts', import.meta.url)),
          HANDMUX_PROJECT_SCHEMA_DB: database,
        },
      });
      expect(result.status).toBe(version === 7 ? 0 : 1);
      if (version === 8) expect(result.stderr).toContain('schema 8 is newer than this source (schema 7)');
      expect(pragmaValue(db, 'user_version')).toBe(version);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });
});
