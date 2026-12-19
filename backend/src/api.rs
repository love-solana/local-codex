use crate::db::{bool_col, json_col, new_id, now};
use crate::scheduler;
use crate::AppState;
use axum::{
    Json, Router,
    extract::{Path, Query, Request, State},
    http::{StatusCode, header::AUTHORIZATION},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use rusqlite::{Connection, OptionalExtension, Row, params, types::Value as SqlValue};
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value, json};
use std::sync::Arc;
use tower_http::cors::{Any, CorsLayer};

type Shared = Arc<AppState>;
type ApiResult<T = Value> = Result<Json<T>, ApiError>;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Ui,
    Internal,
}

#[derive(Debug)]
pub struct ApiError(StatusCode, String);

impl ApiError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self(StatusCode::BAD_REQUEST, msg.into())
    }
    fn not_found() -> Self {
        Self(StatusCode::NOT_FOUND, "Not found".into())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(err: rusqlite::Error) -> Self {
        match err {
            rusqlite::Error::QueryReturnedNoRows => Self::not_found(),
            other => Self(StatusCode::INTERNAL_SERVER_ERROR, other.to_string()),
        }
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(err: anyhow::Error) -> Self {
        Self(StatusCode::INTERNAL_SERVER_ERROR, err.to_string())
    }
}

/// Distinguishes "field missing" (None) from "field set to null" (Some(None)).
fn nullable<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Some(Option::deserialize(d)?))
}

pub fn router(state: Shared) -> Router {
    let protected = Router::new()
        .merge(crate::cartable::routes())
        .route("/projects", get(list_projects).post(create_project))
        .route("/projects/{id}", get(get_project).patch(update_project).delete(delete_project))
        .route("/threads", get(list_threads).post(create_thread))
        .route("/threads/{id}", get(get_thread).patch(update_thread).delete(delete_thread))
        .route("/threads/{id}/messages", get(list_messages).post(append_message))
        .route("/threads/{id}/messages/{mid}", patch(update_message))
        .route("/providers", get(list_providers).post(create_provider))
        .route("/providers/{id}", get(get_provider).patch(update_provider).delete(delete_provider))
        .route("/internal/providers", get(list_providers_secret))
        .route("/internal/providers/{id}", get(get_provider_secret))
        .route("/mcp-servers", get(list_mcp).post(create_mcp))
        .route("/mcp-servers/{id}", patch(update_mcp).delete(delete_mcp))
        .route("/settings", get(get_settings).put(put_settings))
        .route("/jobs", get(list_jobs).post(create_job))
        .route("/jobs/{id}", get(get_job).patch(update_job).delete(delete_job))
        .route("/jobs/{id}/run", post(run_job))
        .route("/jobs/{id}/runs", get(list_job_runs))
        .route("/jobs/{id}/history", get(job_history))
        .route("/jobs/{id}/runs/{rid}", get(job_run_detail))
        .route("/internal/runs/{rid}/details", patch(update_run_details))
        .route("/runs", get(list_runs))
        .route("/cron/preview", post(preview_cron))
        .route_layer(middleware::from_fn_with_state(state.clone(), auth));

    Router::new()
        .route("/demo/cartable", get(crate::cartable::demo))
        .route("/health", get(|| async { Json(json!({ "ok": true, "service": "ebb-backend" })) }))
        .merge(protected)
        .layer(CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any))
        .with_state(state)
}

async fn auth(State(s): State<Shared>, mut req: Request, next: Next) -> Result<Response, ApiError> {
    let token = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default();
    let role = if !s.cfg.internal_token.is_empty() && token == s.cfg.internal_token {
        Role::Internal
    } else if !s.cfg.ui_token.is_empty() && token == s.cfg.ui_token {
        Role::Ui
    } else {
        return Err(ApiError(StatusCode::UNAUTHORIZED, "Missing or invalid token".into()));
    };
    req.extensions_mut().insert(role);
    Ok(next.run(req).await)
}

fn require_internal(role: Role) -> Result<(), ApiError> {
    if role == Role::Internal {
        Ok(())
    } else {
        Err(ApiError(StatusCode::FORBIDDEN, "Internal token required".into()))
    }
}

fn query_all(
    conn: &Connection,
    sql: &str,
    params: impl rusqlite::Params,
    map: fn(&Row) -> rusqlite::Result<Value>,
) -> Result<Vec<Value>, ApiError> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params, map)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn update_row(conn: &Connection, table: &str, id: &str, sets: Vec<(&str, SqlValue)>) -> Result<(), ApiError> {
    let mut cols: Vec<String> = sets.iter().map(|(c, _)| format!("{c} = ?")).collect();
    cols.push("updated_at = ?".into());
    let sql = format!("UPDATE {table} SET {} WHERE id = ?", cols.join(", "));
    let mut values: Vec<SqlValue> = sets.into_iter().map(|(_, v)| v).collect();
    values.push(SqlValue::Text(now()));
    values.push(SqlValue::Text(id.to_string()));
    if conn.execute(&sql, rusqlite::params_from_iter(values))? == 0 {
        return Err(ApiError::not_found());
    }
    Ok(())
}

fn delete_row(conn: &Connection, table: &str, id: &str) -> Result<Json<Value>, ApiError> {
    if conn.execute(&format!("DELETE FROM {table} WHERE id = ?1"), [id])? == 0 {
        return Err(ApiError::not_found());
    }
    Ok(Json(json!({ "ok": true })))
}

fn text(v: Option<String>) -> SqlValue {
    v.map(SqlValue::Text).unwrap_or(SqlValue::Null)
}

fn json_text(v: &Value) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "null".into())
}

// ---------- projects ----------

fn project_row(r: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>("id")?,
        "name": r.get::<_, String>("name")?,
        "path": r.get::<_, String>("path")?,
        "instructions": r.get::<_, String>("instructions")?,
        "created_at": r.get::<_, String>("created_at")?,
        "updated_at": r.get::<_, String>("updated_at")?,
    }))
}

async fn list_projects(State(s): State<Shared>) -> ApiResult<Vec<Value>> {
    let db = s.db.lock().unwrap();
    Ok(Json(query_all(&db, "SELECT * FROM projects ORDER BY updated_at DESC", [], project_row)?))
}

async fn get_project(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult {
    let db = s.db.lock().unwrap();
    Ok(Json(db.query_row("SELECT * FROM projects WHERE id = ?1", [id], project_row)?))
}

#[derive(Deserialize)]
struct ProjectInput {
    name: Option<String>,
    path: Option<String>,
    instructions: Option<String>,
}

async fn create_project(State(s): State<Shared>, Json(input): Json<ProjectInput>) -> ApiResult {
    let path = input.path.filter(|p| !p.trim().is_empty()).ok_or_else(|| ApiError::bad_request("path is required"))?;
    let name = input.name.filter(|n| !n.trim().is_empty()).unwrap_or_else(|| {
        std::path::Path::new(&path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.clone())
    });
    let db = s.db.lock().unwrap();
    if let Some(existing) = db
        .query_row("SELECT * FROM projects WHERE path = ?1", [&path], project_row)
        .optional()?
    {
        return Ok(Json(existing));
    }
    let id = new_id();
    let ts = now();
    db.execute(
        "INSERT INTO projects (id, name, path, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        params![id, name, path, ts],
    )?;
    Ok(Json(db.query_row("SELECT * FROM projects WHERE id = ?1", [id], project_row)?))
}

async fn update_project(State(s): State<Shared>, Path(id): Path<String>, Json(input): Json<ProjectInput>) -> ApiResult {
    let mut sets = vec![];
    if let Some(name) = input.name {
        sets.push(("name", SqlValue::Text(name)));
    }
    if let Some(path) = input.path {
        sets.push(("path", SqlValue::Text(path)));
    }
    if let Some(instructions) = input.instructions {
        sets.push(("instructions", SqlValue::Text(instructions)));
    }
    let db = s.db.lock().unwrap();
    update_row(&db, "projects", &id, sets)?;
    Ok(Json(db.query_row("SELECT * FROM projects WHERE id = ?1", [id], project_row)?))
}

async fn delete_project(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult {
    let db = s.db.lock().unwrap();
    delete_row(&db, "projects", &id)
}

// ---------- threads ----------

fn thread_row(r: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>("id")?,
        "project_id": r.get::<_, Option<String>>("project_id")?,
        "title": r.get::<_, Option<String>>("title")?,
        "status": r.get::<_, String>("status")?,
        "mode": r.get::<_, String>("mode")?,
        "created_at": r.get::<_, String>("created_at")?,
        "updated_at": r.get::<_, String>("updated_at")?,
    }))
}

#[derive(Deserialize)]
struct ThreadQuery {
    status: Option<String>,
    project_id: Option<String>,
    q: Option<String>,
    limit: Option<i64>,
}

async fn list_threads(State(s): State<Shared>, Query(q): Query<ThreadQuery>) -> ApiResult<Vec<Value>> {
    let mut sql = String::from("SELECT * FROM threads WHERE 1 = 1");
    let mut values: Vec<SqlValue> = vec![];
    if let Some(status) = q.status {
        sql.push_str(" AND status = ?");
        values.push(SqlValue::Text(status));
    }
    if let Some(project) = q.project_id {
        sql.push_str(" AND project_id = ?");
        values.push(SqlValue::Text(project));
    }
    if let Some(term) = q.q.filter(|t| !t.is_empty()) {
        sql.push_str(" AND title LIKE ?");
        values.push(SqlValue::Text(format!("%{term}%")));
    }
    sql.push_str(" ORDER BY updated_at DESC LIMIT ?");
    values.push(SqlValue::Integer(q.limit.unwrap_or(500)));
    let db = s.db.lock().unwrap();
    Ok(Json(query_all(&db, &sql, rusqlite::params_from_iter(values), thread_row)?))
}

async fn get_thread(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult {
    let db = s.db.lock().unwrap();
    Ok(Json(db.query_row("SELECT * FROM threads WHERE id = ?1", [id], thread_row)?))
}

#[derive(Deserialize)]
struct ThreadCreate {
    id: Option<String>,
    project_id: Option<String>,
    title: Option<String>,
    mode: Option<String>,
}

pub fn insert_thread(db: &Connection, id: Option<String>, project_id: Option<String>, title: Option<String>, mode: Option<String>) -> Result<Value, ApiError> {
    let id = id.unwrap_or_else(new_id);
    let ts = now();
    db.execute(
        "INSERT INTO threads (id, project_id, title, mode, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![id, project_id, title, mode.unwrap_or_else(|| "chat".into()), ts],
    )?;
    Ok(db.query_row("SELECT * FROM threads WHERE id = ?1", [id], thread_row)?)
}

async fn create_thread(State(s): State<Shared>, Json(input): Json<ThreadCreate>) -> ApiResult {
    let db = s.db.lock().unwrap();
    Ok(Json(insert_thread(&db, input.id, input.project_id, input.title, input.mode)?))
}

#[derive(Deserialize)]
struct ThreadPatch {
    title: Option<String>,
    status: Option<String>,
    mode: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    project_id: Option<Option<String>>,
}

async fn update_thread(State(s): State<Shared>, Path(id): Path<String>, Json(input): Json<ThreadPatch>) -> ApiResult {
    let mut sets = vec![];
    if let Some(title) = input.title {
        sets.push(("title", SqlValue::Text(title)));
    }
    if let Some(status) = input.status {
        if status != "regular" && status != "archived" {
            return Err(ApiError::bad_request("status must be regular or archived"));
        }
        sets.push(("status", SqlValue::Text(status)));
    }
    if let Some(mode) = input.mode {
        sets.push(("mode", SqlValue::Text(mode)));
    }
    if let Some(project) = input.project_id {
        sets.push(("project_id", text(project)));
    }
    let db = s.db.lock().unwrap();
    update_row(&db, "threads", &id, sets)?;
    Ok(Json(db.query_row("SELECT * FROM threads WHERE id = ?1", [id], thread_row)?))
}

async fn delete_thread(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult {
    let db = s.db.lock().unwrap();
    delete_row(&db, "threads", &id)
}

// ---------- messages ----------

fn message_row(r: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>("id")?,
        "thread_id": r.get::<_, String>("thread_id")?,
        "parent_id": r.get::<_, Option<String>>("parent_id")?,
        "format": r.get::<_, String>("format")?,
        "content": json_col(r, "content")?,
        "created_at": r.get::<_, String>("created_at")?,
    }))
}

async fn list_messages(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult<Vec<Value>> {
    let db = s.db.lock().unwrap();
    db.query_row("SELECT id FROM threads WHERE id = ?1", [&id], |r| r.get::<_, String>(0))?;
    Ok(Json(query_all(
        &db,
        "SELECT * FROM messages WHERE thread_id = ?1 ORDER BY created_at, rowid",
        [id],
        message_row,
    )?))
}

#[derive(Deserialize)]
struct MessageInput {
    id: String,
    parent_id: Option<String>,
    format: String,
    content: Value,
}

pub fn upsert_message(db: &Connection, thread_id: &str, id: &str, parent_id: Option<&str>, format: &str, content: &Value) -> Result<(), ApiError> {
    let ts = now();
    db.execute(
        "INSERT INTO messages (thread_id, id, parent_id, format, content, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(thread_id, id) DO UPDATE SET parent_id = excluded.parent_id, format = excluded.format, content = excluded.content",
        params![thread_id, id, parent_id, format, json_text(content), ts],
    )?;
    db.execute("UPDATE threads SET updated_at = ?1 WHERE id = ?2", params![ts, thread_id])?;
    Ok(())
}

async fn append_message(State(s): State<Shared>, Path(id): Path<String>, Json(m): Json<MessageInput>) -> ApiResult {
    let db = s.db.lock().unwrap();
    db.query_row("SELECT id FROM threads WHERE id = ?1", [&id], |r| r.get::<_, String>(0))?;
    upsert_message(&db, &id, &m.id, m.parent_id.as_deref(), &m.format, &m.content)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct MessagePatch {
    format: Option<String>,
    content: Value,
}

async fn update_message(State(s): State<Shared>, Path((id, mid)): Path<(String, String)>, Json(m): Json<MessagePatch>) -> ApiResult {
    let db = s.db.lock().unwrap();
    let changed = match m.format {
        Some(format) => db.execute(
            "UPDATE messages SET content = ?1, format = ?2 WHERE thread_id = ?3 AND id = ?4",
            params![json_text(&m.content), format, id, mid],
        )?,
        None => db.execute(
            "UPDATE messages SET content = ?1 WHERE thread_id = ?2 AND id = ?3",
            params![json_text(&m.content), id, mid],
        )?,
    };
    if changed == 0 {
        return Err(ApiError::not_found());
    }
    db.execute("UPDATE threads SET updated_at = ?1 WHERE id = ?2", params![now(), id])?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- providers ----------

fn provider_value(r: &Row, with_secret: bool) -> rusqlite::Result<Value> {
    let api_key: String = r.get("api_key")?;
    let mut v = json!({
        "id": r.get::<_, String>("id")?,
        "name": r.get::<_, String>("name")?,
        "kind": r.get::<_, String>("kind")?,
        "base_url": r.get::<_, String>("base_url")?,
        "has_api_key": !api_key.is_empty(),
        "enabled": bool_col(r, "enabled")?,
        "models": json_col(r, "models")?,
        "options": json_col(r, "options")?,
        "created_at": r.get::<_, String>("created_at")?,
        "updated_at": r.get::<_, String>("updated_at")?,
    });
    if with_secret {
        v["api_key"] = Value::String(api_key);
    }
    Ok(v)
}

fn provider_public(r: &Row) -> rusqlite::Result<Value> {
    provider_value(r, false)
}

fn provider_secret(r: &Row) -> rusqlite::Result<Value> {
    provider_value(r, true)
}

async fn list_providers(State(s): State<Shared>) -> ApiResult<Vec<Value>> {
    let db = s.db.lock().unwrap();
    Ok(Json(query_all(&db, "SELECT * FROM providers ORDER BY created_at", [], provider_public)?))
}

async fn get_provider(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult {
    let db = s.db.lock().unwrap();
    Ok(Json(db.query_row("SELECT * FROM providers WHERE id = ?1", [id], provider_public)?))
}

async fn list_providers_secret(State(s): State<Shared>, axum::Extension(role): axum::Extension<Role>) -> ApiResult<Vec<Value>> {
    require_internal(role)?;
    let db = s.db.lock().unwrap();
    Ok(Json(query_all(&db, "SELECT * FROM providers ORDER BY created_at", [], provider_secret)?))
}

async fn get_provider_secret(State(s): State<Shared>, axum::Extension(role): axum::Extension<Role>, Path(id): Path<String>) -> ApiResult {
    require_internal(role)?;
    let db = s.db.lock().unwrap();
    Ok(Json(db.query_row("SELECT * FROM providers WHERE id = ?1", [id], provider_secret)?))
}

#[derive(Deserialize)]
struct ProviderInput {
    name: Option<String>,
    kind: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
    #[serde(default)]
    clear_api_key: bool,
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "nullable")]
    models: Option<Option<Vec<String>>>,
    options: Option<Value>,
}

const PROVIDER_KINDS: &[&str] = &["ollama", "openai", "anthropic", "google", "cerebras", "groq", "openrouter", "openai-compatible"];

async fn create_provider(State(s): State<Shared>, Json(p): Json<ProviderInput>) -> ApiResult {
    let kind = p.kind.ok_or_else(|| ApiError::bad_request("kind is required"))?;
    if !PROVIDER_KINDS.contains(&kind.as_str()) {
        return Err(ApiError::bad_request(format!("kind must be one of {}", PROVIDER_KINDS.join(", "))));
    }
    let name = p.name.filter(|n| !n.trim().is_empty()).unwrap_or_else(|| kind.clone());
    let models = p.models.flatten().map(|m| json_text(&json!(m)));
    let id = new_id();
    let ts = now();
    let db = s.db.lock().unwrap();
    db.execute(
        "INSERT INTO providers (id, name, kind, base_url, api_key, enabled, models, options, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        params![
            id,
            name,
            kind,
            p.base_url.unwrap_or_default(),
            p.api_key.unwrap_or_default(),
            p.enabled.unwrap_or(true),
            models,
            json_text(&p.options.unwrap_or_else(|| json!({}))),
            ts
        ],
    )?;
    Ok(Json(db.query_row("SELECT * FROM providers WHERE id = ?1", [id], provider_public)?))
}

async fn update_provider(State(s): State<Shared>, Path(id): Path<String>, Json(p): Json<ProviderInput>) -> ApiResult {
    let mut sets = vec![];
    if let Some(name) = p.name {
        sets.push(("name", SqlValue::Text(name)));
    }
    if let Some(kind) = p.kind {
        if !PROVIDER_KINDS.contains(&kind.as_str()) {
            return Err(ApiError::bad_request("unknown provider kind"));
        }
        sets.push(("kind", SqlValue::Text(kind)));
    }
    if let Some(url) = p.base_url {
        sets.push(("base_url", SqlValue::Text(url)));
    }
    if p.clear_api_key {
        sets.push(("api_key", SqlValue::Text(String::new())));
    } else if let Some(key) = p.api_key.filter(|k| !k.is_empty()) {
        sets.push(("api_key", SqlValue::Text(key)));
    }
    if let Some(enabled) = p.enabled {
        sets.push(("enabled", SqlValue::Integer(enabled as i64)));
    }
    if let Some(models) = p.models {
        sets.push(("models", text(models.map(|m| json_text(&json!(m))))));
    }
    if let Some(options) = p.options {
        sets.push(("options", SqlValue::Text(json_text(&options))));
    }
    let db = s.db.lock().unwrap();
    update_row(&db, "providers", &id, sets)?;
    Ok(Json(db.query_row("SELECT * FROM providers WHERE id = ?1", [id], provider_public)?))
}

async fn delete_provider(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult {
    let db = s.db.lock().unwrap();
    delete_row(&db, "providers", &id)
}

// ---------- MCP servers ----------

fn mcp_row(r: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>("id")?,
        "name": r.get::<_, String>("name")?,
        "transport": r.get::<_, String>("transport")?,
        "command": r.get::<_, String>("command")?,
        "args": json_col(r, "args")?,
        "env": json_col(r, "env")?,
        "url": r.get::<_, String>("url")?,
        "headers": json_col(r, "headers")?,
        "enabled": bool_col(r, "enabled")?,
        "created_at": r.get::<_, String>("created_at")?,
        "updated_at": r.get::<_, String>("updated_at")?,
    }))
}

#[derive(Deserialize)]
struct McpInput {
    name: Option<String>,
    transport: Option<String>,
    command: Option<String>,
    args: Option<Vec<String>>,
    env: Option<Map<String, Value>>,
    url: Option<String>,
    headers: Option<Map<String, Value>>,
    enabled: Option<bool>,
}

const MCP_TRANSPORTS: &[&str] = &["stdio", "http", "sse"];

async fn list_mcp(State(s): State<Shared>) -> ApiResult<Vec<Value>> {
    let db = s.db.lock().unwrap();
    Ok(Json(query_all(&db, "SELECT * FROM mcp_servers ORDER BY created_at", [], mcp_row)?))
}

async fn create_mcp(State(s): State<Shared>, Json(m): Json<McpInput>) -> ApiResult {
    let transport = m.transport.unwrap_or_else(|| "stdio".into());
    if !MCP_TRANSPORTS.contains(&transport.as_str()) {
        return Err(ApiError::bad_request("transport must be stdio, http or sse"));
    }
    let name = m.name.filter(|n| !n.trim().is_empty()).ok_or_else(|| ApiError::bad_request("name is required"))?;
    let id = new_id();
    let ts = now();
    let db = s.db.lock().unwrap();
    db.execute(
        "INSERT INTO mcp_servers (id, name, transport, command, args, env, url, headers, enabled, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
        params![
            id,
            name,
            transport,
            m.command.unwrap_or_default(),
            json_text(&json!(m.args.unwrap_or_default())),
            json_text(&Value::Object(m.env.unwrap_or_default())),
            m.url.unwrap_or_default(),
            json_text(&Value::Object(m.headers.unwrap_or_default())),
            m.enabled.unwrap_or(true),
            ts
        ],
    )?;
    Ok(Json(db.query_row("SELECT * FROM mcp_servers WHERE id = ?1", [id], mcp_row)?))
}

async fn update_mcp(State(s): State<Shared>, Path(id): Path<String>, Json(m): Json<McpInput>) -> ApiResult {
    let mut sets = vec![];
    if let Some(v) = m.name {
        sets.push(("name", SqlValue::Text(v)));
    }
    if let Some(v) = m.transport {
        if !MCP_TRANSPORTS.contains(&v.as_str()) {
            return Err(ApiError::bad_request("transport must be stdio, http or sse"));
        }
        sets.push(("transport", SqlValue::Text(v)));
    }
    if let Some(v) = m.command {
        sets.push(("command", SqlValue::Text(v)));
    }
    if let Some(v) = m.args {
        sets.push(("args", SqlValue::Text(json_text(&json!(v)))));
    }
    if let Some(v) = m.env {
        sets.push(("env", SqlValue::Text(json_text(&Value::Object(v)))));
    }
    if let Some(v) = m.url {
        sets.push(("url", SqlValue::Text(v)));
    }
    if let Some(v) = m.headers {
        sets.push(("headers", SqlValue::Text(json_text(&Value::Object(v)))));
    }
    if let Some(v) = m.enabled {
        sets.push(("enabled", SqlValue::Integer(v as i64)));
    }
    let db = s.db.lock().unwrap();
    update_row(&db, "mcp_servers", &id, sets)?;
    Ok(Json(db.query_row("SELECT * FROM mcp_servers WHERE id = ?1", [id], mcp_row)?))
}

async fn delete_mcp(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult {
    let db = s.db.lock().unwrap();
    delete_row(&db, "mcp_servers", &id)
}

// ---------- settings ----------

fn read_settings(db: &Connection) -> Result<Map<String, Value>, ApiError> {
    let mut stmt = db.prepare("SELECT key, value FROM settings")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut map = Map::new();
    for row in rows {
        let (k, v) = row?;
        map.insert(k, serde_json::from_str(&v).unwrap_or(Value::Null));
    }
    Ok(map)
}

async fn get_settings(State(s): State<Shared>) -> ApiResult {
    let db = s.db.lock().unwrap();
    Ok(Json(Value::Object(read_settings(&db)?)))
}

async fn put_settings(State(s): State<Shared>, Json(patch): Json<Map<String, Value>>) -> ApiResult {
    let db = s.db.lock().unwrap();
    for (k, v) in patch {
        if v.is_null() {
            db.execute("DELETE FROM settings WHERE key = ?1", [k])?;
        } else {
            db.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![k, json_text(&v)],
            )?;
        }
    }
    Ok(Json(Value::Object(read_settings(&db)?)))
}

// ---------- jobs ----------
fn validate_payload(kind: &str, payload: &Value) -> Result<(), ApiError> {
    if kind == "actions" {
        let steps=payload.get("steps").and_then(Value::as_array).filter(|s| !s.is_empty() && s.len()<=100).ok_or_else(|| ApiError::bad_request("Actions need 1–100 saved steps"))?;
        let mut ids=std::collections::HashSet::new();
        fn bindings(v: &Value, ids: &std::collections::HashSet<&str>) -> Result<(),ApiError> {
            if let Some(b)=v.get("$from") {
                if v.as_object().is_none_or(|o| o.len()!=1) || b.get("step").and_then(Value::as_str).is_none_or(|id| !ids.contains(id)) || b.get("path").is_some_and(|p| p.as_str().is_none_or(|s| !s.is_empty() && !s.starts_with('/'))) { return Err(ApiError::bad_request("Bindings need an earlier step id and a JSON Pointer path")); }
            } else { match v { Value::Object(o)=>{for v in o.values(){bindings(v,ids)?;}},Value::Array(a)=>{for v in a{bindings(v,ids)?;}},_=>{} } }
            Ok(())
        }
        for step in steps {
            let id=step["id"].as_str().filter(|s| !s.is_empty()).ok_or_else(|| ApiError::bad_request("Every step needs an id"))?;
            if id.len()>64 || !id.as_bytes()[0].is_ascii_alphabetic() || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c==b'_' || c==b'-') { return Err(ApiError::bad_request("Step ids must start with a letter and contain up to 64 letters, numbers, underscores or hyphens")); }
            if ids.contains(id) { return Err(ApiError::bad_request("Step ids must be unique")); }
            bindings(&step["args"],&ids)?;
            for key in ["ref","containerRef"] { if step["args"][key].is_string() { return Err(ApiError::bad_request("Saved browser refs expire; use a fresh binding or stable selector")); } }
            ids.insert(id);
            if step["tool"].as_str().is_none_or(|s| s.is_empty() || s=="schedule_task") || !step["args"].is_object() { return Err(ApiError::bad_request("Every step needs a tool and args object; nested schedules are not allowed")); }
        }
        if !matches!(payload["output"]["format"].as_str(),Some("text"|"json"|"table")) { return Err(ApiError::bad_request("Choose a saved output format: text, json or table")); }
        if payload["output"].get("source").is_none() { return Err(ApiError::bad_request("Choose a saved result source")); }
        bindings(&payload["output"]["source"],&ids)?;
        return Ok(());
    }
    let field = match kind { "agent" | "workflow" => "prompt", "python" => "code", "shell" => "command", "http" => "url", _ => return Err(ApiError::bad_request("Unknown job kind")) };
    if payload.get(field).and_then(Value::as_str).is_none_or(|v| v.trim().is_empty()) { return Err(ApiError::bad_request(format!("{field} is required"))); }
    Ok(())
}


pub fn job_row(r: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>("id")?,
        "name": r.get::<_, String>("name")?,
        "schedule": r.get::<_, String>("schedule")?,
        "timezone": r.get::<_, String>("timezone")?,
        "kind": r.get::<_, String>("kind")?,
        "payload": json_col(r, "payload")?,
        "enabled": bool_col(r, "enabled")?,
        "project_id": r.get::<_, Option<String>>("project_id")?,
        "origin_thread_id": r.get::<_, Option<String>>("origin_thread_id")?,
        "last_run_at": r.get::<_, Option<String>>("last_run_at")?,
        "last_status": r.get::<_, Option<String>>("last_status")?,
        "next_run_at": r.get::<_, Option<String>>("next_run_at")?,
        "created_at": r.get::<_, String>("created_at")?,
        "updated_at": r.get::<_, String>("updated_at")?,
    }))
}

pub fn run_row(r: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>("id")?,
        "job_id": r.get::<_, String>("job_id")?,
        "status": r.get::<_, String>("status")?,
        "trigger": r.get::<_, String>("trigger")?,
        "started_at": r.get::<_, String>("started_at")?,
        "finished_at": r.get::<_, Option<String>>("finished_at")?,
        "output": r.get::<_, Option<String>>("output")?,
        "error": r.get::<_, Option<String>>("error")?,
        "thread_id": r.get::<_, Option<String>>("thread_id")?,
    }))
}

const JOB_KINDS: &[&str] = &["agent", "workflow", "actions", "python", "http", "shell"];

#[derive(Deserialize)]
struct JobInput {
    origin_thread_id: Option<String>,
    name: Option<String>,
    schedule: Option<String>,
    timezone: Option<String>,
    idempotency_key: Option<String>,
    kind: Option<String>,
    payload: Option<Value>,
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "nullable")]
    project_id: Option<Option<String>>,
}

async fn list_jobs(State(s): State<Shared>) -> ApiResult<Vec<Value>> {
    let db = s.db.lock().unwrap();
    Ok(Json(query_all(&db, "SELECT * FROM jobs ORDER BY created_at", [], job_row)?))
}

async fn get_job(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult {
    let db = s.db.lock().unwrap();
    Ok(Json(db.query_row("SELECT * FROM jobs WHERE id = ?1", [id], job_row)?))
}

async fn create_job(State(s): State<Shared>, Json(j): Json<JobInput>) -> ApiResult {
    if let Some(key) = &j.idempotency_key {
        let db = s.db.lock().unwrap();
        if let Some(job) = db.query_row("SELECT * FROM jobs WHERE idempotency_key = ?1", [key], job_row).optional()? { return Ok(Json(job)); }
    }
    let name = j.name.filter(|n| !n.trim().is_empty()).ok_or_else(|| ApiError::bad_request("name is required"))?;
    let schedule = j.schedule.ok_or_else(|| ApiError::bad_request("schedule is required"))?;
    let kind = j.kind.unwrap_or_else(|| "agent".into());
    if !JOB_KINDS.contains(&kind.as_str()) {
        return Err(ApiError::bad_request(format!("kind must be one of {}", JOB_KINDS.join(", "))));
    }
    let enabled = j.enabled.unwrap_or(true);
    let timezone = j.timezone.unwrap_or_else(|| "local".into());
    let next = scheduler::next_run(&schedule, &timezone).map_err(ApiError::bad_request)?;
    if enabled && next.is_none() { return Err(ApiError::bad_request("Choose a date in the future")); }
    validate_payload(&kind, &j.payload.clone().unwrap_or_else(|| json!({})))?;
    let id = new_id();
    let ts = now();
    {
        let db = s.db.lock().unwrap();
        let project = j.project_id.flatten();
        let origin = match j.origin_thread_id {
            Some(tid) => { let exists: bool=db.query_row("SELECT EXISTS(SELECT 1 FROM threads WHERE id=?1)",[&tid],|r| r.get(0))?; if !exists { return Err(ApiError::bad_request("Origin chat does not exist")); } tid },
            None => crate::db::create_schedule_chat(&db,&id,&name,project.as_deref())?,
        };
        db.execute(
            "INSERT INTO jobs (id, name, schedule, kind, payload, enabled, project_id, next_run_at, created_at, updated_at, timezone, idempotency_key, origin_thread_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10, ?11, ?12)",
            params![
                id,
                name,
                schedule,
                kind,
                json_text(&j.payload.unwrap_or_else(|| json!({}))),
                enabled,
                project,
                if enabled { next } else { None },
                ts, timezone, j.idempotency_key, origin
            ],
        )?;
    }
    s.wake.notify_one();
    let db = s.db.lock().unwrap();
    Ok(Json(db.query_row("SELECT * FROM jobs WHERE id = ?1", [id], job_row)?))
}

async fn update_job(State(s): State<Shared>, Path(id): Path<String>, Json(j): Json<JobInput>) -> ApiResult {
    {
        let db = s.db.lock().unwrap();
        let (cur_schedule, cur_enabled, cur_timezone, cur_kind, cur_payload): (String, bool, String, String, String) = db.query_row(
            "SELECT schedule, enabled, timezone, kind, payload FROM jobs WHERE id = ?1",
            [&id],
            |r| Ok((r.get(0)?, bool_col(r, "enabled")?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )?;
        let effective_kind = j.kind.as_deref().unwrap_or(&cur_kind);
        validate_payload(effective_kind, &j.payload.clone().unwrap_or_else(|| serde_json::from_str(&cur_payload).unwrap_or(Value::Null)))?;
        let mut sets = vec![];
        if let Some(v) = j.name {
            if v.trim().is_empty() { return Err(ApiError::bad_request("name is required")); }
            sets.push(("name", SqlValue::Text(v)));
        }
        if let Some(v) = j.kind {
            if !JOB_KINDS.contains(&v.as_str()) {
                return Err(ApiError::bad_request("unknown job kind"));
            }
            sets.push(("kind", SqlValue::Text(v)));
        }
        if let Some(v) = j.payload {
            sets.push(("payload", SqlValue::Text(json_text(&v))));
        }
        if let Some(v) = j.project_id {
            sets.push(("project_id", text(v)));
        }
        let schedule = j.schedule.clone().unwrap_or(cur_schedule);
        let enabled = j.enabled.unwrap_or(cur_enabled);
        let timezone = j.timezone.unwrap_or(cur_timezone);
        let next = scheduler::next_run(&schedule, &timezone).map_err(ApiError::bad_request)?;
        if enabled && next.is_none() { return Err(ApiError::bad_request("Choose a date in the future")); }
        sets.push(("timezone", SqlValue::Text(timezone)));
        if j.schedule.is_some() {
            sets.push(("schedule", SqlValue::Text(schedule)));
        }
        sets.push(("enabled", SqlValue::Integer(enabled as i64)));
        sets.push(("next_run_at", text(if enabled { next } else { None })));
        update_row(&db, "jobs", &id, sets)?;
    }
    s.wake.notify_one();
    let db = s.db.lock().unwrap();
    Ok(Json(db.query_row("SELECT * FROM jobs WHERE id = ?1", [id], job_row)?))
}

async fn delete_job(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult {
    let result = {
        let db = s.db.lock().unwrap();
        let running: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM job_runs WHERE job_id = ?1 AND status = 'running')", [&id], |r| r.get(0))?;
        if running { return Err(ApiError::bad_request("Wait for the current run to finish before deleting this task")); }
        delete_row(&db, "jobs", &id)
    };
    s.wake.notify_one();
    result
}

async fn run_job(State(s): State<Shared>, Path(id): Path<String>) -> ApiResult {
    Ok(Json(scheduler::trigger(s, &id, "manual")?))
}

#[derive(Deserialize)]
struct LimitQuery {
    limit: Option<i64>,
}

async fn list_job_runs(State(s): State<Shared>, Path(id): Path<String>, Query(q): Query<LimitQuery>) -> ApiResult<Vec<Value>> {
    let db = s.db.lock().unwrap();
    Ok(Json(query_all(
        &db,
        "SELECT * FROM job_runs WHERE job_id = ?1 ORDER BY started_at DESC LIMIT ?2",
        params![id, q.limit.unwrap_or(50).clamp(1, 100)],
        run_row,
    )?))
}

async fn list_runs(State(s): State<Shared>, Query(q): Query<LimitQuery>) -> ApiResult<Vec<Value>> {
    let db = s.db.lock().unwrap();
    Ok(Json(query_all(
        &db,
        "SELECT * FROM job_runs ORDER BY started_at DESC LIMIT ?1",
        [q.limit.unwrap_or(50).clamp(1, 100)],
        run_row,
    )?))
}

#[derive(Deserialize)]
struct HistoryQuery { limit: Option<i64>, before: Option<String>, before_id: Option<String> }

async fn job_history(State(s): State<Shared>, Path(id): Path<String>, Query(q): Query<HistoryQuery>) -> ApiResult {
    let db=s.db.lock().unwrap();
    let limit=q.limit.unwrap_or(10).clamp(1,50);
    let mut items=query_all(&db,"SELECT id,job_id,status,trigger,started_at,finished_at,substr(error,1,400) AS error FROM job_runs WHERE job_id=?1 AND (?2 IS NULL OR (started_at,id)<(?2,?3)) ORDER BY started_at DESC,id DESC LIMIT ?4",params![id,q.before,q.before_id.unwrap_or_default(),limit+1],|r| Ok(json!({"id":r.get::<_,String>("id")?,"job_id":r.get::<_,String>("job_id")?,"status":r.get::<_,String>("status")?,"trigger":r.get::<_,String>("trigger")?,"started_at":r.get::<_,String>("started_at")?,"finished_at":r.get::<_,Option<String>>("finished_at")?,"error":r.get::<_,Option<String>>("error")?})))?;
    let more=items.len()>limit as usize; items.truncate(limit as usize);
    let cursor=if more { items.last().map(|r| json!({"before":r["started_at"],"before_id":r["id"]})) } else { None };
    let total:i64=db.query_row("SELECT COUNT(*) FROM job_runs WHERE job_id=?1",[id],|r| r.get(0))?;
    Ok(Json(json!({"items":items,"nextCursor":cursor,"total":total})))
}

async fn update_run_details(
    State(s): State<Shared>,
    axum::Extension(role): axum::Extension<Role>,
    Path(rid): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    require_internal(role)?;
    let db = s.db.lock().unwrap();
    db.execute(
        "UPDATE job_runs SET details = ?1 WHERE id = ?2 AND status = 'running'",
        params![body.to_string(), rid],
    )?;
    Ok(Json(json!({ "ok": true })))
}

async fn job_run_detail(State(s): State<Shared>, Path((id,rid)): Path<(String,String)>) -> ApiResult {
    let db=s.db.lock().unwrap();
    let mut value=db.query_row("SELECT * FROM job_runs WHERE job_id=?1 AND id=?2",params![id,rid],|r| { let mut v=run_row(r)?; v["details"]=json_col(r,"details")?; Ok(v) })?;
    // Legacy runs saved their activity in generated chats. Read it on demand too, but never for an in-flight run.
    if value["details"].is_null() && value["status"] != "running" {
        if let Some(tid)=value["thread_id"].as_str() {
            let parts:Vec<Value>=db.prepare("SELECT content FROM messages WHERE thread_id=?1 ORDER BY created_at")?.query_map([tid],|r| r.get::<_,String>(0))?.filter_map(Result::ok).filter_map(|s| serde_json::from_str::<Value>(&s).ok()).filter(|v| v["role"]=="assistant").flat_map(|v| v["parts"].as_array().cloned().unwrap_or_default()).filter(|p| p["type"]!="tool-schedule_task").collect();
            if !parts.is_empty(){value["details"]=json!({"mode":"AIAgent","parts":parts});}
        }
    }
    Ok(Json(value))
}

#[cfg(test)]
mod schedule_tests {
    use super::*;
    #[tokio::test]
    async fn ten_thousand_runs_have_bounded_stable_pages_and_lazy_details() {
        let db=crate::db::open(std::path::Path::new(":memory:")).unwrap();
        db.execute("INSERT INTO jobs(id,name,schedule,kind,payload,created_at,updated_at) VALUES('j','Report','* * * * *','http','{}','0','0')",[]).unwrap();
        { let mut stmt=db.prepare("INSERT INTO job_runs(id,job_id,status,trigger,started_at,output,details) VALUES(?1,'j','succeeded','schedule',?2,?3,'{\"mode\":\"ActionsRunOnly\"}')").unwrap();
          for i in 0..10_000 { stmt.execute(params![format!("r{i:05}"),format!("{:05}",i/10),"x".repeat(1024)]).unwrap(); }
        }
        let state=Arc::new(AppState {db:std::sync::Mutex::new(db),cfg:crate::Config{ui_token:String::new(),internal_token:String::new(),agent_url:None,worker_url:None},http:reqwest::Client::new(),wake:tokio::sync::Notify::new()});
        let mut q=HistoryQuery{limit:Some(50),before:None,before_id:None}; let mut seen=std::collections::HashSet::new();
        loop {
            let result=job_history(State(state.clone()),Path("j".into()),Query(q)).await.ok().unwrap().0;
            assert!(result.to_string().len()<12_000); assert_eq!(result["total"],10_000);
            for r in result["items"].as_array().unwrap() { assert!(r.get("output").is_none());assert!(r.get("details").is_none());assert!(seen.insert(r["id"].as_str().unwrap().to_owned())); }
            if result["nextCursor"].is_null(){break;}
            q=HistoryQuery{limit:Some(50),before:Some(result["nextCursor"]["before"].as_str().unwrap().into()),before_id:Some(result["nextCursor"]["before_id"].as_str().unwrap().into())};
        }
        assert_eq!(seen.len(),10_000);
        let detail=job_run_detail(State(state),Path(("j".into(),"r09999".into()))).await.ok().unwrap().0;
        assert_eq!(detail["output"].as_str().unwrap().len(),1024); assert_eq!(detail["details"]["mode"],"ActionsRunOnly");
    }
    #[test]
    fn action_plans_reject_forward_bindings_and_expired_refs() {
        let base=json!({"steps":[{"id":"a","tool":"http_request","args":{"url":"http://localhost"}}],"output":{"format":"json","source":{"$from":{"step":"a","path":""}}}});
        assert!(validate_payload("actions",&base).is_ok());
        let mut invalid=base.clone();invalid["steps"][0]["args"]["url"]=json!({"$from":{"step":"a"}});
        assert!(validate_payload("actions",&invalid).is_err());
        invalid=base;invalid["steps"][0]["args"]["ref"]=json!("e20"); assert!(validate_payload("actions",&invalid).is_err());
    }
}

#[derive(Deserialize)]
struct CronPreview {
    schedule: String,
    timezone: Option<String>,
}

async fn preview_cron(Json(p): Json<CronPreview>) -> ApiResult {
    Ok(Json(match scheduler::preview(&p.schedule, p.timezone.as_deref().unwrap_or("local"), 5) {
        Ok((description, next)) => json!({ "valid": true, "description": description, "next": next }),
        Err(error) => json!({ "valid": false, "error": error }),
    }))
}
