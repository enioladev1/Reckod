//! Small in-memory application log (ring buffer) mirrored to the UI.

use serde::Serialize;
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const MAX: usize = 1000;
static LOG: Mutex<VecDeque<Entry>> = Mutex::new(VecDeque::new());

#[derive(Clone, Serialize)]
pub struct Entry {
    pub ts: u64,
    pub level: &'static str,
    pub message: String,
}

fn push(app: &AppHandle, level: &'static str, message: String) {
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let entry = Entry { ts, level, message };
    eprintln!("[{level}] {}", entry.message);
    if let Ok(mut log) = LOG.lock() {
        if log.len() >= MAX {
            log.pop_front();
        }
        log.push_back(entry.clone());
    }
    let _ = app.emit("app-log", entry);
}

pub fn info(app: &AppHandle, msg: impl Into<String>) {
    push(app, "info", msg.into());
}

pub fn error(app: &AppHandle, msg: impl Into<String>) {
    push(app, "error", msg.into());
}

pub fn all() -> Vec<Entry> {
    LOG.lock().map(|l| l.iter().cloned().collect()).unwrap_or_default()
}
