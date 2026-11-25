use anyhow::Result;
use rusqlite::{Connection, Row};
use serde_json::Value;
use std::path::Path;

const SCHEMA: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'regular',
  mode TEXT NOT NULL DEFAULT 'chat',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS threads_updated_idx ON threads(updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  parent_id TEXT,
  format TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (thread_id, id)
);

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  models TEXT,
  options TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transport TEXT NOT NULL,
  command TEXT NOT NULL DEFAULT '',
  args TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '{}',
  url TEXT NOT NULL DEFAULT '',
  headers TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  schedule TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  last_run_at TEXT,
  last_status TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  trigger TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  output TEXT,
  error TEXT,
  thread_id TEXT
);
CREATE INDEX IF NOT EXISTS job_runs_job_idx ON job_runs(job_id, started_at DESC);
"#;

pub fn open(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let conn = Connection::open(path)?;
    conn.execute_batch(SCHEMA)?;
    add_column_if_missing(&conn, "projects", "instructions", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(&conn, "jobs", "timezone", "TEXT NOT NULL DEFAULT 'local'")?;
    add_column_if_missing(&conn, "jobs", "idempotency_key", "TEXT")?;
    conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS jobs_idempotency_idx ON jobs(idempotency_key);")?;
    conn.execute(
        "UPDATE job_runs SET status = 'failed', error = 'Interrupted: the backend stopped during this run', finished_at = ?1 WHERE status = 'running'",
        [now()],
    )?;
    conn.execute("UPDATE jobs SET last_status = 'failed' WHERE last_status = 'running'", [])?;
    conn.execute_batch("CREATE INDEX IF NOT EXISTS jobs_due_idx ON jobs(enabled, next_run_at);")?;
    Ok(conn)
}

fn add_column_if_missing(conn: &Connection, table: &str, column: &str, decl: &str) -> Result<()> {
    let exists = conn
        .prepare(&format!("PRAGMA table_info({table})"))?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|c| c.ok())
        .any(|c| c == column);
    if !exists {
        conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {decl}"))?;
    }
    Ok(())
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn json_col(row: &Row, name: &str) -> rusqlite::Result<Value> {
    let text: Option<String> = row.get(name)?;
    Ok(text
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null))
}

pub fn bool_col(row: &Row, name: &str) -> rusqlite::Result<bool> {
    Ok(row.get::<_, i64>(name)? != 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_recovers_interrupted_status_and_preserves_jobs() {
        let path = std::env::temp_dir().join(format!("ebb-scheduler-{}.sqlite", new_id()));
        {
            let db = open(&path).unwrap();
            db.execute("INSERT INTO jobs (id,name,schedule,kind,payload,last_status,created_at,updated_at) VALUES ('job','Test','0 9 * * *','agent','{}','running',?1,?1)", [now()]).unwrap();
            db.execute("INSERT INTO job_runs (id,job_id,status,trigger,started_at) VALUES ('run','job','running','schedule',?1)", [now()]).unwrap();
        }
        {
            let db = open(&path).unwrap();
            let (status, finished): (String, Option<String>) = db.query_row("SELECT status,finished_at FROM job_runs WHERE id='run'", [], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
            assert_eq!(status, "failed");
            assert!(finished.is_some());
            assert_eq!(db.query_row("SELECT last_status FROM jobs WHERE id='job'", [], |r| r.get::<_,String>(0)).unwrap(), "failed");
        }
        std::fs::remove_file(path).unwrap();
    }
}
