mod api;
mod db;
mod scheduler;
mod cartable;

use rusqlite::Connection;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;

pub struct Config {
    pub ui_token: String,
    pub internal_token: String,
    pub agent_url: Option<String>,
    pub worker_url: Option<String>,
}

pub struct AppState {
    pub db: Mutex<Connection>,
    pub cfg: Config,
    pub http: reqwest::Client,
    pub wake: Notify,
}

fn env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let db_path = env("EBB_DB").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("data/ebb.sqlite"));
    let port: u16 = env("EBB_PORT").and_then(|p| p.parse().ok()).unwrap_or(0);
    let cfg = Config {
        ui_token: env("EBB_UI_TOKEN").unwrap_or_default(),
        internal_token: env("EBB_INTERNAL_TOKEN").unwrap_or_default(),
        agent_url: env("EBB_AGENT_URL").map(|u| u.trim_end_matches('/').to_string()),
        worker_url: env("EBB_WORKER_URL").map(|u| u.trim_end_matches('/').to_string()),
    };
    if cfg.ui_token.is_empty() && cfg.internal_token.is_empty() {
        anyhow::bail!("Set EBB_UI_TOKEN and/or EBB_INTERNAL_TOKEN; the API refuses to run without auth");
    }

    let state = Arc::new(AppState {
        db: Mutex::new(db::open(&db_path)?),
        cfg,
        http: reqwest::Client::new(),
        wake: Notify::new(),
    });

    tokio::spawn(scheduler::run_loop(state.clone()));

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    // The supervisor reads this line to learn the bound port.
    println!("EBB_BACKEND_LISTENING {}", listener.local_addr()?.port());
    axum::serve(listener, api::router(state)).await?;
    Ok(())
}
