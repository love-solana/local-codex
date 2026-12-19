use std::sync::Arc;
use axum::{Router, Json, extract::{State, Path, Query, Extension}, routing::get, response::Html};
use rusqlite::{params, OptionalExtension, Connection};
use serde::Deserialize;
use serde_json::{Value, json};
use crate::{AppState, api::{ApiError, Role}, db::{new_id, now}};

type Shared = Arc<AppState>;
type Result = std::result::Result<Json<Value>, ApiError>;

pub fn routes() -> Router<Shared> {
    Router::new()
        .route("/cartable/items", get(list).post(save))
        .route("/cartable/items/{id}", get(detail).patch(update))
}

pub async fn demo() -> Html<&'static str> { Html(include_str!("demo-inbox.html")) }

fn row(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    let mut body: Value = serde_json::from_str(&r.get::<_, String>("body")?).unwrap_or(json!({}));
    body["id"] = json!(r.get::<_, String>("id")?);
    body["revision"] = json!(r.get::<_, i64>("revision")?);
    body["createdAt"] = json!(r.get::<_, String>("created_at")?);
    body["updatedAt"] = json!(r.get::<_, String>("updated_at")?);
    Ok(body)
}
fn find(db: &Connection, id: &str) -> std::result::Result<Value, ApiError> {
    Ok(db.query_row("SELECT * FROM cartable_items WHERE id=?1", [id], row)?)
}

#[derive(Deserialize)]
struct Filter { q: Option<String>, bucket: Option<String>, topic: Option<String>, source: Option<String> }
async fn list(State(s): State<Shared>, Query(f): Query<Filter>) -> Result {
    let db = s.db.lock().unwrap();
    let mut stmt = db.prepare("SELECT * FROM cartable_items ORDER BY updated_at DESC")?;
    let items = stmt.query_map([], row)?.collect::<std::result::Result<Vec<_>, _>>()?;
    let items: Vec<Value> = items.into_iter().filter(|v| {
        f.bucket.as_ref().is_none_or(|b| v["bucket"].as_str() == Some(b)) &&
        f.topic.as_ref().is_none_or(|t| v["topic"].as_str() == Some(t)) &&
        f.source.as_ref().is_none_or(|t| v["source"]["url"].as_str() == Some(t)) &&
        f.q.as_ref().is_none_or(|q| v.to_string().to_lowercase().contains(&q.to_lowercase()))
    }).collect();
    Ok(Json(json!(items)))
}
async fn detail(State(s): State<Shared>, Path(id): Path<String>) -> Result {
    let db = s.db.lock().unwrap();
    let mut item = find(&db, &id)?;
    let mut stmt = db.prepare("SELECT actor,action,created_at FROM cartable_events WHERE item_id=?1 ORDER BY rowid DESC LIMIT 100")?;
    let events = stmt.query_map([id], |r| Ok(json!({"actor":r.get::<_,String>(0)?,"action":r.get::<_,String>(1)?,"createdAt":r.get::<_,String>(2)?})))?.collect::<std::result::Result<Vec<_>,_>>()?;
    item["events"] = json!(events);
    Ok(Json(item))
}

fn state_bucket(kind: &str, state: &str) -> Option<Option<&'static str>> {
    Some(Some(match (kind,state) {
        ("letter", "unread"|"awaiting_signature") | ("project"|"task", "not_started"|"awaiting_approval") | ("resolution", "unassigned"|"awaiting_approval") => "action",
        ("letter", "in_review"|"changes_requested") | ("project"|"task", "in_progress"|"blocked"|"paused") | ("resolution", "assigned") => "in_progress",
        ("letter", "signed"|"rejected"|"sent") | ("project"|"task", "delivered"|"cancelled") | ("resolution", "confirmed") => "done",
        ("fyi", "unread"|"read") => return Some(None),
        _ => return None
    }))
}

fn validate(v: &mut Value) -> std::result::Result<(), ApiError> {
    let bad = ApiError::bad_request;
    let obj = v.as_object().ok_or_else(|| bad("Expected an item object"))?;
    let allowed = ["title","description","kind","domainState","bucket","topic","sender","assignee","number","dueDate","priority","unread","progress","source"];
    if let Some(k) = obj.keys().find(|k| !allowed.contains(&k.as_str())) { return Err(ApiError::bad_request(format!("Unknown item field: {k}"))); }
    for (key,max) in [("title",500),("description",20000),("topic",100),("sender",200),("assignee",200),("number",200)] {
        if let Some(value) = v.get(key) { if !value.is_string() || value.as_str().unwrap().len()>max { return Err(ApiError::bad_request(format!("Invalid {key}"))); } }
    }
    if v["title"].as_str().is_none_or(|s| s.trim().is_empty()) { return Err(bad("A title is required")); }
    let kind = v["kind"].as_str().unwrap_or("").to_string();
    let state = v["domainState"].as_str().unwrap_or("").to_string();
    let mapped = state_bucket(&kind,&state).ok_or_else(|| bad("domainState is invalid for this kind"))?;
    if v["bucket"] != "archived" { v["bucket"] = json!(mapped); }
    if kind == "fyi" { v["bucket"] = Value::Null; }
    if !matches!(v["priority"].as_str(), Some("normal"|"high"|"urgent")) { return Err(bad("Invalid priority")); }
    if !v["unread"].is_boolean() { return Err(bad("unread must be a boolean")); }
    if !v["progress"].is_null() && v["progress"].as_u64().is_none_or(|n| n>100) { return Err(bad("progress must be 0–100")); }
    if !v["dueDate"].is_null() && v["dueDate"].as_str().is_none_or(|s| chrono::NaiveDate::parse_from_str(s,"%Y-%m-%d").is_err()) { return Err(bad("dueDate must be YYYY-MM-DD or null")); }
    if !v["source"].is_null() {
        let src = &v["source"];
        for key in ["url","externalId"] { if src[key].as_str().is_none_or(|s| s.trim().is_empty() || s.len()>2000) { return Err(bad("Source needs url and externalId")); } }
        if src["url"].as_str().is_none_or(|s| !(s.starts_with("http://") || s.starts_with("https://"))) { return Err(bad("Source URL must be http(s)")); }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Write { item: Value, expected_revision: Option<i64> }

fn persist(db: &mut Connection, id: Option<String>, input: Write, role: Role) -> Result {
    let tx = db.transaction()?;
    let mut existing = if let Some(ref id) = id { Some(find(&tx,id)?) } else { None };
    let mut item = input.item;
    if !item.is_object() { return Err(ApiError::bad_request("Expected item object")); }
    let source_key = if item["source"].is_object() { Some(json!([item["source"]["url"],item["source"]["externalId"]]).to_string()) } else { None };
    if existing.is_none() { if let Some(ref key) = source_key {
        existing = tx.query_row("SELECT * FROM cartable_items WHERE source_key=?1", [key], row).optional()?;
    } }
    if let Some(ref old) = existing {
        if input.expected_revision != old["revision"].as_i64() { return Err(ApiError::bad_request("Item changed. Read its latest revision before updating.")); }
        let mut merged = old.clone();
        for key in ["id","revision","createdAt","updatedAt"] { merged.as_object_mut().unwrap().remove(key); }
        for (k,v) in item.as_object().unwrap() { merged[k] = v.clone(); }
        item = merged;
    } else {
        if input.expected_revision.is_some() { return Err(ApiError::bad_request("Cannot set a revision for a new item")); }
        let mut defaults = json!({"kind":"task","domainState":"not_started","bucket":"action","topic":"General","description":"","sender":"","assignee":"","number":"","dueDate":null,"priority":"normal","unread":true,"progress":null,"source":null});
        for (k,v) in item.as_object().unwrap() { defaults[k] = v.clone(); }
        item = defaults;
    }
    if item.get("bucket").is_some_and(|b| !b.is_null() && !matches!(b.as_str(),Some("action"|"in_progress"|"done"|"archived"))) { return Err(ApiError::bad_request("Invalid bucket")); }
    validate(&mut item)?;
    let key = if item["source"].is_object() { Some(json!([item["source"]["url"],item["source"]["externalId"]]).to_string()) } else { None };
    let id = existing.as_ref().and_then(|v| v["id"].as_str()).map(str::to_string).unwrap_or_else(new_id);
    let ts = now();
    let actor = if role == Role::Internal { "agent" } else { "user" };
    if existing.is_some() {
        tx.execute("UPDATE cartable_items SET source_key=?1,body=?2,revision=revision+1,updated_at=?3 WHERE id=?4",params![key,item.to_string(),ts,id])?;
    } else {
        tx.execute("INSERT INTO cartable_items(id,source_key,body,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)",params![id,key,item.to_string(),ts])?;
    }
    let action = if existing.is_some() { "updated" } else { "created" };
    tx.execute("INSERT INTO cartable_events(id,item_id,actor,action,snapshot,created_at) VALUES(?1,?2,?3,?4,?5,?6)",params![new_id(),id,actor,action,item.to_string(),ts])?;
    let result = find(&tx,&id)?;
    tx.commit()?;
    Ok(Json(result))
}
async fn save(State(s): State<Shared>, Extension(role): Extension<Role>, Json(input): Json<Write>) -> Result { persist(&mut s.db.lock().unwrap(),None,input,role) }
async fn update(State(s): State<Shared>, Extension(role): Extension<Role>, Path(id): Path<String>, Json(input): Json<Write>) -> Result { persist(&mut s.db.lock().unwrap(),Some(id),input,role) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn imports_are_deduplicated_and_updates_are_versioned() {
        let dir = std::env::temp_dir().join(format!("cartable-{}.sqlite",new_id()));
        let mut db = crate::db::open(&dir).unwrap();
        let item=json!({"title":"Payment","kind":"letter","domainState":"awaiting_signature","source":{"url":"http://portal.local/inbox","externalId":"77"}});
        let created=persist(&mut db,None,Write{item:item.clone(),expected_revision:None},Role::Internal).unwrap().0;
        assert_eq!(created["bucket"],"action");
        assert!(persist(&mut db,None,Write{item:item.clone(),expected_revision:None},Role::Internal).is_err());
        let updated=persist(&mut db,None,Write{item:json!({"domainState":"signed","title":"Payment","kind":"letter","source":item["source"]}),expected_revision:Some(1)},Role::Internal).unwrap().0;
        assert_eq!(updated["id"],created["id"]); assert_eq!(updated["revision"],2); assert_eq!(updated["bucket"],"done");
        assert!(persist(&mut db,Some(created["id"].as_str().unwrap().into()),Write{item:json!({"title":"Stale"}),expected_revision:Some(1)},Role::Ui).is_err());
        assert!(persist(&mut db,None,Write{item:json!({"title":"Bad","kind":"project","domainState":"signed"}),expected_revision:None},Role::Ui).is_err());
        let fyi=persist(&mut db,None,Write{item:json!({"title":"News","kind":"fyi","domainState":"unread"}),expected_revision:None},Role::Ui).unwrap().0;
        assert!(fyi["bucket"].is_null());
        assert_eq!(db.query_row("SELECT count(*) FROM cartable_events",[],|r|r.get::<_,i64>(0)).unwrap(),3);
        drop(db); let _=std::fs::remove_file(dir);
    }
}
