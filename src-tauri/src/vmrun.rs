//! `reckod vm-run --resources <dir>`: the background process that owns the VM.
//!
//! It runs detached from the app, so `docker` keeps working when the window
//! closes. It boots the bundled guest, then bridges the guest over vsock:
//! - `~/.reckod/run/docker.sock` (mode 0600) ↔ guest 2375 (dockerd's socket)
//! - `127.0.0.1:<published port>` ↔ guest 2376 (published container ports)
//! - guest 2377: control (clock sync, clean power-off)
//!
//! Nothing listens on a network interface other than loopback.

use crate::{config::Settings, domains, paths, vmm};
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DOCKER_PORT: u32 = 2375;
const FORWARD_PORT: u32 = 2376;
const CONTROL_PORT: u32 = 2377;
const MEMSTAT_PORT: u32 = 2378;
const MAC: &str = "52:54:00:d0:c1:0a";

static STOP: AtomicBool = AtomicBool::new(false);
static TRIM: AtomicBool = AtomicBool::new(false);

extern "C" fn on_signal(_: libc::c_int) {
    STOP.store(true, Ordering::SeqCst);
}

/// SIGUSR1 (sent by the app after a cleanup): return freed disk space to macOS.
extern "C" fn on_trim(_: libc::c_int) {
    TRIM.store(true, Ordering::SeqCst);
}

fn log(msg: impl AsRef<str>) {
    let t = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    eprintln!("[{t}] {}", msg.as_ref());
}

pub fn main(args: &[String]) -> i32 {
    let resources = match args.iter().position(|a| a == "--resources").and_then(|i| args.get(i + 1)) {
        Some(r) => PathBuf::from(r),
        None => {
            log("usage: reckod vm-run --resources <dir>");
            return 2;
        }
    };
    match run(&resources) {
        Ok(()) => 0,
        Err(e) => {
            log(format!("error: {e}"));
            1
        }
    }
}

/// Holds an exclusive lock on the pid file for the life of the process, so
/// two helpers never share one data disk.
fn lock_pid_file() -> io::Result<std::fs::File> {
    let path = paths::vm_pid_file();
    let mut f = std::fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(&path)?;
    // SAFETY: valid open descriptor.
    if unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(io::Error::other("the Reckod VM is already running"));
    }
    f.set_len(0)?;
    write!(f, "{}", std::process::id())?;
    Ok(f)
}

fn rootfs_id(guest: &Path) -> io::Result<String> {
    let raw = std::fs::read(guest.join("manifest.json"))?;
    let v: serde_json::Value = serde_json::from_slice(&raw).map_err(io::Error::other)?;
    let id = v["rootfs_id"].as_str().unwrap_or_default();
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(io::Error::other("guest manifest has no valid rootfs_id"));
    }
    Ok(id.to_string())
}

fn run(resources: &Path) -> io::Result<()> {
    std::fs::create_dir_all(paths::run_dir())?;
    std::fs::create_dir_all(paths::vm_dir())?;
    let _lock = lock_pid_file()?;
    // SAFETY: installing a handler that only stores an atomic.
    unsafe {
        libc::signal(libc::SIGTERM, on_signal as *const () as libc::sighandler_t);
        libc::signal(libc::SIGINT, on_signal as *const () as libc::sighandler_t);
        libc::signal(libc::SIGHUP, libc::SIG_IGN);
        libc::signal(libc::SIGUSR1, on_trim as *const () as libc::sighandler_t);
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
    }

    if !vmm::Vm::is_supported() {
        return Err(io::Error::other("this Mac does not support Virtualization.framework"));
    }
    let settings = Settings::load();
    let guest = resources.join("guest");
    let id = rootfs_id(&guest)?;

    // Sparse raw disk: takes space only as Docker writes data.
    let disk = paths::vm_dir().join("data.img");
    // The disk only grows: the guest resizes its filesystem at boot.
    let want = settings.disk_gib as u64 * GIB;
    let f = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(&disk)?;
    if f.metadata()?.len() < want {
        f.set_len(want)?;
    }
    drop(f);
    let console = std::fs::File::create(paths::vm_dir().join("console.log"))?;

    let shares = vec![
        vmm::Share { tag: "guest".into(), dirs: vec![(String::new(), guest.clone())], read_only: true },
        vmm::Share {
            tag: "mac".into(),
            dirs: ["Users", "Volumes", "private"].iter().map(|d| (d.to_string(), PathBuf::from("/").join(d))).collect(),
            read_only: !settings.mount_home_writable,
        },
    ];
    let cpus = (settings.cpus as usize).clamp(1, std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1));
    let cfg = vmm::Config {
        cpus,
        memory_mib: settings.memory_gib as u64 * 1024,
        kernel: guest.join("vmlinuz"),
        initrd: guest.join("initramfs.cpio.gz"),
        // init_on_alloc=0: Alpine zeroes every allocated page by default,
        // which touches (and so commits on the Mac) memory the balloon then
        // has to win back. Huge pages only where asked for, for the same reason.
        cmdline: format!("console=hvc0 quiet init_on_alloc=0 transparent_hugepage=madvise reckod.rootfs={id}"),
        console: Some(console.into()),
        disk,
        shares,
        mac: MAC.into(),
    };
    log(format!("starting VM: {cpus} CPU, {} GiB, rootfs {id}", settings.memory_gib));
    let (vm, events) = vmm::Vm::start(cfg)?;
    let vm = Arc::new(vm);
    log("VM running");

    let sock = paths::vm_socket();
    let _ = std::fs::remove_file(&sock);
    let listener = UnixListener::bind(&sock)?;
    std::fs::set_permissions(&sock, std::fs::Permissions::from_mode(0o600))?;
    {
        let vm = vm.clone();
        std::thread::spawn(move || serve_docker(listener, vm));
    }
    {
        let vm = vm.clone();
        std::thread::spawn(move || clock_sync(vm));
    }
    {
        let vm = vm.clone();
        std::thread::spawn(move || forward_ports(vm));
    }
    {
        let vm = vm.clone();
        std::thread::spawn(move || serve_domains(vm));
    }
    {
        let vm = vm.clone();
        std::thread::spawn(move || build_cache_gc(vm));
    }
    {
        let vm = vm.clone();
        let ceiling = settings.memory_gib as u64 * GIB;
        std::thread::spawn(move || balloon(vm, ceiling));
    }

    let mut reason = None;
    loop {
        match events.recv_timeout(Duration::from_millis(250)) {
            Ok(vmm::Event::Stopped(e)) => {
                reason = Some(e);
                break;
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(_) => {}
        }
        if STOP.load(Ordering::SeqCst) {
            break;
        }
    }

    if reason.is_none() {
        log("shutting down guest");
        let _ = control(&vm, "poweroff");
        let deadline = Instant::now() + Duration::from_secs(25);
        while Instant::now() < deadline {
            if let Ok(vmm::Event::Stopped(e)) = events.recv_timeout(Duration::from_millis(250)) {
                reason = Some(e);
                break;
            }
        }
        if reason.is_none() {
            log("guest did not power off in time; stopping VM");
            vm.force_stop();
        }
    }
    if let Some(Some(e)) = reason {
        log(format!("VM stopped with error: {e}"));
    } else {
        log("VM stopped");
    }
    let _ = std::fs::remove_file(&sock);
    let _ = std::fs::remove_file(domains::state_file());
    let _ = std::fs::remove_file(paths::vm_pid_file());
    Ok(())
}

fn vsock_stream(vm: &vmm::Vm, port: u32) -> io::Result<(UnixStream, vmm::VsockStream)> {
    let s = vm.connect(port)?;
    let dup = s.fd.try_clone()?;
    Ok((UnixStream::from(dup), s))
}

/// Writes one frame of client data to the guest relay; empty = end of input.
fn write_frame(guest: &mut UnixStream, data: &[u8]) -> io::Result<()> {
    guest.write_all(&(data.len() as u32).to_le_bytes())?;
    guest.write_all(data)
}

/// Relays a client connection to a guest relay (guest/relay). The vsock is
/// never half-closed (Virtualization.framework turns that into a full close):
/// the client's half-close travels as an empty frame instead.
fn bridge<C>(client: C, guest: UnixStream)
where
    C: Read + Write + Send + 'static + TryCloneShutdown,
{
    bridge_with(client, guest, false)
}

/// Marks that a build just started, for the app's Builds page: every build
/// (CLI, Compose, the app) opens a BuildKit session; listing history does not.
pub fn build_activity_file() -> PathBuf {
    paths::run_dir().join("build-activity")
}

fn bridge_with<C>(client: C, guest: UnixStream, watch_builds: bool)
where
    C: Read + Write + Send + 'static + TryCloneShutdown,
{
    let (Ok(mut client_in), Ok(mut guest_out)) = (client.try_clone_s(), guest.try_clone()) else { return };
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        // Only requests are looked at, until the connection is upgraded to
        // a raw stream (session, attach, grpc).
        let mut watching = watch_builds;
        loop {
            match client_in.read(&mut buf) {
                Ok(0) => {
                    let _ = write_frame(&mut guest_out, &[]);
                    break;
                }
                Ok(n) => {
                    if watching && n >= 5 && (buf.starts_with(b"POST ") || buf.starts_with(b"GET ") || buf.starts_with(b"HEAD ")) {
                        let line = buf[..n].split(|b| *b == b'\n').next().unwrap_or(&[]);
                        if line.windows(14).any(|w| w == b"/session HTTP/") {
                            let _ = std::fs::write(build_activity_file(), SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0).to_string());
                        }
                        if line.windows(6).any(|w| w == b"/grpc ") || line.windows(9).any(|w| w == b"/session ") || line.windows(7).any(|w| w == b"/attach") {
                            watching = false;
                        }
                    }
                    if write_frame(&mut guest_out, &buf[..n]).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });
    let (mut client, mut guest) = (client, guest);
    let _ = io::copy(&mut guest, &mut client);
    // The target is done: end the client connection, which also stops the
    // reader thread.
    client.shutdown_both();
    let _ = guest.shutdown(Shutdown::Both);
}

trait TryCloneShutdown: Sized {
    fn try_clone_s(&self) -> io::Result<Self>;
    fn shutdown_both(&self);
}
impl TryCloneShutdown for UnixStream {
    fn try_clone_s(&self) -> io::Result<Self> {
        self.try_clone()
    }
    fn shutdown_both(&self) {
        let _ = self.shutdown(Shutdown::Both);
    }
}
impl TryCloneShutdown for TcpStream {
    fn try_clone_s(&self) -> io::Result<Self> {
        self.try_clone()
    }
    fn shutdown_both(&self) {
        let _ = self.shutdown(Shutdown::Both);
    }
}

fn serve_docker(listener: UnixListener, vm: Arc<vmm::Vm>) {
    for client in listener.incoming() {
        let Ok(client) = client else { continue };
        let vm = vm.clone();
        std::thread::spawn(move || {
            if let Ok((guest, _hold)) = vsock_stream(&vm, DOCKER_PORT) {
                bridge_with(client, guest, true);
            }
        });
    }
}

/// Sends one control command; returns the guest's one-line reply.
fn control(vm: &vmm::Vm, cmd: &str) -> io::Result<String> {
    let (mut s, _hold) = vsock_stream(vm, CONTROL_PORT)?;
    s.set_read_timeout(Some(Duration::from_secs(5)))?;
    s.write_all(format!("{cmd}\n").as_bytes())?;
    let mut line = String::new();
    BufReader::new(&s).read_line(&mut line)?;
    Ok(line.trim().to_string())
}

/// Sets the guest clock at boot and again whenever the Mac's clock jumps
/// (sleep/wake), which would otherwise break TLS in containers.
fn clock_sync(vm: Arc<vmm::Vm>) {
    let now = || SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    loop {
        if STOP.load(Ordering::SeqCst) {
            return;
        }
        if control(&vm, "ping").map(|r| r == "pong").unwrap_or(false) {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    log("guest ready");
    let _ = control(&vm, &format!("time {}", now()));
    let (mut wall, mut mono, mut last_sync, mut last_trim) = (now(), Instant::now(), Instant::now(), Instant::now());
    let mut tick = 0u32;
    let mut pending: Vec<Instant> = Vec::new();
    while !STOP.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(500));
        // Freed space in the guest goes back to macOS (the disk image is
        // sparse) on request and every 15 minutes. Docker and containerd
        // delete files a little after a prune returns, so a request trims
        // twice: after 5 and after 30 seconds.
        if TRIM.swap(false, Ordering::SeqCst) {
            pending = vec![Instant::now() + Duration::from_secs(5), Instant::now() + Duration::from_secs(30)];
        }
        let due = pending.first().is_some_and(|t| Instant::now() >= *t);
        if due || last_trim.elapsed() > Duration::from_secs(900) {
            if due {
                pending.remove(0);
            }
            let _ = control(&vm, "trim");
            last_trim = Instant::now();
        }
        tick += 1;
        if tick % 30 != 0 {
            continue;
        }
        let drift = (now() as i64 - wall as i64) - mono.elapsed().as_secs() as i64;
        if drift.abs() > 3 || last_sync.elapsed() > Duration::from_secs(600) {
            let _ = control(&vm, &format!("time {}", now()));
            last_sync = Instant::now();
        }
        (wall, mono) = (now(), Instant::now());
    }
}

/// One HTTP/1.0 request to dockerd in the guest (no chunked encoding).
fn engine_get(vm: &vmm::Vm, path: &str) -> io::Result<(UnixStream, vmm::VsockStream)> {
    let (mut s, hold) = vsock_stream(vm, DOCKER_PORT)?;
    write_frame(&mut s, format!("GET {path} HTTP/1.0\r\n\r\n").as_bytes())?;
    Ok((s, hold))
}

/// The running containers, as `GET /containers/json` lists them.
fn running_containers(vm: &vmm::Vm) -> io::Result<serde_json::Value> {
    let (mut s, _hold) = engine_get(vm, "/containers/json")?;
    s.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut raw = Vec::new();
    s.read_to_end(&mut raw)?;
    let body = raw.windows(4).position(|w| w == b"\r\n\r\n").map(|i| &raw[i + 4..]).unwrap_or(&[]);
    serde_json::from_slice(body).map_err(io::Error::other)
}

/// Keeps BuildKit's cache under the limit in Settings: prunes the oldest
/// unused entries two minutes after a build starts and every 10 minutes.
/// Done here rather than in dockerd's config so a change needs no restart.
fn build_cache_gc(vm: Arc<vmm::Vm>) {
    let stamp = || std::fs::metadata(build_activity_file()).and_then(|m| m.modified()).ok();
    let mut seen = stamp();
    let mut due = Instant::now() + Duration::from_secs(60);
    while !STOP.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_secs(5));
        let now = stamp();
        if now != seen {
            seen = now;
            due = due.min(Instant::now() + Duration::from_secs(120));
        }
        if Instant::now() < due {
            continue;
        }
        due = Instant::now() + Duration::from_secs(600);
        let limit = Settings::load().build_cache_gib as u64 * GIB;
        if limit == 0 {
            continue;
        }
        let pruned = (|| -> io::Result<String> {
            let (mut s, _hold) = vsock_stream(&vm, DOCKER_PORT)?;
            write_frame(&mut s, format!("POST /build/prune?max-used-space={limit} HTTP/1.0\r\nContent-Length: 0\r\n\r\n").as_bytes())?;
            s.set_read_timeout(Some(Duration::from_secs(300)))?;
            let mut raw = Vec::new();
            s.read_to_end(&mut raw)?;
            Ok(String::from_utf8_lossy(&raw).into_owned())
        })();
        if let Ok(r) = pruned {
            let freed = r.split("\"SpaceReclaimed\":").nth(1).and_then(|v| v.split(|c: char| !c.is_ascii_digit()).next()?.parse::<u64>().ok()).unwrap_or(0);
            if freed > 0 {
                log(format!("build cache: pruned {} MiB to stay under {} GiB", freed / MIB, limit / GIB));
                TRIM.store(true, Ordering::SeqCst);
            }
        }
    }
}

fn published_ports(vm: &vmm::Vm) -> io::Result<Vec<u16>> {
    let list = running_containers(vm)?;
    let mut ports: Vec<u16> = list
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|c| c["Ports"].as_array().cloned().unwrap_or_default())
        .filter(|p| p["Type"] == "tcp")
        .filter_map(|p| p["PublicPort"].as_u64())
        .filter_map(|p| u16::try_from(p).ok())
        .collect();
    ports.sort_unstable();
    ports.dedup();
    Ok(ports)
}

struct Forward {
    stop: Arc<AtomicBool>,
}

fn open_forward(vm: Arc<vmm::Vm>, port: u16) -> io::Result<Forward> {
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    std::thread::spawn(move || {
        for client in listener.incoming() {
            if flag.load(Ordering::SeqCst) {
                return;
            }
            let Ok(client) = client else { continue };
            let vm = vm.clone();
            std::thread::spawn(move || {
                let Ok((mut guest, _hold)) = vsock_stream(&vm, FORWARD_PORT) else { return };
                if guest.write_all(format!("{port}\n").as_bytes()).is_ok() {
                    let _ = client.set_nodelay(true);
                    bridge(client, guest);
                }
            });
        }
    });
    Ok(Forward { stop })
}

impl Drop for Forward {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

/// Mirrors published container ports onto 127.0.0.1, driven by the engine's
/// container events (no polling).
fn forward_ports(vm: Arc<vmm::Vm>) {
    let active: Mutex<HashMap<u16, Forward>> = Mutex::new(HashMap::new());
    let reconcile = |vm: &Arc<vmm::Vm>| {
        let Ok(want) = published_ports(vm) else { return };
        let mut active = active.lock().unwrap();
        let gone: Vec<u16> = active.keys().filter(|p| !want.contains(p)).copied().collect();
        for p in gone {
            active.remove(&p);
            // Wake the accept loop so it sees the stop flag and exits.
            let _ = TcpStream::connect_timeout(&([127, 0, 0, 1], p).into(), Duration::from_millis(200));
            log(format!("port {p}: closed"));
        }
        for p in want {
            if active.contains_key(&p) {
                continue;
            }
            match open_forward(vm.clone(), p) {
                Ok(f) => {
                    log(format!("port {p}: forwarding 127.0.0.1:{p}"));
                    active.insert(p, f);
                }
                Err(e) => log(format!("port {p}: cannot listen on the Mac ({e})")),
            }
        }
    };
    while !STOP.load(Ordering::SeqCst) {
        let stream = engine_get(&vm, "/events?filters=%7B%22type%22%3A%5B%22container%22%5D%7D");
        let Ok((s, _hold)) = stream else {
            std::thread::sleep(Duration::from_secs(1));
            continue;
        };
        reconcile(&vm);
        let mut r = BufReader::new(s);
        let mut line = Vec::new();
        loop {
            line.clear();
            match r.read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let text = String::from_utf8_lossy(&line);
                    if text.contains("\"Action\":\"start\"") || text.contains("\"Action\":\"die\"") {
                        reconcile(&vm);
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

const MIB: u64 = 1024 * 1024;
const GIB: u64 = 1024 * MIB;

/// Memory-balloon policy: how much memory the guest should have.
///
/// The guest gets what it uses plus headroom (at least 384 MiB, or half its
/// use), never less than 512 MiB and never more than the user's limit. It
/// starts there (not at the limit), grows at once when it needs more, and
/// after 10 calm samples (seconds) in a row shrinks by half the excess.
///
/// Starting small matters: on macOS 12 memory the guest has touched (file
/// cache during a build, say) stays with the VM process until it restarts,
/// even after the balloon takes it back, so the target is the real cap.
#[derive(Default)]
pub(crate) struct Balloon {
    target: u64,
    calm: u32,
}

impl Balloon {
    /// `total`/`avail`/`balloon`: guest MemTotal, MemAvailable and Balloon
    /// in bytes. The balloon's pages count as allocated in the guest, so
    /// they are not "used". Returns a new target when it should change.
    pub(crate) fn next(&mut self, total: u64, avail: u64, balloon: u64, ceiling: u64) -> Option<u64> {
        let first = self.target == 0;
        let floor = (512 * MIB).min(ceiling);
        let used = total.saturating_sub(avail).saturating_sub(balloon);
        // What the guest can still get without growing the balloon target.
        let avail = avail.min(self.target.saturating_sub(used));
        let headroom = (384 * MIB).max(used / 2);
        let want = (used + headroom).div_ceil(64 * MIB) * 64 * MIB;
        let want = want.clamp(floor, ceiling);
        if first {
            self.target = want;
            return Some(want);
        }
        let old = self.target;
        if avail < 160 * MIB || want > self.target {
            // Short on memory: grow now, by at least 512 MiB.
            self.target = want.max(self.target + 512 * MIB).min(ceiling);
            self.calm = 0;
        } else if want + 128 * MIB <= self.target {
            self.calm += 1;
            if self.calm >= 10 {
                let step = (256 * MIB).max((self.target - want) / 2);
                self.target = want.max(self.target.saturating_sub(step)).div_ceil(64 * MIB) * 64 * MIB;
                self.calm = 0;
            }
        } else {
            self.calm = 0;
        }
        (self.target != old).then_some(self.target)
    }
}

/// Returns memory the guest is not using to macOS, through the balloon,
/// following the guest's own once-a-second memory report.
fn balloon(vm: Arc<vmm::Vm>, ceiling: u64) {
    let mut policy = Balloon::default();
    while !STOP.load(Ordering::SeqCst) {
        let Ok((s, _hold)) = vsock_stream(&vm, MEMSTAT_PORT) else {
            std::thread::sleep(Duration::from_secs(1));
            continue;
        };
        let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
        for line in BufReader::new(s).lines() {
            let Ok(line) = line else { break };
            let mut it = line.split_whitespace().filter_map(|v| v.parse::<u64>().ok());
            let (Some(total), Some(avail)) = (it.next(), it.next()) else { continue };
            let balloon = it.next().unwrap_or(0);
            if let Some(t) = policy.next(total * 1024, avail * 1024, balloon * 1024, ceiling) {
                vm.set_memory_target(t);
                let used = total.saturating_sub(avail).saturating_sub(balloon) * 1024;
                log(format!("memory: guest uses {} MiB, VM memory now {} MiB", used / MIB, t / MIB));
            }
            if STOP.load(Ordering::SeqCst) {
                return;
            }
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One sample from a guest whose processes use `used`, with the
    /// balloon holding everything above the current target.
    fn sample(b: &mut Balloon, used: u64, ceiling: u64) -> Option<u64> {
        let target = if b.target == 0 { ceiling } else { b.target };
        let balloon = ceiling - target;
        b.next(ceiling, ceiling - used - balloon, balloon, ceiling)
    }

    #[test]
    fn balloon_starts_small_grows_at_once_and_shrinks_back() {
        let mut b = Balloon::default();
        let ceiling = 2 * GIB;
        // Idle guest using 150 MiB of 2 GiB: straight to use + headroom.
        assert_eq!(sample(&mut b, 150 * MIB, ceiling), Some(576 * MIB));
        for _ in 0..100 {
            assert_eq!(sample(&mut b, 150 * MIB, ceiling), None);
        }
        // A burst that leaves little available grows immediately.
        assert_eq!(sample(&mut b, 480 * MIB, ceiling), Some(1088 * MIB));
        // Keeps growing under pressure, but never above the user's limit.
        assert_eq!(sample(&mut b, 1000 * MIB, ceiling), Some(1600 * MIB));
        assert_eq!(sample(&mut b, 1500 * MIB, ceiling), Some(ceiling));
        assert_eq!(sample(&mut b, 1900 * MIB, ceiling), None);
        // Calm again: nothing for 9 samples, then halves the excess.
        for _ in 0..9 {
            assert_eq!(sample(&mut b, 150 * MIB, ceiling), None);
        }
        assert_eq!(sample(&mut b, 150 * MIB, ceiling), Some(1344 * MIB));
        let mut last = 0;
        for _ in 0..100 {
            if let Some(t) = sample(&mut b, 150 * MIB, ceiling) {
                last = t;
            }
        }
        assert_eq!(last, 576 * MIB);
    }

    #[test]
    fn balloon_is_stable_when_idle() {
        let mut b = Balloon::default();
        let mut changes = 0;
        for _ in 0..500 {
            if sample(&mut b, 200 * MIB, 4 * GIB).is_some() {
                changes += 1;
            }
        }
        assert_eq!(b.target, 640 * MIB);
        assert_eq!(changes, 1);
    }

    #[test]
    fn balloon_respects_small_limits() {
        let mut b = Balloon::default();
        for _ in 0..50 {
            sample(&mut b, 100 * MIB, 512 * MIB);
        }
        assert_eq!(b.target, 512 * MIB);
    }
}

// ------------------------------------------------------- local domains ----

/// Where a local name leads: the container's IP inside the VM and a port.
type Routes = HashMap<String, (String, u16)>;

/// `<container>` and `<service>.<project>` → (IP, main port). The main port
/// is the lowest published one, else the lowest exposed one, else 80.
fn routes(list: &serde_json::Value) -> Routes {
    let mut out = Routes::new();
    for c in list.as_array().into_iter().flatten() {
        let ip = c["NetworkSettings"]["Networks"]
            .as_object()
            .into_iter()
            .flat_map(|n| n.values())
            .filter_map(|n| n["IPAddress"].as_str())
            .find(|ip| !ip.is_empty())
            // Host networking: the port is on the VM itself.
            .unwrap_or("127.0.0.1")
            .to_string();
        let tcp: Vec<&serde_json::Value> = c["Ports"].as_array().into_iter().flatten().filter(|p| p["Type"] == "tcp").collect();
        let private = |published: bool| tcp.iter().filter(|p| !published || p["PublicPort"].is_u64()).filter_map(|p| p["PrivatePort"].as_u64()).min();
        let port = private(true).or_else(|| private(false)).and_then(|p| u16::try_from(p).ok()).unwrap_or(80);
        let mut names = Vec::new();
        if let Some(n) = c["Names"][0].as_str() {
            names.push(domains::label(n.trim_start_matches('/')));
        }
        let l = &c["Labels"];
        if let (Some(svc), Some(proj)) = (l["com.docker.compose.service"].as_str(), l["com.docker.compose.project"].as_str()) {
            names.push(format!("{}.{}", domains::label(svc), domains::label(proj)));
        }
        for n in names.into_iter().filter(|n| !n.is_empty() && !n.starts_with('.') && !n.ends_with('.')) {
            out.entry(n).or_insert_with(|| (ip.clone(), port));
        }
    }
    out
}

/// `name` or `<port>.name`.
fn route(table: &Routes, rest: &str) -> Option<(String, u16)> {
    if let Some(r) = table.get(rest) {
        return Some(r.clone());
    }
    let (p, name) = rest.split_once('.')?;
    let port: u16 = p.parse().ok().filter(|p| *p > 0)?;
    table.get(name).map(|(ip, _)| (ip.clone(), port))
}

struct Router {
    vm: Arc<vmm::Vm>,
    table: Mutex<(Option<Instant>, Routes)>,
}

impl Router {
    /// Looks a name up, refreshing the table when it is a few seconds old
    /// or the name is new.
    fn lookup(&self, rest: &str) -> Option<(String, u16)> {
        let mut t = self.table.lock().ok()?;
        let age = t.0.map(|i| i.elapsed());
        if age.is_none_or(|a| a > Duration::from_secs(3)) {
            if let Ok(list) = running_containers(&self.vm) {
                *t = (Some(Instant::now()), routes(&list));
            }
        } else if route(&t.1, rest).is_none() && age.is_some_and(|a| a > Duration::from_millis(500)) {
            if let Ok(list) = running_containers(&self.vm) {
                *t = (Some(Instant::now()), routes(&list));
            }
        }
        route(&t.1, rest)
    }

    fn connect(&self, ip: &str, port: u16) -> io::Result<(UnixStream, vmm::VsockStream)> {
        let (mut guest, hold) = vsock_stream(&self.vm, FORWARD_PORT)?;
        guest.write_all(format!("{ip}:{port}\n").as_bytes())?;
        Ok((guest, hold))
    }
}

fn not_found(host: &str) -> Vec<u8> {
    let body = format!(
        "No running container answers to {host}.\n\nUse <container>.{s}, <service>.<project>.{s} (Compose) or <port>.<name>.{s}.\n",
        s = domains::SUFFIX
    );
    format!("HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes()
}

fn serve_http(router: &Router, mut client: TcpStream) -> io::Result<()> {
    client.set_read_timeout(Some(Duration::from_secs(15)))?;
    let mut head = Vec::new();
    let mut tmp = [0u8; 4096];
    let end = loop {
        let n = client.read(&mut tmp)?;
        if n == 0 {
            return Ok(());
        }
        head.extend_from_slice(&tmp[..n]);
        if let Some(i) = head.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        if head.len() > 64 * 1024 {
            return Ok(());
        }
    };
    client.set_read_timeout(None)?;
    let text = String::from_utf8_lossy(&head[..end]);
    let host = text
        .lines()
        .skip(1)
        .find_map(|l| l.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("host")).map(|(_, v)| v.trim().to_ascii_lowercase()))
        .unwrap_or_default();
    let name = host.rsplit_once(':').map_or(host.as_str(), |(h, _)| h);
    let target = domains::our_name(name).and_then(|rest| router.lookup(rest));
    let Some((ip, port)) = target else {
        return client.write_all(&not_found(name));
    };
    let (mut guest, _hold) = router.connect(&ip, port)?;
    write_frame(&mut guest, &head)?;
    let _ = client.set_nodelay(true);
    bridge(client, guest);
    Ok(())
}

fn serve_https(router: &Router, cfg: Arc<rustls::ServerConfig>, mut sock: TcpStream) -> io::Result<()> {
    use std::os::fd::AsRawFd as _;
    sock.set_read_timeout(Some(Duration::from_secs(15)))?;
    let mut tls = rustls::ServerConnection::new(cfg).map_err(io::Error::other)?;
    while tls.is_handshaking() {
        tls.complete_io(&mut sock)?;
    }
    sock.set_read_timeout(None)?;
    let _ = sock.set_nodelay(true);
    let host = tls.server_name().unwrap_or_default().to_ascii_lowercase();
    let flush = |tls: &mut rustls::ServerConnection, sock: &mut TcpStream| -> io::Result<()> {
        while tls.wants_write() {
            tls.write_tls(sock)?;
        }
        Ok(())
    };
    let Some((ip, port)) = domains::our_name(&host).and_then(|rest| router.lookup(rest)) else {
        tls.writer().write_all(&not_found(&host))?;
        tls.send_close_notify();
        return flush(&mut tls, &mut sock);
    };
    let (mut guest, _hold) = router.connect(&ip, port)?;

    // One thread, both directions: rustls is not split across threads.
    let mut buf = vec![0u8; 64 * 1024];
    let mut client_open = true;
    loop {
        // Plaintext from the browser → the container.
        while client_open {
            match tls.reader().read(&mut buf) {
                Ok(0) => {
                    write_frame(&mut guest, &[])?;
                    client_open = false;
                }
                Ok(n) => write_frame(&mut guest, &buf[..n])?,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                Err(_) => {
                    write_frame(&mut guest, &[])?;
                    client_open = false;
                }
            }
        }
        flush(&mut tls, &mut sock)?;
        let mut fds = [
            libc::pollfd { fd: if client_open { sock.as_raw_fd() } else { -1 }, events: libc::POLLIN, revents: 0 },
            libc::pollfd { fd: guest.as_raw_fd(), events: libc::POLLIN, revents: 0 },
        ];
        // SAFETY: two valid pollfd entries for the call.
        if unsafe { libc::poll(fds.as_mut_ptr(), 2, -1) } < 0 {
            let e = io::Error::last_os_error();
            if e.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(e);
        }
        if fds[1].revents != 0 {
            let n = guest.read(&mut buf).unwrap_or(0);
            if n == 0 {
                tls.send_close_notify();
                let _ = flush(&mut tls, &mut sock);
                let _ = sock.shutdown(Shutdown::Both);
                return Ok(());
            }
            tls.writer().write_all(&buf[..n])?;
        }
        if client_open && fds[0].revents != 0 {
            match tls.read_tls(&mut sock) {
                Ok(0) => {
                    write_frame(&mut guest, &[])?;
                    client_open = false;
                }
                Ok(_) => {
                    if tls.process_new_packets().is_err() {
                        let _ = flush(&mut tls, &mut sock);
                        return Ok(());
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock || e.kind() == io::ErrorKind::Interrupted => {}
                Err(e) => return Err(e),
            }
        }
    }
}

/// Port 80/443 for any user on macOS 12 means the wildcard address (the
/// loopback address needs root there), so connections from anywhere but
/// this Mac are dropped at once. The fallback port listens on loopback only.
fn listen(preferred: u16, fallback: u16) -> Option<(TcpListener, u16)> {
    TcpListener::bind(("0.0.0.0", preferred))
        .map(|l| (l, preferred))
        .or_else(|_| TcpListener::bind(("127.0.0.1", fallback)).map(|l| (l, fallback)))
        .ok()
}

fn accept_loop(listener: TcpListener, serve: Arc<dyn Fn(TcpStream) + Send + Sync>) {
    for c in listener.incoming() {
        let Ok(c) = c else { continue };
        if !c.peer_addr().is_ok_and(|a| a.ip().is_loopback()) {
            continue;
        }
        let serve = serve.clone();
        std::thread::spawn(move || serve(c));
    }
}

/// Starts once the user has set up local domains (Settings), so ports 80
/// and 443 stay free for other apps until then.
fn serve_domains(vm: Arc<vmm::Vm>) {
    while !STOP.load(Ordering::SeqCst) && !domains::status(false).resolver {
        std::thread::sleep(Duration::from_secs(3));
    }
    if STOP.load(Ordering::SeqCst) {
        return;
    }
    let cfg = match domains::tls_config() {
        Ok(c) => c,
        Err(e) => return log(format!("local domains: no certificate authority ({e})")),
    };
    match std::net::UdpSocket::bind(("127.0.0.1", domains::DNS_PORT)) {
        Ok(s) => {
            std::thread::spawn(move || domains::serve_dns(s));
        }
        Err(e) => log(format!("local domains: DNS port {} busy ({e})", domains::DNS_PORT)),
    }
    let router = Arc::new(Router { vm, table: Mutex::new((None, Routes::new())) });
    let state = Arc::new(Mutex::new(serde_json::Map::new()));
    let https: Arc<dyn Fn(TcpStream) + Send + Sync> = {
        let r = router.clone();
        Arc::new(move |c| drop(serve_https(&r, cfg.clone(), c)))
    };
    let http: Arc<dyn Fn(TcpStream) + Send + Sync> = {
        let r = router.clone();
        Arc::new(move |c| drop(serve_http(&r, c)))
    };
    serve_port("https", domains::HTTPS_PORTS, https, state.clone());
    serve_port("http", domains::HTTP_PORTS, http, state);
}

/// Listens on the preferred port, else the fallback; while on the fallback,
/// takes the preferred port as soon as the app holding it lets go.
fn serve_port(kind: &'static str, (preferred, fallback): (u16, u16), serve: Arc<dyn Fn(TcpStream) + Send + Sync>, state: Arc<Mutex<serde_json::Map<String, serde_json::Value>>>) {
    let publish = move |port: u16| {
        let mut st = state.lock().unwrap();
        st.insert(kind.into(), port.into());
        let _ = std::fs::write(domains::state_file(), serde_json::Value::Object(st.clone()).to_string());
        log(format!("local domains: {kind} on port {port}"));
    };
    let Some((l, port)) = listen(preferred, fallback) else { return log(format!("local domains: no port for {kind}")) };
    {
        let serve = serve.clone();
        std::thread::spawn(move || accept_loop(l, serve));
    }
    publish(port);
    if port == preferred {
        return;
    }
    std::thread::spawn(move || {
        while !STOP.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_secs(5));
            if let Ok(l) = TcpListener::bind(("0.0.0.0", preferred)) {
                let serve = serve.clone();
                std::thread::spawn(move || accept_loop(l, serve));
                publish(preferred);
                return;
            }
        }
    });
}
