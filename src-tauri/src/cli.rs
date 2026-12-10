//! Features that are best served by the official CLI rather than raw API
//! calls: Compose, image builds (BuildKit), pushes (credential helpers) and
//! stack deploys. Each runs as a streamed task with validated arguments.

use crate::{process, terminal::valid_ref};
use std::path::{Path, PathBuf};
use tauri::AppHandle;

fn existing_file(p: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(p);
    if !path.is_absolute() || !path.is_file() {
        return Err(format!("File not found: {p}"));
    }
    Ok(path)
}

fn valid_name(s: &str) -> bool {
    !s.is_empty() && s.len() < 128 && s.chars().all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c))
}

pub async fn compose(app: AppHandle, task: String, files: Vec<String>, project: String, action: String, service: Option<String>) -> Result<(), String> {
    let docker = process::tool("docker")?;
    if files.is_empty() {
        return Err("No compose file given".into());
    }
    let mut args: Vec<String> = vec!["compose".into()];
    let mut workdir: Option<PathBuf> = None;
    for f in &files {
        let path = existing_file(f)?;
        workdir.get_or_insert_with(|| path.parent().unwrap_or(Path::new("/")).to_path_buf());
        args.push("-f".into());
        args.push(path.display().to_string());
    }
    if !project.is_empty() {
        if !valid_name(&project) {
            return Err("Invalid project name".into());
        }
        args.push("-p".into());
        args.push(project);
    }
    match action.as_str() {
        "up" => args.extend(["up", "-d"].map(String::from)),
        "rebuild" => args.extend(["up", "-d", "--build"].map(String::from)),
        "down" => args.push("down".into()),
        "stop" => args.push("stop".into()),
        "restart" => args.push("restart".into()),
        "pull" => args.push("pull".into()),
        _ => return Err("Unsupported compose action".into()),
    }
    if let Some(s) = service.filter(|s| !s.is_empty()) {
        if !valid_name(&s) {
            return Err("Invalid service name".into());
        }
        args.push(s);
    }
    process::stream(&app, &task, &docker, &args, workdir.as_deref()).await
}

pub async fn build(app: AppHandle, task: String, context: String, dockerfile: Option<String>, tag: String, no_cache: bool) -> Result<(), String> {
    let docker = process::tool("docker")?;
    let ctx = PathBuf::from(&context);
    if !ctx.is_absolute() || !ctx.is_dir() {
        return Err("Build context must be an existing folder".into());
    }
    let mut args: Vec<String> = vec!["build".into(), "--progress=plain".into()];
    if !tag.is_empty() {
        if !valid_ref(&tag) {
            return Err("Invalid image tag".into());
        }
        args.extend(["-t".into(), tag]);
    }
    if let Some(df) = dockerfile.filter(|d| !d.is_empty()) {
        args.extend(["-f".into(), existing_file(&df)?.display().to_string()]);
    }
    if no_cache {
        args.push("--no-cache".into());
    }
    args.push(ctx.display().to_string());
    process::stream(&app, &task, &docker, &args, Some(&ctx)).await
}

pub async fn push(app: AppHandle, task: String, reference: String) -> Result<(), String> {
    if !valid_ref(&reference) {
        return Err("Invalid image reference".into());
    }
    let docker = process::tool("docker")?;
    process::stream(&app, &task, &docker, &["push".into(), reference], None).await
}

pub async fn stack_deploy(app: AppHandle, task: String, file: String, name: String) -> Result<(), String> {
    if !valid_name(&name) {
        return Err("Invalid stack name".into());
    }
    let docker = process::tool("docker")?;
    let path = existing_file(&file)?;
    let dir = path.parent().map(Path::to_path_buf);
    let args = vec!["stack".into(), "deploy".into(), "-c".into(), path.display().to_string(), name];
    process::stream(&app, &task, &docker, &args, dir.as_deref()).await
}

pub async fn stack_rm(app: AppHandle, task: String, name: String) -> Result<(), String> {
    if !valid_name(&name) {
        return Err("Invalid stack name".into());
    }
    let docker = process::tool("docker")?;
    process::stream(&app, &task, &docker, &["stack".into(), "rm".into(), name], None).await
}

/// Reads `.env` next to a compose file.
pub fn read_env(compose_file: &str) -> Result<String, String> {
    let path = existing_file(compose_file)?.with_file_name(".env");
    Ok(std::fs::read_to_string(path).unwrap_or_default())
}

pub fn write_env(compose_file: &str, content: &str) -> Result<(), String> {
    let path = existing_file(compose_file)?.with_file_name(".env");
    std::fs::write(path, content).map_err(|e| e.to_string())
}

/// Opens macOS Terminal.app with DOCKER_HOST set (optionally exec'ing into a container).
pub fn open_terminal_app(container: Option<String>) -> Result<(), String> {
    let mut script = format!("export DOCKER_HOST='{}'", crate::paths::docker_host());
    if let Some(c) = container {
        if !valid_ref(&c) {
            return Err("invalid container reference".into());
        }
        script.push_str(&format!("; docker exec -it '{c}' sh -c 'command -v bash >/dev/null && exec bash || exec sh'"));
    }
    let escaped = script.replace('\\', "\\\\").replace('"', "\\\"");
    std::process::Command::new("/usr/bin/osascript")
        .args(["-e", &format!("tell application \"Terminal\" to do script \"{escaped}\""), "-e", "tell application \"Terminal\" to activate"])
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}
