//! Long-lived Docker API streams (logs, stats, pull progress) and the
//! engine event watcher that drives event-based UI refreshes.

use crate::docker::{self, LineSplitter, LogDemuxer};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::task::AbortHandle;

static STREAMS: Mutex<Option<HashMap<String, AbortHandle>>> = Mutex::new(None);

#[derive(Clone, Serialize)]
struct StreamData {
    id: String,
    /// JSON values for `json` streams, or `{stream, text}` for `logs`.
    items: Vec<Value>,
}

#[derive(Clone, Serialize)]
struct StreamEnd {
    id: String,
    error: Option<String>,
}

/// `kind` is `json` (newline-delimited JSON), `logs` (multiplexed container
/// or service logs) or `raw` (TTY container logs).
pub fn start(app: AppHandle, id: String, method: String, path: String, body: Option<Value>, kind: String) {
    stop(&id);
    let sid = id.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let mut lines = LineSplitter::default();
        let mut demux = LogDemuxer::default();
        let app2 = app.clone();
        let id2 = sid.clone();
        let result = docker::stream(&method, &path, body.as_ref(), move |chunk| {
            let items: Vec<Value> = match kind.as_str() {
                "json" => lines.push(&chunk).into_iter().filter_map(|l| serde_json::from_str(&l).ok()).collect(),
                "logs" => demux
                    .push(&chunk)
                    .into_iter()
                    .map(|(s, text)| serde_json::json!({ "stream": if s == 2 { "stderr" } else { "stdout" }, "text": text }))
                    .collect(),
                _ => vec![serde_json::json!({ "stream": "stdout", "text": String::from_utf8_lossy(&chunk) })],
            };
            if !items.is_empty() {
                let _ = app2.emit("stream-data", StreamData { id: id2.clone(), items });
            }
            true
        })
        .await;
        let _ = app.emit("stream-end", StreamEnd { id: sid.clone(), error: result.err() });
        if let Some(m) = STREAMS.lock().unwrap().as_mut() {
            m.remove(&sid);
        }
    });
    STREAMS.lock().unwrap().get_or_insert_with(HashMap::new).insert(id, handle.inner().abort_handle());
}

pub fn stop(id: &str) {
    if let Some(h) = STREAMS.lock().unwrap().as_mut().and_then(|m| m.remove(id)) {
        h.abort();
    }
}

/// Subscribes to `/events` whenever the engine socket exists and re-emits
/// each event to the UI. When the runtime is down it only checks for the
/// socket file every few seconds; there is no API polling.
pub fn watch_events(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            if docker::socket_available() && docker::request("GET", "/_ping", None).await.is_ok() {
                let _ = app.emit("runtime-changed", ());
                let mut lines = LineSplitter::default();
                let app2 = app.clone();
                let _ = docker::stream("GET", "/events", None, |chunk| {
                    for l in lines.push(&chunk) {
                        if let Ok(v) = serde_json::from_str::<Value>(&l) {
                            let _ = app2.emit("docker-event", v);
                        }
                    }
                    true
                })
                .await;
                // Stream ended: the engine stopped or restarted.
                let _ = app.emit("runtime-changed", ());
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    });
}
