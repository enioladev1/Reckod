//! Filesystem locations and host tool discovery.
//!
//! Everything Reckod owns lives under `~/.reckod` so it never collides with
//! Docker Desktop or other runtimes.

use std::path::PathBuf;

pub const CONTEXT: &str = "reckod";

pub fn home() -> PathBuf {
    dirs::home_dir().expect("home directory")
}

/// Root of all Reckod state (`~/.reckod`).
pub fn root() -> PathBuf {
    home().join(".reckod")
}

/// Where `docker` is linked when the user has no CLI on PATH.
pub fn bin_dir() -> PathBuf {
    root().join("bin")
}

/// Runtime files of the VM helper: socket and pid file.
pub fn run_dir() -> PathBuf {
    root().join("run")
}

/// The VM's data disk and console log.
pub fn vm_dir() -> PathBuf {
    root().join("vm")
}

pub fn vm_socket() -> PathBuf {
    run_dir().join("docker.sock")
}

pub fn vm_pid_file() -> PathBuf {
    run_dir().join("vm.pid")
}

/// Bundled resources (guest image, CLI tools): `Contents/Resources` in the
/// app bundle, `src-tauri/resources` during development.
pub fn resource_dir() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        let macos = exe.parent();
        if macos.and_then(|p| p.file_name()).is_some_and(|n| n == "MacOS") {
            let res = macos.and_then(|p| p.parent()).map(|c| c.join("Resources"));
            if let Some(res) = res.filter(|r| r.join("guest").is_dir()) {
                return res;
            }
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources")
}

/// docker, docker-compose and docker-buildx shipped inside the app.
pub fn bundled_bin_dir() -> PathBuf {
    resource_dir().join("bin")
}

/// Docker socket served by the VM helper.
///
/// Developer override: `RECKOD_DOCKER_SOCK=/path/to/docker.sock` points the
/// app at an existing engine (no VM management), for UI work and tests.
pub fn docker_socket() -> PathBuf {
    match std::env::var_os("RECKOD_DOCKER_SOCK") {
        Some(p) => PathBuf::from(p),
        None => vm_socket(),
    }
}

pub fn external_engine() -> bool {
    std::env::var_os("RECKOD_DOCKER_SOCK").is_some()
}

pub fn docker_host() -> String {
    format!("unix://{}", docker_socket().display())
}

pub fn config_file() -> PathBuf {
    root().join("config.json")
}

pub fn cli_plugins_dir() -> PathBuf {
    home().join(".docker").join("cli-plugins")
}

/// Directories searched for host tools. GUI apps start with a minimal PATH,
/// so the usual Homebrew/system locations are added explicitly.
pub fn search_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        bundled_bin_dir(),
        bin_dir(),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/opt/local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/usr/sbin"),
        PathBuf::from("/sbin"),
        PathBuf::from("/Applications/Docker.app/Contents/Resources/bin"),
    ];
    if let Ok(p) = std::env::var("PATH") {
        for d in std::env::split_paths(&p) {
            if !dirs.contains(&d) {
                dirs.push(d);
            }
        }
    }
    dirs
}

/// PATH value handed to every child process.
pub fn child_path() -> String {
    std::env::join_paths(search_dirs())
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub fn find_tool(name: &str) -> Option<PathBuf> {
    search_dirs()
        .into_iter()
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

pub fn arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "x86_64"
    }
}

/// macOS major version, e.g. 12 for Monterey.
pub fn macos_major() -> u32 {
    std::process::Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|v| v.trim().split('.').next().and_then(|m| m.parse().ok()))
        .unwrap_or(12)
}

/// Logical CPUs of this Mac.
pub fn host_cpus() -> u32 {
    std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1)
}

/// Physical memory of this Mac in bytes (`hw.memsize`).
pub fn host_memory() -> u64 {
    let mut v: u64 = 0;
    let mut len = std::mem::size_of::<u64>();
    // SAFETY: hw.memsize is a u64; the buffer and its length match.
    let rc = unsafe { libc::sysctlbyname(c"hw.memsize".as_ptr(), &mut v as *mut u64 as *mut libc::c_void, &mut len, std::ptr::null_mut(), 0) };
    if rc == 0 { v } else { 0 }
}

/// The hypervisor: always Apple Virtualization.framework.
pub fn vm_type() -> &'static str {
    "vz"
}
