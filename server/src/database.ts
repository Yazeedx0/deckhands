import { DatabaseSync } from 'node:sqlite';

export type Database = DatabaseSync;

// Each entry runs once, in order. Never edit an entry that has shipped; add one.
export const migrations: string[] = [
  `CREATE TABLE projects (
     id         TEXT PRIMARY KEY,
     name       TEXT NOT NULL,
     path       TEXT NOT NULL,
     remote     TEXT NOT NULL,
     repository TEXT NOT NULL,
     setup      TEXT NOT NULL DEFAULT '[]',
     checks     TEXT NOT NULL DEFAULT '[]',
     notes      TEXT NOT NULL DEFAULT '[]',
     state      TEXT NOT NULL DEFAULT 'preparing' CHECK (state IN ('preparing', 'ready', 'failed')),
     problem    TEXT,
     created_at TEXT NOT NULL
   ) STRICT;`,
  `CREATE TABLE messages (
     seq         INTEGER PRIMARY KEY AUTOINCREMENT,
     id          TEXT NOT NULL UNIQUE,
     chat        TEXT NOT NULL,
     sender      TEXT NOT NULL,
     recipient   TEXT NOT NULL,
     text        TEXT NOT NULL,
     state       TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'read', 'failed')),
     handed_over INTEGER NOT NULL DEFAULT 0,
     created_at  TEXT NOT NULL
   ) STRICT;
   CREATE INDEX messages_by_chat ON messages (chat, seq);
   CREATE INDEX messages_by_recipient ON messages (recipient, state, seq);`,
  `CREATE TABLE blockers (
     task        TEXT NOT NULL,
     blocked     TEXT NOT NULL,
     by          TEXT NOT NULL,
     reason      TEXT NOT NULL,
     since       TEXT NOT NULL,
     resolved_at TEXT
   ) STRICT;
   CREATE UNIQUE INDEX one_open_blocker ON blockers (task, blocked, by) WHERE resolved_at IS NULL;`,
  `CREATE TABLE events (
     seq  INTEGER PRIMARY KEY AUTOINCREMENT,
     kind TEXT NOT NULL,
     data TEXT NOT NULL,
     at   TEXT NOT NULL
   ) STRICT;`,
  `CREATE TABLE agents (
     id         TEXT PRIMARY KEY,
     project    TEXT NOT NULL,
     task       TEXT,
     name       TEXT NOT NULL,
     job        TEXT NOT NULL,
     reviewer   INTEGER NOT NULL DEFAULT 0,
     state      TEXT NOT NULL DEFAULT 'not-started'
                CHECK (state IN ('not-started', 'idle', 'working', 'paused', 'stopped', 'failed')),
     mid_work   INTEGER NOT NULL DEFAULT 0,
     problem    TEXT,
     session_id TEXT,
     tokens_read    INTEGER NOT NULL DEFAULT 0,
     tokens_written INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL
   ) STRICT;
   CREATE UNIQUE INDEX one_name_per_team ON agents (project, ifnull(task, ''), name);`,
  `CREATE TABLE tasks (
     id            TEXT PRIMARY KEY,
     project       TEXT NOT NULL,
     title         TEXT NOT NULL,
     state         TEXT NOT NULL CHECK (state IN
                     ('planning', 'plan-ready', 'writing-prompts', 'prompts-ready', 'working', 'in-review', 'merged', 'cancelled')),
     plan          TEXT,
     plan_version  INTEGER NOT NULL DEFAULT 0,
     proposed_team TEXT NOT NULL DEFAULT '[]',
     max_agents    INTEGER NOT NULL DEFAULT 0,
     created_at    TEXT NOT NULL
   ) STRICT;
   CREATE TABLE prompts (
     agent   TEXT NOT NULL REFERENCES agents (id),
     version INTEGER NOT NULL,
     author  TEXT NOT NULL CHECK (author IN ('main', 'owner')),
     prompt  TEXT NOT NULL,
     at      TEXT NOT NULL,
     PRIMARY KEY (agent, version)
   ) STRICT;
   CREATE TABLE agent_requests (
     task   TEXT NOT NULL REFERENCES tasks (id),
     name   TEXT NOT NULL,
     member TEXT NOT NULL,
     prompt TEXT NOT NULL,
     answer TEXT CHECK (answer IN ('yes', 'no'))
   ) STRICT;
   CREATE UNIQUE INDEX one_open_request ON agent_requests (task, name) WHERE answer IS NULL;`,
  `CREATE TABLE activity (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     agent      TEXT NOT NULL,
     step       TEXT NOT NULL,
     kind       TEXT NOT NULL,
     title      TEXT NOT NULL,
     input      TEXT NOT NULL,
     output     TEXT,
     state      TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'ok', 'failed', 'cut-off')),
     started_at TEXT NOT NULL,
     ended_at   TEXT,
     UNIQUE (agent, step)
   ) STRICT;`,
  `CREATE TABLE attention (
     kind       TEXT NOT NULL,
     about      TEXT NOT NULL,
     details    TEXT NOT NULL,
     since      TEXT NOT NULL,
     cleared_at TEXT
   ) STRICT;
   CREATE UNIQUE INDEX listed_once ON attention (kind, about) WHERE cleared_at IS NULL;`,
  `CREATE TABLE deliveries (
     task        TEXT PRIMARY KEY REFERENCES tasks (id),
     description TEXT,
     tries       INTEGER NOT NULL DEFAULT 0,
     forced      TEXT,
     running     INTEGER NOT NULL DEFAULT 0,
     allowed     TEXT
   ) STRICT;
   CREATE TABLE check_runs (
     id      INTEGER PRIMARY KEY AUTOINCREMENT,
     task    TEXT NOT NULL REFERENCES tasks (id),
     commit_id TEXT NOT NULL,
     results TEXT NOT NULL,
     at      TEXT NOT NULL
   ) STRICT;
   CREATE TABLE reviews (
     id      INTEGER PRIMARY KEY AUTOINCREMENT,
     task    TEXT NOT NULL REFERENCES tasks (id),
     agent   TEXT NOT NULL,
     commit_id TEXT NOT NULL,
     agreed  INTEGER NOT NULL,
     notes   TEXT NOT NULL,
     at      TEXT NOT NULL
   ) STRICT;
   CREATE TABLE pull_requests (
     task          TEXT PRIMARY KEY REFERENCES tasks (id),
     number        INTEGER NOT NULL,
     url           TEXT NOT NULL,
     description   TEXT NOT NULL,
     commit_id     TEXT NOT NULL,
     with_failures INTEGER NOT NULL,
     seen_commit   TEXT,
     opened_at     TEXT NOT NULL,
     github        TEXT
   ) STRICT;
   CREATE TABLE handled_on_github (
     task TEXT NOT NULL REFERENCES tasks (id),
     item TEXT NOT NULL,
     PRIMARY KEY (task, item)
   ) STRICT;`,
  // counted: what the current session had used when it last told us, to add only what is new.
  `ALTER TABLE agents ADD COLUMN model TEXT;
   ALTER TABLE agents ADD COLUMN effort TEXT;
   ALTER TABLE agents ADD COLUMN model_used TEXT;
   ALTER TABLE agents ADD COLUMN context_used INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE agents ADD COLUMN context_max INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE agents ADD COLUMN cost REAL NOT NULL DEFAULT 0;
   ALTER TABLE agents ADD COLUMN counted TEXT NOT NULL DEFAULT '{"read":0,"written":0,"cost":0}';
   UPDATE agents SET counted = json_object('read', tokens_read, 'written', tokens_written, 'cost', 0);
   ALTER TABLE messages ADD COLUMN command TEXT;
   CREATE TABLE claude_info (
     about TEXT PRIMARY KEY,
     data  TEXT NOT NULL,
     at    TEXT NOT NULL
   ) STRICT;`,
  // deleted: only its ID is kept, so that nobody gets the message a second time.
  // deleted_code: what is still in the container of tasks that were deleted, until Docker could delete it.
  `ALTER TABLE messages ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE deleted_code (
     task    TEXT PRIMARY KEY,
     project TEXT NOT NULL
   ) STRICT;`,
];

export function openDatabase(path: string): Database {
  const db = new DatabaseSync(path);
  // secure_delete: what the owner deletes is overwritten, not only hidden.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;');
  const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let version = user_version; version < migrations.length; version++) {
    transaction(db, () => {
      db.exec(migrations[version]!);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
  }
  return db;
}

const waitingForCommit = new WeakMap<Database, (() => void)[]>();

/** Saves all of the work or none of it. Inside another transaction it joins that one. */
export function transaction<T>(db: Database, work: () => T): T {
  if (waitingForCommit.has(db)) return work();
  const afterwards: (() => void)[] = [];
  db.exec('BEGIN IMMEDIATE');
  waitingForCommit.set(db, afterwards);
  let result: T;
  try {
    result = work();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    waitingForCommit.delete(db);
  }
  for (const action of afterwards) action();
  return result;
}

/** Runs once the current transaction is saved, or now if there isn't one. */
export function afterCommit(db: Database, action: () => void): void {
  const waiting = waitingForCommit.get(db);
  if (waiting) waiting.push(action);
  else action();
}
