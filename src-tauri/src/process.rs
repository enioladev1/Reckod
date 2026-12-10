//! Safe child-process helpers. Programs are always invoked directly with an
//! argument vector (never through a shell), with a controlled environment.

use crate::{applog, paths};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

pub fn command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    cmd.env("PATH", paths::child_path())
        .env("DOCKER_HOST", paths::docker_host())
        .env_remove("DOCKER_CONTEXT")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    cmd
}

pub fn tool(name: &str) -> Result<PathBuf, String> {
    paths::find_tool(name).ok_or_else(|| format!("`{name}` was not found. Run setup first."))
}

#[derive(Clone, Serialize)]
pub struct TaskLine {
    pub task: String,
    pub line: String,
}

#[derive(Clone, Serialize)]
pub struct TaskDone {
    pub task: String,
    pub ok: bool,
    pub message: String,
}

/// Run a long task, streaming each output line to the frontend as a
/// `task-line` event, and finishing with a `task-done` event.
pub async fn stream(
    app: &AppHandle,
    task: &str,
    program: &Path,
    args: &[String],
    cwd: Option<&Path>,
) -> Result<(), String> {
    let mut cmd = command(program);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    applog::info(app, format!("$ {} {}", program.file_name().unwrap_or_default().to_string_lossy(), args.join(" ")));
    let mut child = cmd.spawn().map_err(|e| format!("failed to start {}: {e}", program.display()))?;

    let pump = |reader: Box<dyn tokio::io::AsyncRead + Unpin + Send>| {
        let app = app.clone();
        let task = task.to_string();
        tokio::spawn(async move {
            let mut lines = BufReader::new(reader).lines();
            let mut last = String::new();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app.emit("task-line", TaskLine { task: task.clone(), line: line.clone() });
                if !line.trim().is_empty() {
                    last = line;
                }
            }
            last
        })
    };
    let out = pump(Box::new(child.stdout.take().unwrap()));
    let err = pump(Box::new(child.stderr.take().unwrap()));
    let status = child.wait().await.map_err(|e| e.to_string())?;
    let _ = out.await;
    let last_err = err.await.unwrap_or_default();

    let result = if status.success() {
        Ok(())
    } else {
        Err(if last_err.is_empty() { format!("exited with {status}") } else { last_err })
    };
    let _ = app.emit(
        "task-done",
        TaskDone {
            task: task.to_string(),
            ok: result.is_ok(),
            message: result.clone().err().unwrap_or_default(),
        },
    );
    if let Err(e) = &result {
        applog::error(app, format!("task {task} failed: {e}"));
    }
    result
}
