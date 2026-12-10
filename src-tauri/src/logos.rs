//! Logos of Docker Official Images (redis, postgres, nginx…) from Docker Hub.
//!
//! Only official images are looked up: their names are public, so nothing
//! about the user's own or private images leaves the Mac. Logos are cached in
//! `~/.reckod/cache/logos`; a missing logo is remembered for a week.

use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use crate::paths;

/// Docker Official Images (hub.docker.com/u/library), sorted. Only these
/// names are ever sent to Docker Hub, so a local image that happens to share
/// a name with nothing public is never looked up.
const OFFICIAL: &[&str] = &[
    "adminer", "adoptopenjdk", "aerospike", "almalinux", "alpine", "alt", "amazoncorretto",
    "amazonlinux", "api-firewall", "arangodb", "archlinux", "azul-zulu", "backdrop", "bash", "bonita",
    "buildpack-deps", "busybox", "caddy", "cassandra", "celery", "centos", "chronograf", "cirros",
    "clearlinux", "clefos", "clickhouse", "clojure", "composer", "consul", "convertigo", "couchbase",
    "couchdb", "crate", "crux", "dart", "debian", "django", "docker", "docker-dev", "drupal",
    "eclipse-mosquitto", "eclipse-temurin", "eggdrop", "elasticsearch", "elixir", "emqx", "erlang",
    "espocrm", "euleros", "express-gateway", "fedora", "flink", "fluentd", "friendica", "fsharp",
    "gazebo", "gcc", "geonetwork", "ghost", "glassfish", "golang", "gradle", "groovy", "haproxy",
    "haskell", "haxe", "hello-seattle", "hello-world", "hipache", "hitch", "hola-mundo", "httpd",
    "hylang", "ibm-semeru-runtimes", "ibmjava", "influxdb", "iojs", "irssi", "java", "jenkins",
    "jetty", "jobber", "joomla", "jruby", "julia", "kaazing-gateway", "kapacitor", "kibana", "known",
    "kong", "krakend", "lightstreamer", "liquibase", "logstash", "mageia", "mariadb", "matomo",
    "maven", "mediawiki", "memcached", "mongo", "mongo-express", "monica", "mono", "mysql", "nats",
    "nats-streaming", "neo4j", "neurodebian", "nextcloud", "nginx", "nim", "node", "notary", "nuxeo",
    "odoo", "open-liberty", "openjdk", "opensuse", "oraclelinux", "orientdb", "owncloud", "percona",
    "perl", "photon", "php", "php-zendserver", "phpmyadmin", "piwik", "plone", "postfixadmin",
    "postgres", "pypy", "python", "r-base", "rabbitmq", "rails", "rakudo-star", "rapidoid", "redis",
    "redmine", "registry", "rethinkdb", "rocket.chat", "rockylinux", "ros", "ruby", "rust",
    "sapmachine", "satosa", "scratch", "sentry", "silverpeas", "sl", "solr", "sonarqube", "sourcemage",
    "spark", "spiped", "storm", "swarm", "swift", "swipl", "teamspeak", "telegraf", "thrift", "tomcat",
    "tomee", "traefik", "ubuntu", "ubuntu-debootstrap", "ubuntu-upstart", "unit", "varnish", "vault",
    "websphere-liberty", "wordpress", "xwiki", "yourls", "znc", "zookeeper",
];

const MISS_TTL: Duration = Duration::from_secs(7 * 24 * 3600);

fn cache_dir() -> PathBuf {
    paths::root().join("cache").join("logos")
}

/// The official image name of a reference, or None when it isn't one:
/// `redis:7-alpine`, `docker.io/library/redis`, `library/redis@sha256:…` → `redis`.
pub fn official_name(reference: &str) -> Option<String> {
    if reference.starts_with("sha256:") {
        return None;
    }
    let r = reference.split('@').next()?;
    // A tag follows the last ':' only when no '/' comes after it (host:port/…).
    let r = match r.rfind(':') {
        Some(i) if !r[i..].contains('/') => &r[..i],
        _ => r,
    };
    let r = r.strip_prefix("docker.io/").or_else(|| r.strip_prefix("index.docker.io/")).unwrap_or(r);
    let r = r.strip_prefix("library/").unwrap_or(r);
    let ok = !r.is_empty() && r.len() <= 64 && r.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b));
    (ok && OFFICIAL.binary_search(&r).is_ok()).then(|| r.to_string())
}

/// A `data:` URL of the image's logo, or None.
pub async fn logo(reference: String) -> Option<String> {
    let name = official_name(&reference)?;
    let dir = cache_dir();
    let hit = dir.join(format!("{name}.img"));
    let miss = dir.join(format!("{name}.none"));
    if let Ok(b) = tokio::fs::read(&hit).await {
        return data_url(&b);
    }
    if let Ok(m) = tokio::fs::metadata(&miss).await {
        if m.modified().ok().and_then(|t| SystemTime::now().duration_since(t).ok()).is_some_and(|age| age < MISS_TTL) {
            return None;
        }
    }
    tokio::fs::create_dir_all(&dir).await.ok()?;
    let tmp = dir.join(format!("{name}.part"));
    let url = format!("https://hub.docker.com/api/media/repos_logo/v1/library%2F{name}?type=logo");
    let out = tokio::process::Command::new("/usr/bin/curl")
        .args(["-sfL", "--proto", "=https", "--max-time", "10", "--max-filesize", "1048576", "-A", "Reckod", "-o"])
        .arg(&tmp)
        .arg(&url)
        .output()
        .await
        .ok()?;
    let bytes = if out.status.success() { tokio::fs::read(&tmp).await.ok() } else { None };
    let _ = tokio::fs::remove_file(&tmp).await;
    match bytes.filter(|b| mime(b).is_some()) {
        Some(b) => {
            let _ = tokio::fs::write(&hit, &b).await;
            data_url(&b)
        }
        None => {
            // curl exit 22 = HTTP error (no logo). Network failures are not remembered.
            if out.status.code() == Some(22) || out.status.success() {
                let _ = tokio::fs::write(&miss, b"").await;
            }
            None
        }
    }
}

fn mime(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"\x89PNG") {
        Some("image/png")
    } else if b.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if b.starts_with(b"GIF8") {
        Some("image/gif")
    } else {
        None // SVG is refused: it can carry scripts.
    }
}

fn data_url(b: &[u8]) -> Option<String> {
    Some(format!("data:{};base64,{}", mime(b)?, base64(b)))
}

fn base64(b: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            s.push(if i <= c.len() { T[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_official_names() {
        assert_eq!(official_name("redis:7-alpine").as_deref(), Some("redis"));
        assert_eq!(official_name("docker.io/library/postgres:18").as_deref(), Some("postgres"));
        assert_eq!(official_name("library/nginx@sha256:abc").as_deref(), Some("nginx"));
        assert_eq!(official_name("node").as_deref(), Some("node"));
        assert_eq!(official_name("grafana/grafana"), None);
        assert_eq!(official_name("ghcr.io/org/app:1"), None);
        assert_eq!(official_name("localhost:5000/app"), None);
        assert_eq!(official_name("sha256:78a8cf29"), None);
        assert_eq!(official_name("<none>"), None);
        assert_eq!(official_name("smart-wallets:local"), None);
        assert!(OFFICIAL.windows(2).all(|w| w[0] < w[1]));
    }

    #[test]
    fn encodes_base64() {
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"M"), "TQ==");
    }
}
