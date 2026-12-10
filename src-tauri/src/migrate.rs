//! Import from Docker Desktop: images, volumes (with their data), networks
//! and containers (recreated with the same settings).
//!
//! Docker Desktop is only read from. The one thing created there is a
//! stopped helper container, when no existing container mounts a volume
//! being copied; it is removed afterwards. Nothing in Reckod is overwritten:
//! anything with the same name is left as it is and reported.

use crate::{docker, paths, process};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter};

/// Docker Desktop's API socket, when it is running.
pub async fn desktop_socket() -> Option<PathBuf> {
    // Development only: import from another engine to test this module.
    #[cfg(debug_assertions)]
    if let Some(s) = std::env::var_os("RECKOD_IMPORT_SOCK") {
        return Some(PathBuf::from(s));
    }
    let home = paths::home();
    let candidates = [
        home.join(".docker/run/docker.sock"),
        home.join("Library/Containers/com.docker.docker/Data/docker.raw.sock"),
        PathBuf::from("/var/run/docker.sock"),
    ];
    for sock in candidates {
        if !sock.exists() {
            continue;
        }
        if let Ok(info) = docker::request_at(&sock, "GET", "/info", None).await {
            if info["OperatingSystem"].as_str().is_some_and(|os| os.contains("Docker Desktop")) {
                return Some(sock);
            }
        }
    }
    None
}

#[derive(Serialize)]
pub struct Inventory {
    pub source: Option<Value>,
    pub containers: Value,
    pub images: Value,
    pub volumes: Value,
    /// What Reckod already has: container names, image IDs, volume names.
    pub existing: Value,
}

pub async fn inventory() -> Result<Inventory, String> {
    let Some(sock) = desktop_socket().await else {
        return Ok(Inventory { source: None, containers: json!([]), images: json!([]), volumes: json!([]), existing: json!({}) });
    };
    let get = |p: &'static str| {
        let sock = sock.clone();
        async move { docker::request_at(&sock, "GET", p, None).await }
    };
    let info = get("/info").await?;
    let containers = get("/containers/json?all=1").await?;
    let images = get("/images/json").await?;
    // Sizes come from the disk-usage report (can take a moment on big setups).
    let volumes = match get("/system/df?type=volume").await {
        Ok(df) if df["Volumes"].is_array() => df["Volumes"].clone(),
        _ => get("/volumes").await?["Volumes"].clone(),
    };
    let names = |v: &Value, f: &dyn Fn(&Value) -> Option<String>| -> Vec<String> { v.as_array().into_iter().flatten().filter_map(f).collect() };
    let mine_c = docker::request("GET", "/containers/json?all=1", None).await.unwrap_or_default();
    let mine_i = docker::request("GET", "/images/json", None).await.unwrap_or_default();
    let mine_v = docker::request("GET", "/volumes", None).await.unwrap_or_default();
    let existing = json!({
        "containers": names(&mine_c, &|c| c["Names"][0].as_str().map(|n| n.trim_start_matches('/').to_string())),
        "images": names(&mine_i, &|i| i["Id"].as_str().map(String::from)),
        "tags": mine_i.as_array().into_iter().flatten().flat_map(|i| i["RepoTags"].as_array().cloned().unwrap_or_default()).collect::<Vec<_>>(),
        "volumes": names(&mine_v["Volumes"], &|v| v["Name"].as_str().map(String::from)),
    });
    Ok(Inventory {
        source: Some(json!({ "name": info["Name"], "version": info["ServerVersion"], "socket": sock.display().to_string() })),
        containers,
        images,
        volumes,
        existing,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    #[serde(default)]
    pub containers: Vec<String>,
    #[serde(default)]
    pub images: Vec<String>,
    #[serde(default)]
    pub volumes: Vec<String>,
    /// Start containers that were running in Docker Desktop.
    #[serde(default)]
    pub start: bool,
}

type Log = std::sync::Arc<dyn Fn(String) + Send + Sync>;

struct Ctx {
    log: Log,
    dd: PathBuf,
    docker: PathBuf,
    failures: u32,
    /// Source image reference → the reference to use in Reckod. IDs differ
    /// between image stores (Docker Desktop's containerd store vs Reckod's).
    loaded: std::collections::HashMap<String, String>,
}

impl Ctx {
    fn line(&self, s: impl Into<String>) {
        (self.log)(s.into());
    }
    fn fail(&mut self, s: impl Into<String>) {
        self.failures += 1;
        self.line(format!("  ✗ {}", s.into()));
    }
    fn host(sock: &Path) -> String {
        format!("unix://{}", sock.display())
    }
    async fn dd(&self, method: &str, path: &str, body: Option<&Value>) -> Result<Value, String> {
        docker::request_at(&self.dd, method, path, body).await
    }
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

/// `docker -H <from> <out...> | docker -H <to> <inp...>`, without a shell.
/// Returns the second command's output.
fn pipe(docker: &Path, from: &Path, out: &[&str], to: &Path, inp: &[&str]) -> Result<String, String> {
    let mut a = Command::new(docker)
        .arg("-H")
        .arg(Ctx::host(from))
        .args(out)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let a_out = a.stdout.take().ok_or("no output")?;
    let b = Command::new(docker).arg("-H").arg(Ctx::host(to)).args(inp).stdin(a_out).output().map_err(|e| e.to_string())?;
    let a = a.wait_with_output().map_err(|e| e.to_string())?;
    if !a.status.success() {
        return Err(String::from_utf8_lossy(&a.stderr).trim().to_string());
    }
    if !b.status.success() {
        return Err(String::from_utf8_lossy(&b.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&b.stdout).trim().to_string())
}

pub async fn run(app: AppHandle, task: String, sel: Selection) -> Result<(), String> {
    let log: Log = std::sync::Arc::new(move |line| {
        let _ = app.emit("task-line", process::TaskLine { task: task.clone(), line });
    });
    run_with(log, sel).await
}

async fn run_with(log: Log, sel: Selection) -> Result<(), String> {
    let dd = desktop_socket().await.ok_or("Docker Desktop is not running. Open it and try again.")?;
    let mut cx = Ctx { log, dd, docker: process::tool("docker")?, failures: 0, loaded: Default::default() };

    // What the chosen containers need comes along with them.
    let mut images: BTreeSet<String> = sel.images.iter().cloned().collect();
    let mut volumes: BTreeSet<String> = sel.volumes.iter().cloned().collect();
    let mut networks: BTreeSet<String> = BTreeSet::new();
    let mut inspected = Vec::new();
    for id in &sel.containers {
        let c = cx.dd("GET", &format!("/containers/{}/json", enc(id)), None).await?;
        // The image it was made from: by tag while the tag still points at
        // it, else by ID (the tag may have moved to a newer image since).
        let (tag, own) = (c["Config"]["Image"].as_str().unwrap_or_default(), c["Image"].as_str().unwrap_or_default());
        let tag_id = cx.dd("GET", &format!("/images/{}/json", enc(tag)), None).await.ok().and_then(|i| i["Id"].as_str().map(String::from));
        let image = if !tag.is_empty() && tag_id.as_deref() == Some(own) { tag.to_string() } else { own.to_string() };
        images.insert(image.clone());
        let mut c = c;
        c["ReckodImageRef"] = image.into();
        for m in c["Mounts"].as_array().into_iter().flatten() {
            if m["Type"] == "volume" {
                if let Some(n) = m["Name"].as_str() {
                    volumes.insert(n.to_string());
                }
            }
        }
        for n in c["NetworkSettings"]["Networks"].as_object().into_iter().flat_map(|o| o.keys()) {
            if !["bridge", "host", "none"].contains(&n.as_str()) {
                networks.insert(n.clone());
            }
        }
        inspected.push(c);
    }
    images.retain(|i| !i.is_empty());

    if !networks.is_empty() {
        cx.line(format!("Networks ({})", networks.len()));
        for n in &networks {
            import_network(&mut cx, n).await;
        }
    }
    if !images.is_empty() {
        cx.line(format!("Images ({})", images.len()));
        for i in &images {
            import_image(&mut cx, i).await;
        }
    }
    if !volumes.is_empty() {
        cx.line(format!("Volumes ({})", volumes.len()));
        for v in &volumes {
            import_volume(&mut cx, v).await;
        }
    }
    if !inspected.is_empty() {
        cx.line(format!("Containers ({})", inspected.len()));
        for c in &inspected {
            import_container(&mut cx, c, sel.start).await;
        }
    }
    if cx.failures > 0 {
        return Err(format!("Finished with {} problem(s); see the log above.", cx.failures));
    }
    cx.line("Done. Docker Desktop was not changed.");
    Ok(())
}

async fn import_network(cx: &mut Ctx, name: &str) {
    if docker::request("GET", &format!("/networks/{}", enc(name)), None).await.is_ok() {
        return cx.line(format!("  • {name}: already in Reckod"));
    }
    let n = match cx.dd("GET", &format!("/networks/{}", enc(name)), None).await {
        Ok(n) => n,
        Err(e) => return cx.fail(format!("{name}: {e}")),
    };
    if n["Driver"] != "bridge" {
        return cx.fail(format!("{name}: {} networks are not imported", n["Driver"].as_str().unwrap_or("this kind of")));
    }
    // Subnets are left to Reckod, so they cannot clash with its own.
    let body = json!({
        "Name": name, "Driver": "bridge", "Labels": n["Labels"], "Internal": n["Internal"],
        "Attachable": n["Attachable"], "EnableIPv6": false, "Options": n["Options"],
    });
    match docker::request("POST", "/networks/create", Some(&body)).await {
        Ok(_) => cx.line(format!("  ✓ {name}")),
        Err(e) => cx.fail(format!("{name}: {e}")),
    }
}

async fn import_image(cx: &mut Ctx, reference: &str) {
    let is_id = reference.starts_with("sha256:");
    // Already here: by name for tags (IDs differ between image stores).
    if docker::request("GET", &format!("/images/{}/json", enc(reference)), None).await.is_ok() {
        cx.loaded.insert(reference.into(), reference.into());
        return cx.line(format!("  • {reference}: already in Reckod"));
    }
    cx.line(format!("  … {reference}"));
    let (docker_bin, dd, mine, r) = (cx.docker.clone(), cx.dd.clone(), paths::docker_socket(), reference.to_string());
    let result = tokio::task::spawn_blocking(move || {
        pipe(&docker_bin, &dd, &["image", "save", &r], &mine, &["image", "load"]).or_else(|e| {
            // Docker Desktop's containerd store can hold content for other
            // platforms only partly: save just this Mac's platform.
            let platform = format!("linux/{}", if paths::arch() == "aarch64" { "arm64" } else { "amd64" });
            pipe(&docker_bin, &dd, &["image", "save", "--platform", &platform, &r], &mine, &["image", "load"]).map_err(|_| e)
        })
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()));
    match result {
        Ok(out) => {
            // "Loaded image: name:tag" or "Loaded image ID: sha256:…"
            let here = out.lines().find_map(|l| l.strip_prefix("Loaded image ID: ").or_else(|| l.strip_prefix("Loaded image: "))).map(str::trim);
            let here = if is_id { here.unwrap_or(reference) } else { reference };
            cx.loaded.insert(reference.into(), here.into());
            cx.line(format!("  ✓ {reference}"));
        }
        Err(e) => cx.fail(format!("{reference}: {e}")),
    }
}

/// A container that mounts `volume` (any state), or a stopped helper made
/// for the copy (to remove afterwards). Returns (id, path, is_helper).
async fn holder(sock: Option<&Path>, volume: &str, mount_at_if_new: &str) -> Result<(String, String, bool), String> {
    let req = |m: &'static str, p: String, b: Option<Value>| async move {
        match sock {
            Some(s) => docker::request_at(s, m, &p, b.as_ref()).await,
            None => docker::request(m, &p, b.as_ref()).await,
        }
    };
    if sock.is_some() {
        let filter = enc(&json!({ "volume": [volume] }).to_string());
        let list = req("GET", format!("/containers/json?all=1&filters={filter}"), None).await?;
        for c in list.as_array().into_iter().flatten() {
            if let Some(m) = c["Mounts"].as_array().into_iter().flatten().find(|m| m["Name"] == volume) {
                return Ok((c["Id"].as_str().unwrap_or_default().to_string(), m["Destination"].as_str().unwrap_or_default().to_string(), false));
            }
        }
    }
    // Any local image will do: the helper is created, never started.
    let imgs = req("GET", "/images/json".into(), None).await?;
    let mut list: Vec<&Value> = imgs.as_array().into_iter().flatten().collect();
    list.sort_by_key(|i| i["Size"].as_u64().unwrap_or(u64::MAX));
    let image = match list.first().and_then(|i| i["Id"].as_str()) {
        Some(i) => i.to_string(),
        None => {
            req("POST", "/images/create?fromImage=busybox&tag=latest".into(), None).await?;
            "busybox:latest".into()
        }
    };
    let body = json!({ "Image": image, "Cmd": ["true"], "Labels": { "dev.reckod.import-helper": "1" }, "HostConfig": { "Binds": [format!("{volume}:{mount_at_if_new}")] } });
    let c = req("POST", "/containers/create".into(), Some(body)).await?;
    Ok((c["Id"].as_str().unwrap_or_default().to_string(), mount_at_if_new.into(), true))
}

async fn import_volume(cx: &mut Ctx, name: &str) {
    if docker::request("GET", &format!("/volumes/{}", enc(name)), None).await.is_ok() {
        return cx.line(format!("  • {name}: already in Reckod, left unchanged"));
    }
    let v = match cx.dd("GET", &format!("/volumes/{}", enc(name)), None).await {
        Ok(v) => v,
        Err(e) => return cx.fail(format!("{name}: {e}")),
    };
    if v["Driver"] != "local" {
        return cx.fail(format!("{name}: volumes with the {} driver are not imported", v["Driver"].as_str().unwrap_or("?")));
    }
    let body = json!({ "Name": name, "Driver": "local", "Labels": v["Labels"] });
    if let Err(e) = docker::request("POST", "/volumes/create", Some(&body)).await {
        return cx.fail(format!("{name}: {e}"));
    }
    cx.line(format!("  … {name}"));
    let src = holder(Some(&cx.dd.clone()), name, "/reckod-volume").await;
    let dst = holder(None, name, "/reckod-volume").await;
    let result = match (&src, &dst) {
        (Ok((s, sp, _)), Ok((d, _, _))) => {
            let (docker_bin, dd, mine) = (cx.docker.clone(), cx.dd.clone(), paths::docker_socket());
            let (from, to) = (format!("{s}:{}/.", sp.trim_end_matches('/')), format!("{d}:/reckod-volume"));
            tokio::task::spawn_blocking(move || pipe(&docker_bin, &dd, &["cp", "-a", &from, "-"], &mine, &["cp", "-a", "-", &to]))
                .await
                .unwrap_or_else(|e| Err(e.to_string()))
        }
        (Err(e), _) | (_, Err(e)) => Err(e.clone()),
    };
    if let Ok((id, _, true)) = &src {
        let _ = cx.dd("DELETE", &format!("/containers/{}?force=true", enc(id)), None).await;
    }
    if let Ok((id, _, _)) = &dst {
        let _ = docker::request("DELETE", &format!("/containers/{}?force=true", enc(id)), None).await;
    }
    match result {
        Ok(_) => cx.line(format!("  ✓ {name}")),
        Err(e) => cx.fail(format!("{name}: {e}")),
    }
}

async fn import_container(cx: &mut Ctx, c: &Value, start: bool) {
    let name = c["Name"].as_str().unwrap_or_default().trim_start_matches('/').to_string();
    if docker::request("GET", &format!("/containers/{}/json", enc(&name)), None).await.is_ok() {
        return cx.line(format!("  • {name}: already in Reckod"));
    }
    let id = c["Id"].as_str().unwrap_or_default();
    let mut config = c["Config"].clone();
    let Some(cfg) = config.as_object_mut() else { return cx.fail(format!("{name}: unreadable settings")) };
    // The image by name if Reckod has it, else by ID (loaded images keep it).
    let source_ref = c["ReckodImageRef"].as_str().unwrap_or_default();
    match cx.loaded.get(source_ref) {
        Some(here) => {
            cfg.insert("Image".into(), here.clone().into());
        }
        None => return cx.fail(format!("{name}: its image was not imported")),
    }
    // Docker fills in the old ID as hostname; let the new container get its own.
    if cfg.get("Hostname").and_then(|h| h.as_str()).is_some_and(|h| id.starts_with(h)) {
        cfg.remove("Hostname");
    }
    let mut host = c["HostConfig"].clone();
    if let Some(h) = host.as_object_mut() {
        for k in ["ContainerIDFile", "Runtime", "CgroupParent"] {
            h.remove(k);
        }
    }
    let mode = host["NetworkMode"].as_str().unwrap_or("default").to_string();
    if mode.starts_with("container:") {
        return cx.fail(format!("{name}: shares another container's network; recreate it by hand"));
    }
    let short = &id[..id.len().min(12)];
    let endpoint = |net: &str| {
        let aliases: Vec<Value> = c["NetworkSettings"]["Networks"][net]["Aliases"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|a| a.as_str() != Some(short))
            .cloned()
            .collect();
        json!({ "Aliases": aliases })
    };
    let nets: Vec<String> = c["NetworkSettings"]["Networks"].as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
    let primary = if nets.contains(&mode) { Some(mode.clone()) } else { None };
    let mut body = config;
    body["HostConfig"] = host;
    if let Some(p) = &primary {
        body["NetworkingConfig"] = json!({ "EndpointsConfig": { p: endpoint(p) } });
    }
    let created = match docker::request("POST", &format!("/containers/create?name={}", enc(&name)), Some(&body)).await {
        Ok(v) => v["Id"].as_str().unwrap_or_default().to_string(),
        Err(e) => return cx.fail(format!("{name}: {e}")),
    };
    for n in nets.iter().filter(|n| Some(*n) != primary.as_ref() && !["bridge", "host", "none"].contains(&n.as_str())) {
        let body = json!({ "Container": created, "EndpointConfig": endpoint(n) });
        if let Err(e) = docker::request("POST", &format!("/networks/{}/connect", enc(n)), Some(&body)).await {
            cx.fail(format!("{name}: joining {n}: {e}"));
        }
    }
    if start && c["State"]["Running"].as_bool() == Some(true) {
        if let Err(e) = docker::request("POST", &format!("/containers/{}/start", enc(&created)), None).await {
            return cx.fail(format!("{name}: created, but it did not start: {e}"));
        }
        cx.line(format!("  ✓ {name} (started)"));
    } else {
        cx.line(format!("  ✓ {name}"));
    }
}

/// Opens Docker Desktop, so it can be imported from.
pub fn open_desktop() -> Result<(), String> {
    Command::new("/usr/bin/open").args(["-a", "Docker"]).status().map_err(|e| e.to_string()).and_then(|s| if s.success() { Ok(()) } else { Err("Docker Desktop is not installed".into()) })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Imports one container (with its image, volume data and networks) from
    /// another engine into Reckod. The source is only read when the
    /// container mounts its volumes. Run by hand:
    /// `RECKOD_IMPORT_SOCK=/path/to/other.sock RECKOD_IMPORT_CONTAINER=name cargo test import_from -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn import_from_other_engine() {
        let name = std::env::var("RECKOD_IMPORT_CONTAINER").expect("RECKOD_IMPORT_CONTAINER");
        let log: Log = std::sync::Arc::new(|l| println!("{l}"));
        let sel = Selection { containers: vec![name], images: vec![], volumes: vec![], start: false };
        run_with(log, sel).await.unwrap();
    }
}
