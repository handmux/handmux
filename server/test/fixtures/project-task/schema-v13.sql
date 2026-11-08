-- Frozen schema 13 from production migrations at c869fef7.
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
, description TEXT NOT NULL DEFAULT '') STRICT;

CREATE UNIQUE INDEX projects_active_root
ON projects(root_path)
WHERE archived_at IS NULL;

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

CREATE TABLE auth_devices (
 id TEXT PRIMARY KEY, pairing_request_id TEXT NOT NULL UNIQUE,
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
 browser_summary TEXT NOT NULL, authorized_at INTEGER NOT NULL,
 expires_at INTEGER, last_used_at INTEGER NOT NULL, revoked_at INTEGER
, version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1)) STRICT;

CREATE TABLE auth_sessions (
 id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES auth_devices(id),
 secret_hash TEXT NOT NULL UNIQUE, origin TEXT NOT NULL,
 transport TEXT NOT NULL CHECK(transport IN ('http', 'https')),
 created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL, revoked_at INTEGER
) STRICT;

CREATE INDEX auth_sessions_device ON auth_sessions(device_id);

CREATE INDEX auth_devices_expiry ON auth_devices(expires_at) WHERE revoked_at IS NULL;

CREATE TABLE auth_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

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

CREATE TABLE project_agent_launches (
        role_id TEXT PRIMARY KEY REFERENCES project_agent_roles(id) ON DELETE CASCADE,
        operation_id TEXT NOT NULL UNIQUE,
        record_json TEXT NOT NULL CHECK(json_valid(record_json))
      ) STRICT;

CREATE TABLE project_terminals (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        request_id TEXT NOT NULL,
        record_json TEXT NOT NULL CHECK(json_valid(record_json)),
        closed_at TEXT,
        UNIQUE(project_id, request_id)
      ) STRICT;

CREATE INDEX project_terminals_project ON project_terminals(project_id);

CREATE TABLE "tasks" (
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
      , progress_note TEXT NOT NULL DEFAULT '', continuation_pending INTEGER NOT NULL DEFAULT 0 CHECK(continuation_pending IN (0,1))) STRICT;

CREATE INDEX tasks_project_status_updated ON tasks(project_id,status,archived_at,updated_at DESC);

CREATE INDEX tasks_project_created ON tasks(project_id,created_at DESC,id);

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
PRAGMA user_version=13;
