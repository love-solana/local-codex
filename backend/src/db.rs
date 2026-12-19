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

CREATE TABLE IF NOT EXISTS cartable_items (
  id TEXT PRIMARY KEY,
  source_key TEXT UNIQUE,
  revision INTEGER NOT NULL DEFAULT 1,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cartable_events (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES cartable_items(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cartable_events_item ON cartable_events(item_id, created_at);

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
    add_column_if_missing(&conn, "jobs", "origin_thread_id", "TEXT REFERENCES threads(id) ON DELETE SET NULL")?;
    add_column_if_missing(&conn, "job_runs", "details", "TEXT")?;
    conn.execute_batch("CREATE INDEX IF NOT EXISTS job_runs_history_idx ON job_runs(job_id, started_at DESC, id DESC);")?;
    migrate_schedule_chats(&conn)?;
    conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS jobs_idempotency_idx ON jobs(idempotency_key);")?;
    conn.execute(
        "UPDATE job_runs SET status = 'failed', error = 'Interrupted: the backend stopped during this run', finished_at = ?1 WHERE status = 'running'",
        [now()],
    )?;
    conn.execute("UPDATE jobs SET last_status = 'failed' WHERE last_status = 'running'", [])?;
    conn.execute_batch("CREATE INDEX IF NOT EXISTS jobs_due_idx ON jobs(enabled, next_run_at);")?;
    Ok(conn)
}

// A schedule owns one chat. Old per-occurrence chats remain archived, never deleted.
fn migrate_schedule_chats(conn: &Connection) -> Result<()> {
    let jobs: Vec<(String, String, String)> = conn.prepare("SELECT id,name,payload FROM jobs WHERE origin_thread_id IS NULL")?
        .query_map([], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
    for (id,name,payload) in jobs {
        let prompt = serde_json::from_str::<Value>(&payload).ok().and_then(|v| v.get("prompt").and_then(Value::as_str).map(String::from));
        let candidates: Vec<(String,String)> = conn.prepare("SELECT thread_id,content FROM messages WHERE content LIKE ?1 ORDER BY created_at")?
            .query_map([format!("%{id}%")], |r| Ok((r.get(0)?,r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        fn receipt(v: &Value, id: &str) -> bool {
            if v.get("created").and_then(Value::as_bool) == Some(true) && v.get("jobId").and_then(Value::as_str) == Some(id) { return true; }
            match v { Value::Object(o) => o.values().any(|v| receipt(v,id)), Value::Array(a) => a.iter().any(|v| receipt(v,id)), _ => false }
        }
        let origin = candidates.into_iter().find_map(|(tid,content)| serde_json::from_str::<Value>(&content).ok().filter(|v| receipt(v,&id)).map(|_| tid));
        let origin = match origin { Some(v) => v, None => create_schedule_chat(conn,&id,&name,None)? };
        conn.execute("UPDATE jobs SET origin_thread_id=?1 WHERE id=?2", rusqlite::params![origin,id])?;
        // Only archive pristine generated two-message chats; preserve user follow-ups.
        if let Some(prompt) = prompt {
            let tids: Vec<String> = conn.prepare("SELECT DISTINCT t.id FROM threads t JOIN job_runs r ON r.thread_id=t.id WHERE r.job_id=?1 AND t.id != ?2 AND t.title=?3 AND (SELECT COUNT(*) FROM messages m WHERE m.thread_id=t.id)<=2")?
                .query_map(rusqlite::params![id,origin,format!("⏱ {name}")], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            for tid in tids {
                let contents: Vec<String> = conn.prepare("SELECT content FROM messages WHERE thread_id=?1")?.query_map([&tid],|r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
                let untouched = contents.iter().any(|s| serde_json::from_str::<Value>(s).ok().is_some_and(|v| v["role"]=="user" && v["parts"].as_array().is_some_and(|p| p.len()==1 && p[0]["text"]==prompt)));
                if untouched { conn.execute("UPDATE threads SET status='archived' WHERE id=?1",[tid])?; }
            }
        }
    }
    Ok(())
}

pub fn create_schedule_chat(conn: &Connection, job_id: &str, name: &str, project: Option<&str>) -> rusqlite::Result<String> {
    let tid=new_id(); let ts=now();
    conn.execute("INSERT INTO threads(id,title,project_id,mode,created_at,updated_at) VALUES(?1,?2,?3,'agent',?4,?4)",rusqlite::params![tid,name,project,ts])?;
    // A normal completed tool receipt uses the same card renderer as chat-created schedules.
    let content=serde_json::json!({"role":"assistant","parts":[{"type":"tool-schedule_task","toolCallId":new_id(),"state":"output-available","input":{},"output":{"created":true,"jobId":job_id}}]});
    conn.execute("INSERT INTO messages(thread_id,id,format,content,created_at) VALUES(?1,?2,'ai-sdk/v6',?3,?4)",rusqlite::params![tid,new_id(),content.to_string(),ts])?;
    Ok(tid)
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
    fn migration_recovers_owner_without_archiving_followups() {
        let db=open(Path::new(":memory:")).unwrap();
        db.execute("INSERT INTO jobs(id,name,schedule,kind,payload,created_at,updated_at) VALUES('j','Report','* * * * *','workflow',?1,'0','0')",[r#"{"prompt":"do work"}"#]).unwrap();
        for tid in ["owner","pristine","followup"] {
            db.execute("INSERT INTO threads(id,title,created_at,updated_at) VALUES(?1,'⏱ Report','0','0')",[tid]).unwrap();
        }
        db.execute("INSERT INTO messages(thread_id,id,format,content,created_at) VALUES('owner','receipt','ai-sdk/v6',?1,'0')",[r#"{"role":"assistant","parts":[{"output":{"created":true,"jobId":"j"}}]}"#]).unwrap();
        for tid in ["pristine","followup"] {
            db.execute("INSERT INTO messages(thread_id,id,format,content,created_at) VALUES(?1,'u','ai-sdk/v6',?2,'0')",rusqlite::params![tid,r#"{"role":"user","parts":[{"type":"text","text":"do work"}]}"#]).unwrap();
            db.execute("INSERT INTO messages(thread_id,id,format,content,created_at) VALUES(?1,'a','ai-sdk/v6','{}','1')",[tid]).unwrap();
            db.execute("INSERT INTO job_runs(id,job_id,status,trigger,started_at,thread_id,output) VALUES(?1,'j','succeeded','schedule','0',?1,'Saved result')",[tid]).unwrap();
        }
        db.execute("INSERT INTO messages(thread_id,id,format,content,created_at) VALUES('followup','user2','ai-sdk/v6','{}','2')",[]).unwrap();
        migrate_schedule_chats(&db).unwrap(); migrate_schedule_chats(&db).unwrap();
        assert_eq!(db.query_row("SELECT origin_thread_id FROM jobs WHERE id='j'",[],|r| r.get::<_,String>(0)).unwrap(),"owner");
        assert_eq!(db.query_row("SELECT status FROM threads WHERE id='pristine'",[],|r| r.get::<_,String>(0)).unwrap(),"archived");
        assert_eq!(db.query_row("SELECT status FROM threads WHERE id='followup'",[],|r| r.get::<_,String>(0)).unwrap(),"regular");
        assert_eq!(db.query_row("SELECT COUNT(*) FROM threads",[],|r| r.get::<_,i64>(0)).unwrap(),3);
        assert_eq!(db.query_row("SELECT COUNT(*) FROM job_runs WHERE output='Saved result'",[],|r| r.get::<_,i64>(0)).unwrap(),2);
    }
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
