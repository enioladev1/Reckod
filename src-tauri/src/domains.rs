//! Local names for containers: `https://<name>.reckod.local` (and plain
//! http). Pieces, all small:
//!
//! - A certificate authority in `~/.reckod/tls`, made once. Its name
//!   constraints let it vouch for `*.reckod.local` / `*.reckod.localhost`
//!   only, never another site, even if its key leaked. macOS trusts it once
//!   the user clicks Set up (and types their password).
//! - `/etc/resolver/reckod.local` → a tiny DNS server on 127.0.0.1 that
//!   answers 127.0.0.1 for every `*.reckod.local` name.
//! - A router in the VM helper on ports 443 and 80 that picks the container
//!   from the TLS server name / Host header and relays the bytes to the
//!   container's IP inside the VM. Only connections from this Mac are served.
//!
//! Names: `<container>`, `<service>.<project>` for Compose, and
//! `<port>.<name>` for a port other than the container's main one.

use crate::paths;
use rcgen::{
    BasicConstraints, CertificateParams, CidrSubnet, DnType, ExtendedKeyUsagePurpose, GeneralSubtree, IsCa, Issuer, KeyPair, KeyUsagePurpose,
    NameConstraints,
};
use serde::Serialize;
use std::collections::HashMap;
use std::io;
use std::path::PathBuf;
use std::process::Command;

pub const SUFFIX: &str = "reckod.local";
const SUFFIXES: [&str; 2] = ["reckod.local", "reckod.localhost"];
pub const CA_NAME: &str = "Reckod Local Certificate Authority";
pub const DNS_PORT: u16 = 53537;
pub const RESOLVER: &str = "/etc/resolver/reckod.local";
/// Ports the router answers on, and where it goes when another app holds
/// them.
pub const HTTPS_PORTS: (u16, u16) = (443, 9443);
pub const HTTP_PORTS: (u16, u16) = (80, 9080);

pub fn tls_dir() -> PathBuf {
    paths::root().join("tls")
}
fn ca_cert_path() -> PathBuf {
    tls_dir().join("ca.pem")
}
fn ca_key_path() -> PathBuf {
    tls_dir().join("ca.key")
}
/// The ports the running router listens on, written by the helper.
pub fn state_file() -> PathBuf {
    paths::run_dir().join("domains.json")
}

/// The authority's fields, rebuilt the same way each time so the saved key
/// signs exactly as the saved certificate says.
fn ca_params() -> Result<CertificateParams, rcgen::Error> {
    let mut p = CertificateParams::new(Vec::<String>::new())?;
    p.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
    p.distinguished_name.push(DnType::CommonName, CA_NAME);
    p.distinguished_name.push(DnType::OrganizationName, "Reckod");
    p.name_constraints = Some(NameConstraints {
        permitted_subtrees: SUFFIXES.iter().map(|s| GeneralSubtree::DnsName((*s).to_owned())).collect(),
        // No IP addresses at all: otherwise an IP name would be unconstrained.
        excluded_subtrees: vec![
            GeneralSubtree::IpAddress(CidrSubnet::V4([0; 4], [0; 4])),
            GeneralSubtree::IpAddress(CidrSubnet::V6([0; 16], [0; 16])),
        ],
    });
    p.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign, KeyUsagePurpose::DigitalSignature];
    p.not_before = rcgen::date_time_ymd(2026, 1, 1);
    p.not_after = rcgen::date_time_ymd(2046, 1, 1);
    Ok(p)
}

fn rc(e: rcgen::Error) -> io::Error {
    io::Error::other(e.to_string())
}

fn write_private(path: &std::path::Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let tmp = path.with_extension("tmp");
    let mut f = std::fs::OpenOptions::new().create(true).truncate(true).write(true).mode(0o600).open(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    std::fs::rename(tmp, path)
}

/// The authority: (certificate PEM, key). Made on first use.
pub fn ensure_ca() -> io::Result<(String, KeyPair)> {
    let (cert, key) = (ca_cert_path(), ca_key_path());
    if let (Ok(c), Ok(k)) = (std::fs::read_to_string(&cert), std::fs::read_to_string(&key)) {
        if let Ok(k) = KeyPair::from_pem(&k) {
            return Ok((c, k));
        }
    }
    std::fs::create_dir_all(tls_dir())?;
    std::fs::set_permissions(tls_dir(), std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    let k = KeyPair::generate().map_err(rc)?;
    let c = ca_params().map_err(rc)?.self_signed(&k).map_err(rc)?;
    write_private(&key, k.serialize_pem().as_bytes())?;
    std::fs::write(&cert, c.pem())?;
    Ok((c.pem(), k))
}

fn pem_to_der(pem: &str) -> Option<Vec<u8>> {
    let b64: String = pem.lines().filter(|l| !l.starts_with("-----")).collect();
    base64_decode(&b64)
}

fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let bytes: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace() && *b != b'=').collect();
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4);
    for chunk in bytes.chunks(4) {
        let mut n = 0u32;
        for (i, &c) in chunk.iter().enumerate() {
            n |= val(c)? << (18 - 6 * i);
        }
        let take = chunk.len().saturating_sub(1);
        for i in 0..take {
            out.push((n >> (16 - 8 * i)) as u8);
        }
    }
    Some(out)
}

/// `true` for a name this router serves: `<plain labels>.reckod.local(host)`.
pub fn our_name(host: &str) -> Option<&str> {
    let rest = SUFFIXES.iter().find_map(|s| host.strip_suffix(s).and_then(|r| r.strip_suffix('.')))?;
    let ok = !rest.is_empty()
        && rest.len() <= 200
        && rest.split('.').all(|l| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'));
    ok.then_some(rest)
}

/// A container or Compose name as a DNS label: lower case, `[a-z0-9-]`.
pub fn label(name: &str) -> String {
    let s: String = name.to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    s.trim_matches('-').to_string()
}

// ---------------------------------------------------------------- certs ----

/// Signs a certificate per server name on first use (SNI).
pub struct Certs {
    ca_der: Vec<u8>,
    issuer: Issuer<'static, KeyPair>,
    leaf_key: KeyPair,
    cache: std::sync::Mutex<HashMap<String, std::sync::Arc<rustls::sign::CertifiedKey>>>,
}

impl std::fmt::Debug for Certs {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Certs")
    }
}

impl Certs {
    pub fn load() -> io::Result<Self> {
        let (pem, key) = ensure_ca()?;
        let ca_der = pem_to_der(&pem).ok_or_else(|| io::Error::other("bad CA certificate"))?;
        Ok(Self {
            ca_der,
            issuer: Issuer::new(ca_params().map_err(rc)?, key),
            leaf_key: KeyPair::generate().map_err(rc)?,
            cache: Default::default(),
        })
    }

    fn issue(&self, name: &str) -> Option<std::sync::Arc<rustls::sign::CertifiedKey>> {
        if let Some(c) = self.cache.lock().ok()?.get(name) {
            return Some(c.clone());
        }
        let mut p = CertificateParams::new(vec![name.to_string()]).ok()?;
        p.distinguished_name.push(DnType::CommonName, name);
        p.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        p.key_usages = vec![KeyUsagePurpose::DigitalSignature];
        let now = time::OffsetDateTime::now_utc();
        // macOS refuses server certificates valid for more than 825 days.
        p.not_before = now - time::Duration::days(1);
        p.not_after = now + time::Duration::days(365);
        let cert = p.signed_by(&self.leaf_key, &self.issuer).ok()?;
        let key_der = rustls::pki_types::PrivateKeyDer::Pkcs8(self.leaf_key.serialize_der().into());
        let signer = rustls::crypto::ring::sign::any_supported_type(&key_der).ok()?;
        let ck = std::sync::Arc::new(rustls::sign::CertifiedKey::new(vec![cert.der().clone(), self.ca_der.clone().into()], signer));
        self.cache.lock().ok()?.insert(name.to_string(), ck.clone());
        Some(ck)
    }
}

impl rustls::server::ResolvesServerCert for Certs {
    fn resolve(&self, hello: rustls::server::ClientHello<'_>) -> Option<std::sync::Arc<rustls::sign::CertifiedKey>> {
        let name = hello.server_name()?.to_ascii_lowercase();
        our_name(&name)?;
        self.issue(&name)
    }
}

#[allow(deprecated)] // ring: no post-quantum key exchange, fine on loopback
pub fn tls_config() -> io::Result<std::sync::Arc<rustls::ServerConfig>> {
    let provider = std::sync::Arc::new(rustls::crypto::ring::default_provider());
    let mut cfg = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(io::Error::other)?
        .with_no_client_auth()
        .with_cert_resolver(std::sync::Arc::new(Certs::load()?));
    // The bytes are relayed as they are: HTTP/1.1 only, never h2.
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(std::sync::Arc::new(cfg))
}

// ------------------------------------------------------------------ DNS ----

/// Answers `A 127.0.0.1` for `*.reckod.local`, nothing else. Blocks.
pub fn serve_dns(sock: std::net::UdpSocket) {
    let mut buf = [0u8; 512];
    loop {
        let Ok((n, peer)) = sock.recv_from(&mut buf) else { continue };
        if !peer.ip().is_loopback() {
            continue;
        }
        if let Some(reply) = dns_reply(&buf[..n]) {
            let _ = sock.send_to(&reply, peer);
        }
    }
}

pub fn dns_reply(q: &[u8]) -> Option<Vec<u8>> {
    if q.len() < 12 || q[2] & 0x80 != 0 || u16::from_be_bytes([q[4], q[5]]) != 1 {
        return None;
    }
    // The question: labels, then type and class.
    let mut i = 12;
    let mut name = String::new();
    loop {
        let len = *q.get(i)? as usize;
        if len == 0 {
            i += 1;
            break;
        }
        if len > 63 {
            return None;
        }
        let part = q.get(i + 1..i + 1 + len)?;
        if !name.is_empty() {
            name.push('.');
        }
        name.push_str(&String::from_utf8_lossy(part).to_ascii_lowercase());
        i += 1 + len;
    }
    let qtype = u16::from_be_bytes([*q.get(i)?, *q.get(i + 1)?]);
    let end = i + 4;
    q.get(..end)?;
    let ours = name == SUFFIX || name.ends_with(".reckod.local");
    let answer = ours && (qtype == 1 || qtype == 255);
    let mut r = Vec::with_capacity(end + 16);
    r.extend_from_slice(&q[..2]);
    // QR, AA, RD copied; NOERROR or NXDOMAIN.
    r.push(0x84 | (q[2] & 0x01));
    r.push(if ours { 0x00 } else { 0x03 });
    r.extend_from_slice(&[0, 1, 0, answer as u8, 0, 0, 0, 0]);
    r.extend_from_slice(&q[12..end]);
    if answer {
        r.extend_from_slice(&[0xC0, 0x0C, 0, 1, 0, 1, 0, 0, 0, 5, 0, 4, 127, 0, 0, 1]);
    }
    Some(r)
}

// --------------------------------------------------------------- status ----

#[derive(Serialize, Default)]
pub struct Status {
    /// `/etc/resolver/reckod.local` points at Reckod.
    pub resolver: bool,
    /// macOS trusts the authority for websites (only when asked: it runs `security`).
    pub trusted: Option<bool>,
    /// Ports the router listens on (none when the VM is stopped).
    pub https: Option<u16>,
    pub http: Option<u16>,
    /// The app holding port 443 while https runs on the fallback port.
    pub https_holder: Option<String>,
    pub suffix: &'static str,
}

/// The app listening on a TCP port: "Foo" for /Applications/Foo.app/…,
/// else the process name.
fn port_holder(port: u16) -> Option<String> {
    port_holder_pid(port).and_then(|pid| app_name(pid))
}

/// The process (not Reckod) listening on a TCP port.
fn port_holder_pid(port: u16) -> Option<i32> {
    let o = Command::new("/usr/sbin/lsof").args(["-nP", "-Fp", "-sTCP:LISTEN", &format!("-iTCP:{port}")]).output().ok()?;
    let me = std::process::id() as i32;
    let helper = crate::vm::helper_pid();
    String::from_utf8_lossy(&o.stdout).lines().filter_map(|l| l.strip_prefix('p')?.parse().ok()).find(|p| *p != me && Some(*p) != helper)
}

fn app_name(pid: i32) -> Option<String> {
    let o = Command::new("/bin/ps").args(["-o", "comm=", "-p", &pid.to_string()]).output().ok()?;
    let path = String::from_utf8_lossy(&o.stdout).trim().to_string();
    let app = path.split('/').find_map(|part| part.strip_suffix(".app")).map(str::to_owned);
    app.or_else(|| path.rsplit('/').next().map(str::to_owned)).filter(|s| !s.is_empty())
}

fn resolver_ok() -> bool {
    std::fs::read_to_string(RESOLVER).is_ok_and(|s| s.contains(&format!("port {DNS_PORT}")))
}

/// Whether macOS would accept a certificate this authority signs for a
/// reckod.local site: a test certificate checked against the system's trust.
pub fn trusted() -> bool {
    if !ca_cert_path().exists() {
        return false;
    }
    let Ok(certs) = Certs::load() else { return false };
    let name = "trust-check.reckod.local";
    let Some(leaf) = certs.issue(name) else { return false };
    let path = std::env::temp_dir().join(format!("reckod-trust-{}.der", std::process::id()));
    if std::fs::write(&path, &leaf.cert[0]).is_err() {
        return false;
    }
    let ok = Command::new("/usr/bin/security")
        .args(["verify-cert", "-q", "-L", "-p", "ssl", "-s", name, "-c"])
        .arg(&path)
        .arg("-c")
        .arg(ca_cert_path())
        .output()
        .is_ok_and(|o| o.status.success());
    let _ = std::fs::remove_file(path);
    ok
}

pub fn status(full: bool) -> Status {
    let ports: serde_json::Value = std::fs::read(state_file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let running = crate::vm::helper_pid().is_some();
    let port = |k: &str| if running { ports[k].as_u64().and_then(|p| u16::try_from(p).ok()) } else { None };
    let https = port("https");
    let https_holder = if full && https.is_some_and(|p| p != HTTPS_PORTS.0) { port_holder(HTTPS_PORTS.0) } else { None };
    Status { resolver: resolver_ok(), trusted: full.then(trusted), https, http: port("http"), https_holder, suffix: SUFFIX }
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Runs a shell command as root through macOS's password prompt.
fn as_admin(command: &str, why: &str) -> Result<(), String> {
    let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    let script = format!("do shell script \"{}\" with prompt \"{}\" with administrator privileges", esc(command), esc(why));
    let o = Command::new("/usr/bin/osascript").args(["-e", &script]).output().map_err(|e| e.to_string())?;
    if o.status.success() {
        return Ok(());
    }
    let err = String::from_utf8_lossy(&o.stderr);
    Err(if err.contains("-128") { "Canceled".into() } else { err.trim().to_string() })
}

/// Names plus trust. Each step that is missing asks macOS for the password.
pub fn enable() -> Result<(), String> {
    ensure_ca().map_err(|e| e.to_string())?;
    if !resolver_ok() {
        let new = sh_quote(&format!("{RESOLVER}.new"));
        let cmd = format!(
            "/bin/mkdir -p /etc/resolver && printf '%s\\n' '# Reckod: container names (Settings → Local domains removes this)' 'nameserver 127.0.0.1' 'port {DNS_PORT}' > {new} && /usr/sbin/chown root:wheel {new} && /bin/chmod 644 {new} && /bin/mv -f {new} {}",
            sh_quote(RESOLVER)
        );
        as_admin(&cmd, "Reckod needs your password to add /etc/resolver/reckod.local, so *.reckod.local addresses reach your containers.")?;
    }
    if !trusted() {
        let keychain = paths::home().join("Library/Keychains/login.keychain-db");
        let o = Command::new("/usr/bin/security")
            .args(["add-trusted-cert", "-r", "trustRoot", "-p", "ssl", "-k"])
            .arg(&keychain)
            .arg(ca_cert_path())
            .output()
            .map_err(|e| e.to_string())?;
        if !o.status.success() {
            let err = String::from_utf8_lossy(&o.stderr);
            return Err(if err.contains("canceled") || err.contains("-128") { "Canceled".into() } else { err.trim().to_string() });
        }
    }
    Ok(())
}

/// Takes back the trust and the resolver file. The authority stays on disk.
pub fn disable() -> Result<(), String> {
    if ca_cert_path().exists() {
        let _ = Command::new("/usr/bin/security").arg("remove-trusted-cert").arg(ca_cert_path()).output();
        let _ = Command::new("/usr/bin/security").args(["delete-certificate", "-c", CA_NAME]).output();
    }
    if std::path::Path::new(RESOLVER).exists() {
        as_admin(&format!("/bin/rm -f {}", sh_quote(RESOLVER)), "Reckod needs your password to remove /etc/resolver/reckod.local, its *.reckod.local names.")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(our_name("web.reckod.local"), Some("web"));
        assert_eq!(our_name("8080.app.shop.reckod.localhost"), Some("8080.app.shop"));
        assert_eq!(our_name("reckod.local"), None);
        assert_eq!(our_name("evil.com"), None);
        assert_eq!(our_name("x.evilreckod.local"), None);
        assert_eq!(our_name("a_b.reckod.local"), None);
        assert_eq!(label("My_App.1"), "my-app-1");
    }

    #[test]
    fn dns_answers_only_ours() {
        let q = |name: &str, t: u16| {
            let mut v = vec![0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0];
            for l in name.split('.') {
                v.push(l.len() as u8);
                v.extend_from_slice(l.as_bytes());
            }
            v.extend_from_slice(&[0, (t >> 8) as u8, t as u8, 0, 1]);
            v
        };
        let r = dns_reply(&q("web.Reckod.local", 1)).unwrap();
        assert_eq!(&r[..2], &[0x12, 0x34]);
        assert_eq!(r[3] & 0x0f, 0);
        assert_eq!(&r[r.len() - 4..], &[127, 0, 0, 1]);
        let r = dns_reply(&q("web.reckod.local", 28)).unwrap();
        assert_eq!(u16::from_be_bytes([r[6], r[7]]), 0);
        let r = dns_reply(&q("example.com", 1)).unwrap();
        assert_eq!(r[3] & 0x0f, 3);
    }

    #[test]
    fn leaf_certificates_are_signed() {
        let k = KeyPair::generate().unwrap();
        let ca = ca_params().unwrap().self_signed(&k).unwrap();
        let certs = Certs { ca_der: ca.der().to_vec(), issuer: Issuer::new(ca_params().unwrap(), k), leaf_key: KeyPair::generate().unwrap(), cache: Default::default() };
        let c = certs.issue("web.reckod.local").unwrap();
        assert_eq!(c.cert.len(), 2);
    }
}

#[cfg(test)]
mod chain_tests {
    use super::*;

    /// Writes a throwaway CA and leaf for `security verify-cert` (run by hand).
    #[test]
    #[ignore]
    fn dump_chain() {
        let dir = std::path::PathBuf::from(std::env::var("CHAIN_DIR").unwrap());
        let k = KeyPair::generate().unwrap();
        let ca = ca_params().unwrap().self_signed(&k).unwrap();
        let certs = Certs { ca_der: ca.der().to_vec(), issuer: Issuer::new(ca_params().unwrap(), k), leaf_key: KeyPair::generate().unwrap(), cache: Default::default() };
        let leaf = certs.issue("web.reckod.local").unwrap();
        let pem = |der: &[u8]| {
            let b64 = base64(der);
            format!("-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n", b64.as_bytes().chunks(64).map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join("\n"))
        };
        std::fs::write(dir.join("ca.pem"), ca.pem()).unwrap();
        std::fs::write(dir.join("leaf.pem"), pem(&leaf.cert[0])).unwrap();
        assert_eq!(pem_to_der(&ca.pem()).unwrap(), ca.der().to_vec());
    }

    fn base64(b: &[u8]) -> String {
        const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut s = String::new();
        for c in b.chunks(3) {
            let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
            for i in 0..4 {
                s.push(if i <= c.len() { T[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
            }
        }
        s
    }
}

/// Stops the app holding port 443 (after the user confirmed), so Reckod's
/// router takes it. A login agent is stopped through launchd (it would
/// otherwise come back at once) until the next login; its files are left
/// alone. Returns the app's name.
pub fn free_https_port() -> Result<String, String> {
    let pid = port_holder_pid(HTTPS_PORTS.0).ok_or("Port 443 is free")?;
    let name = app_name(pid).unwrap_or_else(|| format!("process {pid}"));
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    let owner = Command::new("/bin/ps").args(["-o", "uid=", "-p", &pid.to_string()]).output().ok().and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<u32>().ok());
    if owner != Some(uid) {
        return Err(format!("{name} runs as another user (for example as a system service); quit it yourself"));
    }
    // A launchd job of this user: `launchctl list` prints "PID status label".
    let label = Command::new("/bin/launchctl").arg("list").output().ok().and_then(|o| {
        String::from_utf8_lossy(&o.stdout).lines().find_map(|l| {
            let mut f = l.split_whitespace();
            (f.next()? == pid.to_string()).then(|| f.nth(1).map(str::to_owned)).flatten()
        })
    });
    match label {
        Some(label) => {
            let o = Command::new("/bin/launchctl").args(["bootout", &format!("gui/{uid}/{label}")]).output().map_err(|e| e.to_string())?;
            if !o.status.success() {
                // SAFETY: plain kill of a process this user owns.
                unsafe { libc::kill(pid, libc::SIGTERM) };
            }
        }
        // SAFETY: as above.
        None => unsafe {
            libc::kill(pid, libc::SIGTERM);
        },
    }
    for _ in 0..30 {
        if port_holder_pid(HTTPS_PORTS.0) != Some(pid) {
            return Ok(name);
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    Err(format!("{name} did not quit"))
}
