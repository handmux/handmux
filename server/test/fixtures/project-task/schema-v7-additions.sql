-- Frozen additive migrations from project-agents worktree 1da3e227.
ALTER TABLE projects ADD COLUMN description TEXT NOT NULL DEFAULT '';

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

PRAGMA user_version = 7;
