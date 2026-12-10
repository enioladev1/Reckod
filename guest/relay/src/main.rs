//! Guest side of Reckod's vsock bridges, run by socat for each connection
//! with the vsock stream on stdin/stdout.
//!
//! Virtualization.framework turns a host-side half-close into a full close,
//! so the host never half-closes. Instead, host → guest data comes framed:
//! `u32 LE length | bytes`, and an empty frame means "no more input", which
//! is passed on as a half-close to the target. Guest → host data is raw.
//!
//! Usage: reckod-relay unix <socket path>
//!        reckod-relay tcp            (first line of input: <port> or <ip>:<port>)
//!        reckod-relay memstat        (one line per second: memory use)

use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::os::unix::net::UnixStream;

trait Target: Read + Write + Send + 'static {
    fn split(&self) -> io::Result<Box<dyn Target>>;
    fn close_write(&self);
}
impl Target for UnixStream {
    fn split(&self) -> io::Result<Box<dyn Target>> {
        Ok(Box::new(self.try_clone()?))
    }
    fn close_write(&self) {
        let _ = self.shutdown(Shutdown::Write);
    }
}
impl Target for TcpStream {
    fn split(&self) -> io::Result<Box<dyn Target>> {
        Ok(Box::new(self.try_clone()?))
    }
    fn close_write(&self) {
        let _ = self.shutdown(Shutdown::Write);
    }
}

fn read_line(input: &mut impl Read) -> io::Result<String> {
    let mut line = Vec::new();
    let mut b = [0u8; 1];
    while input.read(&mut b)? == 1 && b[0] != b'\n' && line.len() < 64 {
        line.push(b[0]);
    }
    Ok(String::from_utf8_lossy(&line).into_owned())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("memstat") {
        memstat();
    }
    let mut stdin = io::stdin().lock();
    let target: Box<dyn Target> = match (args.get(1).map(String::as_str), args.get(2)) {
        (Some("unix"), Some(path)) => match UnixStream::connect(path) {
            Ok(s) => Box::new(s),
            Err(_) => std::process::exit(1),
        },
        (Some("tcp"), None) => {
            // `<port>` (a published port on the VM) or `<ip>:<port>` (a
            // container's own address, for local domains).
            let addr: Option<std::net::SocketAddr> = read_line(&mut stdin).ok().and_then(|l| {
                let l = l.trim();
                match l.parse::<u16>() {
                    Ok(p) => Some(([127, 0, 0, 1], p).into()),
                    Err(_) => l.parse().ok(),
                }
            });
            let Some(addr) = addr else { std::process::exit(2) };
            match TcpStream::connect_timeout(&addr, std::time::Duration::from_secs(5)) {
                Ok(s) => {
                    let _ = s.set_nodelay(true);
                    Box::new(s)
                }
                Err(_) => std::process::exit(1),
            }
        }
        _ => {
            eprintln!("usage: reckod-relay unix <path> | tcp");
            std::process::exit(2);
        }
    };
    let Ok(mut out_side) = target.split() else { std::process::exit(1) };

    // Target → host, raw. The relay ends when the target is done.
    std::thread::spawn(move || {
        let mut stdout = io::stdout().lock();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match out_side.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if stdout.write_all(&buf[..n]).and_then(|_| stdout.flush()).is_err() {
                        break;
                    }
                }
            }
        }
        std::process::exit(0);
    });

    // Host → target, framed.
    let mut target = target;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let mut hdr = [0u8; 4];
        if stdin.read_exact(&mut hdr).is_err() {
            // The host closed the connection outright: abandon it.
            std::process::exit(0);
        }
        let mut len = u32::from_le_bytes(hdr) as usize;
        if len == 0 {
            target.close_write();
            break;
        }
        while len > 0 {
            let n = len.min(buf.len());
            if stdin.read_exact(&mut buf[..n]).is_err() || target.write_all(&buf[..n]).is_err() {
                std::process::exit(0);
            }
            len -= n;
        }
    }
    // Input is over; the output thread ends the relay when the target is
    // done. The host never half-closes, so EOF here means it went away.
    let mut sink = [0u8; 4096];
    while matches!(stdin.read(&mut sink), Ok(n) if n > 0) {}
    std::process::exit(0);
}

/// Streams `<MemTotal kB> <MemAvailable kB> <Balloon kB>` once a second, for the host's
/// balloon control. Reads /proc directly: no process is spawned per sample.
fn memstat() -> ! {
    let mut stdout = io::stdout().lock();
    loop {
        let info = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
        let field = |name: &str| -> u64 {
            info.lines()
                .find(|l| l.starts_with(name))
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|v| v.parse().ok())
                .unwrap_or(0)
        };
        if writeln!(stdout, "{} {} {}", field("MemTotal:"), field("MemAvailable:"), field("Balloon:")).and_then(|_| stdout.flush()).is_err() {
            std::process::exit(0);
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}
