//! FR-141 live-server transport: MCP tools against a RUNNING xudanu
//! server over the v2 JSON WebSocket protocol (the same wire the web
//! frontend and xudanu-cli speak), instead of opening a data dir
//! directly. The server owns durability; no local checkpointing.

use serde_json::{json, Value};

use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message;
type WsStream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

pub struct WsDocuverse {
    rt: tokio::runtime::Runtime,
    sender: futures_util::stream::SplitSink<WsStream, Message>,
    receiver: futures_util::stream::SplitStream<WsStream>,
    next_id: u64,
    url: String,
    /// FR-182: author type to re-stamp after a reconnect (write mode).
    author_type: Option<String>,
    /// FR-182: the server key this connection learned at initialize.
    /// A reconnect compares the new connection's key against it and
    /// screams on change — a mid-session key change is a rotation or
    /// man-in-the-middle signature, exactly when initialize's
    /// cross-check cannot run again.
    expected_key_hex: Option<String>,
}

impl WsDocuverse {
    pub fn connect(url: &str) -> Result<Self, String> {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| format!("runtime init failed: {}", e))?;
        let (sender, receiver) = rt.block_on(async_connect(url))?;
        Ok(WsDocuverse {
            rt,
            sender,
            receiver,
            next_id: 1,
            url: url.to_string(),
            author_type: None,
            expected_key_hex: None,
        })
    }

    /// FR-181: the server URL this transport is connected to, for
    /// deriving the origin whose well-known identity document is
    /// cross-checked against the server-reported verifying key.
    pub fn url(&self) -> &str {
        &self.url
    }

    /// FR-182: remember the key the initialize handshake learned, so
    /// reconnects can detect a mid-session key change.
    pub fn set_expected_server_key(&mut self, key_hex: Option<String>) {
        self.expected_key_hex = key_hex;
    }

    pub fn login_public(&mut self) -> Result<(), String> {
        let resp = self.request("session_connect", None)?;
        let _session = extract_value(&resp)
            .as_u64()
            .or_else(|| extract_value(&resp).get("value").and_then(|v| v.as_u64()))
            .ok_or("session_connect returned no session id")?;
        let resp = self.request("session_login_public", None)?;
        if resp.get("type").and_then(|t| t.as_str()) == Some("error") {
            return Err(resp
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("login failed")
                .to_string());
        }
        Ok(())
    }

    pub fn set_author_type(&mut self, model: &str) -> Result<(), String> {
        // FR-182: remember it — a reconnect re-stamps the fresh
        // session with the same declared model identity.
        self.author_type = Some(model.to_string());
        self.request(
            "session_set_author_type",
            Some(json!({"author_type": "llm", "llm_model": model})),
        )
        .map(|_| ())
    }

    /// FR-177/FR-180: idle keepalive. The server has two idle-death
    /// layers. The 90s WS_READ_TIMEOUT (transport/handler.rs) kills a
    /// silent socket — any incoming frame resets it, so this keepalive
    /// fixes that layer on every server. The subtler layer, found live:
    /// a 5s zombie pruner removes the SESSION ~120s after its last
    /// write-path dispatch (read ops and heartbeat frames never touched
    /// last_seen), closing the connection mid-reasoning with no close
    /// frame — a heartbeat-only relay survived 90s but still died at
    /// ~2min. FR-180 fixes that layer server-side (touch on every
    /// incoming frame); against pre-FR-180 servers a >2min thinking
    /// gap still ends the session (mid-session reconnect is future
    /// work). The keepalive is a fire-and-forget `session_connect`
    /// request — the cheapest dispatched op (it echoes the session
    /// id). Its response carries a normal id and is skipped by the
    /// next request()'s id-matching read loop; a dead connection
    /// surfaces here as a send error.
    pub fn keepalive(&mut self) -> Result<(), String> {
        let id = self.next_id;
        self.next_id += 1;
        let frame = json!({"v": 2, "type": "request", "id": id, "op": "session_connect"});
        let text = serde_json::to_string(&frame).map_err(|e| e.to_string())?;
        self.rt.block_on(async {
            self.sender
                .send(Message::Text(text.into()))
                .await
                .map_err(|e| format!("transport: keepalive send failed: {}", e))
        })
    }

    /// FR-182: transparently re-establish the connection after a
    /// drop — fresh WebSocket (bounded, ~10s), fresh session, public
    /// login, author-type re-stamp in write mode, and a key
    /// continuity check against the key initialize learned (a
    /// mid-session key change is a rotation or man-in-the-middle
    /// signature — exactly the moment initialize's FR-181 cross-check
    /// cannot run again; the scream is the signal). Never re-plants
    /// detector watches: public sessions share one detector owner
    /// (probed live 2026-12-09), so watches, their hits, and events
    /// firing during the gap survive server-side — and re-planting
    /// would duplicate them.
    pub fn reconnect(&mut self) -> Result<(), String> {
        let (sender, receiver) = self
            .rt
            .block_on(async {
                tokio::time::timeout(std::time::Duration::from_secs(10), async_connect(&self.url))
                    .await
            })
            .map_err(|_| "transport: reconnect timed out".to_string())??;
        self.sender = sender;
        self.receiver = receiver;
        self.next_id = 1;
        self.login_public()
            .map_err(|e| format!("transport: reconnect login failed: {}", e))?;
        if let Some(model) = self.author_type.clone() {
            self.set_author_type(&model)
                .map_err(|e| format!("transport: reconnect author-type failed: {}", e))?;
        }
        if let Some(expected) = self.expected_key_hex.clone() {
            if let Ok(resp) = self.request("crypto_get_public_key", None) {
                let inner = extract_value(&resp);
                if let Some(current) = wire_verifying_key_hex(&inner) {
                    if current != expected {
                        eprintln!(
                            "xudanu-mcp: KEY CHANGED MID-SESSION — after reconnecting to {} \
                             the server reports key {} but initialize learned {}. Possible \
                             key rotation or man-in-the-middle. Do NOT pin the new key without \
                             independently re-verifying the well-known identity document.",
                            self.url, current, expected
                        );
                    }
                    // Adopt the new key as the expectation: one scream
                    // per change. A legitimate rotation should not
                    // scream again on every later reconnect.
                    self.expected_key_hex = Some(current);
                }
            }
        }
        Ok(())
    }

    pub fn request(&mut self, op: &str, payload: Option<Value>) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let mut frame = json!({"v": 2, "type": "request", "id": id, "op": op});
        if let Some(p) = payload {
            frame["payload"] = p;
        }
        let text = serde_json::to_string(&frame).map_err(|e| e.to_string())?;
        let response: Value = self
            .rt
            .block_on(async {
                self.sender
                    .send(Message::Text(text.into()))
                    .await
                    .map_err(|e| format!("transport: send failed: {}", e))?;
                loop {
                    let v: Value = match self.receiver.next().await {
                        Some(Ok(Message::Text(t))) => serde_json::from_str(&t)
                            .map_err(|e| format!("transport: bad frame: {}", e))?,
                        Some(Ok(Message::Binary(b))) => serde_json::from_slice(&b)
                            .map_err(|e| format!("transport: bad frame: {}", e))?,
                        other => return Err(format!("transport: unexpected frame: {:?}", other)),
                    };
                    // The server interleaves subscription events and
                    // may reorder responses; wait for OUR id.
                    let is_event = v.get("type").and_then(|t| t.as_str()) == Some("event");
                    let matches = v.get("id").and_then(|i| i.as_u64()) == Some(id);
                    if !is_event && matches {
                        return Ok(v);
                    }
                }
            })
            .map_err(|e: String| e)?;
        if response.get("type").and_then(|t| t.as_str()) == Some("error") {
            return Err(format!(
                "{} failed: {}",
                op,
                response
                    .get("message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("unknown error")
            ));
        }
        Ok(response)
    }
}

/// FR-182: tools safe to transparently retry on a fresh connection
/// after a transport drop — pure reads only. Deliberately excludes
/// everything that changes server state: mutations (the op may have
/// applied before the drop — a blind retry could double-apply),
/// `watch_work` (a detector may have been created, and public
/// sessions share one detector owner, so a re-plant would duplicate
/// it in a list every session sees), `detector_ack` and
/// `unwatch_work` (idempotent-ish, but their outcomes are
/// state-dependent). An in-flight call that is not retry-safe fails
/// honestly instead.
pub const RETRY_SAFE_TOOLS: &[&str] = &[
    "search_works",
    "search_federated",
    "read_work",
    "read_span",
    "read_trails",
    "attest_span",
    "attest_work",
    "verify_receipt",
    "find_backlinks",
    "who_transcluded",
    "find_transclusions",
    "get_prov",
    "get_version_info",
    "get_license",
    "compare_versions",
    "detector_events",
    "list_servers",
];

pub fn is_retry_safe_tool(name: &str) -> bool {
    RETRY_SAFE_TOOLS.contains(&name)
}

/// FR-182: transport-level failures carry this prefix; op-level
/// failures (`"{op} failed: …"`) do not. The tools/call retry
/// wrapper gates on exactly this classification.
pub fn is_transport_error(msg: &str) -> bool {
    msg.starts_with("transport: ")
}

async fn async_connect(
    url: &str,
) -> Result<
    (
        futures_util::stream::SplitSink<WsStream, Message>,
        futures_util::stream::SplitStream<WsStream>,
    ),
    String,
> {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;

    // rustls 0.23 with multiple crypto backends available refuses to
    // pick one implicitly; install ring as the process provider before
    // the first TLS handshake (idempotent — later calls return Err,
    // which is fine).
    let _ = rustls::crypto::ring::default_provider().install_default();

    let http_base = url
        .trim_start_matches("ws://")
        .trim_start_matches("wss://")
        .split('/')
        .next()
        .unwrap_or("127.0.0.1:8080");
    let secure = url.starts_with("wss://");
    let web_scheme = if secure { "https" } else { "http" };

    // Normalize: a bare host means the /xudanu endpoint.
    let url = if url
        .trim_start_matches("ws://")
        .trim_start_matches("wss://")
        .contains('/')
    {
        url.to_string()
    } else {
        format!("{}/xudanu", url.trim_end_matches('/'))
    };

    let mut final_url = if url.contains("format=") {
        url.to_string()
    } else {
        let sep = if url.contains('?') { '&' } else { '?' };
        format!("{}{}format=json&version=2", url, sep)
    };
    if let Ok(resp) = reqwest::get(format!("{}://{}/csrf-token", web_scheme, http_base)).await {
        if resp.status().is_success() {
            #[derive(serde::Deserialize)]
            struct CsrfResp {
                csrf_token: Option<String>,
            }
            if let Ok(data) = resp.json::<CsrfResp>().await {
                if let Some(token) = data.csrf_token {
                    let sep = if final_url.contains('?') { '&' } else { '?' };
                    final_url = format!("{}{}csrf_token={}", final_url, sep, token);
                }
            }
        }
    }

    let mut request = final_url
        .into_client_request()
        .map_err(|e| format!("bad url: {}", e))?;
    request.headers_mut().insert(
        "Origin",
        format!("{}://{}", web_scheme, http_base).parse().unwrap(),
    );
    request.headers_mut().insert(
        "User-Agent",
        format!("xudanu-mcp/{}", env!("CARGO_PKG_VERSION"))
            .parse()
            .unwrap(),
    );
    let (stream, _) = tokio_tungstenite::connect_async(request)
        .await
        .map_err(|e| format!("connect failed: {}", e))?;
    let (sender, mut receiver) = stream.split();

    let hs = receiver.next().await;
    match hs {
        Some(Ok(Message::Text(t))) => {
            let v: Value = serde_json::from_str(&t).map_err(|e| e.to_string())?;
            let _ = v;
        }
        Some(Ok(Message::Binary(b))) => {
            let v: Value = serde_json::from_slice(&b).map_err(|e| e.to_string())?;
            let _ = v;
        }
        other => return Err(format!("unexpected handshake: {:?}", other)),
    }
    Ok((sender, receiver))
}

const LINK_TYPE_IDS: &[(&str, u64)] = &[
    ("comment", 1),
    ("reference", 2),
    ("disagreement", 3),
    ("quotation", 4),
    ("see_also", 5),
    ("web", 6),
    ("trail", 7),
];

fn work_arg(args: &Value) -> Result<u64, String> {
    args.get("work")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "missing work id".to_string())
}

/// Responses wrap the payload twice: the frame carries
/// {"value": ResponseValue}, and ResponseValue is internally tagged
/// as {"type": "...", "value": ...}. Unwrap to the inner value; fall
/// back to the outer for flat variants (numbers, strings, arrays).
pub fn extract_value(resp: &Value) -> Value {
    let outer = resp.get("value").cloned().unwrap_or(Value::Null);
    match &outer {
        Value::Object(map) => {
            if let Some(inner) = map.get("value") {
                inner.clone()
            } else {
                outer
            }
        }
        _ => outer,
    }
}

/// FR-171: pull the Ed25519 verifying key out of a
/// crypto_get_public_key wire response (verifying_key arrives as a
/// JSON array of bytes).
fn wire_verifying_key(key_resp: &Value) -> Option<ed25519_dalek::VerifyingKey> {
    let arr = key_resp.get("verifying_key")?.as_array()?;
    if arr.len() != 32 {
        return None;
    }
    let mut bytes = [0u8; 32];
    for (i, b) in arr.iter().enumerate() {
        bytes[i] = b.as_u64()? as u8;
    }
    ed25519_dalek::VerifyingKey::from_bytes(&bytes).ok()
}

/// FR-171: the same key as hex (the TOFU convenience form).
fn wire_verifying_key_hex(key_resp: &Value) -> Option<String> {
    let arr = key_resp.get("verifying_key")?.as_array()?;
    if arr.len() != 32 {
        return None;
    }
    Some(
        arr.iter()
            .map(|b| format!("{:02x}", b.as_u64().unwrap_or(0)))
            .collect(),
    )
}

/// Remote implementation of the FR-141 tool set over wire ops.
/// Mirrors the JSON shapes produced by the local implementation in
/// mcp.rs so MCP clients see identical results either way.
pub fn call_tool_remote(ws: &mut WsDocuverse, name: &str, args: &Value) -> Result<Value, String> {
    match name {
        "search_works" => {
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing query".to_string())?;
            let payload = json!({
                "query": query,
                "max_results": args.get("max_results").and_then(|v| v.as_u64()).unwrap_or(20).min(100)
            });
            let resp = extract_value(&ws.request("global_text_search", Some(payload))?);
            let results = resp
                .get("results")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let entries: Vec<Value> = results
                .iter()
                .map(|r| {
                    json!({
                        "work_id": r.get("work_id"),
                        "title": r.get("title"),
                        "revision_count": r.get("revision_count"),
                        "uri": format!("xudanu://work/{}", r.get("work_id").and_then(|v| v.as_u64()).unwrap_or(0)),
                        "matches": r.get("matches").cloned().unwrap_or(json!([]))
                    })
                })
                .collect();
            Ok(json!({ "results": entries, "total": entries.len() }))
        }
        "read_work" => {
            let work = work_arg(args)?;
            let resp = extract_value(&ws.request(
                "resolve_inline_transclusions",
                Some(json!({"work_id": work})),
            )?);
            let text = resp
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let total_chars = text.chars().count();
            let truncated = total_chars > 100_000;
            let returned: String = text.chars().take(100_000).collect();
            // FR-173: content hash of the RETURNED text (read_span's
            // convention) — integrity half. Fresh untruncated reads
            // additionally carry the whole-work receipt; truncated
            // readings stay honestly unattested.
            let content_hash = blake3::hash(returned.as_bytes()).to_hex().to_string();
            let attestation = if truncated {
                None
            } else {
                let receipt =
                    extract_value(&ws.request("notarize_work", Some(json!({"work_id": work})))?);
                let n = crate::edition::notarize::WorkNotarization::from_json(&receipt)
                    .map_err(|e| format!("server returned an invalid receipt: {}", e))?;
                if !n.verify_content(&returned) {
                    return Err("server receipt does not match the returned text".to_string());
                }
                Some(receipt)
            };
            let mut result = json!({
                "work_id": work,
                "uri": format!("xudanu://work/{}", work),
                "total_chars": total_chars,
                "truncated": truncated,
                "content_hash": content_hash,
                "text": returned,
                "span_ranges": resp.get("span_ranges").cloned().unwrap_or(json!([])),
                "span_range_count": resp.get("span_ranges").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0)
            });
            if let Some(a) = attestation {
                result["attestation"] = a;
            }
            if truncated {
                // FR-174: the truncated read points at the
                // whole-reading proof instead of sitting silent.
                result["note"] = json!(format!(
                    "reading truncated at {} chars; attest_work returns a receipt-only \
                     attestation covering the whole reading",
                    100_000
                ));
            }
            Ok(result)
        }
        "read_span" => {
            let work = work_arg(args)?;
            let start = args
                .get("start")
                .and_then(|v| v.as_u64())
                .ok_or("missing start")? as usize;
            let end = args
                .get("end")
                .and_then(|v| v.as_u64())
                .ok_or("missing end")? as usize;
            if start >= end {
                return Err(format!("invalid span [{}, {})", start, end));
            }
            let revision = args.get("revision").and_then(|v| v.as_u64());
            let text = match revision {
                Some(rev) => {
                    let resp = extract_value(&ws.request(
                        "work_fetch_revision",
                        Some(json!({"work_id": work, "number": rev})),
                    )?);
                    extract_edition_text(&resp)?
                }
                None => {
                    let resp = extract_value(
                        &ws.request("work_get_edition", Some(json!({"work_id": work})))?,
                    );
                    extract_edition_text(&resp)?
                }
            };
            let total = text.chars().count();
            if end > total {
                return Err(format!(
                    "span [{}, {}) out of bounds: work has {} chars",
                    start, end, total
                ));
            }
            // FR-174: one tool response never exceeds the text
            // budget — the same guard the aggregate reads respect.
            if end - start > 100_000 {
                return Err(format!(
                    "span [{}, {}) is {} chars, over the 100000-char tool limit — read \
                     ranges in chunks; for a whole-document receipt call attest_work \
                     (receipt-only over the limit)",
                    start,
                    end,
                    end - start
                ));
            }
            let slice: String = text.chars().skip(start).take(end - start).collect();
            let content_hash = blake3::hash(slice.as_bytes()).to_hex().to_string();
            let uri = match revision {
                Some(rev) => format!("xudanu://work/{}?rev={}#span={},{}", work, rev, start, end),
                None => format!("xudanu://work/{}#span={},{}", work, start, end),
            };
            let mut result = json!({
                "work_id": work,
                "revision": revision,
                "start": start,
                "end": end,
                "content_hash": content_hash,
                "uri": uri,
                "text": slice
            });
            // FR-171: fresh remote reads carry the same
            // server-signed receipt as the local path. The server
            // (which holds the key) notarizes; this relay just
            // carries it — and guards the pairing.
            if revision.is_none() {
                let resp = extract_value(&ws.request(
                    "notarize_range",
                    Some(json!({"work_id": work, "char_start": start, "char_end": end})),
                )?);
                let n = crate::edition::notarize::RangeNotarization::from_json(&resp)
                    .map_err(|e| format!("server returned an invalid receipt: {}", e))?;
                if !n.verify_excerpt(&slice) {
                    return Err("server receipt does not match the returned span".to_string());
                }
                result["attestation"] = resp;
            }
            Ok(result)
        }
        "attest_span" => {
            // FR-171: the dedicated quoting read, remote path. The
            // RUNNING server re-reads the span and signs what IS;
            // this client only relays text + receipt and guards
            // that they pair.
            let work = work_arg(args)?;
            let start = args
                .get("start")
                .and_then(|v| v.as_u64())
                .ok_or("missing start")? as usize;
            let end = args
                .get("end")
                .and_then(|v| v.as_u64())
                .ok_or("missing end")? as usize;
            if args.get("revision").is_some() {
                return Err(
                    "attest_span attests the work's current state; pinned revisions are not \
                     notarizable — use read_span for revision-pinned reads"
                        .to_string(),
                );
            }
            if start >= end {
                return Err(format!("invalid span [{}, {})", start, end));
            }
            let edition_resp =
                extract_value(&ws.request("work_get_edition", Some(json!({"work_id": work})))?);
            let text = extract_edition_text(&edition_resp)?;
            let total = text.chars().count();
            if end > total {
                return Err(format!(
                    "span [{}, {}) out of bounds: work has {} chars",
                    start, end, total
                ));
            }
            // FR-174: span attestations obey the same per-response
            // text budget — chunk longer ranges.
            if end - start > 100_000 {
                return Err(format!(
                    "span [{}, {}) is {} chars, over the 100000-char tool limit — attest \
                     ranges in chunks; for a whole-document receipt call attest_work \
                     (receipt-only over the limit)",
                    start,
                    end,
                    end - start
                ));
            }
            let slice: String = text.chars().skip(start).take(end - start).collect();
            let content_hash = blake3::hash(slice.as_bytes()).to_hex().to_string();
            let receipt = extract_value(&ws.request(
                "notarize_range",
                Some(json!({"work_id": work, "char_start": start, "char_end": end})),
            )?);
            let n = crate::edition::notarize::RangeNotarization::from_json(&receipt)
                .map_err(|e| format!("server returned an invalid receipt: {}", e))?;
            if !n.verify_excerpt(&slice) {
                return Err("server receipt does not match the returned span".to_string());
            }
            // TOFU convenience: fetch the verifying key so the
            // artifact is self-contained. The strong path is
            // pre-pinning from /.well-known/xudanu-server.json.
            let key_resp = extract_value(&ws.request("crypto_get_public_key", None)?);
            let server_id = wire_verifying_key_hex(&key_resp);
            let mut result = json!({
                "work_id": work,
                "start": start,
                "end": end,
                "content_hash": content_hash,
                "uri": format!("xudanu://work/{}#span={},{}", work, start, end),
                "text": slice,
                "attestation": receipt,
            });
            if let Some(sid) = server_id {
                result["server_id"] = json!(sid);
            }
            Ok(result)
        }
        "attest_work" => {
            // FR-173: the document read that proves itself, remote
            // path. The RUNNING server re-resolves the current
            // reading and signs what IS; this client only relays
            // text + receipt and guards that they pair. FR-174:
            // oversized readings go receipt-only — the receipt
            // without the text, never a receipt over part of the
            // reading.
            let work = work_arg(args)?;
            let resolved = extract_value(&ws.request(
                "resolve_inline_transclusions",
                Some(json!({"work_id": work})),
            )?);
            let text = resolved
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let total_chars = text.chars().count();
            let oversized = total_chars > 100_000;
            let content_hash = blake3::hash(text.as_bytes()).to_hex().to_string();
            let rev_resp =
                extract_value(&ws.request("work_revision_count", Some(json!({"work_id": work})))?);
            let revision = rev_resp.as_u64().ok_or("revision count unavailable")?;
            let receipt =
                extract_value(&ws.request("notarize_work", Some(json!({"work_id": work})))?);
            let n = crate::edition::notarize::WorkNotarization::from_json(&receipt)
                .map_err(|e| format!("server returned an invalid receipt: {}", e))?;
            if !n.verify_content(&text) || n.revision != revision {
                return Err("server receipt does not match the resolved reading".to_string());
            }
            // TOFU convenience: fetch the verifying key so the
            // artifact is self-contained. The strong path is
            // pre-pinning from /.well-known/xudanu-server.json.
            let key_resp = extract_value(&ws.request("crypto_get_public_key", None)?);
            let server_id = wire_verifying_key_hex(&key_resp);
            if oversized {
                // FR-174: receipt-only mode — the text does not
                // travel, but the receipt attests the WHOLE reading.
                // A holder verifies its own copy against
                // content_hash / char_count (xudanu-verify --text).
                let mut result = json!({
                    "work_id": work,
                    "revision": n.revision,
                    "char_count": n.char_count,
                    "content_hash": content_hash,
                    "uri": format!("xudanu://work/{}?rev={}", work, n.revision),
                    "receipt_only": true,
                    "note": format!(
                        "the reading is {} chars, over the 100000-char tool limit, so no \
                         text is returned; the receipt attests the WHOLE reading. Verify a \
                         copy you hold: its BLAKE3 must equal content_hash and its char \
                         count must equal char_count (xudanu-verify --receipt <file> \
                         --key <hex> --text '<copy>' checks both). Assemble the text with \
                         read_span in chunks, or attest ranges with attest_span.",
                        total_chars
                    ),
                    "attestation": receipt,
                });
                if let Some(sid) = server_id {
                    result["server_id"] = json!(sid);
                }
                return Ok(result);
            }
            let mut result = json!({
                "work_id": work,
                "revision": n.revision,
                "content_hash": content_hash,
                "char_count": n.char_count,
                "uri": format!("xudanu://work/{}?rev={}", work, n.revision),
                "text": text,
                "attestation": receipt,
            });
            if let Some(sid) = server_id {
                result["server_id"] = json!(sid);
            }
            Ok(result)
        }
        "verify_receipt" => {
            // FR-171: in-band receipt check over the wire. The key
            // comes from the server itself — circular, labeled
            // honestly; the independent path is xudanu-verify
            // --receipt with a pinned key.
            let receipt = args.get("receipt").cloned().ok_or("missing receipt")?;
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            // FR-173: work receipts carry a "type" discriminator;
            // span receipts keep their shape unchanged.
            if receipt.get("type").and_then(|t| t.as_str()) == Some("work") {
                let n = crate::edition::notarize::WorkNotarization::from_json(&receipt)
                    .map_err(|e| format!("invalid receipt: {}", e))?;
                let key_resp = extract_value(&ws.request("crypto_get_public_key", None)?);
                let signature_valid = match wire_verifying_key(&key_resp) {
                    Some(vk) => n.verify_signature(&vk),
                    None => {
                        return Err("could not fetch the server's verifying key".to_string());
                    }
                };
                let text_matches = match &text {
                    Some(t) => Some(n.verify_content(t)),
                    None => None,
                };
                // Live state: re-resolve the CURRENT reading and ask
                // whether it still hashes to the receipt's content
                // (the document question — sources included, since
                // transclusions resolve live).
                let live_state = match ws.request(
                    "resolve_inline_transclusions",
                    Some(json!({"work_id": n.work_id})),
                ) {
                    Ok(resp) => {
                        let current = extract_value(&resp)
                            .get("text")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                        match current {
                            Some(t) => {
                                let unchanged = crate::edition::notarize::work_content_hash(&t)
                                    == n.content_hash;
                                json!({"checked": true, "unchanged": unchanged})
                            }
                            None => {
                                json!({"checked": false, "reason": "server returned no text"})
                            }
                        }
                    }
                    Err(e) => json!({"checked": false, "reason": e}),
                };
                return Ok(json!({
                    "work_id": n.work_id,
                    "revision": n.revision,
                    "char_count": n.char_count,
                    "timestamp": n.timestamp,
                    "signature_valid": signature_valid,
                    "text_matches": text_matches,
                    "live_state": live_state,
                    "note": "signature is checked in-band against the key this server supplied; for independent verification pin the key and run xudanu-verify --receipt offline. A stale receipt reports its state honestly: true at the notarized timestamp, live_state.unchanged=false."
                }));
            }
            let n = crate::edition::notarize::RangeNotarization::from_json(&receipt)
                .map_err(|e| format!("invalid receipt: {}", e))?;
            let key_resp = extract_value(&ws.request("crypto_get_public_key", None)?);
            let signature_valid = match wire_verifying_key(&key_resp) {
                Some(vk) => n.verify_signature(&vk),
                None => {
                    return Err("could not fetch the server's verifying key".to_string());
                }
            };
            let excerpt_matches = match &text {
                Some(t) => Some(n.verify_excerpt(t)),
                None => None,
            };
            // Live state: compare the current span content against
            // the receipt's excerpt hash (the quoted text question).
            let live_state = match ws
                .request("work_get_edition", Some(json!({"work_id": n.work_id})))
            {
                Ok(resp) => match extract_edition_text(&extract_value(&resp)) {
                    Ok(current) => {
                        let chars: Vec<char> = current.chars().collect();
                        let unchanged =
                            n.char_start < chars.len() && n.char_end <= chars.len() && {
                                let now: String = chars[n.char_start..n.char_end].iter().collect();
                                crate::edition::notarize::excerpt_hash(&now) == n.excerpt_hash
                            };
                        json!({"checked": true, "unchanged": unchanged})
                    }
                    Err(e) => json!({"checked": false, "reason": e}),
                },
                Err(e) => json!({"checked": false, "reason": e}),
            };
            Ok(json!({
                "work_id": n.work_id,
                "char_start": n.char_start,
                "char_end": n.char_end,
                "timestamp": n.timestamp,
                "signature_valid": signature_valid,
                "excerpt_matches": excerpt_matches,
                "live_state": live_state,
                "note": "signature is checked in-band against the key this server supplied; for independent verification pin the key and run xudanu-verify --receipt offline. A stale receipt reports its state honestly: true at the notarized timestamp, live_state.unchanged=false."
            }))
        }
        "find_backlinks" => {
            let work = work_arg(args)?;
            let resp =
                extract_value(&ws.request("work_backlinks", Some(json!({"work_id": work})))?);
            let backlinks = resp.as_array().cloned().unwrap_or_default();
            Ok(json!({ "backlinks": backlinks, "total": backlinks.len() }))
        }
        "who_transcluded" => {
            let work = work_arg(args)?;
            let resp = extract_value(
                &ws.request("find_transcluders", Some(json!({"content_be_id": work})))?,
            );
            let triples = resp.as_array().cloned().unwrap_or_default();
            let reusers: Vec<Value> = triples
                .iter()
                .map(|r| {
                    let kind = r.get("element_type").and_then(|v| v.as_str()).unwrap_or("unknown");
                    let id = r.get("element_id").and_then(|v| v.as_u64()).unwrap_or(0);
                    json!({
                        "kind": kind,
                        "id": id,
                        "uri": if kind == "work" { json!(format!("xudanu://work/{}", id)) } else { Value::Null },
                        "is_direct": r.get("is_direct").and_then(|v| v.as_bool()).unwrap_or(false)
                    })
                })
                .collect();
            Ok(json!({ "reusers": reusers, "total": reusers.len() }))
        }
        "find_transclusions" => {
            let mut params = serde_json::Map::new();
            for name in ["source", "reuser", "direct_only", "offset", "limit"] {
                if let Some(v) = args.get(name).filter(|v| !v.is_null()) {
                    params.insert(name.to_string(), v.clone());
                }
            }
            let resp = extract_value(&ws.request("reuse_graph", Some(Value::Object(params)))?);
            let total = resp.get("total").and_then(|v| v.as_u64()).unwrap_or(0);
            let edges: Vec<Value> = resp
                .get("edges")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .map(|e| {
                    let origin = e.get("origin_server").cloned().unwrap_or(Value::Null);
                    let reuser = e.get("reuser").and_then(|v| v.as_u64()).unwrap_or(0);
                    let source = e.get("source").and_then(|v| v.as_u64()).unwrap_or(0);
                    json!({
                        "reuser": reuser,
                        "reuser_uri": if origin.is_null() {
                            json!(format!("xudanu://work/{}", reuser))
                        } else {
                            Value::Null
                        },
                        "source": source,
                        "source_uri": format!("xudanu://work/{}", source),
                        "is_direct": e.get("is_direct").and_then(|v| v.as_bool()).unwrap_or(false),
                        "span_count": e.get("span_count").and_then(|v| v.as_u64()).unwrap_or(0),
                        "origin_server": origin
                    })
                })
                .collect();
            Ok(json!({ "total": total, "edges": edges }))
        }
        "get_prov" => {
            let work = work_arg(args)?;
            let resp = extract_value(&ws.request(
                "prov_json_export",
                Some(json!({"work_id": work, "include_federation": false})),
            )?);
            // The wire wrapper is {"prov_json": "<string>"}; reading it
            // as a bare string silently produced prov:"" for every
            // call (found by the FR-182 adversarial suite).
            let prov_str = resp
                .get("prov_json")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let doc: Value = serde_json::from_str(&prov_str).unwrap_or(Value::String(prov_str));
            Ok(json!({
                "work_id": work,
                "uri": format!("xudanu://work/{}", work),
                "prov": doc
            }))
        }
        "get_version_info" => {
            let work = work_arg(args)?;
            let resp = extract_value(&ws.request("work_summary", Some(json!({"work_id": work})))?);
            Ok(json!({
                "work_id": work,
                // work_summary's field is version_count; the old
                // revision_count read always reported null (found by
                // the FR-182 adversarial suite). No wire op exposes a
                // title, so the remote shape omits it honestly.
                "revision_count": resp.get("version_count"),
                "uri": format!("xudanu://work/{}", work)
            }))
        }
        "create_work" => {
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing text".to_string())?;
            let resp = extract_value(
                &ws.request("work_create", Some(json!({"edition": {"text": text}})))?,
            );
            let work = resp
                .as_u64()
                .or_else(|| resp.get("value").and_then(|v| v.as_u64()))
                .ok_or("no work id in response")?;
            Ok(json!({
                "work_id": work,
                "uri": format!("xudanu://work/{}", work),
                "revision": 0
            }))
        }
        "transclude" => {
            let source = args
                .get("source_work")
                .and_then(|v| v.as_u64())
                .ok_or("missing source_work")?;
            let start = args
                .get("start")
                .and_then(|v| v.as_u64())
                .ok_or("missing start")? as usize;
            let end = args
                .get("end")
                .and_then(|v| v.as_u64())
                .ok_or("missing end")? as usize;
            let element = json!({
                "type": "transclusion",
                "transclusion_source": source,
                "transclusion_start": start,
                "transclusion_end": end
            });
            let (work, created) = match args.get("into_work").and_then(|v| v.as_u64()) {
                Some(existing) => (existing, false),
                None => {
                    let resp = extract_value(
                        &ws.request("work_create", Some(json!({"edition": "empty"})))?,
                    );
                    let work = resp
                        .as_u64()
                        .or_else(|| resp.get("value").and_then(|v| v.as_u64()))
                        .ok_or("no work id")?;
                    (work, true)
                }
            };
            let at = args.get("at").and_then(|v| v.as_i64()).unwrap_or(0);
            let resp = extract_value(&ws.request(
                "element_insert",
                Some(json!({
                    "work_id": work, "position": at, "element": element
                })),
            )?);
            Ok(json!({
                "work_id": work,
                "created_new_work": created,
                "revision": resp.as_u64().unwrap_or(0),
                "source_work": source,
                "source_span": {"start": start, "end": end},
                "uri": format!("xudanu://work/{}", work)
            }))
        }
        "create_link" => {
            let origin = args
                .get("origin")
                .and_then(|v| v.as_u64())
                .ok_or("missing origin")?;
            let destination = args
                .get("destination")
                .and_then(|v| v.as_u64())
                .ok_or("missing destination")?;
            let type_name = args.get("link_type").and_then(|v| v.as_str());
            let payload = match type_name {
                None => json!({"origin": origin, "destination": destination}),
                Some(name) => {
                    let type_id = LINK_TYPE_IDS
                        .iter()
                        .find(|(n, _)| *n == name)
                        .map(|(_, id)| *id)
                        .ok_or_else(|| format!("unknown link_type: {}", name))?;
                    json!({"origin": origin, "destination": destination, "link_types": [type_id]})
                }
            };
            let resp = extract_value(&ws.request("link_create", Some(payload))?);
            Ok(json!({
                "link_id": resp.as_u64().unwrap_or(0),
                "origin": origin,
                "destination": destination,
                "link_type": type_name,
                "origin_uri": format!("xudanu://work/{}", origin),
                "destination_uri": format!("xudanu://work/{}", destination)
            }))
        }
        "revise" => {
            let work = work_arg(args)?;
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or("missing text")?;
            ws.request("work_grab", Some(json!({"work_id": work})))
                .map_err(|e| format!("grab failed: {}", e))?;
            let outcome = ws.request(
                "work_revise",
                Some(json!({"work_id": work, "edition": {"text": text}})),
            );
            let release = ws.request("work_release", Some(json!({"work_id": work})));
            let resp = outcome.map_err(|e| format!("revise failed: {}", e))?;
            release.map_err(|e| format!("release failed: {}", e))?;
            Ok(json!({
                "work_id": work,
                "revision": extract_value(&resp).as_u64().unwrap_or(0),
                "uri": format!("xudanu://work/{}", work)
            }))
        }
        "compare_versions" => {
            let work = work_arg(args)?;
            let from_rev = args
                .get("from_rev")
                .and_then(|v| v.as_u64())
                .ok_or("missing from_rev")?;
            let to_rev = args
                .get("to_rev")
                .and_then(|v| v.as_u64())
                .ok_or("missing to_rev")?;
            let resp = extract_value(&ws.request(
                "revision_compare",
                Some(json!({
                    "work_id": work, "rev_a": from_rev, "rev_b": to_rev
                })),
            )?);
            Ok(json!({
                "work_id": work,
                "from_rev": from_rev,
                "to_rev": to_rev,
                "inserted": resp.get("inserted").cloned().unwrap_or(json!([])),
                "deleted": resp.get("deleted").cloned().unwrap_or(json!([])),
                "unchanged_ratio": resp.get("unchanged_ratio").cloned().unwrap_or(json!(null)),
                "source": resp.get("source").cloned().unwrap_or(json!(null))
            }))
        }
        "watch_work" => {
            let work = work_arg(args)?;
            let kind = args
                .get("kind")
                .and_then(|v| v.as_str())
                .ok_or("missing kind")?;
            let mut m = json!({
                "link_types": [],
                "from_clubs": []
            });
            if let Some(type_name) = args.get("link_type").and_then(|v| v.as_str()) {
                let type_id = LINK_TYPE_IDS
                    .iter()
                    .find(|(n, _)| *n == type_name)
                    .map(|(_, id)| *id)
                    .ok_or_else(|| format!("unknown link_type: {}", type_name))?;
                m["link_types"] = json!([type_id]);
            }
            if let Some(dir) = args.get("direction").and_then(|v| v.as_str()) {
                m["direction"] = json!(dir);
            }
            let resp = extract_value(&ws.request(
                "detector_create",
                Some(json!({
                    "work_id": work, "kind": kind, "match": m
                })),
            )?);
            Ok(json!({
                "detector_id": resp.get("detector_id"),
                "work_id": work,
                "kind": kind,
                "unread": resp.get("unread")
            }))
        }
        "detector_events" => {
            let resp = extract_value(&ws.request("detector_list", None)?);
            let detectors = resp
                .get("detectors")
                .and_then(|v| v.as_array())
                .or_else(|| resp.as_array())
                .cloned()
                .unwrap_or_default();
            let filter = args.get("detector_id").and_then(|v| v.as_u64());
            let entries: Vec<Value> = detectors
                .into_iter()
                .filter(|d| {
                    filter.is_none_or(|f| d.get("detector_id").and_then(|v| v.as_u64()) == Some(f))
                })
                .collect();
            Ok(json!({ "detectors": entries, "total": entries.len() }))
        }
        "detector_ack" => {
            let detector_id = args
                .get("detector_id")
                .and_then(|v| v.as_u64())
                .ok_or("missing detector_id")?;
            let resp = extract_value(
                &ws.request("detector_ack", Some(json!({"detector_id": detector_id})))?,
            );
            // The wire wrapper is {"acked": N}; as_u64() on the object
            // always reported 0 even when hits were consumed (found by
            // the FR-182 adversarial suite — the ack itself worked).
            Ok(
                json!({"detector_id": detector_id, "acked": resp.get("acked").and_then(|v| v.as_u64()).unwrap_or(0)}),
            )
        }
        "unwatch_work" => {
            let detector_id = args
                .get("detector_id")
                .and_then(|v| v.as_u64())
                .ok_or("missing detector_id")?;
            let resp = extract_value(
                &ws.request("detector_delete", Some(json!({"detector_id": detector_id})))?,
            );
            Ok(json!({"detector_id": detector_id, "deleted": resp.as_bool().unwrap_or(false)}))
        }
        "get_license" => {
            let work = work_arg(args)?;
            let resp =
                extract_value(&ws.request("work_license_get", Some(json!({"work_id": work})))?);
            let code = resp
                .as_u64()
                .ok_or("work_license_get returned no license code")?;
            let (id, guidance) = match code {
                0 => ("all-rights-reserved",
                    "Reserved. Quote only under fair use or fair dealing; transclusion requires the rightsholder's terms."),
                1 => ("transcopyright",
                    "Designed for quotation and live transclusion; reuse under the server's transcopyright terms."),
                2 => ("cc-by",
                    "Attribution required; derivatives allowed under any terms."),
                3 => ("cc-by-sa",
                    "Attribution required; derivatives must use the same license."),
                _ => ("public-domain",
                    "No restrictions; attribution is courtesy, not obligation."),
            };
            Ok(json!({
                "work_id": work,
                "uri": format!("xudanu://work/{}", work),
                "license": id,
                "guidance": guidance
            }))
        }
        "read_trails" => {
            let payload = match args.get("category").and_then(|v| v.as_str()) {
                Some(c) => json!({"category": c}),
                None => json!({}),
            };
            let resp = extract_value(&ws.request("trail_list_published", Some(payload))?);
            let trails = resp.as_array().cloned().unwrap_or_default();
            Ok(json!({ "trails": trails, "total": trails.len() }))
        }
        "list_servers" => {
            let resp = extract_value(&ws.request("server_directory_list", None)?);
            let servers = resp
                .get("servers")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            Ok(json!({ "servers": servers, "total": servers.len() }))
        }
        "search_federated" => {
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .ok_or("missing query")?;
            let resp =
                extract_value(&ws.request("federated_search", Some(json!({"query": query})))?);
            let all = resp
                .get("results")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let max = args
                .get("max_results")
                .and_then(|v| v.as_u64())
                .unwrap_or(20)
                .clamp(1, 100) as usize;
            let results: Vec<Value> = all.into_iter().take(max).collect();
            Ok(json!({ "results": results, "total": results.len() }))
        }
        other => Err(format!("unknown tool: {}", other)),
    }
}

fn extract_edition_text(edition_value: &Value) -> Result<String, String> {
    if let Some(text) = edition_value.get("text").and_then(|v| v.as_str()) {
        return Ok(text.to_string());
    }
    if let Some(entries) = edition_value.get("entries").and_then(|v| v.as_array()) {
        let mut text = String::new();
        for entry in entries {
            if let Some(elem) = entry.as_array().and_then(|a| a.get(1)) {
                // Wire shape: entries are [position, element] pairs
                // and RangeElement serializes as a tagged enum —
                // {"Text": {"text": "…"}}, {"Transclusion": {…}}, …
                // Concatenate Text elements only, matching
                // Edition::to_text(): transclusions (and blobs, sets,
                // links) contribute nothing to raw text length.
                // (FR-179: before this, the flat "text" fast path
                // worked but every mixed-content work — anything
                // carrying a transclusion — reconstructed as "" and
                // failed span reads with "work has 0 chars".)
                if let Some(t) = elem
                    .get("Text")
                    .and_then(|inner| inner.get("text"))
                    .and_then(|v| v.as_str())
                {
                    text.push_str(t);
                }
            }
        }
        return Ok(text);
    }
    if edition_value.is_null() || edition_value.get("empty").is_some() {
        return Ok(String::new());
    }
    Ok(String::new())
}

#[cfg(test)]
mod tests {
    use super::extract_edition_text;
    use super::{is_retry_safe_tool, is_transport_error};
    use serde_json::json;

    // Wire shapes pinned from the live demo door (2026-12-09):
    // EditionPayload::from_edition emits {"text": …} when every
    // entry is Text, {"entries": [[pos, element], …]} for
    // mixed-content editions, {"empty": …}/null otherwise, and
    // RangeElement serializes as a tagged enum.

    #[test]
    fn flat_text_payload() {
        let v = json!({"text": "First Steps · 1 — Follow your first underline\n"});
        assert_eq!(
            extract_edition_text(&v).unwrap(),
            "First Steps · 1 — Follow your first underline\n"
        );
    }

    #[test]
    fn mixed_content_entries_reconstruct_raw_text() {
        // A work whose own text is "AB" with a transclusion between
        // the two characters. Live wire shape: per-char Text entries
        // and a tagged Transclusion element (which contributes
        // nothing to raw text — Edition::to_text semantics).
        let v = json!({
            "entries": [
                [0, {"Text": {"text": "A"}}],
                [1, {"Transclusion": {
                    "source_work_id": 1250,
                    "source_start": 101,
                    "source_end": 360,
                    "target_start": 0,
                    "target_end": 259
                }}],
                [2, {"Text": {"text": "B"}}]
            ]
        });
        assert_eq!(extract_edition_text(&v).unwrap(), "AB");
    }

    #[test]
    fn the_bug_work_1255_reproduces_and_heals() {
        // Exact shape observed from work_get_edition on demo work
        // 1255 (First Steps · 5): 1047 per-char Text entries plus
        // transclusion elements. Pre-fix this reconstructed "" and
        // every span call failed with "work has 0 chars".
        let mut entries: Vec<serde_json::Value> = Vec::new();
        for (i, ch) in "First Steps".chars().enumerate() {
            entries.push(json!([i, {"Text": {"text": ch.to_string()}}]));
        }
        // …then a transclusion, then more text
        entries.push(json!([100, {"Transclusion": {"source_work_id": 1250}}]));
        for (i, ch) in " · 5".chars().enumerate() {
            entries.push(json!([200 + i, {"Text": {"text": ch.to_string()}}]));
        }
        let v = json!({ "entries": entries });
        assert_eq!(extract_edition_text(&v).unwrap(), "First Steps · 5");
    }

    #[test]
    fn empty_payloads() {
        assert_eq!(extract_edition_text(&json!({"empty": true})).unwrap(), "");
        assert_eq!(extract_edition_text(&serde_json::Value::Null).unwrap(), "");
    }

    // FR-182: the retry contract, pinned.

    #[test]
    fn pure_reads_are_retry_safe() {
        for name in [
            "search_works",
            "search_federated",
            "read_work",
            "read_span",
            "read_trails",
            "attest_span",
            "attest_work",
            "verify_receipt",
            "find_backlinks",
            "who_transcluded",
            "find_transclusions",
            "get_prov",
            "get_version_info",
            "get_license",
            "compare_versions",
            "detector_events",
            "list_servers",
        ] {
            assert!(is_retry_safe_tool(name), "{} should be retry-safe", name);
        }
    }

    #[test]
    fn state_changing_tools_are_not_retry_safe() {
        // watch_work is the sharpest edge: a detector may have been
        // created before the drop, and public sessions share one
        // detector owner — re-planting would duplicate it.
        for name in [
            "watch_work",
            "detector_ack",
            "unwatch_work",
            "create_work",
            "revise",
            "create_link",
            "transclude",
            "create_evidence_set",
            "create_reasoning_path",
        ] {
            assert!(!is_retry_safe_tool(name), "{} must NOT be retry-safe", name);
        }
    }

    #[test]
    fn transport_errors_classify_by_prefix() {
        // Transport-level: connection drops mid-call, dead sockets,
        // malformed frames — reconnect + retry (if the tool is safe).
        assert!(is_transport_error(
            "transport: send failed: connection closed"
        ));
        assert!(is_transport_error(
            "transport: keepalive send failed: closed"
        ));
        // Op-level: the server answered and refused/errored — never
        // classify these as transport, or a retry could double-apply.
        assert!(!is_transport_error("revise failed: work not found"));
        assert!(!is_transport_error("watch_work failed: not authorized"));
        assert!(!is_transport_error(""));
    }
}
