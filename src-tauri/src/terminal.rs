//! Integrated terminal sessions backed by a real PTY.
//!
//! A session runs either `docker exec -it <container> sh` or the user's login
//! shell with DOCKER_HOST pointing at the Reckod engine, so the official
//! `docker` CLI talks to our runtime. No fake CLI.

use crate::{paths, process};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

struct Session {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

static SESSIONS: Mutex<Option<HashMap<String, Session>>> = Mutex::new(None);

#[derive(Clone, Serialize)]
struct PtyData {
    id: String,
    data: String,
}

pub fn valid_ref(s: &str) -> bool {
    !s.is_empty() && s.len() < 256 && s.chars().all(|c| c.is_ascii_alphanumeric() || "_.-:/@".contains(c))
}

pub fn open(app: AppHandle, id: String, container: Option<String>, cols: u16, rows: u16) -> Result<(), String> {
    let pty = native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;

    let mut cmd = match &container {
        Some(c) => {
            if !valid_ref(c) {
                return Err("invalid container reference".into());
            }
            let mut cmd = CommandBuilder::new(process::tool("docker")?);
            cmd.args(["exec", "-it", c, "sh", "-c", "command -v bash >/dev/null && exec bash || exec sh"]);
            cmd
        }
        None => {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
            let mut cmd = CommandBuilder::new(shell);
            cmd.arg("-l");
            cmd.cwd(paths::home());
            cmd
        }
    };
    cmd.env("PATH", paths::child_path());
    cmd.env("DOCKER_HOST", paths::docker_host());
    cmd.env("TERM", "xterm-256color");
    cmd.env("LANG", std::env::var("LANG").unwrap_or_else(|_| "en_US.UTF-8".into()));

    let mut child = pty.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pty.slave);
    let killer = child.clone_killer();
    let mut reader = pty.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pty.master.take_writer().map_err(|e| e.to_string())?;

    SESSIONS
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(id.clone(), Session { writer, master: pty.master, killer });

    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending: Vec<u8> = vec![];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    // Only emit complete UTF-8; keep a split multibyte tail.
                    let valid = match std::str::from_utf8(&pending) {
                        Ok(_) => pending.len(),
                        Err(e) if e.error_len().is_none() => e.valid_up_to(),
                        Err(_) => pending.len(),
                    };
                    let chunk: Vec<u8> = pending.drain(..valid).collect();
                    let data = String::from_utf8_lossy(&chunk).into_owned();
                    let _ = app.emit("pty-data", PtyData { id: id.clone(), data });
                }
            }
        }
        let _ = child.wait();
        let _ = app.emit("pty-exit", id.clone());
        if let Some(map) = SESSIONS.lock().unwrap().as_mut() {
            map.remove(&id);
        }
    });
    Ok(())
}

fn with<T>(id: &str, f: impl FnOnce(&mut Session) -> Result<T, String>) -> Result<T, String> {
    let mut guard = SESSIONS.lock().unwrap();
    let s = guard.as_mut().and_then(|m| m.get_mut(id)).ok_or("terminal session closed")?;
    f(s)
}

pub fn write(id: &str, data: &str) -> Result<(), String> {
    with(id, |s| s.writer.write_all(data.as_bytes()).map_err(|e| e.to_string()))
}

pub fn resize(id: &str, cols: u16, rows: u16) -> Result<(), String> {
    with(id, |s| s.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string()))
}

pub fn close(id: &str) {
    if let Some(mut s) = SESSIONS.lock().unwrap().as_mut().and_then(|m| m.remove(id)) {
        let _ = s.killer.kill();
    }
}
