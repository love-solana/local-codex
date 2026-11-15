use crate::AppState;
use crate::api::{ApiError, run_row};
use crate::db::{new_id, now};
use chrono::{DateTime, Local, SecondsFormat, Utc};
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

fn utc_text(t: DateTime<Local>) -> String {
    t.with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Schedules are evaluated in the machine's local time zone, stored as UTC.
pub fn next_run(schedule: &str) -> Result<String, String> {
    let cron = parse(schedule)?;
    let next = cron
        .find_next_occurrence(&Local::now(), false)
        .map_err(|e| format!("Schedule never fires: {e}"))?;
    Ok(utc_text(next))
}

pub fn preview(schedule: &str, count: usize) -> Result<(String, Vec<String>), String> {
    let cron = parse(schedule)?;
    let next = cron.iter_after(Local::now()).take(count).map(utc_text).collect();
    Ok((cron.describe(), next))
}

pub async fn run_loop(state: Arc<AppState>) {
    loop {
        let due: Vec<String> = {
            let db = state.db.lock().unwrap();
            let mut stmt = db
                .prepare("SELECT id FROM jobs WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?1")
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
            db.query_row("SELECT MIN(next_run_at) FROM jobs WHERE enabled = 1", [], |r| r.get(0))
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
        let (name, kind, payload, schedule, enabled, project_id): (String, String, String, String, bool, Option<String>) = db
            .query_row(
                "SELECT name, kind, payload, schedule, enabled, project_id FROM jobs WHERE id = ?1",
                [job_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get::<_, i64>(4)? != 0, r.get(5)?)),
            )?;
        let project_path: Option<String> = match &project_id {
            Some(pid) => db
                .query_row("SELECT path FROM projects WHERE id = ?1", [pid], |r| r.get(0))
                .ok(),
            None => None,
        };
        let started = now();
        db.execute(
            "INSERT INTO job_runs (id, job_id, status, trigger, started_at) VALUES (?1, ?2, 'running', ?3, ?4)",
            params![run_id, job_id, trigger, started],
        )?;
        if trigger == "schedule" {
            let next = if enabled { next_run(&schedule).ok() } else { None };
            db.execute(
                "UPDATE jobs SET last_run_at = ?1, last_status = 'running', next_run_at = ?2 WHERE id = ?3",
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
        let (status, output, error, thread_id) = match outcome {
            Ok(o) => (if o.ok { "succeeded" } else { "failed" }, Some(truncate(o.output)), o.error, o.thread_id),
            Err(e) => ("failed", None, Some(e.to_string()), None),
        };
        let db = state.db.lock().unwrap();
        let _ = db.execute(
            "UPDATE job_runs SET status = ?1, output = ?2, error = ?3, thread_id = ?4, finished_at = ?5 WHERE id = ?6",
            params![status, output, error, thread_id, now(), run_id],
        );
        let _ = db.execute("UPDATE jobs SET last_status = ?1 WHERE id = ?2", params![status, job_id]);
    });

    Ok(run)
}

struct Outcome {
    ok: bool,
    output: String,
    error: Option<String>,
    thread_id: Option<String>,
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
    let timeout_secs = payload.get("timeout_secs").and_then(Value::as_u64).unwrap_or(300);
    match spec.kind.as_str() {
        "agent" => {
            let base = state.cfg.agent_url.as_deref().ok_or_else(|| anyhow::anyhow!("Agent service is not configured"))?;
            let prompt = str_field(payload, "prompt").ok_or_else(|| anyhow::anyhow!("Agent job needs a prompt"))?;
            let res = state
                .http
                .post(format!("{base}/api/jobs/run"))
                .bearer_auth(&state.cfg.internal_token)
                .timeout(Duration::from_secs(timeout_secs.max(60) * 6))
                .json(&json!({
                    "jobId": job_id,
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
                return Ok(Outcome { ok: false, output: String::new(), error: Some(format!("{status}: {msg}")), thread_id: None });
            }
            Ok(Outcome {
                ok: true,
                output: body.get("text").and_then(Value::as_str).unwrap_or_default().to_string(),
                error: None,
                thread_id: body.get("threadId").and_then(Value::as_str).map(String::from),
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
                thread_id: None,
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
                thread_id: None,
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
                Err(_) => Ok(Outcome { ok: false, output: String::new(), error: Some(format!("Timed out after {timeout_secs}s")), thread_id: None }),
                Ok(out) => {
                    let out = out?;
                    let stdout = String::from_utf8_lossy(&out.stdout);
                    let stderr = String::from_utf8_lossy(&out.stderr);
                    Ok(Outcome {
                        ok: out.status.success(),
                        output: format!("{stdout}{}{stderr}", if stderr.is_empty() { "" } else { "\n--- stderr ---\n" }),
                        error: (!out.status.success()).then(|| format!("Exited with {}", out.status)),
                        thread_id: None,
                    })
                }
            }
        }
        other => Err(anyhow::anyhow!("Unknown job kind {other}")),
    }
}
