use crate::AppState;
use crate::api::{ApiError, run_row};
use crate::db::{new_id, now};
use chrono::{DateTime, Local, SecondsFormat, Utc};
use chrono_tz::Tz;
use croner::Cron;
use croner::parser::{CronParser, Seconds};
use rusqlite::params;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

const MAX_OUTPUT: usize = 100_000;

fn parse(schedule: &str) -> Result<Cron, String> {
    CronParser::builder()
        .seconds(Seconds::Optional)
        .build()
        .parse(schedule.trim())
        .map_err(|e| format!("Invalid cron schedule: {e}"))
}

pub fn next_run(schedule: &str, timezone: &str) -> Result<Option<String>, String> {
    validate_timezone(timezone)?;
    if let Some(at) = schedule.strip_prefix('@') {
        let at = DateTime::parse_from_rfc3339(at).map_err(|_| "Invalid one-time date".to_string())?.with_timezone(&Utc);
        return Ok((at > Utc::now()).then(|| at.to_rfc3339_opts(SecondsFormat::Millis, true)));
    }
    let cron = parse(schedule)?;
    let next = if timezone == "local" {
        cron.find_next_occurrence(&Local::now(), false).map(|t| t.with_timezone(&Utc))
    } else {
        let tz: Tz = timezone.parse().map_err(|_| "Invalid timezone".to_string())?;
        cron.find_next_occurrence(&Utc::now().with_timezone(&tz), false).map(|t| t.with_timezone(&Utc))
    }.map_err(|e| format!("Schedule never fires: {e}"))?;
    Ok(Some(next.to_rfc3339_opts(SecondsFormat::Millis, true)))
}

fn validate_timezone(timezone: &str) -> Result<(), String> {
    if timezone != "local" { timezone.parse::<Tz>().map_err(|_| "Invalid IANA timezone".to_string())?; }
    Ok(())
}

pub fn preview(schedule: &str, timezone: &str, count: usize) -> Result<(String, Vec<String>), String> {
    let first = next_run(schedule, timezone)?.ok_or_else(|| "Choose a date in the future".to_string())?;
    if schedule.starts_with('@') { return Ok(("Once".into(), vec![first])); }
    let cron = parse(schedule)?;
    let next = if timezone == "local" {
        cron.iter_after(Local::now()).take(count).map(|t| t.with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Millis, true)).collect()
    } else {
        let tz: Tz = timezone.parse().map_err(|_| "Invalid timezone".to_string())?;
        cron.iter_after(Utc::now().with_timezone(&tz)).take(count).map(|t| t.with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Millis, true)).collect()
    };
    Ok((cron.describe(), next))
}

pub async fn run_loop(state: Arc<AppState>) {
    loop {
        let due: Vec<String> = {
            let db = state.db.lock().unwrap();
            let mut stmt = db
                .prepare("SELECT id FROM jobs WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?1 AND NOT EXISTS (SELECT 1 FROM job_runs WHERE job_id = jobs.id AND status = 'running')")
                .expect("valid query");
            stmt.query_map([now()], |r| r.get(0))
                .map(|rows| rows.filter_map(Result::ok).collect())
                .unwrap_or_default()
        };
        for id in due {
            if let Err(err) = trigger(state.clone(), &id, "schedule") {
                eprintln!("[scheduler] failed to start job {id}: {}", err_text(err));
            }
        }

        let next: Option<String> = {
            let db = state.db.lock().unwrap();
            db.query_row("SELECT MIN(next_run_at) FROM jobs WHERE enabled = 1 AND NOT EXISTS (SELECT 1 FROM job_runs WHERE job_id = jobs.id AND status = 'running')", [], |r| r.get(0))
                .unwrap_or(None)
        };
        let wait = next
            .and_then(|t| DateTime::parse_from_rfc3339(&t).ok())
            .map(|t| (t.with_timezone(&Utc) - Utc::now()).to_std().unwrap_or(Duration::ZERO))
            .unwrap_or(Duration::from_secs(60))
            .clamp(Duration::from_millis(200), Duration::from_secs(60));

        tokio::select! {
            _ = tokio::time::sleep(wait) => {}
            _ = state.wake.notified() => {}
        }
    }
}

fn err_text(err: ApiError) -> String {
    let response = axum::response::IntoResponse::into_response(err);
    response.status().to_string()
}

struct JobSpec {
    origin_thread_id: Option<String>,
    name: String,
    kind: String,
    payload: Value,
    project_path: Option<String>,
    project_id: Option<String>,
}

pub fn trigger(state: Arc<AppState>, job_id: &str, trigger: &str) -> Result<Value, ApiError> {
    let run_id = new_id();
    let (spec, run) = {
        let db = state.db.lock().unwrap();
        let (name, kind, payload, schedule, enabled, project_id, timezone, origin_thread_id): (String, String, String, String, bool, Option<String>, String, Option<String>) = db
            .query_row(
                "SELECT name, kind, payload, schedule, enabled, project_id, timezone, origin_thread_id FROM jobs WHERE id = ?1",
                [job_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get::<_, i64>(4)? != 0, r.get(5)?, r.get(6)?, r.get(7)?)),
            )?;
        let project_path: Option<String> = match &project_id {
            Some(pid) => db
                .query_row("SELECT path FROM projects WHERE id = ?1", [pid], |r| r.get(0))
                .ok(),
            None => None,
        };
        let running: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM job_runs WHERE job_id = ?1 AND status = 'running')", [job_id], |r| r.get(0))?;
        if running { return Err(ApiError::bad_request("This task is already running")); }
        if trigger == "schedule" && !enabled { return Err(ApiError::bad_request("Task is paused")); }
        let origin_thread_id = match origin_thread_id { Some(v)=>v, None=>{
            let tid=crate::db::create_schedule_chat(&db,job_id,&name,project_id.as_deref())?;
            db.execute("UPDATE jobs SET origin_thread_id=?1 WHERE id=?2",params![tid,job_id])?; tid
        }};
        let started = now();
        db.execute(
            "INSERT INTO job_runs (id, job_id, status, trigger, started_at, thread_id) VALUES (?1, ?2, 'running', ?3, ?4, ?5)",
            params![run_id, job_id, trigger, started, origin_thread_id],
        )?;
        if trigger == "schedule" {
            let next = if enabled { next_run(&schedule, &timezone).ok().flatten() } else { None };
            db.execute(
                "UPDATE jobs SET last_run_at = ?1, last_status = 'running', next_run_at = ?2, enabled = CASE WHEN ?2 IS NULL THEN 0 ELSE enabled END WHERE id = ?3",
                params![started, next, job_id],
            )?;
        } else {
            db.execute(
                "UPDATE jobs SET last_run_at = ?1, last_status = 'running' WHERE id = ?2",
                params![started, job_id],
            )?;
        }
        let run = db.query_row("SELECT * FROM job_runs WHERE id = ?1", [&run_id], run_row)?;
        let spec = JobSpec {
            origin_thread_id: Some(origin_thread_id),
            name,
            kind,
            payload: serde_json::from_str(&payload).unwrap_or_else(|_| json!({})),
            project_path,
            project_id,
        };
        (spec, run)
    };

    let job_id = job_id.to_string();
    tokio::spawn(async move {
        let outcome = execute(&state, &job_id, &run_id, &spec).await;
        let (status, output, error, details) = match outcome {
            Ok(o) => (if o.ok { "succeeded" } else { "failed" }, Some(truncate(o.output)), o.error, o.details.map(|v| v.to_string())),
            Err(e) => ("failed", None, Some(e.to_string()), None),
        };
        let db = state.db.lock().unwrap();
        let _ = db.execute(
            "UPDATE job_runs SET status = ?1, output = ?2, error = ?3, details = ?4, finished_at = ?5 WHERE id = ?6",
            params![status, output, error, details, now(), run_id],
        );
        let _ = db.execute("UPDATE jobs SET last_status = ?1 WHERE id = ?2", params![status, job_id]);
        state.wake.notify_one();
    });

    Ok(run)
}

struct Outcome {
    ok: bool,
    output: String,
    error: Option<String>,
    details: Option<Value>,
}

fn truncate(mut s: String) -> String {
    if s.len() > MAX_OUTPUT {
        let mut cut = MAX_OUTPUT;
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s.truncate(cut);
        s.push_str("\n…(truncated)");
    }
    s
}

fn str_field<'a>(payload: &'a Value, key: &str) -> Option<&'a str> {
    payload.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty())
}

async fn execute(state: &AppState, job_id: &str, run_id: &str, spec: &JobSpec) -> anyhow::Result<Outcome> {
    let payload = &spec.payload;
    let timeout_secs = payload.get("timeout_secs").and_then(Value::as_u64).unwrap_or(300).clamp(1, 1800);
    match spec.kind.as_str() {
        "agent" | "workflow" | "actions" => {
            let base = state.cfg.agent_url.as_deref().ok_or_else(|| anyhow::anyhow!("Agent service is not configured"))?;
            let prompt = str_field(payload, "prompt").unwrap_or_default();
            let res = state
                .http
                .post(format!("{base}/api/jobs/run"))
                .bearer_auth(&state.cfg.internal_token)
                .timeout(Duration::from_secs(timeout_secs + 30))
                .json(&json!({
                    "timeoutMs": timeout_secs * 1000,
                    "jobId": job_id,
                    "mode": if spec.kind == "actions" { "actions" } else { "agent" },
                    "plan": if spec.kind == "actions" { Some(payload) } else { None },
                    "originThreadId": spec.origin_thread_id,
                    "runId": run_id,
                    "name": spec.name,
                    "prompt": prompt,
                    "providerId": str_field(payload, "provider_id"),
                    "modelId": str_field(payload, "model_id"),
                    "projectId": spec.project_id,
                }))
                .send()
                .await?;
            let status = res.status();
            let body: Value = res.json().await.unwrap_or_else(|_| json!({}));
            if !status.is_success() {
                let msg = body.get("error").and_then(Value::as_str).unwrap_or("Agent run failed");
                return Ok(Outcome { ok: false, output: body.get("text").and_then(Value::as_str).unwrap_or_default().into(), error: Some(format!("{status}: {msg}")), details: body.get("details").cloned() });
            }
            Ok(Outcome {
                ok: true,
                output: body.get("text").and_then(Value::as_str).unwrap_or_default().to_string(),
                error: None,
                details: body.get("details").cloned(),
            })
        }
        "python" => {
            let base = state.cfg.worker_url.as_deref().ok_or_else(|| anyhow::anyhow!("Python worker is not configured"))?;
            let code = str_field(payload, "code").ok_or_else(|| anyhow::anyhow!("Python job needs code"))?;
            let res: Value = state
                .http
                .post(format!("{base}/exec"))
                .bearer_auth(&state.cfg.internal_token)
                .timeout(Duration::from_secs(timeout_secs + 30))
                .json(&json!({ "code": code, "cwd": spec.project_path, "timeout": timeout_secs }))
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            let exit = res.get("exit_code").and_then(Value::as_i64).unwrap_or(-1);
            let stdout = res.get("stdout").and_then(Value::as_str).unwrap_or_default();
            let stderr = res.get("stderr").and_then(Value::as_str).unwrap_or_default();
            Ok(Outcome {
                ok: exit == 0,
                output: format!("{stdout}{}{stderr}", if stderr.is_empty() { "" } else { "\n--- stderr ---\n" }),
                error: (exit != 0).then(|| {
                    if res.get("timed_out").and_then(Value::as_bool).unwrap_or(false) {
                        format!("Timed out after {timeout_secs}s")
                    } else {
                        format!("Exited with code {exit}")
                    }
                }),
                details: None,
            })
        }
        "http" => {
            let url = str_field(payload, "url").ok_or_else(|| anyhow::anyhow!("HTTP job needs a url"))?;
            let method = str_field(payload, "method").unwrap_or("GET").to_uppercase();
            let mut req = state
                .http
                .request(reqwest::Method::from_bytes(method.as_bytes())?, url)
                .timeout(Duration::from_secs(timeout_secs));
            if let Some(headers) = payload.get("headers").and_then(Value::as_object) {
                for (k, v) in headers {
                    if let Some(v) = v.as_str() {
                        req = req.header(k, v);
                    }
                }
            }
            if let Some(body) = str_field(payload, "body") {
                req = req.body(body.to_string());
            }
            let res = req.send().await?;
            let status = res.status();
            let text = res.text().await.unwrap_or_default();
            Ok(Outcome {
                ok: status.is_success(),
                output: format!("HTTP {status}\n{text}"),
                error: (!status.is_success()).then(|| format!("HTTP {status}")),
                details: None,
            })
        }
        "shell" => {
            let command = str_field(payload, "command").ok_or_else(|| anyhow::anyhow!("Shell job needs a command"))?;
            let mut cmd = if cfg!(windows) {
                let mut c = tokio::process::Command::new("powershell");
                c.args(["-NoProfile", "-NonInteractive", "-Command", command]);
                c
            } else {
                let mut c = tokio::process::Command::new("sh");
                c.args(["-c", command]);
                c
            };
            if let Some(dir) = &spec.project_path {
                cmd.current_dir(dir);
            }
            cmd.kill_on_drop(true);
            let out = tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output()).await;
            match out {
                Err(_) => Ok(Outcome { ok: false, output: String::new(), error: Some(format!("Timed out after {timeout_secs}s")), details: None }),
                Ok(out) => {
                    let out = out?;
                    let stdout = String::from_utf8_lossy(&out.stdout);
                    let stderr = String::from_utf8_lossy(&out.stderr);
                    Ok(Outcome {
                        ok: out.status.success(),
                        output: format!("{stdout}{}{stderr}", if stderr.is_empty() { "" } else { "\n--- stderr ---\n" }),
                        error: (!out.status.success()).then(|| format!("Exited with {}", out.status)),
                        details: None,
                    })
                }
            }
        }
        other => Err(anyhow::anyhow!("Unknown job kind {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timezone_and_once_validation() {
        let (_, upcoming) = preview("0 9 * * *", "Asia/Tehran", 5).unwrap();
        assert_eq!(upcoming.len(), 5);
        assert!(upcoming.iter().all(|t| t.contains("T05:30:00")));
        assert!(preview("invalid", "UTC", 5).is_err());
        assert!(preview("0 9 * * *", "Invalid/Zone", 5).is_err());
        assert!(next_run("@2020-01-01T00:00:00Z", "UTC").unwrap().is_none());
        assert!(preview("@2020-01-01T00:00:00Z", "UTC", 5).is_err());
        assert_eq!(preview("@2099-01-01T00:00:00Z", "UTC", 5).unwrap().1.len(), 1);
    }
    #[tokio::test]
    async fn overlapping_runs_are_rejected() {
        let db = crate::db::open(std::path::Path::new(":memory:")).unwrap();
        db.execute("INSERT INTO jobs (id,name,schedule,kind,payload,created_at,updated_at) VALUES ('test','test','0 9 * * *','agent','{}',?1,?1)", [now()]).unwrap();
        db.execute("INSERT INTO job_runs (id,job_id,status,trigger,started_at) VALUES ('run','test','running','manual',?1)", [now()]).unwrap();
        let state = Arc::new(AppState { db: std::sync::Mutex::new(db), cfg: crate::Config { ui_token: String::new(), internal_token: String::new(), agent_url: None, worker_url: None }, http: reqwest::Client::new(), wake: tokio::sync::Notify::new() });
        assert!(trigger(state, "test", "manual").is_err());
    }
}
