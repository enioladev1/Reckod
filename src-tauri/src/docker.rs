//! Minimal Docker Engine API client over the Unix socket forwarded from the VM.
//!
//! JSON is passed through to the frontend untouched, which keeps this layer
//! tiny and always in step with whatever Engine API version is running.

use crate::paths;
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use serde_json::Value;
use tokio::net::UnixStream;

pub fn socket_available() -> bool {
    paths::docker_socket().exists()
}

async fn send(method: &str, path: &str, body: Option<&Value>) -> Result<Response<Incoming>, String> {
    send_at(&paths::docker_socket(), method, path, body).await
}

async fn send_at(sock: &std::path::Path, method: &str, path: &str, body: Option<&Value>) -> Result<Response<Incoming>, String> {
    if !path.starts_with('/') || path.contains("..") {
        return Err("invalid API path".into());
    }
    let method = match method {
        "GET" | "POST" | "DELETE" | "PUT" | "HEAD" => method,
        _ => return Err("unsupported method".into()),
    };
    let stream = UnixStream::connect(sock)
        .await
        .map_err(|e| format!("Docker Engine is not reachable ({e}). Is the runtime running?"))?;
    let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|e| e.to_string())?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    let payload = match body {
        Some(v) if !v.is_null() => Bytes::from(serde_json::to_vec(v).map_err(|e| e.to_string())?),
        _ => Bytes::new(),
    };
    let req = Request::builder()
        .method(method)
        .uri(path)
        .header("Host", "docker")
        .header("Content-Type", "application/json")
        .body(Full::new(payload))
        .map_err(|e| e.to_string())?;
    let res = sender.send_request(req).await.map_err(|e| e.to_string())?;
    if res.status().as_u16() >= 400 {
        let status = res.status();
        let bytes = res.into_body().collect().await.map(|b| b.to_bytes()).unwrap_or_default();
        let msg = serde_json::from_slice::<Value>(&bytes)
            .ok()
            .and_then(|v| v.get("message").and_then(|m| m.as_str()).map(String::from))
            .unwrap_or_else(|| String::from_utf8_lossy(&bytes).trim().to_string());
        return Err(if msg.is_empty() { format!("Docker API error {status}") } else { msg });
    }
    Ok(res)
}

/// One request, whole response. JSON bodies are parsed; anything else is
/// returned as a string; empty bodies become `null`.
pub async fn request(method: &str, path: &str, body: Option<&Value>) -> Result<Value, String> {
    request_at(&paths::docker_socket(), method, path, body).await
}

/// [`request`] against another engine's socket (Docker Desktop, for import).
pub async fn request_at(sock: &std::path::Path, method: &str, path: &str, body: Option<&Value>) -> Result<Value, String> {
    let res = send_at(sock, method, path, body).await?;
    let bytes = res.into_body().collect().await.map_err(|e| e.to_string())?.to_bytes();
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    Ok(serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned())))
}

/// Streaming request: calls `on_chunk` for each body frame until EOF or error.
pub async fn stream<F>(method: &str, path: &str, body: Option<&Value>, mut on_chunk: F) -> Result<(), String>
where
    F: FnMut(Bytes) -> bool,
{
    let res = send(method, path, body).await?;
    let mut body = res.into_body();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|e| e.to_string())?;
        if let Ok(data) = frame.into_data() {
            if !on_chunk(data) {
                break;
            }
        }
    }
    Ok(())
}

/// Splits a byte stream into complete lines (JSON-lines endpoints such as
/// /events, /images/create and /containers/{id}/stats).
#[derive(Default)]
pub struct LineSplitter(Vec<u8>);

impl LineSplitter {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.0.extend_from_slice(chunk);
        let mut out = vec![];
        while let Some(pos) = self.0.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.0.drain(..=pos).collect();
            let s = String::from_utf8_lossy(&line).trim().to_string();
            if !s.is_empty() {
                out.push(s);
            }
        }
        out
    }
}

/// Decodes Docker's multiplexed stdout/stderr log framing
/// (8-byte header: stream type, 3 zero bytes, big-endian u32 length).
#[derive(Default)]
pub struct LogDemuxer(Vec<u8>);

impl LogDemuxer {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<(u8, String)> {
        self.0.extend_from_slice(chunk);
        let mut out = vec![];
        loop {
            if self.0.len() < 8 {
                break;
            }
            let kind = self.0[0];
            if kind > 2 || self.0[1..4] != [0, 0, 0] {
                // Not multiplexed (TTY container): pass through raw.
                let raw = std::mem::take(&mut self.0);
                out.push((1, String::from_utf8_lossy(&raw).into_owned()));
                break;
            }
            let len = u32::from_be_bytes([self.0[4], self.0[5], self.0[6], self.0[7]]) as usize;
            if self.0.len() < 8 + len {
                break;
            }
            let payload: Vec<u8> = self.0.drain(..8 + len).skip(8).collect();
            out.push((kind, String::from_utf8_lossy(&payload).into_owned()));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(kind: u8, payload: &str) -> Vec<u8> {
        let mut v = vec![kind, 0, 0, 0];
        v.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        v.extend_from_slice(payload.as_bytes());
        v
    }

    #[test]
    fn demux_handles_split_frames() {
        let mut data = frame(1, "hello\n");
        data.extend(frame(2, "oops\n"));
        let mut d = LogDemuxer::default();
        // Feed in awkward chunks, including a split header.
        let mut out = vec![];
        for chunk in data.chunks(5) {
            out.extend(d.push(chunk));
        }
        assert_eq!(out, vec![(1, "hello\n".to_string()), (2, "oops\n".to_string())]);
    }

    #[test]
    fn demux_passes_tty_output_through() {
        let mut d = LogDemuxer::default();
        let out = d.push(b"plain tty output\n");
        assert_eq!(out, vec![(1, "plain tty output\n".to_string())]);
    }

    #[test]
    fn splitter_buffers_partial_lines() {
        let mut s = LineSplitter::default();
        assert!(s.push(b"{\"a\":").is_empty());
        assert_eq!(s.push(b"1}\n{\"b\":2}\n"), vec!["{\"a\":1}", "{\"b\":2}"]);
    }

    #[test]
    fn rejects_bad_paths() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        assert!(rt.block_on(request("GET", "containers/json", None)).is_err());
        assert!(rt.block_on(request("GET", "/../etc", None)).is_err());
        assert!(rt.block_on(request("PATCH", "/x", None)).is_err());
    }

    /// Read-only checks against a live engine:
    /// `RECKOD_DOCKER_SOCK=/path/to/docker.sock cargo test -- --ignored`
    #[test]
    #[ignore]
    fn live_engine_read_only() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            assert_eq!(request("GET", "/_ping", None).await.unwrap(), Value::String("OK".into()));
            let v = request("GET", "/version", None).await.unwrap();
            assert!(v["ApiVersion"].is_string());
            let list = request("GET", "/containers/json?all=1", None).await.unwrap();
            assert!(list.is_array());
            let imgs = request("GET", "/images/json", None).await.unwrap();
            assert!(imgs.is_array());
            let err = request("GET", "/containers/definitely-not-a-container-xyz/json", None).await.unwrap_err();
            assert!(err.to_lowercase().contains("no such container"), "{err}");
            // Events stream connects and can be cancelled.
            let r = tokio::time::timeout(std::time::Duration::from_secs(2), stream("GET", "/events", None, |_| true)).await;
            assert!(r.is_err(), "events stream should stay open until cancelled");
            println!("engine {} api {}, {} containers, {} images", v["Version"], v["ApiVersion"], list.as_array().unwrap().len(), imgs.as_array().unwrap().len());
        });
    }
}
