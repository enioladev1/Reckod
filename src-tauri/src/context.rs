//! Docker CLI context integration. All changes go through the official
//! `docker context` commands, so the user's config stays valid and every
//! switch is reversible.

use crate::{paths, process};
use serde::Serialize;
use serde_json::Value;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliInfo {
    pub cli_path: Option<String>,
    pub cli_version: Option<String>,
    pub compose_version: Option<String>,
    pub contexts: Vec<Value>,
    pub current: Option<String>,
    pub desktop_installed: bool,
    pub desktop_running: bool,
    pub reckod_context: bool,
    pub socket: String,
    pub socket_exists: bool,
    /// The Buildx builder `docker build` / `compose --build` really use.
    pub builder: Option<String>,
    /// Docker context that builder runs on (where built images end up).
    pub builder_context: Option<String>,
}

/// Buildx's selected builder, from `~/.docker/buildx/current` (read only).
fn buildx_pin() -> Option<Value> {
    let raw = std::fs::read(paths::home().join(".docker/buildx/current")).ok()?;
    serde_json::from_slice(&raw).ok()
}

/// (builder, context it runs on) for the given current context, following
/// Buildx's rules: a global pin always wins; otherwise a pin applies only
/// to its own context, and other contexts use their default builder.
fn effective_builder(current: Option<&str>) -> (Option<String>, Option<String>) {
    let current = current.map(String::from);
    let Some(pin) = buildx_pin() else { return (current.clone(), current) };
    let (name, key) = (pin["Name"].as_str().map(String::from), pin["Key"].as_str().map(String::from));
    if pin["Global"].as_bool() == Some(true) || (key.is_some() && key == current) {
        (name, key)
    } else {
        (current.clone(), current)
    }
}

fn saved_pin_file() -> std::path::PathBuf {
    paths::root().join("buildx-previous.json")
}

/// Points builds at the context's own builder when switching to Reckod, after
/// saving the previous selection; switching away restores it. Uses only
/// `docker buildx use`.
async fn align_builder(name: &str) -> Result<(), String> {
    let saved = saved_pin_file();
    if name == paths::CONTEXT {
        let (_, on) = effective_builder(Some(name));
        if on.as_deref() == Some(paths::CONTEXT) {
            return Ok(());
        }
        if let Some(pin) = buildx_pin() {
            let _ = std::fs::create_dir_all(paths::root());
            std::fs::write(&saved, pin.to_string()).map_err(|e| e.to_string())?;
        }
        docker(&["buildx", "use", paths::CONTEXT]).await.map(|_| ())
    } else if let Some(pin) = std::fs::read(&saved).ok().and_then(|r| serde_json::from_slice::<Value>(&r).ok()) {
        let builder = pin["Name"].as_str().unwrap_or_default().to_string();
        let key = pin["Key"].as_str().unwrap_or(name).to_string();
        if !builder.is_empty() {
            let mut args = vec!["--context", key.as_str(), "buildx", "use"];
            if pin["Global"].as_bool() == Some(true) {
                args.push("--global");
            }
            args.push(builder.as_str());
            docker(&args).await?;
        }
        let _ = std::fs::remove_file(&saved);
        Ok(())
    } else {
        Ok(())
    }
}

/// Recent builds on Reckod's engine, from BuildKit's own history, so builds
/// started from the CLI or Compose show up too.
pub async fn build_history() -> Vec<Value> {
    docker(&["buildx", "history", "ls", "--builder", paths::CONTEXT, "--format", "json"])
        .await
        .map(|s| s.lines().filter_map(|l| serde_json::from_str(l).ok()).collect())
        .unwrap_or_default()
}

fn valid_build_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("invalid build id".into());
    }
    Ok(())
}

static FOLLOW: std::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>> = std::sync::Mutex::new(None);

#[derive(Clone, Serialize)]
struct BuildLogLine {
    id: String,
    line: String,
}

/// Streams a build's log as `build-log` events (live while it runs; a
/// running build's log only ends when the build does), then `build-log-end`.
/// Only one log is followed at a time; picking another stops this one.
pub fn follow_build_log(app: tauri::AppHandle, id: String) -> Result<(), String> {
    use tauri::Emitter;
    use tokio::io::{AsyncBufReadExt, BufReader};
    valid_build_id(&id)?;
    let bin = process::tool("docker")?;
    stop_build_log();
    let handle = tauri::async_runtime::spawn(async move {
        let child = process::command(&bin)
            .env_remove("DOCKER_HOST")
            .args(["buildx", "history", "logs", "--builder", paths::CONTEXT, &id])
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn();
        if let Ok(mut child) = child {
            let out = child.stdout.take().map(|o| BufReader::new(o).lines());
            let err = child.stderr.take().map(|e| BufReader::new(e).lines());
            if let (Some(mut out), Some(mut err)) = (out, err) {
                let (mut out_done, mut err_done) = (false, false);
                while !(out_done && err_done) {
                    let line = tokio::select! {
                        l = out.next_line(), if !out_done => l.unwrap_or(None).or_else(|| { out_done = true; None }),
                        l = err.next_line(), if !err_done => l.unwrap_or(None).or_else(|| { err_done = true; None }),
                    };
                    if let Some(line) = line {
                        let _ = app.emit("build-log", BuildLogLine { id: id.clone(), line });
                    }
                }
            }
            let _ = child.wait().await;
        }
        let _ = app.emit("build-log-end", BuildLogLine { id, line: String::new() });
    });
    *FOLLOW.lock().unwrap() = Some(handle);
    Ok(())
}

/// Stops following (the `docker` child is killed when its task is dropped).
pub fn stop_build_log() {
    if let Some(h) = FOLLOW.lock().unwrap().take() {
        h.abort();
    }
}

#[derive(Serialize)]
pub struct BuildState {
    pub status: String,
    pub error: Option<String>,
}

/// The precise outcome (e.g. "canceled" vs "error") and the error message.
pub async fn build_inspect(id: &str) -> Result<BuildState, String> {
    valid_build_id(id)?;
    let raw = docker(&["buildx", "history", "inspect", "--builder", paths::CONTEXT, id, "--format", "json"]).await?;
    let v: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    Ok(BuildState {
        status: v["Status"].as_str().unwrap_or_default().to_lowercase(),
        error: v["Error"]["Message"].as_str().map(String::from),
    })
}

#[derive(Serialize, Clone)]
pub struct BuildMeta {
    pub project: Option<String>,
    pub service: Option<String>,
}

static META: std::sync::Mutex<Option<std::collections::HashMap<String, BuildMeta>>> = std::sync::Mutex::new(None);

/// Compose project/service labels of build records, from `history inspect`.
/// Records never change their labels, so results are cached; at most four
/// inspections run at once.
pub async fn build_meta(ids: Vec<String>) -> std::collections::HashMap<String, BuildMeta> {
    let mut out = std::collections::HashMap::new();
    let mut todo = Vec::new();
    {
        let cache = META.lock().unwrap();
        for id in ids {
            match cache.as_ref().and_then(|c| c.get(&id)) {
                Some(m) => {
                    out.insert(id, m.clone());
                }
                None if valid_build_id(&id).is_ok() => todo.push(id),
                None => {}
            }
        }
    }
    for chunk in todo.chunks(4) {
        let mut set = tokio::task::JoinSet::new();
        for id in chunk {
            let id = id.clone();
            set.spawn(async move {
                let raw = docker(&["buildx", "history", "inspect", "--builder", paths::CONTEXT, &id, "--format", "json"]).await.ok()?;
                let v: Value = serde_json::from_str(&raw).ok()?;
                let label = |name: &str| {
                    v["Labels"].as_array()?.iter().find(|l| l["Name"] == name)?["Value"].as_str().map(String::from)
                };
                Some((id, BuildMeta { project: label("com.docker.compose.project"), service: label("com.docker.compose.service") }))
            });
        }
        while let Some(r) = set.join_next().await {
            if let Ok(Some((id, meta))) = r {
                META.lock().unwrap().get_or_insert_with(Default::default).insert(id.clone(), meta.clone());
                out.insert(id, meta);
            }
        }
    }
    out
}

/// Deletes build records (their logs and metadata), or all of them.
/// Images and build cache are kept.
pub async fn build_remove(ids: Vec<String>, all: bool) -> Result<(), String> {
    let mut args: Vec<String> = ["buildx", "history", "rm", "--builder", paths::CONTEXT].map(String::from).to_vec();
    if all {
        args.push("--all".into());
    } else {
        if ids.is_empty() {
            return Ok(());
        }
        for id in &ids {
            valid_build_id(id)?;
        }
        args.extend(ids);
    }
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    docker(&args).await.map(|_| ())
}

async fn docker(args: &[&str]) -> Result<String, String> {
    let bin = process::tool("docker")?;
    // Context commands must see the user's real context selection, so
    // DOCKER_HOST (set for all other children) is removed here.
    let out = process::command(&bin)
        .env_remove("DOCKER_HOST")
        .args(args)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub async fn list() -> Vec<Value> {
    docker(&["context", "ls", "--format", "{{json .}}"])
        .await
        .map(|s| s.lines().filter_map(|l| serde_json::from_str(l).ok()).collect())
        .unwrap_or_default()
}

/// Creates (or repairs) the `reckod` context without switching to it.
pub async fn ensure() -> Result<(), String> {
    let host = format!("host={}", paths::docker_host());
    let exists = list().await.iter().any(|c| c["Name"] == paths::CONTEXT);
    if exists {
        docker(&["context", "update", paths::CONTEXT, "--docker", &host]).await?;
    } else {
        docker(&["context", "create", paths::CONTEXT, "--description", "Reckod runtime", "--docker", &host]).await?;
    }
    Ok(())
}

fn previous_context_file() -> std::path::PathBuf {
    paths::root().join("context-previous")
}

pub async fn use_context(name: &str) -> Result<(), String> {
    if name == paths::CONTEXT {
        ensure().await?;
    }
    let contexts = list().await;
    if !contexts.iter().any(|c| c["Name"] == name) {
        return Err(format!("Unknown Docker context: {name}"));
    }
    // Remember what was active before Reckod, for uninstalling.
    if name == paths::CONTEXT {
        if let Some(cur) = contexts.iter().find(|c| c["Current"].as_bool() == Some(true)).and_then(|c| c["Name"].as_str()) {
            if cur != paths::CONTEXT {
                let _ = std::fs::write(previous_context_file(), cur);
            }
        }
    }
    docker(&["context", "use", name]).await?;
    align_builder(name).await
}

pub async fn info() -> CliInfo {
    let contexts = list().await;
    let current = contexts
        .iter()
        .find(|c| c["Current"].as_bool() == Some(true))
        .and_then(|c| c["Name"].as_str().map(String::from));
    let desktop_sock = paths::home().join(".docker/run/docker.sock");
    let (builder, builder_context) = effective_builder(current.as_deref());
    CliInfo {
        cli_path: paths::find_tool("docker").map(|p| p.display().to_string()),
        cli_version: docker(&["--version"]).await.ok().map(|s| s.trim().into()),
        compose_version: docker(&["compose", "version", "--short"]).await.ok().map(|s| s.trim().into()),
        reckod_context: contexts.iter().any(|c| c["Name"] == paths::CONTEXT),
        current,
        contexts,
        desktop_installed: std::path::Path::new("/Applications/Docker.app").exists(),
        desktop_running: desktop_sock.exists() && std::os::unix::net::UnixStream::connect(&desktop_sock).is_ok(),
        socket: paths::docker_host(),
        socket_exists: paths::docker_socket().exists(),
        builder,
        builder_context,
    }
}

/// For uninstalling: makes the context that was active before Reckod (or
/// `default`) current again, restoring its build setup, and removes the
/// `reckod` context. Returns the context now in use.
pub async fn hand_back() -> Result<String, String> {
    let contexts = list().await;
    let current = contexts.iter().find(|c| c["Current"].as_bool() == Some(true)).and_then(|c| c["Name"].as_str()).map(String::from);
    let previous = std::fs::read_to_string(previous_context_file()).ok().map(|s| s.trim().to_string());
    let back = previous.filter(|p| p != paths::CONTEXT && contexts.iter().any(|c| c["Name"] == p.as_str())).unwrap_or_else(|| "default".into());
    if current.as_deref() == Some(paths::CONTEXT) {
        docker(&["context", "use", &back]).await?;
    }
    align_builder(current.as_deref().filter(|c| *c != paths::CONTEXT).unwrap_or(&back)).await?;
    if contexts.iter().any(|c| c["Name"] == paths::CONTEXT) {
        docker(&["context", "rm", "-f", paths::CONTEXT]).await?;
    }
    Ok(current.filter(|c| c != paths::CONTEXT).unwrap_or(back))
}
