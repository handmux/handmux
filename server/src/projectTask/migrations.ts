import type { DatabaseSync } from 'node:sqlite';
import { PROJECT_TASK_SCHEMA_VERSION, ProjectTaskError } from './schema.js';

const V2_AUTH_SCHEMA = `
CREATE TABLE auth_devices (
 id TEXT PRIMARY KEY, pairing_request_id TEXT NOT NULL UNIQUE,
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
 browser_summary TEXT NOT NULL, authorized_at INTEGER NOT NULL,
 expires_at INTEGER, last_used_at INTEGER NOT NULL, revoked_at INTEGER
) STRICT;
CREATE TABLE auth_sessions (
 id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES auth_devices(id),
 secret_hash TEXT NOT NULL UNIQUE, origin TEXT NOT NULL,
 transport TEXT NOT NULL CHECK(transport IN ('http', 'https')),
 created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL, revoked_at INTEGER
) STRICT;
CREATE INDEX auth_sessions_device ON auth_sessions(device_id);
CREATE INDEX auth_devices_expiry ON auth_devices(expires_at) WHERE revoked_at IS NULL;
CREATE TABLE auth_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`;

const V1_SCHEMA = `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
  root_path TEXT NOT NULL,
  repository_root TEXT,
  default_agent TEXT CHECK(default_agent IN ('codex', 'claude') OR default_agent IS NULL),
  execution_mode TEXT NOT NULL CHECK(execution_mode IN ('project-root', 'worktree')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX projects_active_root
ON projects(root_path)
WHERE archived_at IS NULL;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 240),
  objective TEXT NOT NULL DEFAULT '',
  acceptance_criteria_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(acceptance_criteria_json)),
  scope TEXT,
  constraints TEXT,
  references_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(references_json)),
  status TEXT NOT NULL CHECK(status IN ('draft', 'ready', 'canceled')),
  priority TEXT NOT NULL DEFAULT 'none' CHECK(priority IN ('none', 'high', 'medium', 'low')),
  brief_version INTEGER NOT NULL DEFAULT 1 CHECK(brief_version >= 1),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX tasks_project_status_updated
ON tasks(project_id, status, archived_at, updated_at DESC);

CREATE TABLE task_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK(type IN (
    'task.created', 'task.updated', 'task.promoted', 'task.canceled', 'task.archived'
  )),
  actor TEXT NOT NULL CHECK(actor IN ('user', 'system')),
  task_version INTEGER NOT NULL CHECK(task_version >= 1),
  brief_version INTEGER NOT NULL CHECK(brief_version >= 1),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX task_events_task_created
ON task_events(task_id, created_at, id);
`;

export function pragmaValue(db: DatabaseSync, name: string): number | string | null {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined;
  const value = row ? Object.values(row)[0] : null;
  return typeof value === 'number' || typeof value === 'string' ? value : null;
}

export function configureProjectDatabase(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');
}

export function migrateProjectDatabase(db: DatabaseSync): number {
  const current = Number(pragmaValue(db, 'user_version') ?? 0);
  if (current > PROJECT_TASK_SCHEMA_VERSION) {
    throw new ProjectTaskError(
      'PROJECT_STORE_TOO_NEW',
      503,
      `Project data requires a newer handmux version (schema ${current})`,
    );
  }
  if (current === PROJECT_TASK_SCHEMA_VERSION) return current;

  // Rebuilding `tasks` changes the table that `task_events` references. SQLite
  // only permits dropping that parent while foreign-key enforcement is off;
  // the migration is still guarded by the surrounding transaction and the
  // pragma is restored before returning.
  const rebuildTasks = current < 10;
  if (rebuildTasks) db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN IMMEDIATE');
  try {
    if (current === 0) db.exec(V1_SCHEMA);
    if (current < 2) {
      db.exec(V2_AUTH_SCHEMA);
      // Public releases before trusted-device/auth-origin protection used schema 1 and
      // allowed a valid Token from every known entry point. Preserve that behavior when
      // upgrading an existing schema-1 database; a brand-new database (version 0) keeps
      // the secure defaults applied by DeviceAuthService.
      if (current === 1) {
        db.exec("INSERT INTO auth_meta(key,value) VALUES('trusted_device_enabled','0'),('trusted_origin_enabled','0')");
      }
    }
    if (current < 3) db.exec('ALTER TABLE auth_devices ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1)');
    if (current < 4) {
      // Schema 1 created the task status check before the three-state task
      // lifecycle was finalized. Rebuild the table so existing rows keep their
      // status and event history while accepting the new values.
      db.exec(`
        CREATE TABLE tasks_v4 (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
          title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 240),
          objective TEXT NOT NULL DEFAULT '',
          acceptance_criteria_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(acceptance_criteria_json)),
          scope TEXT,
          constraints TEXT,
          references_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(references_json)),
          status TEXT NOT NULL CHECK(status IN ('draft', 'ready', 'in-progress', 'completed', 'canceled')),
          priority TEXT NOT NULL DEFAULT 'none' CHECK(priority IN ('none', 'high', 'medium', 'low')),
          brief_version INTEGER NOT NULL DEFAULT 1 CHECK(brief_version >= 1),
          version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
          archived_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
        INSERT INTO tasks_v4 (
          id, project_id, title, objective, acceptance_criteria_json, scope, constraints,
          references_json, status, priority, brief_version, version, archived_at, created_at, updated_at
        ) SELECT
          id, project_id, title, objective, acceptance_criteria_json, scope, constraints,
          references_json, status, priority, brief_version, version, archived_at, created_at, updated_at
        FROM tasks;
        DROP TABLE tasks;
        ALTER TABLE tasks_v4 RENAME TO tasks;
        CREATE INDEX tasks_project_status_updated
        ON tasks(project_id, status, archived_at, updated_at DESC);
      `);
    }
    // Keep these additive Project Agents migrations compatible across worktrees.
    // Column-specific writes preserve data owned by other feature APIs.
    if (current < 5) db.exec("ALTER TABLE projects ADD COLUMN description TEXT NOT NULL DEFAULT ''");
    if (current < 6) db.exec(`
      CREATE TABLE project_agent_roles (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
        agent_id TEXT NOT NULL CHECK(length(trim(agent_id)) > 0),
        responsibilities TEXT NOT NULL DEFAULT '',
        version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX project_agent_roles_project ON project_agent_roles(project_id, created_at, id);
    `);
    if (current < 7) db.exec(`
      CREATE TABLE project_agent_launches (
        role_id TEXT PRIMARY KEY REFERENCES project_agent_roles(id) ON DELETE CASCADE,
        operation_id TEXT NOT NULL UNIQUE,
        record_json TEXT NOT NULL CHECK(json_valid(record_json))
      ) STRICT;
    `);
    if (current < 8) db.exec(`
      CREATE TABLE project_terminals (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        request_id TEXT NOT NULL,
        record_json TEXT NOT NULL CHECK(json_valid(record_json)),
        closed_at TEXT,
        UNIQUE(project_id, request_id)
      ) STRICT;
      CREATE INDEX project_terminals_project ON project_terminals(project_id);
    `);
    if (current < 10) db.exec(`
      -- The role-deletion trigger references tasks; recreate it around the parent rebuild.
      DROP TRIGGER IF EXISTS project_agent_role_clear_task_assignees;
      CREATE TABLE tasks_v10 (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        title TEXT NOT NULL DEFAULT '' CHECK(length(trim(title)) <= 240),
        objective TEXT NOT NULL DEFAULT '',
        acceptance_criteria_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(acceptance_criteria_json)),
        scope TEXT, constraints TEXT,
        references_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(references_json)),
        status TEXT NOT NULL CHECK(status IN ('draft','ready','in-progress','in-review','completed','archived','canceled')),
        priority TEXT NOT NULL DEFAULT 'none' CHECK(priority IN ('none','high','medium','low')),
        brief_version INTEGER NOT NULL DEFAULT 1 CHECK(brief_version >= 1),
        version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
        archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'task' CHECK(type IN ('feature','bug','task')),
        assignee_role_id TEXT REFERENCES project_agent_roles(id) ON DELETE SET NULL,
        result TEXT NOT NULL DEFAULT '', return_reason TEXT NOT NULL DEFAULT ''
      ) STRICT;
      INSERT INTO tasks_v10 (
        id, project_id, title, objective, acceptance_criteria_json, scope, constraints,
        references_json, status, priority, brief_version, version, archived_at, created_at, updated_at
        ${current >= 9 ? ', type, assignee_role_id, result, return_reason' : ''}
      ) SELECT id, project_id, title, objective, acceptance_criteria_json, scope, constraints,
        references_json, status, priority, brief_version, version, archived_at, created_at, updated_at
        ${current >= 9 ? ', type, assignee_role_id, result, return_reason' : ''}
        FROM tasks;
      DROP TABLE tasks;
      ALTER TABLE tasks_v10 RENAME TO tasks;
      CREATE INDEX tasks_project_status_updated ON tasks(project_id,status,archived_at,updated_at DESC);
      CREATE INDEX tasks_project_created ON tasks(project_id,created_at DESC,id);
      -- Both individual role deletion and project archive delete from this parent table.
      -- Record the content change before clearing the FK, inside the actual DELETE statement;
      -- any event/update/delete failure rolls the entire statement back together.
      CREATE TRIGGER project_agent_role_clear_task_assignees
      BEFORE DELETE ON project_agent_roles
      BEGIN
        INSERT INTO task_events (
          id, task_id, type, actor, task_version, brief_version, payload_json, created_at
        ) SELECT lower(hex(randomblob(16))), id, 'task.updated', 'system', version + 1,
          brief_version,
          json_object('changedFields', json_array('assigneeRoleId'),
            'reason', 'assignee-role-deleted', 'roleId', OLD.id),
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM tasks WHERE assignee_role_id = OLD.id;
        UPDATE tasks SET assignee_role_id = NULL, version = version + 1,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE assignee_role_id = OLD.id;
      END;
    `);
    if (current < 11) db.exec("ALTER TABLE tasks ADD COLUMN progress_note TEXT NOT NULL DEFAULT ''");
    if (current < 12) db.exec(`
      CREATE TABLE project_task_executions (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), project_id TEXT NOT NULL,
        role_id TEXT NOT NULL, request_id TEXT NOT NULL, phase TEXT NOT NULL, closed_at TEXT,
        record_json TEXT NOT NULL CHECK(json_valid(record_json)),
        UNIQUE(task_id, request_id)
      ) STRICT;
      CREATE TABLE project_task_execution_requests (
        task_id TEXT NOT NULL REFERENCES tasks(id), request_id TEXT NOT NULL,
        execution_id TEXT NOT NULL REFERENCES project_task_executions(id),
        PRIMARY KEY(task_id,request_id)
      ) STRICT;
      CREATE INDEX project_task_executions_project ON project_task_executions(project_id,phase);
      CREATE UNIQUE INDEX project_task_execution_active ON project_task_executions(task_id)
        WHERE closed_at IS NULL AND phase IN ('queued','dispatching','unknown','accepted');
    `);
    if (current < 13) db.exec(`
      ALTER TABLE tasks ADD COLUMN continuation_pending INTEGER NOT NULL DEFAULT 0 CHECK(continuation_pending IN (0,1));
      -- Schema 12 return kept the accepted attempt open. Only this proven returned
      -- state starts a new repair cycle; manual and unconfirmed deliveries stay intact.
      UPDATE tasks SET continuation_pending=1
      WHERE status='in-progress' AND archived_at IS NULL AND length(trim(return_reason))>0
        AND EXISTS (SELECT 1 FROM project_task_executions e
          WHERE e.task_id=tasks.id AND e.closed_at IS NULL AND e.phase='accepted');
      UPDATE project_task_executions SET
        closed_at=(SELECT updated_at FROM tasks WHERE id=task_id),
        record_json=json_set(record_json,'$.closedAt',(SELECT updated_at FROM tasks WHERE id=task_id),
          '$.closedBy','return','$.result',(SELECT result FROM tasks WHERE id=task_id),
          '$.reviewReturnReason',(SELECT return_reason FROM tasks WHERE id=task_id))
      WHERE closed_at IS NULL AND phase='accepted'
        AND task_id IN (SELECT id FROM tasks WHERE continuation_pending=1);
    `);
    if (current < 14) db.exec("ALTER TABLE projects ADD COLUMN instructions TEXT NOT NULL DEFAULT ''");
    if (db.prepare('PRAGMA foreign_key_check').all().length) {
      throw new ProjectTaskError('PROJECT_STORE_CORRUPT', 503, 'Project data has broken references; migration was rolled back');
    }
    db.exec(`PRAGMA user_version = ${PROJECT_TASK_SCHEMA_VERSION}`);
    db.exec('COMMIT');
    if (rebuildTasks) db.exec('PRAGMA foreign_keys = ON');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
    if (rebuildTasks) db.exec('PRAGMA foreign_keys = ON');
    throw error;
  }
  return PROJECT_TASK_SCHEMA_VERSION;
}
