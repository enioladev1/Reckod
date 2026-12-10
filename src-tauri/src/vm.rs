//! Linux VM lifecycle.
//!
//! The VM is owned by a detached helper process (`reckod vm-run`, see
//! vmrun.rs) that boots the bundled guest with Apple Virtualization.framework
//! and serves `~/.reckod/run/docker.sock`. The app starts it, stops it with
//! SIGTERM (the guest powers off cleanly), and watches it via its pid file.

use crate::{applog, context, docker, paths, process};
use serde::Serialize;
use std::io::{Read, Seek, SeekFrom};
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// Transitional state set while a lifecycle operation is in flight.
static BUSY: Mutex<Option<&'static str>> = Mutex::new(None);
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    /// not-installed | not-created | stopped | starting | running | stopping | error
    pub state: String,
    pub message: String,
    pub vm_type: String,
    pub macos: u32,
    pub arch: String,
    pub socket: String,
    pub host_cpus: u32,
    pub host_memory: u64,
}

fn status_of(state: &str, message: impl Into<String>) -> RuntimeStatus {
    RuntimeStatus {
        state: state.into(),
        message: message.into(),
        vm_type: paths::vm_type().into(),
        macos: paths::macos_major(),
        arch: paths::arch().into(),
        host_cpus: paths::host_cpus(),
        host_memory: paths::host_memory(),
        socket: paths::docker_socket().display().to_string(),
    }
}

fn disk() -> PathBuf {
    paths::vm_dir().join("data.img")
}

pub fn is_created() -> bool {
    disk().exists()
}

/// pid of the running helper. The helper holds an exclusive lock on its pid
/// file, so a stale file (or a reused pid) never counts as running.
pub fn helper_pid() -> Option<i32> {
    let f = std::fs::File::open(paths::vm_pid_file()).ok()?;
    // SAFETY: valid open descriptor; a shared, non-blocking probe.
    let free = unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) } == 0;
    if free {
        // SAFETY: as above.
        unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_UN) };
        return None;
    }
    std::fs::read_to_string(paths::vm_pid_file()).ok()?.trim().parse().ok()
}

fn bundle_ok() -> Result<(), String> {
    if !paths::resource_dir().join("guest/manifest.json").exists() {
        return Err("The bundled Linux runtime is missing; reinstall Reckod.".into());
    }
    if !crate::vmm::Vm::is_supported() {
        return Err("This Mac does not support Apple Virtualization.framework.".into());
    }
    Ok(())
}

pub async fn status() -> RuntimeStatus {
    if let Some(busy) = *BUSY.lock().unwrap() {
        return status_of(busy, "");
    }
    if paths::external_engine() {
        return match docker::request("GET", "/_ping", None).await {
            Ok(_) => status_of("running", "Using external engine (RECKOD_DOCKER_SOCK)"),
            Err(e) => status_of("error", e),
        };
    }
    if let Err(e) = bundle_ok() {
        return status_of("not-installed", e);
    }
    if helper_pid().is_some() {
        return match docker::request("GET", "/_ping", None).await {
            Ok(_) => status_of("running", ""),
            Err(_) => status_of("starting", "Waiting for Docker Engine"),
        };
    }
    if let Some(e) = LAST_ERROR.lock().unwrap().clone() {
        return status_of("error", e);
    }
    if is_created() {
        status_of("stopped", "")
    } else {
        status_of("not-created", "The Linux VM has not been created yet.")
    }
}

struct BusyGuard;
impl Drop for BusyGuard {
    fn drop(&mut self) {
        *BUSY.lock().unwrap() = None;
    }
}

fn begin(app: &AppHandle, state: &'static str) -> Result<BusyGuard, String> {
    let mut busy = BUSY.lock().unwrap();
    if let Some(cur) = *busy {
        return Err(format!("Runtime is already {cur}"));
    }
    *busy = Some(state);
    *LAST_ERROR.lock().unwrap() = None;
    let _ = app.emit("runtime-changed", ());
    Ok(BusyGuard)
}

fn finish(app: &AppHandle, result: &Result<(), String>) {
    if let Err(e) = result {
        *LAST_ERROR.lock().unwrap() = Some(e.clone());
        applog::error(app, e.clone());
    }
    let _ = app.emit("runtime-changed", ());
}

fn out(app: &AppHandle, line: impl Into<String>) {
    let _ = app.emit("task-line", process::TaskLine { task: "runtime".into(), line: line.into() });
}

const ENTITLEMENTS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>com.apple.security.virtualization</key><true/></dict></plist>
"#;

/// The executable that runs the VM. Virtualization.framework requires the
/// `com.apple.security.virtualization` entitlement: the app bundle is signed
/// with it; in development a copy of the binary is ad-hoc signed with it.
fn helper_exe() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    if exe.to_string_lossy().contains(".app/Contents/MacOS/") {
        return Ok(exe);
    }
    let dir = paths::root().join("dev");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let copy = dir.join("reckod-vm");
    let stamp = |p: &PathBuf| std::fs::metadata(p).ok().map(|m| (m.len(), m.modified().ok()));
    let src = stamp(&exe);
    let stamp_file = dir.join("source.stamp");
    let want = format!("{src:?}");
    if !copy.exists() || std::fs::read_to_string(&stamp_file).ok().as_deref() != Some(want.as_str()) {
        let _ = std::fs::remove_file(&copy);
        std::fs::copy(&exe, &copy).map_err(|e| e.to_string())?;
        let ent = dir.join("entitlements.plist");
        std::fs::write(&ent, ENTITLEMENTS).map_err(|e| e.to_string())?;
        let status = std::process::Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-", "--entitlements"])
            .arg(&ent)
            .arg(&copy)
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err("codesign of the development VM helper failed".into());
        }
        std::fs::write(&stamp_file, want).map_err(|e| e.to_string())?;
    }
    Ok(copy)
}

fn spawn_helper() -> Result<(), String> {
    let exe = helper_exe()?;
    std::fs::create_dir_all(paths::vm_dir()).map_err(|e| e.to_string())?;
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(paths::vm_dir().join("vmrun.log"))
        .map_err(|e| e.to_string())?;
    let mut cmd = std::process::Command::new(exe);
    cmd.arg("vm-run")
        .arg("--resources")
        .arg(paths::resource_dir())
        .stdin(std::process::Stdio::null())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log);
    // SAFETY: setsid is async-signal-safe; the helper outlives the app.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn().map_err(|e| format!("could not start the VM helper: {e}"))?;
    // Reap it if it exits while the app is open.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Last lines of the helper log, for error messages.
fn helper_log_tail() -> String {
    let s = std::fs::read_to_string(paths::vm_dir().join("vmrun.log")).unwrap_or_default();
    let lines: Vec<&str> = s.lines().collect();
    lines[lines.len().saturating_sub(3)..].join("\n")
}

pub async fn start(app: AppHandle) -> Result<(), String> {
    let _guard = begin(&app, "starting")?;
    let result = async {
        bundle_ok()?;
        if helper_pid().is_none() {
            applog::info(&app, "Starting VM…");
            out(&app, "Starting the Linux VM (Apple Virtualization.framework)");
            spawn_helper()?;
        }
        let console = paths::vm_dir().join("console.log");
        let mut pos = 0u64;
        let begun = Instant::now();
        let mut seen = false;
        loop {
            tokio::time::sleep(Duration::from_millis(400)).await;
            // Mirror new guest console output into the VM output panel.
            if let Ok(mut f) = std::fs::File::open(&console) {
                let len = f.metadata().map(|m| m.len()).unwrap_or(0);
                if len < pos {
                    pos = 0;
                }
                let mut buf = String::new();
                if f.seek(SeekFrom::Start(pos)).is_ok() && f.read_to_string(&mut buf).is_ok() {
                    pos += buf.len() as u64;
                    for l in buf.lines().filter(|l| !l.trim().is_empty()) {
                        out(&app, l.trim_end());
                    }
                }
            }
            if docker::request("GET", "/_ping", None).await.is_ok() {
                applog::info(&app, format!("Docker Engine is ready ({:.1}s)", begun.elapsed().as_secs_f32()));
                out(&app, "Docker Engine is ready");
                if let Err(e) = context::ensure().await {
                    applog::error(&app, format!("Could not create Docker context: {e}"));
                }
                return Ok(());
            }
            // The helper can take seconds to appear: macOS checks a freshly
            // signed binary on its first launch. Gone after being seen, or
            // never seen within 30 s, means it stopped.
            if helper_pid().is_some() {
                seen = true;
            } else if seen || begun.elapsed() > Duration::from_secs(30) {
                return Err(format!("The VM stopped during start-up.\n{}", helper_log_tail()));
            }
            if begun.elapsed() > Duration::from_secs(180) {
                return Err("The VM started but Docker Engine did not become ready".to_string());
            }
        }
    }
    .await;
    drop(_guard);
    finish(&app, &result);
    result
}

/// Asks the helper to power the guest off; force-kills it after 40 s.
async fn stop_helper() {
    let Some(pid) = helper_pid() else { return };
    // SAFETY: sending a signal to the helper we found via its locked pid file.
    unsafe { libc::kill(pid, libc::SIGTERM) };
    let deadline = Instant::now() + Duration::from_secs(40);
    while helper_pid().is_some() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    if helper_pid().is_some() {
        // SAFETY: as above.
        unsafe { libc::kill(pid, libc::SIGKILL) };
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

pub async fn stop(app: AppHandle) -> Result<(), String> {
    let _guard = begin(&app, "stopping")?;
    applog::info(&app, "Stopping VM…");
    stop_helper().await;
    let result = Ok(());
    drop(_guard);
    finish(&app, &result);
    result
}

/// Deletes the VM's data disk: all images, containers and volumes.
pub async fn reset(app: AppHandle) -> Result<(), String> {
    let _guard = begin(&app, "stopping")?;
    applog::info(&app, "Deleting the VM and its Docker data…");
    stop_helper().await;
    let result = match std::fs::remove_file(disk()) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    };
    let _ = std::fs::remove_file(paths::vm_dir().join("console.log"));
    drop(_guard);
    finish(&app, &result);
    result
}

/// Asks the VM helper to return freed disk space to macOS (TRIM).
pub fn trim() -> Result<(), String> {
    let pid = helper_pid().ok_or("The runtime is not running")?;
    // SAFETY: signalling the helper found through its locked pid file.
    if unsafe { libc::kill(pid, libc::SIGUSR1) } != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskInfo {
    pub path: String,
    /// Maximum size of the VM disk.
    pub size: u64,
    /// Space the disk image really takes on the Mac (it is sparse).
    pub used: u64,
}

pub fn disk_info() -> Option<DiskInfo> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::metadata(disk()).ok()?;
    Some(DiskInfo { path: disk().display().to_string(), size: m.len(), used: m.blocks() * 512 })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    /// Memory the VM costs the Mac (physical footprint, as Activity Monitor
    /// shows it), in bytes.
    pub vm_rss: u64,
    /// Host CPU % used by the VM (100 = one core).
    pub vm_cpu: f64,
    /// Physical footprint of the Reckod app process itself, in bytes.
    pub app_rss: u64,
}

type ResponsibleFn = unsafe extern "C" fn(libc::pid_t) -> libc::pid_t;

/// The process macOS charges a given process to (used to find the
/// Virtualization.framework XPC process that belongs to our helper).
fn responsible_pid(pid: i32) -> Option<i32> {
    // SAFETY: looks up a libsystem symbol by name; checked for null.
    let sym = unsafe { libc::dlsym(libc::RTLD_DEFAULT, c"responsibility_get_pid_responsible_for_pid".as_ptr()) };
    if sym.is_null() {
        return None;
    }
    // SAFETY: the symbol has this signature in libsystem.
    let f: ResponsibleFn = unsafe { std::mem::transmute(sym) };
    // SAFETY: plain call with a pid.
    Some(unsafe { f(pid) })
}

/// Physical footprint of a process (what Activity Monitor calls Memory).
/// Unlike RSS, it leaves out memory the VM has handed back through the
/// balloon. Falls back to RSS if the process cannot be queried.
fn footprint(pid: i32) -> Option<u64> {
    let mut info = std::mem::MaybeUninit::<libc::rusage_info_v2>::zeroed();
    // SAFETY: the buffer is a rusage_info_v2, as RUSAGE_INFO_V2 requires.
    let rc = unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V2, info.as_mut_ptr().cast()) };
    // SAFETY: filled in on success.
    (rc == 0).then(|| unsafe { info.assume_init() }.ri_phys_footprint)
}

pub fn metrics() -> Metrics {
    let ps = std::process::Command::new("/bin/ps").args(["-ax", "-o", "pid=,rss=,%cpu=,comm="]).output();
    let text = ps.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    let helper = helper_pid();
    let me = std::process::id() as i32;
    let (mut vm_rss, mut vm_cpu, mut app_rss) = (0u64, 0f64, 0u64);
    for l in text.lines() {
        let mut it = l.split_whitespace();
        let (Some(pid), Some(rss), Some(cpu)) = (it.next(), it.next(), it.next()) else { continue };
        let comm: String = it.collect::<Vec<_>>().join(" ");
        let (Ok(pid), Ok(rss)) = (pid.parse::<i32>(), rss.parse::<u64>()) else { continue };
        let cpu: f64 = cpu.replace(',', ".").parse().unwrap_or(0.0);
        let ours = Some(pid) == helper
            || (helper.is_some()
                && comm.contains("Virtualization.VirtualMachine")
                && responsible_pid(pid).is_some_and(|r| Some(r) == helper || Some(r) == helper.and_then(responsible_pid)));
        if ours {
            vm_rss += footprint(pid).unwrap_or(rss * 1024);
            vm_cpu += cpu;
        } else if pid == me {
            app_rss = footprint(pid).unwrap_or(rss * 1024);
        }
    }
    Metrics { vm_rss, vm_cpu, app_rss }
}

#[cfg(test)]
mod tests {
    #[test]
    fn footprint_of_self_is_reported() {
        let fp = super::footprint(std::process::id() as i32).expect("own footprint");
        if let Ok(pid) = std::env::var("RECKOD_TEST_VM_PID") {
            let vm = super::footprint(pid.parse().unwrap()).expect("VM footprint");
            eprintln!("VM footprint: {} MB", vm / 1024 / 1024);
        }
        assert!(fp > 0);
    }
}
