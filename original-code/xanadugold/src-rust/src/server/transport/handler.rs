use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU16, Ordering};

use crate::server::transport::shared::MAX_CSRF_TOKENS;

use axum::http::HeaderValue;
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        ConnectInfo, Query, State,
    },
    response::IntoResponse,
    routing::{get, post},
    Router,
};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;

use super::audit::ThreatLevel;
use super::channel::{ChannelDetector, EventMessage};
use super::codec::{BinaryCodec, JsonCodec, WireCodec};
use super::dispatch;
use super::dispatch_network;
use super::protocol::*;
use super::shared::SharedState;
use crate::edition::BeId;
use crate::server::session::SessionId;

static SUBSCRIPTION_COUNTER: AtomicU16 = AtomicU16::new(1);

#[derive(Debug, serde::Deserialize)]
pub struct WorksListQuery {
    pub q: Option<String>,
    #[cfg_attr(feature = "serde", serde(default))]
    pub signed: Option<String>,
}

#[derive(Debug, serde::Deserialize)]
pub struct WsQuery {
    pub format: Option<String>,
    pub version: Option<u8>,
    pub csrf_token: Option<String>,
    /// Session/OAuth token for bearer-style auth. Also accepted via
    /// `Authorization: Bearer <token>` header.
    pub token: Option<String>,
    /// Set to "public" to auto-login as the public user on connect.
    pub login: Option<String>,
}

pub fn build_router(state: SharedState) -> Router {
    Router::new()
        .route("/xudanu", get(ws_handler))
        .route("/xudanu/", get(ws_handler))
        .route("/blobs/{hash}", get(blob_get_handler))
        .route("/blobs/{hash}/preview", get(blob_preview_handler))
        .route("/api/blob/upload", post(blob_upload_handler))
        .route("/health", get(health_handler))
        .route("/robots.txt", get(robots_txt_handler))
        .route("/.well-known/xudanu-server.json", get(well_known_handler))
        .route("/.well-known/xanadu-server.json", get(well_known_handler))
        .route("/api/public/work/{work_id}", get(public_work_handler))
        .route("/api/public/shadow/{work_id}", get(public_shadow_handler))
        .route(
            "/api/overlay/marks",
            post(overlay_marks_handler).options(cors_preflight_handler),
        )
        .route("/api/public/works", get(public_works_list_handler))
        .route("/api/public/tumbler/{op}", get(tumbler_arith_handler))
        .route("/api/bloom-filter", get(bloom_filter_handler))
        .route("/api/public/identity", get(public_identity_handler))
        .route("/api/public/resolve", get(xan_resolve_handler))
        .route(
            "/api/public/work/{work_id}/range/{start}/{end}",
            get(public_work_range_handler),
        )
        .route("/api/introductions", get(introductions_handler))
        .route("/api/backlink-notify", post(backlink_notify_handler))
        .route("/csrf-token", get(csrf_token_handler))
        .route("/auth/login", post(auth_login_handler))
        .route("/auth/logout", post(auth_logout_handler))
        .route("/signup", post(signup_handler))
        .route("/verify", get(verify_handler))
        .route("/resend-verification", post(resend_verification_handler))
        .route("/auth/github", get(super::oauth::github_redirect_handler))
        .route(
            "/auth/github/callback",
            get(super::oauth::github_callback_handler),
        )
        .route("/auth/google", get(super::oauth::google_redirect_handler))
        .route(
            "/auth/google/callback",
            get(super::oauth::google_callback_handler),
        )
        .route("/", get(index_handler))
        .route("/vendor/{file}", get(vendor_handler))
        .fallback(get(static_fallback_handler))
        .layer(axum::middleware::from_fn(security_headers_middleware))
        .with_state(state)
}

async fn security_headers_middleware(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();

    headers.insert(
        axum::http::HeaderName::from_static("x-frame-options"),
        HeaderValue::from_static("DENY"),
    );
    headers.insert(
        axum::http::HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        axum::http::HeaderName::from_static("content-security-policy"),
        HeaderValue::from_static(
            "default-src 'self'; \
             script-src 'self' 'unsafe-inline'; \
             style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; \
             connect-src 'self' ws: wss: http: https:; \
             img-src 'self' data: blob: https:; \
             font-src 'self' data: https://fonts.gstatic.com; \
             object-src 'none'; \
             base-uri 'self'; \
             frame-ancestors 'none'",
        ),
    );
    headers.insert(
        axum::http::HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(), geolocation=(), payment=()"),
    );
    headers.insert(
        axum::http::HeaderName::from_static("cross-origin-embedder-policy"),
        HeaderValue::from_static("require-corp"),
    );
    headers.insert(
        axum::http::HeaderName::from_static("cross-origin-opener-policy"),
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        axum::http::HeaderName::from_static("referrer-policy"),
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    headers.insert(
        axum::http::HeaderName::from_static("strict-transport-security"),
        HeaderValue::from_static("max-age=31536000; includeSubDomains"),
    );

    response
}

const EMBEDDED_INDEX_HTML: &str = include_str!("../../../static/index.html");

// Self-hosted Preact for the embedded landing page (CSP: script-src
// 'self' — no CDN dependencies, works offline).
const EMBEDDED_VENDOR_PREACT: &[u8] = include_bytes!("../../../static/vendor/preact.umd.js");
const EMBEDDED_VENDOR_HOOKS: &[u8] = include_bytes!("../../../static/vendor/hooks.umd.js");

async fn vendor_handler(
    axum::extract::Path(file): axum::extract::Path<String>,
) -> impl IntoResponse {
    let (bytes, mime) = match file.as_str() {
        "preact.umd.js" => (EMBEDDED_VENDOR_PREACT, "application/javascript"),
        "hooks.umd.js" => (EMBEDDED_VENDOR_HOOKS, "application/javascript"),
        _ => return axum::http::StatusCode::NOT_FOUND.into_response(),
    };
    (
        [
            (axum::http::header::CONTENT_TYPE, mime),
            (axum::http::header::CACHE_CONTROL, "no-cache"),
        ],
        axum::body::Body::from(bytes.to_vec()),
    )
        .into_response()
}

/// v1.18.1 classic-first landing helper: translate a legacy workspace
/// deep link (`?work=0x<hex>`) to the classic client's hash form.
fn legacy_work_link(query: Option<&str>) -> Option<String> {
    let v = query?.strip_prefix("work=0x")?;
    let hex: String = v.chars().take_while(|c| c.is_ascii_hexdigit()).collect();
    let id = u64::from_str_radix(&hex, 16).ok()?;
    Some(format!("/classic/index.html#w{}", id))
}

async fn index_handler(
    axum::extract::OriginalUri(uri): axum::extract::OriginalUri,
    State(state): State<SharedState>,
) -> impl IntoResponse {
    // v1.18.1 classic-first landing: when the static tree carries the
    // classic client, "/" welcomes readers in the Xanadu posture; the
    // workspace shell lives at /workspace (see static_fallback_handler).
    if let Some(dir) = &state.static_dir {
        if tokio::fs::metadata(dir.join("classic").join("index.html"))
            .await
            .is_ok()
        {
            if let Some(dest) = legacy_work_link(uri.query()) {
                return axum::response::Redirect::temporary(&dest).into_response();
            }
            return axum::response::Redirect::temporary("/classic/").into_response();
        }
    }
    let html = match &state.static_dir {
        Some(dir) => match tokio::fs::read_to_string(dir.join("index.html")).await {
            Ok(content) => {
                tracing::debug!("Serving index.html from {}", dir.display());
                content
            }
            Err(e) => {
                tracing::warn!(
                    "Failed to read {}/index.html: {}, using embedded",
                    dir.display(),
                    e
                );
                EMBEDDED_INDEX_HTML.to_owned()
            }
        },
        None => EMBEDDED_INDEX_HTML.to_owned(),
    };
    (
        [
            (axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (axum::http::header::CACHE_CONTROL, "no-cache"),
        ],
        html,
    )
        .into_response()
}

async fn health_handler(State(state): State<SharedState>) -> impl IntoResponse {
    let body = state.server.try_health_json().unwrap_or_else(|| {
        serde_json::json!({
            "status": "degraded",
            "operations": state.server.operation_count(),
        })
        .to_string()
    });
    let mut value: serde_json::Value = serde_json::from_str(&body).unwrap_or_else(|_| {
        serde_json::json!({
            "status": "degraded",
            "operations": state.server.operation_count(),
        })
    });
    if let Some(obj) = value.as_object_mut() {
        obj.insert(
            "oauth_providers".into(),
            serde_json::json!({
                "github": state.oauth_config.github_enabled(),
                "google": state.oauth_config.google_enabled(),
            }),
        );
        // FR-60: anchoring status in /health so external monitors can
        // watch staleness (enabled / pending / confirmed + age).
        obj.insert(
            "anchoring".into(),
            state.server.with_server(|srv| srv.ots_anchor_status()),
        );
        // FR-75 follow-up: validator lifecycle in /health so external
        // monitors can alert on rotation/expiry (margin 0 = no
        // further loss tolerable; negative = governance halted).
        if state
            .server
            .with_server_ref(|srv| srv.federation_is_enabled())
        {
            let lifecycle = state
                .server
                .with_server_ref(|srv| srv.governance_lifecycle_snapshot());
            obj.insert(
                "governance_lifecycle".into(),
                serde_json::json!({
                    "validators": lifecycle.validators,
                    "pool": lifecycle.pool,
                    "quorum": lifecycle.quorum,
                    "margin": lifecycle.margin,
                    "expired_members": lifecycle.expired_members,
                    "expiring_soon": lifecycle.expiring_soon,
                    "grace_keys": lifecycle.grace_keys,
                    "next_sequence": lifecycle.next_sequence,
                }),
            );
        }
        // Off-machine backup status (backup-offsite.sh writes the
        // file; staleness is the signal, same contract as anchoring).
        obj.insert(
            "backup".into(),
            state.server.with_server(|srv| srv.backup_status()),
        );
    }
    (
        [
            (axum::http::header::CONTENT_TYPE, "application/json"),
            // CORS-open like the other public surfaces: the extension's
            // "Test connection" pings /health BEFORE its host permission
            // is granted — without ACAO the ping is CORS-blocked and the
            // options flow dead-ends at Enable.
            (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        ],
        value.to_string(),
    )
}

/// Crawler directive (served from embedded content so deployments
/// without a static dir still answer). All crawling allowed; the API
/// paths are disallowed because they're JSON surfaces, and the app
/// itself is a WebSocket SPA crawlers can't usefully render — public
/// CONTENT is meant to be surfaced via future read-only work pages
/// and the docs/blog linking to them.
async fn robots_txt_handler() -> impl IntoResponse {
    (
        [(
            axum::http::header::CONTENT_TYPE,
            "text/plain; charset=utf-8".to_string(),
        )],
        "User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /xudanu\n",
    )
}

async fn well_known_handler(State(state): State<SharedState>) -> impl IntoResponse {
    let json = state
        .server
        .with_server_ref(|srv| srv.well_known_identity().to_string());
    (
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/json; charset=utf-8",
            ),
            (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
            (axum::http::header::CACHE_CONTROL, "no-cache"),
        ],
        json,
    )
}

async fn public_works_list_handler(
    State(state): State<SharedState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    Query(query): Query<WorksListQuery>,
) -> impl IntoResponse {
    if !state.rate_limiter.check_get(addr.ip()) {
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "rate limit exceeded",
        )
            .into_response();
    }

    let works = state
        .server
        .with_server_ref(|srv| srv.public_work_list_search(query.q.as_deref()));

    let mut body = serde_json::json!({
        "api_version": 1,
        "implementation": "xudanu",
        "works": works,
    });
    // FR-91a: signed variant — binds (query, ts, works) with the
    // server's Ed25519 key so federated searchers can reject
    // forgeries, replays, and cross-query substitution.
    if matches!(query.signed.as_deref(), Some("1") | Some("true")) {
        let q = query.q.clone().unwrap_or_default();
        let signed = state
            .server
            .with_server_ref(|srv| srv.sign_search_response(&body["works"], &q));
        body["signed"] = signed;
    }

    (
        axum::http::StatusCode::OK,
        [
            (
                axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN,
                HeaderValue::from_static("*"),
            ),
            (
                axum::http::header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            ),
        ],
        axum::response::Json(body),
    )
        .into_response()
}

#[derive(Debug, serde::Deserialize)]
pub struct PublicWorkQuery {
    /// FR-155: requested rendition language (`?lang=en`). Absent,
    /// invalid, or with no provider configured → the response is
    /// byte-identical to today.
    pub lang: Option<String>,
}

async fn public_work_handler(
    State(state): State<SharedState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    axum::extract::Path(work_id_hex): axum::extract::Path<String>,
    axum::extract::Query(query): axum::extract::Query<PublicWorkQuery>,
) -> impl IntoResponse {
    if !crate::server::rate_limiter::validate_work_id_hex(&work_id_hex) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            "invalid work ID format",
        )
            .into_response();
    }
    if !state.rate_limiter.check_get(addr.ip()) {
        tracing::warn!(target: "xudanu::security", ip = %addr, event = "SECURITY:rate_limited_get", "public API rate limit exceeded");
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "rate limit exceeded",
        )
            .into_response();
    }
    let work_id = match parse_work_id(&work_id_hex) {
        Some(id) => id,
        None => return (axum::http::StatusCode::NOT_FOUND, "work not found").into_response(),
    };
    // FR-155: the translated read is offered only when the reader
    // asked, the tag is well-formed, and a provider is configured.
    // Any failure below falls through to today's exact read — a
    // sidecar being down must never break the public API.
    let target_lang = query
        .lang
        .filter(|l| crate::server::translate::valid_language_tag(l));
    if let Some(target) = target_lang {
        if crate::server::translate::translate_enabled() {
            if let Some(response) =
                public_work_translated(&state, work_id, &work_id_hex, target).await
            {
                return response;
            }
        }
    }
    // FR-83: public reads serve real editions — thaw before the
    // read-lock call (no-op when materialized).
    state.server.with_server(|srv| {
        let _ = srv.ensure_materialized(work_id);
    });

    match state
        .server
        .with_server_ref(|srv| srv.public_work_edition(work_id))
    {
        Ok(json) => (
            [
                (
                    axum::http::header::CONTENT_TYPE,
                    "application/json; charset=utf-8",
                ),
                (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
                (
                    axum::http::header::HeaderName::from_static("x-xudanu-served-by"),
                    "xudanu",
                ),
            ],
            json.to_string(),
        )
            .into_response(),
        Err(_) => (axum::http::StatusCode::NOT_FOUND, "work not found").into_response(),
    }
}

/// FR-155: lazy translated public read. Lock discipline (the FR-86
/// lesson): gather state under short locks, run the provider call in
/// `spawn_blocking` with no server lock held, then re-sign under a
/// short read lock. Returns None on any failure so the caller can
/// serve the untranslated read instead.
async fn public_work_translated(
    state: &SharedState,
    work_id: crate::edition::BeId,
    work_id_hex: &str,
    target_lang: String,
) -> Option<axum::response::Response> {
    let client = crate::server::translate::get_client()?;
    let annotations = state.server.with_server(|srv| {
        let _ = srv.ensure_materialized(work_id);
        srv.public_language_annotations(work_id)
    });
    let (base, spans) = state.server.with_server_ref(|srv| {
        Some((
            srv.public_work_edition(work_id).ok()?,
            srv.edition_text_spans(work_id),
        ))
    })?;
    let original_text = base["text"].as_str().unwrap_or_default().to_string();

    let assembly_target = target_lang.clone();
    let assembly_work_hex = work_id_hex.to_string();
    let assembly_spans = spans;
    let assembly_annotations = annotations;
    let assembly_store = state.renditions.clone();
    let assembled = tokio::task::spawn_blocking(move || {
        // Strongest human rendition for this (work, target), if any:
        // preferred span-by-span over cache, disk, and engine.
        let human = assembly_store
            .as_ref()
            .and_then(|s| s.best_human(&assembly_work_hex, &assembly_target));
        crate::server::translate::assemble_translated_read(
            &original_text,
            &assembly_spans,
            &assembly_annotations,
            &assembly_target,
            client,
            assembly_store.as_ref(),
            human.as_ref(),
        )
    })
    .await
    .ok()?;

    let mut json = base;
    let original_hash = json["content_hash_blake3"].clone();
    let translated_hash = blake3::hash(assembled.text.as_bytes()).to_hex().to_string();
    json["original_content_hash_blake3"] = original_hash;
    json["content_hash_blake3"] = serde_json::json!(translated_hash);
    json["text"] = serde_json::json!(assembled.text);
    json["char_count"] = serde_json::json!(assembled.text.chars().count());
    json["translation"] = assembled.block;
    // The signature binds the served content: re-sign over the
    // translated hash so verification still holds for this body.
    let revision = json["revision"].as_u64().unwrap_or(0);
    let namespace = json["server_namespace_id"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let sig_payload = format!("{}|{}|{}", translated_hash, namespace, revision);
    let sig_hex = state.server.with_server_ref(|srv| {
        srv.sign_data(sig_payload.as_bytes())
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>()
    });
    json["server_signature"] = serde_json::json!(sig_hex);

    Some(
        (
            [
                (
                    axum::http::header::CONTENT_TYPE,
                    "application/json; charset=utf-8",
                ),
                (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
                (
                    axum::http::header::HeaderName::from_static("x-xudanu-served-by"),
                    "xudanu",
                ),
                (
                    axum::http::header::HeaderName::from_static("x-xudanu-translation"),
                    target_lang.as_str(),
                ),
            ],
            json.to_string(),
        )
            .into_response(),
    )
}

#[derive(Debug, serde::Deserialize)]
pub struct IdentityQuery {
    pub q: Option<String>,
}

/// FR-79: public shadow read — /api/public/shadow/{id}. ETag keyed on
/// the BLAKE3 content hash (immutable per revision) so caches and the
/// Stage-2 extension fetch with If-None-Match for free.
async fn public_shadow_handler(
    State(state): State<SharedState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    axum::extract::Path(work_id_hex): axum::extract::Path<String>,
    headers: axum::http::HeaderMap,
) -> axum::response::Response {
    if !crate::server::rate_limiter::validate_work_id_hex(&work_id_hex) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            "invalid work ID format",
        )
            .into_response();
    }
    if !state.rate_limiter.check_get(addr.ip()) {
        tracing::warn!(target: "xudanu::security", ip = %addr, event = "SECURITY:rate_limited_get", "public API rate limit exceeded");
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "rate limit exceeded",
        )
            .into_response();
    }
    let work_id = match parse_work_id(&work_id_hex) {
        Some(id) => id,
        None => return (axum::http::StatusCode::NOT_FOUND, "shadow not found").into_response(),
    };
    // FR-83: the shadow's text is the response — thaw first.
    state.server.with_server(|srv| {
        let _ = srv.ensure_materialized(work_id);
    });

    let json = match state
        .server
        .with_server_ref(|srv| srv.public_shadow(work_id))
    {
        Ok(j) => j,
        Err(_) => return (axum::http::StatusCode::NOT_FOUND, "shadow not found").into_response(),
    };
    let etag = format!("\"{}\"", json["content_hash_blake3"].as_str().unwrap_or(""));

    // If-None-Match against the content hash: a shadow's text is
    // immutable within a revision, so a matching ETag is a free 304.
    if let Some(inm) = headers.get(axum::http::header::IF_NONE_MATCH) {
        if let Ok(inm_str) = inm.to_str() {
            if inm_str.contains(etag.trim_matches('"')) {
                return axum::response::Response::builder()
                    .status(axum::http::StatusCode::NOT_MODIFIED)
                    .header(axum::http::header::ETAG, &etag)
                    .body(axum::body::Body::empty())
                    .unwrap();
            }
        }
    }

    (
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/json; charset=utf-8",
            ),
            (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
            (axum::http::header::ETAG, &etag),
            (axum::http::header::CACHE_CONTROL, "public, max-age=3600"),
            (
                axum::http::header::HeaderName::from_static("x-xudanu-served-by"),
                "xudanu",
            ),
        ],
        json.to_string(),
    )
        .into_response()
}

/// Parse Gold tumbler notation: `shift:d1,d2,...` (negative digits
/// allowed, digits may be empty for zero). `1:5`, `2:7,8`, `0:1`.
fn parse_tumbler_notation(s: &str) -> Option<crate::space::Sequence> {
    let s = s.trim();
    let (shift_s, digits_s) = s.split_once(':')?;
    let shift: i64 = shift_s.trim().parse().ok()?;
    let mut nums: Vec<i64> = Vec::new();
    if !digits_s.trim().is_empty() {
        for d in digits_s.split(',') {
            nums.push(d.trim().parse::<i64>().ok()?);
        }
    }
    Some(crate::space::Sequence::from_numbers_with_shift(nums, shift))
}

/// Format a Sequence back to Gold notation.
fn format_tumbler_notation(seq: &crate::space::Sequence) -> String {
    let digits: Vec<String> = seq.numbers().iter().map(|d| d.to_string()).collect();
    format!("{}:{}", seq.shift(), digits.join(","))
}

#[derive(Debug, serde::Deserialize)]
pub struct TumblerQuery {
    pub a: Option<String>,
    pub b: Option<String>,
}

/// CORS preflight for the overlay marks endpoint. The route is
/// public and CORS-open by spec (FR-79 §2.3); JSON POSTs from
/// browser contexts without host permission preflight first —
/// without this, the OPTIONS 404s and the fetch fails.
async fn cors_preflight_handler() -> impl axum::response::IntoResponse {
    (
        axum::http::StatusCode::NO_CONTENT,
        [
            (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
            (
                axum::http::header::ACCESS_CONTROL_ALLOW_METHODS,
                "POST, OPTIONS",
            ),
            (
                axum::http::header::ACCESS_CONTROL_ALLOW_HEADERS,
                "Content-Type",
            ),
            (axum::http::header::ACCESS_CONTROL_MAX_AGE, "86400"),
        ],
    )
}

/// FR-79 Stage 2 (spec 2.3): POST /api/overlay/marks — the
/// extension's one query. Body: { url, page_text? }. The SERVER
/// resolves mark anchors against the exact page_text the extension
/// extracted (one anchoring implementation), returning char-offset
/// resolutions in that same text. Public, rate-limited (60/min/IP),
/// CORS-open, ETag keyed on shadow hash + link set with a short
/// max-age so the detector+overlay loop stays fresh.
#[derive(Debug, serde::Deserialize)]
pub struct OverlayMarksBody {
    pub url: String,
    pub page_text: Option<String>,
}

async fn overlay_marks_handler(
    State(state): State<SharedState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    axum::Json(body): axum::Json<OverlayMarksBody>,
) -> axum::response::Response {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;

    if !state.rate_limiter.check_overlay(addr.ip()) {
        tracing::warn!(target: "xudanu::security", ip = %addr, event = "SECURITY:rate_limited_overlay", "overlay marks rate limit exceeded");
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
            "rate limit exceeded",
        )
            .into_response();
    }

    let url_trim = body.url.trim().to_string();
    if url_trim.is_empty() || url_trim.len() > 2048 {
        return (
            StatusCode::BAD_REQUEST,
            [(axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
            "url must be 1..=2048 chars",
        )
            .into_response();
    }
    // FR-83: marks resolution reads the shadow's edition — thaw it
    // server-side before the read-lock call (URL-keyed lookup).
    {
        let url_for_thaw = url_trim.clone();
        state
            .server
            .with_server(|srv| srv.prethaw_shadow(&url_for_thaw));
    }
    if let Some(ref pt) = body.page_text {
        // Mirrors web_fetch's cap: text spines are readable text, not
        // payloads. (The default body limit already bounds the JSON
        // envelope; this bounds the field explicitly.)
        if pt.len() > 2 * 1024 * 1024 {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                [(axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
                "page_text exceeds 2 MB",
            )
                .into_response();
        }
    }

    let json = match state
        .server
        .with_server_ref(|srv| srv.overlay_marks(&url_trim, body.page_text.as_deref()))
    {
        Ok(j) => j,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                [(axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
                format!("bad request: {e}"),
            )
                .into_response()
        }
    };

    // ETag over the shadow hash + mark identities + resolutions:
    // changes when links change or the page resolves differently.
    let etag_input = format!(
        "{}|{}",
        json["shadow"]["content_hash_blake3"].as_str().unwrap_or(""),
        json["marks"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|m| {
                        format!(
                            "{}:{}",
                            m["link_id"].as_str().unwrap_or("?"),
                            m["resolution"]
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(",")
            })
            .unwrap_or_default()
    );
    let etag = format!("\"{}\"", blake3::hash(etag_input.as_bytes()).to_hex());

    (
        StatusCode::OK,
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/json; charset=utf-8",
            ),
            (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
            (axum::http::header::ETAG, etag.as_str()),
            // Short: a link created a second ago should appear on the
            // reader's next page view (the detector+overlay loop),
            // but a 30s shared-cache window still absorbs refreshes.
            (axum::http::header::CACHE_CONTROL, "public, max-age=30"),
            (
                axum::http::header::HeaderName::from_static("x-xudanu-served-by"),
                "xudanu",
            ),
        ],
        json.to_string(),
    )
        .into_response()
}

/// Public tumbler arithmetic — /api/public/tumbler/{op}?a=..&b=..
///
/// op ∈ `plus` | `minus` | `vectors`. Pure computation over the space
/// algebra: no store access, no auth, read-only — the same public
/// surface as /api/public/shadow. Exists so the Sequence arithmetic
/// (Gold's Sequence>>plus:/minus:, independently derived here) can be
/// checked against a RUNNING implementation with a single curl:
///
///   curl 'https://host/api/public/tumbler/minus?a=1:5&b=0:1'
///   curl 'https://host/api/public/tumbler/vectors'
///
/// `vectors` runs the oracle set from Roger Gregory's six-
/// implementations comparison (§5.5): the minus: transliteration bug
/// vectors, plus the plus: control, plus the minus/plus round-trip.
async fn tumbler_arith_handler(
    State(state): State<SharedState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    axum::extract::Path(op): axum::extract::Path<String>,
    axum::extract::Query(q): axum::extract::Query<TumblerQuery>,
) -> axum::response::Response {
    if !state.rate_limiter.check_get(addr.ip()) {
        tracing::warn!(target: "xudanu::security", ip = %addr, event = "SECURITY:rate_limited_get", "public API rate limit exceeded");
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "rate limit exceeded",
        )
            .into_response();
    }

    let json = match op.as_str() {
        "plus" | "minus" => {
            let (Some(a_s), Some(b_s)) = (q.a.as_deref(), q.b.as_deref()) else {
                return (
                    axum::http::StatusCode::BAD_REQUEST,
                    "query params a= and b= required (tumbler notation, e.g. a=1:5&b=0:1)",
                )
                    .into_response();
            };
            let (Some(a), Some(b)) = (parse_tumbler_notation(a_s), parse_tumbler_notation(b_s))
            else {
                return (
                    axum::http::StatusCode::BAD_REQUEST,
                    "bad tumbler notation — expected shift:digits, e.g. 1:5 or 2:7,8",
                )
                    .into_response();
            };
            let result = if op == "plus" {
                a.plus(&b)
            } else {
                a.minus(&b)
            };
            serde_json::json!({
                "op": op,
                "a": format_tumbler_notation(&a),
                "b": format_tumbler_notation(&b),
                "result": format_tumbler_notation(&result),
                "roundtrip_minus_plus": if op == "minus" { serde_json::json!(a.minus(&b).plus(&b) == a) } else { serde_json::Value::Null },
            })
        }
        "vectors" => {
            // Oracle set: Gregory, "Six Implementations of Xanadu",
            // §5.5 (September 2026). Buggy values are what the
            // transliterations produced; ours must match `expected`.
            let cases: Vec<(&str, &str, &str, &str)> = vec![
                ("1:5", "0:1", "minus", "0:-1,5"),
                ("2:7,8", "0:1", "minus", "0:-1,0,7,8"),
                ("1:5", "0:1", "plus", "0:1,5"),
            ];
            let mut out = Vec::new();
            let mut all = true;
            for (a_s, b_s, o, expected) in cases {
                let a = parse_tumbler_notation(a_s).unwrap();
                let b = parse_tumbler_notation(b_s).unwrap();
                let r = if o == "plus" { a.plus(&b) } else { a.minus(&b) };
                let got = format_tumbler_notation(&r);
                let m = got == expected;
                all &= m;
                out.push(serde_json::json!({
                    "a": a_s, "b": b_s, "op": o,
                    "result": got,
                    "expected": expected,
                    "match": m,
                }));
            }
            let rt = parse_tumbler_notation("1:5").unwrap();
            let rtb = parse_tumbler_notation("0:1").unwrap();
            let roundtrip = rt.minus(&rtb).plus(&rtb) == rt;
            all &= roundtrip;
            serde_json::json!({
                "vectors": out,
                "roundtrip_minus_plus": roundtrip,
                "all_match": all,
                "source": "jonesd/xudanu space/sequence.rs (commit 42681848, 2026-04-26)",
                "reference": "Gregory, Six Implementations of Xanadu, section 5.5",
            })
        }
        _ => {
            return (
                axum::http::StatusCode::NOT_FOUND,
                "unknown op — use plus, minus, or vectors",
            )
                .into_response();
        }
    };

    (
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/json; charset=utf-8",
            ),
            (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
            (
                axum::http::header::HeaderName::from_static("x-xudanu-served-by"),
                "xudanu",
            ),
        ],
        json.to_string(),
    )
        .into_response()
}

#[derive(Debug, serde::Deserialize)]
pub struct ResolveQuery {
    /// An `xan://` address (or bare tumbler) to resolve to a work.
    pub tumbler: Option<String>,
    /// A work id (hex `0x..` or decimal) to get the canonical `xan://`
    /// address for.
    pub work: Option<String>,
    /// Optional revision qualifier for ?work= lookups (Phase E):
    /// produces a `?rev=N`-qualified address.
    pub rev: Option<u64>,
}

async fn xan_resolve_handler(
    State(state): State<SharedState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    Query(query): Query<ResolveQuery>,
) -> axum::response::Response {
    if !state.rate_limiter.check_get(addr.ip()) {
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "rate limit exceeded",
        )
            .into_response();
    }

    if let Some(uri) = query.tumbler {
        let result = state
            .server
            .with_server_ref(|srv| srv.resolve_xan_address(&uri));
        let body = match result {
            Ok(crate::server::server::XanResolution::Local {
                work_id,
                position,
                title,
                revision,
                latest,
            }) => serde_json::json!({
                "status": "local",
                "work_id": format!("{:04x}", work_id),
                "position": position,
                "title": title,
                "revision": revision,
                "latest": latest,
            }),
            Ok(crate::server::server::XanResolution::Remote {
                server,
                origin_work_id,
                known_peer,
            }) => serde_json::json!({
                "status": "remote",
                "server": server,
                "origin_work_id": origin_work_id,
                "known_peer": known_peer,
            }),
            Ok(crate::server::server::XanResolution::Region {
                prefix,
                name,
                club,
                work_count,
            }) => serde_json::json!({
                "status": "region",
                "prefix": prefix,
                "name": name,
                "club": format!("{:04x}", club),
                "work_count": work_count,
            }),
            Err(e) => {
                return (
                    axum::http::StatusCode::BAD_REQUEST,
                    serde_json::json!({ "error": format!("{:?}", e) }).to_string(),
                )
                    .into_response();
            }
        };
        return (
            [
                (
                    axum::http::header::CONTENT_TYPE,
                    "application/json; charset=utf-8",
                ),
                (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
            ],
            body.to_string(),
        )
            .into_response();
    }

    if let Some(work_str) = query.work {
        let parsed = if let Some(hex) = work_str.strip_prefix("0x") {
            u64::from_str_radix(hex, 16).ok()
        } else {
            work_str.parse::<u64>().ok()
        };
        let address = parsed.and_then(|id| {
            state
                .server
                .with_server_ref(|srv| srv.work_xan_address(id as crate::edition::backend::BeId))
                .map(|base| match query.rev {
                    Some(r) => format!("{}?rev={}", base, r),
                    None => base,
                })
        });
        return match address {
            Some(xan) => (
                [
                    (
                        axum::http::header::CONTENT_TYPE,
                        "application/json; charset=utf-8",
                    ),
                    (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
                ],
                serde_json::json!({
                    "status": "address",
                    "work_id": work_str,
                    "xan": xan,
                })
                .to_string(),
            )
                .into_response(),
            None => (
                axum::http::StatusCode::NOT_FOUND,
                format!("unknown work: {}", work_str),
            )
                .into_response(),
        };
    }

    (
        axum::http::StatusCode::BAD_REQUEST,
        "missing ?tumbler= or ?work= parameter",
    )
        .into_response()
}

async fn bloom_filter_handler(State(state): State<SharedState>) -> axum::response::Response {
    let filter = state.server.with_server_ref(|srv| srv.build_bloom_filter());

    let bits_hex: String = filter
        .bits_as_vec()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect();

    let body = serde_json::json!({
        "bits": bits_hex,
        "num_hashes": filter.num_hashes(),
        "num_bits": filter.num_bits(),
        "item_count": filter.item_count(),
        "timestamp": filter.timestamp(),
    });

    (
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        body.to_string(),
    )
        .into_response()
}

async fn public_identity_handler(
    State(state): State<SharedState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    Query(query): Query<IdentityQuery>,
) -> impl IntoResponse {
    if !state.rate_limiter.check_get(addr.ip()) {
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "rate limit exceeded",
        )
            .into_response();
    }
    let q = query.q.unwrap_or_default();
    let result = state.server.with_server_ref(|srv| {
        let q_lower = q.to_lowercase();
        for (name, &club_id) in &srv.club_names {
            if name.to_lowercase().contains(&q_lower) {
                if let Some(club) = srv.clubs.get(&club_id) {
                    if club.is_personal() {
                        let vk_hex: String = club
                            .encrypted_signing_key()
                            .map(|k| {
                                k.verifying_key
                                    .iter()
                                    .map(|b| format!("{:02x}", b))
                                    .collect()
                            })
                            .unwrap_or_default();
                        return Some(serde_json::json!({
                            "display_name": name,
                            "verifying_key": vk_hex,
                            "club_id": club_id,
                        }));
                    }
                }
            }
        }
        None
    });
    match result {
        Some(identity) => {
            let timestamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let body = serde_json::json!({
                "api_version": 1,
                "implementation": "xudanu",
                "identity": identity,
                "signed": {
                    "timestamp": timestamp,
                },
            });
            // Sign the canonical body (without the signature field) so
            // peers on plain-HTTP links can verify authenticity against
            // the server key registered in their directory.
            let payload = body.to_string();
            let signature = state
                .server
                .with_server_ref(|srv| srv.sign_server_payload(payload.as_bytes()));
            let signed_body = serde_json::json!({
                "api_version": 1,
                "implementation": "xudanu",
                "identity": identity,
                "signed": {
                    "timestamp": timestamp,
                    "sig": signature.iter().map(|b| format!("{:02x}", b)).collect::<String>(),
                },
            });
            (
                [
                    (
                        axum::http::header::CONTENT_TYPE,
                        "application/json; charset=utf-8",
                    ),
                    (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
                ],
                signed_body.to_string(),
            )
                .into_response()
        }
        None => (axum::http::StatusCode::NOT_FOUND, "identity not found").into_response(),
    }
}

async fn introductions_handler(
    State(state): State<SharedState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
) -> impl IntoResponse {
    if !state.rate_limiter.check_get(addr.ip()) {
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "rate limit exceeded",
        )
            .into_response();
    }
    let introductions = state
        .server
        .with_server_ref(|srv| srv.signed_introductions().to_vec());
    let body = serde_json::json!({
        "api_version": 1,
        "implementation": "xudanu",
        "introductions": introductions,
    });
    (
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/json; charset=utf-8",
            ),
            (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        ],
        body.to_string(),
    )
        .into_response()
}

async fn backlink_notify_handler(
    State(state): State<SharedState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: axum::http::HeaderMap,
    body: String,
) -> impl IntoResponse {
    #[derive(serde::Deserialize)]
    struct BacklinkNotify {
        target_work_id: String,
        origin_server_address: String,
        origin_server_name: String,
        origin_work_id: String,
        origin_work_title: String,
        excerpt: String,
        link_type: String,
    }

    if body.len() > 8192 {
        tracing::warn!(target: "xudanu::security", ip = %addr, event = "SECURITY:oversized_backlink", "backlink notify body too large: {} bytes", body.len());
        return (axum::http::StatusCode::PAYLOAD_TOO_LARGE, "body too large").into_response();
    }

    let notify: BacklinkNotify = match serde_json::from_str(&body) {
        Ok(n) => n,
        Err(e) => {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                format!("invalid JSON: {}", e),
            )
                .into_response()
        }
    };

    if !crate::server::rate_limiter::validate_work_id_hex(&notify.target_work_id) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            "invalid target_work_id format",
        )
            .into_response();
    }
    if !crate::server::rate_limiter::validate_work_id_hex(&notify.origin_work_id) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            "invalid origin_work_id format",
        )
            .into_response();
    }

    // Sender authenticity (FR-40 hardening): the notify MUST be
    // signed by the claimed origin's Ed25519 key. Verification is
    // two-step — (1) signature over the raw body, (2) the claimed
    // key matches the one the origin server publishes in its
    // /.well-known/xudanu-server.json (cached). Without step 2 an
    // attacker could self-generate a key and sign forgeries "from"
    // any server they name.
    let origin_key = headers
        .get("x-xudanu-origin-key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let origin_sig = headers
        .get("x-xudanu-signature")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if origin_key.is_empty() || origin_sig.is_empty() {
        tracing::warn!(target: "xudanu::security", ip = %addr, event = "SECURITY:unsigned_backlink", "backlink notify without signature headers — rejected");
        return (
            axum::http::StatusCode::UNAUTHORIZED,
            "unsigned backlink notification rejected (sender must sign: X-Xudanu-Origin-Key / X-Xudanu-Signature)",
        )
            .into_response();
    }
    if !crate::server::federation::verify_hex_sig(&origin_key, &body, &origin_sig) {
        tracing::warn!(target: "xudanu::security", ip = %addr, event = "SECURITY:bad_backlink_signature", "backlink notify signature invalid");
        return (
            axum::http::StatusCode::UNAUTHORIZED,
            "backlink signature invalid",
        )
            .into_response();
    }
    let claimed_origin = notify.origin_server_address.trim().to_string();
    if claimed_origin.is_empty() {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            "origin_server_address required for signed notifications",
        )
            .into_response();
    }
    // Trust-ladder symmetry: when the claimed origin is a DIRECTORY
    // peer, the ADD-TIME PIN is the anchor — the signature key must
    // BE the pinned key. No .well-known fetch needed (MITM-proof:
    // no network trust at all); a mismatch is rotation outside the
    // ceremony or substitution — loud 403.
    let pin = state
        .server
        .with_server_ref(|srv| srv.directory_anchor_for_origin(&claimed_origin));
    if let Some(pin) = pin {
        if origin_key != pin {
            tracing::warn!(
                target: "xudanu::security",
                ip = %addr,
                origin = %claimed_origin,
                event = "SECURITY:backlink_pin_mismatch",
                "notify key does not match the directory pin for this origin — rejecting"
            );
            return (
                axum::http::StatusCode::FORBIDDEN,
                "origin key does not match the directory pin for this origin (rotation requires re-pinning or a published rotation proof)",
            )
                .into_response();
        }
        state
            .server
            .with_server(|srv| srv.record_backlink_origin_key(&claimed_origin, &origin_key));
        // Pin-anchored: proceed to store the backlink.
    } else {
        let cached_key = state
            .server
            .with_server_ref(|srv| srv.backlink_origin_key_cached(&claimed_origin));
        let published_key = match cached_key {
            Some(k) => Some(k),
            None => {
                let base = if claimed_origin.starts_with("http") {
                    claimed_origin.clone()
                } else {
                    format!("http://{}", claimed_origin)
                };
                // SSRF pre-check (CodeQL #538): this endpoint is
                // unauthenticated and the origin address is
                // attacker-choosable — a self-generated key signs a
                // notify naming any target. Refuse private/loopback
                // targets before the .well-known fetch (the fetch
                // layer re-checks every resolved address; this is
                // the fail-fast, auditable gate in front of it).
                // Strict form + per-server opt-in: the guard keys
                // off the server's own configuration
                // (`--allow-loopback` couples it to the ambient
                // global at startup), so the decision is
                // deterministic per deployment instead of rereading
                // process-global state at request time.
                let loopback_ok = state
                    .server
                    .with_server_ref(|srv| srv.allow_loopback_cross_server);
                if !loopback_ok && crate::server::server::is_ssrf_address_strict(&base) {
                    tracing::warn!(target: "xudanu::security", ip = %addr, origin = %claimed_origin, event = "SECURITY:ssrf_blocked", "backlink origin .well-known fetch blocked: private/loopback target");
                    return (
                        axum::http::StatusCode::FORBIDDEN,
                        "origin address rejected (private/loopback fetch targets are not allowed)",
                    )
                        .into_response();
                }
                let wk_url = format!(
                    "{}/.well-known/xudanu-server.json",
                    base.trim_end_matches('/')
                );
                let fetch = {
                    let url = wk_url.clone();
                    tokio::task::spawn_blocking(move || {
                        crate::server::server::http_get_json(&url, 4)
                    })
                    .await
                };
                match fetch {
                    Ok(Ok(json_text)) => {
                        match serde_json::from_str::<serde_json::Value>(&json_text) {
                            Ok(v) => v
                                .get("server_id")
                                .and_then(|s| s.as_str())
                                .map(|s| s.to_string()),
                            Err(e) => {
                                tracing::warn!(
                                    target: "xudanu::security",
                                    origin = %claimed_origin,
                                    "backlink origin .well-known parse failed: {}",
                                    e
                                );
                                None
                            }
                        }
                    }
                    Ok(Err(e)) => {
                        tracing::warn!(
                            "backlink origin .well-known fetch failed: {} (url={})",
                            e,
                            wk_url
                        );
                        tracing::warn!(
                            target: "xudanu::security",
                            origin = %claimed_origin,
                            url = %wk_url,
                            "backlink origin .well-known fetch failed: {}",
                            e
                        );
                        None
                    }
                    Err(e) => {
                        tracing::warn!(
                            target: "xudanu::security",
                            origin = %claimed_origin,
                            "backlink origin .well-known task failed: {:?}",
                            e
                        );
                        None
                    }
                }
            }
        };
        match published_key {
            Some(ref pk) if pk == &origin_key => {
                state.server.with_server(|srv| {
                    srv.record_backlink_origin_key(&claimed_origin, &origin_key)
                });
            }
            Some(_) => {
                tracing::warn!(target: "xudanu::security", ip = %addr, origin = %claimed_origin, event = "SECURITY:backlink_key_mismatch", "backlink key does not match origin's published key");
                return (
                    axum::http::StatusCode::FORBIDDEN,
                    "origin key mismatch (claimed key is not the one the origin server publishes)",
                )
                    .into_response();
            }
            None => {
                return (
                    axum::http::StatusCode::BAD_GATEWAY,
                    "could not fetch origin server identity (.well-known) to verify signature",
                )
                    .into_response();
            }
        }
    } // end unanchored-origin path

    let server_id = if notify.origin_server_address.is_empty() {
        notify.origin_server_name.clone()
    } else {
        notify.origin_server_address.clone()
    };

    let (ip_ok, srv_ok) = state.rate_limiter.check_notify(addr.ip(), &server_id);
    if !ip_ok {
        tracing::warn!(target: "xudanu::security", ip = %addr, event = "SECURITY:backlink_rate_ip", "backlink rate limit (IP) exceeded from {}", addr);
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "rate limit: too many backlinks from this IP",
        )
            .into_response();
    }
    if !srv_ok {
        tracing::warn!(target: "xudanu::security", ip = %addr, server = %server_id, event = "SECURITY:backlink_rate_server", "backlink rate limit (server) exceeded for {}", server_id);
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "rate limit: too many backlinks from this server",
        )
            .into_response();
    }

    let work_id = match parse_work_id(&notify.target_work_id) {
        Some(id) => id,
        None => {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                "invalid target_work_id",
            )
                .into_response()
        }
    };

    if !state
        .server
        .with_server_ref(|srv| srv.works.contains_key(&work_id))
    {
        return (axum::http::StatusCode::NOT_FOUND, "work not found").into_response();
    }

    let entry = crate::server::CrossServerBacklink {
        target_work_id: work_id,
        origin_server_address: notify.origin_server_address,
        origin_server_name: notify.origin_server_name,
        origin_work_id: notify.origin_work_id,
        origin_work_title: notify.origin_work_title,
        excerpt: notify.excerpt.chars().take(200).collect(),
        link_type: notify.link_type,
        received_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    };

    state
        .server
        .with_server(|srv| srv.receive_cross_server_backlink(entry));

    tracing::info!(
        target: "xudanu::security",
        ip = %addr,
        origin = %server_id,
        work = %work_id,
        event = "CROSS_SERVER:backlink_received",
        "Received cross-server backlink notification"
    );

    if state.dev_mode {
        axum::response::Response::builder()
            .status(axum::http::StatusCode::OK)
            .header(axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(axum::body::Body::from("ok"))
            .unwrap_or_else(|_| (axum::http::StatusCode::OK, "ok").into_response())
    } else {
        (axum::http::StatusCode::OK, "ok").into_response()
    }
}

async fn public_work_range_handler(
    State(state): State<SharedState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    axum::extract::Path((work_id_hex, start, end)): axum::extract::Path<(String, usize, usize)>,
) -> impl IntoResponse {
    if !crate::server::rate_limiter::validate_work_id_hex(&work_id_hex) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            "invalid work ID format",
        )
            .into_response();
    }
    if !state.rate_limiter.check_get(addr.ip()) {
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "rate limit exceeded",
        )
            .into_response();
    }
    if end > start + 1_000_000 {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            "range too large (max 1M chars)",
        )
            .into_response();
    }
    let work_id = match parse_work_id(&work_id_hex) {
        Some(id) => id,
        None => return (axum::http::StatusCode::NOT_FOUND, "work not found").into_response(),
    };
    // FR-83: the range serves edition text — thaw first.
    state.server.with_server(|srv| {
        let _ = srv.ensure_materialized(work_id);
    });

    match state
        .server
        .with_server_ref(|srv| srv.public_work_range(work_id, start, end))
    {
        Ok(json) => (
            [
                (
                    axum::http::header::CONTENT_TYPE,
                    "application/json; charset=utf-8",
                ),
                (axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
            ],
            json.to_string(),
        )
            .into_response(),
        Err(_) => (axum::http::StatusCode::NOT_FOUND, "work not found").into_response(),
    }
}

fn parse_work_id(hex: &str) -> Option<u64> {
    let clean = hex.trim_start_matches("0x");
    u64::from_str_radix(clean, 16).ok()
}

async fn csrf_token_handler(State(state): State<SharedState>) -> impl IntoResponse {
    if !state.csrf_enabled {
        // 200 + null token so clients (and browser consoles) see "disabled"
        // as a normal state rather than a 404 on every page load.
        return axum::Json(serde_json::json!({ "csrf_token": null })).into_response();
    }
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let token = hex_encode(&bytes);
    let mut tokens = state.csrf_tokens.lock().unwrap_or_else(|e| e.into_inner());
    tokens.insert(token.clone());
    while tokens.len() > MAX_CSRF_TOKENS {
        let stale = tokens.iter().next().cloned();
        if let Some(t) = stale {
            tokens.remove(&t);
        } else {
            break;
        }
    }
    drop(tokens);

    let body = serde_json::json!({"csrf_token": token});
    (
        [
            (axum::http::header::CONTENT_TYPE, "application/json"),
            (
                axum::http::header::SET_COOKIE,
                format!("xudanu_csrf={}; HttpOnly; SameSite=Strict; Path=/", token).as_str(),
            ),
        ],
        serde_json::to_string(&body).unwrap_or_default(),
    )
        .into_response()
}

#[derive(serde::Deserialize)]
struct LoginRequest {
    club_name: String,
    password: String,
}

async fn auth_login_handler(
    State(state): State<SharedState>,
    axum::Json(body): axum::Json<LoginRequest>,
) -> impl IntoResponse {
    let result: Option<(u64, String, Option<Vec<u8>>)> = state.server.with_server(|srv| {
        let sid = srv.connect();
        let auth_result = (|| -> Option<(u64, String, Option<Vec<u8>>)> {
            srv.login_public(sid).ok()?;
            let club_id = srv.club_id_by_name(&body.club_name)?;
            srv.login(sid, club_id).ok()?;
            use crate::server::lock::LockCredential;
            srv.authenticate_with_pending(
                sid,
                &LockCredential::Password(body.password.as_bytes().to_vec()),
            )
            .ok()?;
            let display_name = srv.club_name_by_id(club_id)?.to_string();
            let signing_key_bytes = srv.session_signing_key_bytes(sid);
            Some((club_id, display_name, signing_key_bytes))
        })();
        let _ = srv.disconnect(sid);
        auth_result
    });

    let (club_id, display_name, signing_key_bytes) = match result {
        Some(v) => v,
        None => {
            return (
                axum::http::StatusCode::UNAUTHORIZED,
                [("content-type", "application/json")],
                r#"{"error":"invalid credentials"}"#,
            )
                .into_response();
        }
    };

    let session_token = state.oauth_state.create_session(
        "password".to_string(),
        club_id.to_string(),
        club_id,
        display_name,
        signing_key_bytes,
    );

    let cookie = format!(
        "xudanu_session={}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000",
        session_token
    );

    (
        axum::http::StatusCode::OK,
        [
            (axum::http::header::SET_COOKIE, cookie),
            (
                axum::http::header::CONTENT_TYPE,
                "application/json".to_string(),
            ),
        ],
        format!(r#"{{"ok":true,"club_id":{}}}"#, club_id),
    )
        .into_response()
}

async fn auth_logout_handler(
    State(state): State<SharedState>,
    headers: axum::http::HeaderMap,
) -> impl IntoResponse {
    if let Some(cookie_header) = headers.get(axum::http::header::COOKIE) {
        if let Ok(cookies) = cookie_header.to_str() {
            if let Some(token) = cookies
                .split(';')
                .find_map(|c| c.trim().strip_prefix("xudanu_session="))
            {
                state.oauth_state.destroy_session(token);
            }
        }
    }
    let cookie = "xudanu_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0";
    (
        axum::http::StatusCode::OK,
        [(axum::http::header::SET_COOKIE, cookie.to_string())],
        r#"{"ok":true}"#,
    )
        .into_response()
}

// === Email verification (account verification, FR-2) ===

#[derive(serde::Deserialize)]
struct SignupRequest {
    display_name: String,
    email: String,
    password: String,
}

#[derive(serde::Deserialize)]
struct ResendRequest {
    email: String,
}

#[derive(serde::Deserialize)]
struct VerifyParams {
    token: Option<String>,
}

fn is_valid_email(e: &str) -> bool {
    let parts: Vec<&str> = e.split('@').collect();
    parts.len() == 2 && !parts[0].is_empty() && parts[1].contains('.')
}

fn html_page(title: &str, body: &str) -> axum::response::Response {
    let html = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title}</title></head>\
         <body style=\"font-family:sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem\">\
         <h1>{title}</h1><p>{body}</p></body></html>"
    );
    (
        [(
            axum::http::header::CONTENT_TYPE,
            "text/html; charset=utf-8".to_string(),
        )],
        html,
    )
        .into_response()
}

/// POST /signup — create an unverified personal club and send a verification link.
async fn signup_handler(
    State(state): State<SharedState>,
    axum::Json(body): axum::Json<SignupRequest>,
) -> axum::response::Response {
    let email = body.email.trim().to_lowercase();
    let display_name = body.display_name.trim().to_string();
    if display_name.is_empty() {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            [("content-type", "application/json")],
            r#"{"error":"display name required"}"#,
        )
            .into_response();
    }
    if !is_valid_email(&email) {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            [("content-type", "application/json")],
            r#"{"error":"invalid email"}"#,
        )
            .into_response();
    }
    if body.password.len() < 10 {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            [("content-type", "application/json")],
            r#"{"error":"password must be at least 10 characters"}"#,
        )
            .into_response();
    }

    let pw = body.password.clone();
    let created = state
        .server
        .with_server(|srv| -> Option<crate::edition::BeId> {
            let sid = srv.connect();
            srv.login_public(sid).ok()?;
            let phc = crate::crypto::password::hash_password(pw.as_bytes()).ok()?;
            let club_id = srv
                .create_personal_club(
                    sid,
                    display_name.clone(),
                    Some(crate::server::club::Credential::Password { phc_hash: phc }),
                    Some(pw.as_bytes().to_vec()),
                )
                .ok()?;
            srv.club_set_email(sid, club_id, Some(email.clone())).ok()?;
            let _ = srv.disconnect(sid);
            Some(club_id)
        });

    let club_id = match created {
        Some(id) => id,
        None => {
            return (
                axum::http::StatusCode::CONFLICT,
                [("content-type", "application/json")],
                r#"{"error":"signup failed (name or email may be taken)"}"#,
            )
                .into_response();
        }
    };

    let token = state.verification.issue(club_id, &email);
    state.verification.send_verification(&email, &token);
    (
        axum::http::StatusCode::OK,
        [("content-type", "application/json")],
        format!(r#"{{"ok":true,"club_id":{}}}"#, club_id),
    )
        .into_response()
}

/// GET /verify?token=... — redeem the token and mark the club verified.
async fn verify_handler(
    State(state): State<SharedState>,
    axum::extract::Query(params): axum::extract::Query<VerifyParams>,
) -> axum::response::Response {
    let token = params.token.unwrap_or_default();
    match state.verification.redeem(&token) {
        Some((club_id, _email)) => {
            let _ = state
                .server
                .with_server(|srv| srv.mark_club_verified(club_id));
            html_page(
                "Email verified",
                "Your email is verified. You can close this tab and sign in to start editing.",
            )
        }
        None => html_page(
            "Verification failed",
            "This link is invalid, expired, or already used.",
        ),
    }
}

/// POST /resend-verification — re-issue a verification link for an email.
/// Returns ok regardless of whether the email exists (do not leak account existence).
async fn resend_verification_handler(
    State(state): State<SharedState>,
    axum::Json(body): axum::Json<ResendRequest>,
) -> axum::response::Response {
    let email = body.email.trim().to_lowercase();
    let club_id = state
        .server
        .with_server(|srv| srv.find_club_by_email(&email));
    if let Some(id) = club_id {
        let token = state.verification.issue(id, &email);
        state.verification.send_verification(&email, &token);
    }
    (
        axum::http::StatusCode::OK,
        [("content-type", "application/json")],
        r#"{"ok":true}"#,
    )
        .into_response()
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

async fn serve_index_html(state: &SharedState) -> axum::response::Response {
    let html = match &state.static_dir {
        Some(dir) => match tokio::fs::read_to_string(dir.join("index.html")).await {
            Ok(content) => content,
            Err(_) => EMBEDDED_INDEX_HTML.to_owned(),
        },
        None => EMBEDDED_INDEX_HTML.to_owned(),
    };
    (
        [
            (axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (axum::http::header::CACHE_CONTROL, "no-cache"),
        ],
        html,
    )
        .into_response()
}

/// Cache policy for static responses. Content-hashed build outputs
/// (vite's assets/) are immutable by construction and may cache hard;
/// everything else — HTML shells, vendored libs, the well-known
/// document — must revalidate. With no stated policy browsers
/// improvise: observed in production 2026-11-22, Safari pinned a
/// months-old server_version (and its search bloom) from
/// /.well-known/xanadu-server.json across reloads.
fn cache_control_for(path: &str) -> &'static str {
    if path.starts_with("assets/") || path.contains("/assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    }
}

async fn static_fallback_handler(
    axum::extract::OriginalUri(uri): axum::extract::OriginalUri,
    State(state): State<SharedState>,
) -> impl IntoResponse {
    // v1.18.1 classic-first landing: when the static tree carries the
    // classic client, "/" welcomes readers in the Xanadu posture and
    // the workspace shell lives at /workspace. Legacy workspace deep
    // links (/?work=0x<hex>) translate to classic hashes (#w<decimal>).
    // Embedded-app deployments (no static dir) keep the old behavior.
    let path = uri.path().trim_start_matches('/');
    let dir = match &state.static_dir {
        Some(d) => d.clone(),
        None => {
            if std::path::Path::new(path).extension().is_some() {
                return axum::http::StatusCode::NOT_FOUND.into_response();
            }
            return serve_index_html(&state).await;
        }
    };
    let has_classic = tokio::fs::metadata(dir.join("classic").join("index.html"))
        .await
        .is_ok();
    if path.is_empty() {
        if has_classic {
            if let Some(dest) = legacy_work_link(uri.query()) {
                return axum::response::Redirect::temporary(&dest).into_response();
            }
            return axum::response::Redirect::temporary("/classic/").into_response();
        }
        return serve_index_html(&state).await;
    }
    if has_classic && (path == "workspace" || path == "workspace/") {
        return serve_index_html(&state).await;
    }
    // Directory requests with a trailing slash serve that directory's
    // index.html (e.g. /classic/) instead of falling through to the
    // workspace SPA shell.
    if path.ends_with('/') {
        let index = dir.join(format!("{}index.html", path));
        if index.starts_with(&dir) {
            if let Ok(bytes) = tokio::fs::read(&index).await {
                let mime = mime_guess::from_path(&index).first_or_octet_stream();
                return (
                    [
                        (axum::http::header::CONTENT_TYPE, mime.to_string()),
                        (axum::http::header::CACHE_CONTROL, "no-cache".to_string()),
                    ],
                    bytes,
                )
                    .into_response();
            }
        }
    }
    let file_path = dir.join(path);
    if !file_path.starts_with(&dir) {
        return axum::http::StatusCode::FORBIDDEN.into_response();
    }
    match tokio::fs::read(&file_path).await {
        Ok(bytes) => {
            let mime = mime_guess::from_path(&file_path).first_or_octet_stream();
            (
                [
                    (axum::http::header::CONTENT_TYPE, mime.to_string()),
                    (
                        axum::http::header::CACHE_CONTROL,
                        cache_control_for(path).to_string(),
                    ),
                ],
                bytes,
            )
                .into_response()
        }
        // No physical file: extensionless paths are SPA deep links;
        // asset-like misses 404.
        Err(_) => {
            if std::path::Path::new(path).extension().is_some() {
                axum::http::StatusCode::NOT_FOUND.into_response()
            } else {
                serve_index_html(&state).await
            }
        }
    }
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    State(state): State<SharedState>,
    headers: axum::http::HeaderMap,
) -> impl IntoResponse {
    {
        let ua = headers
            .get("user-agent")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        tracing::info!(
            target: "xudanu::server",
            remote_addr = %addr,
            user_agent = %ua,
            "WebSocket connect"
        );
    }
    if let Some(ref allowed) = state.allowed_origins {
        let origin = headers
            .get("origin")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        let is_allowed = allowed.iter().any(|a| a == "*" || a == origin);
        if !is_allowed {
            tracing::warn!(
                target: "xudanu::security",
                origin = origin,
                remote_addr = %addr,
                event = "SECURITY:ws_origin_rejected",
                "WebSocket origin rejected"
            );
            return (axum::http::StatusCode::FORBIDDEN, "Origin not allowed").into_response();
        }
    }

    if state.csrf_enabled {
        if let Some(ref token) = query.csrf_token {
            let cookie_token = headers
                .get(axum::http::header::COOKIE)
                .and_then(|v| v.to_str().ok())
                .and_then(|cookies| {
                    cookies
                        .split(';')
                        .find_map(|c| c.trim().strip_prefix("xudanu_csrf="))
                });
            if let Some(cookie_val) = cookie_token {
                if cookie_val != token.as_str() {
                    tracing::warn!(
                        target: "xudanu::security",
                        remote_addr = %addr,
                        event = "SECURITY:ws_csrf_cookie_mismatch",
                        "WebSocket CSRF cookie mismatch (stale cookie or proxy) — relying on token-set check"
                    );
                }
            }
            let valid = {
                let mut tokens = state.csrf_tokens.lock().unwrap_or_else(|e| e.into_inner());
                tokens.remove(token)
            };
            if !valid {
                tracing::warn!(
                    target: "xudanu::security",
                    remote_addr = %addr,
                    event = "SECURITY:ws_csrf_invalid",
                    "WebSocket CSRF token invalid"
                );
                return (axum::http::StatusCode::FORBIDDEN, "Invalid CSRF token").into_response();
            }
        } else {
            return (axum::http::StatusCode::FORBIDDEN, "CSRF token required").into_response();
        }
    }

    let format = query.format.as_deref().unwrap_or("binary").to_string();
    let client_version = query.version.unwrap_or(PROTOCOL_VERSION);
    let auto_login_public = query.login.as_deref() == Some("public");

    let bearer_token = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(|s| s.to_string());
    let auth_token = query.token.or(bearer_token);

    let oauth_club = if let Some(ref token) = auth_token {
        state.oauth_state.validate_session(token)
    } else {
        headers
            .get(axum::http::header::COOKIE)
            .and_then(|v| v.to_str().ok())
            .and_then(|cookies| {
                cookies
                    .split(';')
                    .find_map(|c| c.trim().strip_prefix("xudanu_session="))
            })
            .and_then(|token| state.oauth_state.validate_session(token))
    };
    ws.max_frame_size(16 * 1024 * 1024)
        .max_message_size(64 * 1024 * 1024)
        .on_upgrade(move |socket| {
            handle_socket(
                socket,
                state,
                format,
                Some(addr),
                client_version,
                oauth_club,
                auto_login_public,
            )
        })
        .into_response()
}

fn safe_content_type(mime: &str) -> axum::http::HeaderValue {
    mime.parse()
        .unwrap_or_else(|_| "application/octet-stream".parse().unwrap())
}

async fn blob_get_handler(
    axum::extract::Path(hash_str): axum::extract::Path<String>,
    State(state): State<SharedState>,
) -> axum::response::Response {
    let hash_u64 = hash_str
        .parse::<u64>()
        .or_else(|_| u64::from_str_radix(&hash_str, 16))
        .unwrap_or(0);
    if hash_u64 == 0 {
        return axum::http::StatusCode::BAD_REQUEST.into_response();
    }

    let path_info: Option<(std::path::PathBuf, String)> =
        state
            .server
            .with_server_ref(|srv| match srv.blob_content_path(hash_u64) {
                Ok((path, mime, _hash)) => Some((path, mime)),
                Err(_) => None,
            });

    match path_info {
        Some((path, mime)) => {
            let bytes = tokio::task::spawn_blocking(move || std::fs::read(&path)).await;
            match bytes {
                Ok(Ok(data)) => (
                    [(axum::http::header::CONTENT_TYPE, safe_content_type(&mime))],
                    data,
                )
                    .into_response(),
                _ => axum::http::StatusCode::NOT_FOUND.into_response(),
            }
        }
        None => {
            let mime_and_data = state.server.with_server_ref(|srv| {
                let mime = srv.blob_info(hash_u64).ok()?.mime_type.clone();
                srv.blob_get(hash_u64).ok().map(|d| (mime, d))
            });
            match mime_and_data {
                Some((mime, data)) => (
                    [(axum::http::header::CONTENT_TYPE, safe_content_type(&mime))],
                    data,
                )
                    .into_response(),
                None => axum::http::StatusCode::NOT_FOUND.into_response(),
            }
        }
    }
}

async fn blob_preview_handler(
    axum::extract::Path(hash_str): axum::extract::Path<String>,
    State(state): State<SharedState>,
) -> axum::response::Response {
    let hash_u64 = hash_str
        .parse::<u64>()
        .or_else(|_| u64::from_str_radix(&hash_str, 16))
        .unwrap_or(0);
    if hash_u64 == 0 {
        return axum::http::StatusCode::BAD_REQUEST.into_response();
    }

    let path_info: Option<(std::path::PathBuf, String)> =
        state
            .server
            .with_server_ref(|srv| match srv.blob_preview_path(hash_u64) {
                Ok((path, mime)) => Some((path, mime)),
                Err(_) => None,
            });

    match path_info {
        Some((path, mime)) => {
            let bytes = tokio::task::spawn_blocking(move || std::fs::read(&path)).await;
            match bytes {
                Ok(Ok(data)) => (
                    [(axum::http::header::CONTENT_TYPE, safe_content_type(&mime))],
                    data,
                )
                    .into_response(),
                _ => axum::http::StatusCode::NOT_FOUND.into_response(),
            }
        }
        None => {
            let mime_and_data = state.server.with_server_ref(|srv| {
                let mime = srv.blob_info(hash_u64).ok()?.mime_type.clone();
                srv.blob_preview(hash_u64).ok().flatten().map(|d| (mime, d))
            });
            match mime_and_data {
                Some((mime, data)) => (
                    [(axum::http::header::CONTENT_TYPE, safe_content_type(&mime))],
                    data,
                )
                    .into_response(),
                None => axum::http::StatusCode::NOT_FOUND.into_response(),
            }
        }
    }
}

async fn perform_handshake(
    _codec: &Box<dyn WireCodec>,
    ws_sender: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    _ws_receiver: &mut futures_util::stream::SplitStream<WebSocket>,
    client_version: u8,
    is_text: bool,
) -> Option<u8> {
    let hs_resp = HandshakeResponse::accepted(client_version);
    if client_version < MIN_SUPPORTED_VERSION || client_version > PROTOCOL_VERSION {
        let msg = if is_text {
            Message::Text(
                serde_json::to_string(&serde_json::json!({
                    "type": "error",
                    "code": "unsupported_version",
                    "message": format!("client version {} not in [{}, {}]", client_version, MIN_SUPPORTED_VERSION, PROTOCOL_VERSION)
                })).unwrap().into()
            )
        } else {
            Message::Binary(axum::body::Bytes::new())
        };
        let _ = ws_sender.send(msg).await;
        return None;
    }

    let negotiated = hs_resp.negotiated_version;
    let resp_bytes = if is_text {
        serde_json::to_vec(&serde_json::json!({
            "type": "handshake",
            "v": negotiated,
            "payload": {
                "server_version": hs_resp.server_version,
                "negotiated_version": hs_resp.negotiated_version,
                "server_id": hs_resp.server_id,
                "server_capabilities": hs_resp.server_capabilities,
            }
        }))
        .unwrap()
    } else {
        let mut buf = vec![
            PROTOCOL_VERSION,
            MessageType::Handshake.as_byte(),
            0x00,
            0x00,
        ];
        let payload = serde_json::to_vec(&hs_resp).unwrap();
        super::varint::encode_varint(payload.len() as u64, &mut buf);
        buf.extend_from_slice(&payload);
        buf
    };

    let msg = if is_text {
        Message::Text(String::from_utf8_lossy(&resp_bytes).into_owned().into())
    } else {
        Message::Binary(resp_bytes.into())
    };
    if ws_sender.send(msg).await.is_err() {
        return None;
    }

    Some(negotiated)
}

async fn handle_socket(
    socket: WebSocket,
    state: SharedState,
    format: String,
    remote_addr: Option<SocketAddr>,
    client_version: u8,
    oauth_club: Option<(u64, String, Option<Vec<u8>>)>,
    auto_login_public: bool,
) {
    let is_text = format == "json";
    let codec: Box<dyn WireCodec> = if is_text {
        Box::new(JsonCodec)
    } else {
        Box::new(BinaryCodec)
    };

    {
        let accepting = state
            .server
            .with_server_ref(|srv| srv.admin_is_accepting_connections());
        if !accepting {
            let (mut sender, _) = socket.split();
            let msg = if is_text {
                Message::Text(r#"{"type":"error","code":"not_accepting_connections"}"#.into())
            } else {
                Message::Binary(axum::body::Bytes::new())
            };
            let _ = sender.send(msg).await;
            return;
        }
    }

    let (mut ws_sender, mut ws_receiver) = socket.split();

    let negotiated = perform_handshake(
        &codec,
        &mut ws_sender,
        &mut ws_receiver,
        client_version,
        is_text,
    )
    .await;
    if negotiated.is_none() {
        return;
    }

    let too_many = {
        let sec = state.security.lock().unwrap_or_else(|e| e.into_inner());
        sec.active_sessions_for_ip(remote_addr) >= 50
    };
    if too_many {
        tracing::warn!(
            "Rejecting connection from {}: too many sessions",
            remote_addr.map(|a| a.to_string()).unwrap_or_default()
        );
        let _ = ws_sender.send(Message::Close(None)).await;
        return;
    }

    let session_id = state.server.with_server(|srv| srv.connect());

    if let Some((club_id, _display_name, signing_key_bytes)) = oauth_club {
        state.server.with_server(|srv| {
            if let Err(e) =
                srv.authenticate_session_from_oauth(session_id, club_id, signing_key_bytes)
            {
                tracing::warn!(
                    target: "xudanu::security",
                    club_id = club_id,
                    error = %e,
                    event = "OAUTH:ws_auto_auth_failed",
                    "Failed to auto-authenticate WS session from OAuth cookie"
                );
            }
        });
    }

    if auto_login_public {
        state.server.with_server(|srv| {
            let _ = srv.login_public(session_id);
        });
    }

    {
        let mut sec = state.security.lock().unwrap_or_else(|e| e.into_inner());
        sec.on_session_opened(
            session_id,
            remote_addr,
            format!(
                "session opened from {}",
                remote_addr.map(|a| a.to_string()).unwrap_or_default()
            ),
        );
    }

    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let (event_tx, mut event_rx) = mpsc::unbounded_channel::<EventMessage>();

    state.register_session_sender(session_id, event_tx.clone());
    let state_cleanup = state.clone();
    let session_id_cleanup = session_id;

    let out_tx_clone = out_tx.clone();
    let is_text_writer = is_text;
    let writer_task = tokio::spawn(async move {
        loop {
            tokio::select! {
                biased;

                Some(bytes) = out_rx.recv() => {
                    let msg = if is_text_writer {
                        Message::Text(String::from_utf8_lossy(&bytes).into_owned().into())
                    } else {
                        Message::Binary(bytes.into())
                    };
                    if ws_sender.send(msg).await.is_err() {
                        break;
                    }
                }
                Some(ev) = event_rx.recv() => {
                    let event_codec: Box<dyn WireCodec> = if is_text_writer {
                        Box::new(JsonCodec)
                    } else {
                        Box::new(BinaryCodec)
                    };
                    let wire_event = WireEvent {
                        subscription_id: ev.subscription_id,
                        event: ev.event,
                    };
                    match event_codec.encode_event(&wire_event) {
                        Ok(bytes) => {
                            let msg = if is_text_writer {
                                Message::Text(String::from_utf8_lossy(&bytes).into_owned().into())
                            } else {
                                Message::Binary(bytes.into())
                            };
                            if ws_sender.send(msg).await.is_err() {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
                else => break,
            }
        }
    });

    let mut subscriptions: HashMap<u16, (DetectorType, BeId)> = HashMap::new();
    let mut content_subscriptions: HashMap<
        u16,
        (
            crate::edition::RecorderId,
            BeId,
            Vec<crate::edition::RangeElement>,
        ),
    > = HashMap::new();
    let mut fossil_to_sub: HashMap<crate::edition::RecorderId, u16> = HashMap::new();

    let drain_fn = |fossil_to_sub: &HashMap<crate::edition::RecorderId, u16>,
                    out_tx: &mpsc::UnboundedSender<Vec<u8>>,
                    is_text_writer: bool| {
        if fossil_to_sub.is_empty() {
            return;
        }
        let has_pending = state
            .server
            .try_with_server_ref(|srv| srv.has_pending_content_notifications())
            .unwrap_or(false);
        if !has_pending {
            return;
        }
        let my_fossils: std::collections::HashSet<_> = fossil_to_sub.keys().copied().collect();
        let notifications = state
            .server
            .with_server(|srv| srv.drain_content_notifications_for(&my_fossils));
        if notifications.is_empty() {
            return;
        }
        let event_codec: Box<dyn WireCodec> = if is_text_writer {
            Box::new(JsonCodec)
        } else {
            Box::new(BinaryCodec)
        };
        for notif in notifications {
            if let Some(&sub_id) = fossil_to_sub.get(&notif.fossil_id) {
                let wire_event = WireEvent {
                    subscription_id: sub_id,
                    event: EventPayload::ContentMatch {
                        fossil_id: notif.fossil_id,
                        edition_be_id: notif.edition_be_id,
                        is_direct: notif.is_direct,
                        work_be_id: notif.work_be_id,
                        title: notif.title.clone(),
                    },
                };
                if let Ok(ev_bytes) = event_codec.encode_event(&wire_event) {
                    let _ = out_tx.send(ev_bytes);
                }
            }
        }
    };

    let mut drain_interval = tokio::time::interval(std::time::Duration::from_millis(200));
    drain_interval.tick().await;

    const WS_READ_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);
    let mut last_activity = std::time::Instant::now();

    loop {
        tokio::select! {
            msg_result = ws_receiver.next() => {
                let msg = match msg_result {
                    Some(Ok(m)) => m,
                    Some(Err(e)) => {
                        tracing::warn!(
                            session_id = %session_id,
                            error = %e,
                            "WebSocket stream error, closing connection"
                        );
                        break;
                    }
                    None => {
                        tracing::info!(
                            session_id = %session_id,
                            "WebSocket stream ended (client disconnected)"
                        );
                        break;
                    }
                };
                last_activity = std::time::Instant::now();

                {
                    let shutting_down = state.server.with_server_ref(|srv| srv.is_shutdown_requested());
                    if shutting_down {
                        break;
                    }
                }

                {
                    // FR-180: any incoming frame is proof of liveness.
                    // Fold the touch into the per-frame session check:
                    // last_seen was previously refreshed only by WRITE-path
                    // dispatch (dispatch_inner's touch_session — the read
                    // path takes &Server and cannot mutate), so the 5s
                    // zombie pruner removed any session ~120s after its
                    // last write op — even one actively serving read-only
                    // requests, or an idle browser tab / MCP relay sending
                    // only heartbeats. The next frame then failed
                    // session_valid here and the connection closed
                    // silently (no close frame, client sees 1006). Touch
                    // first: vanished clients still freeze last_seen and
                    // are reaped; quiet-but-alive ones no longer are.
                    let session_valid = state.server.with_server(|srv| {
                        srv.touch_session(session_id);
                        srv.session(session_id)
                            .map(|s| s.is_valid())
                            .unwrap_or(false)
                    });
                    if !session_valid {
                        break;
                    }
                }

                {
                    let mut sec = state.security.lock().unwrap_or_else(|e| e.into_inner());
                    let threat = sec.on_request(session_id, remote_addr);
                    if threat == ThreatLevel::Critical {
                        // Rate cap tripped. The check runs before decode,
                        // so the request id is unknown (id 0). Still tell
                        // the client WHY the connection dies — an empty
                        // frame is unparseable and violates the
                        // sender-feedback contract (FR-40).
                        if let Ok(bytes) = codec.encode_error(
                            0,
                            ErrorCode::RateLimited,
                            "request rate exceeded — connection closed; slow down and reconnect",
                        ) {
                            let _ = out_tx.send(bytes);
                        }
                        break;
                    }
                }

                let data = match msg {
                    Message::Binary(data) => data.to_vec(),
                    Message::Text(text) => text.as_bytes().to_vec(),
                    Message::Close(_) => break,
                    Message::Ping(_) => continue,
                    Message::Pong(_) => continue,
                };

                let incoming = match codec.decode_request(&data) {
                    Ok(msg) => msg,
                    Err(e) => {
                        {
                            let mut sec = state.security.lock().unwrap_or_else(|e| e.into_inner());
                            sec.on_protocol_violation(session_id, remote_addr, e.to_string());
                            if sec.should_disconnect(session_id, remote_addr) {
                                break;
                            }
                        }
                        if let Ok(bytes) = codec.encode_error(0, ErrorCode::ProtocolError, &e.to_string()) {
                            let _ = out_tx.send(bytes);
                        }
                        continue;
                    }
                };

                match incoming {
                    IncomingMessage::Heartbeat => {
                        if let Ok(bytes) = codec.encode_heartbeat() {
                            let _ = out_tx.send(bytes);
                        }
                    }
                    IncomingMessage::Request(parsed) => {
                        let req_id = parsed.request_id;
                        let request_type = format!("{:?}", parsed.inner);
                        let is_auth_op = matches!(
                            &parsed.inner,
                            WireRequest::SessionLoginPublic
                                | WireRequest::SessionLogin { .. }
                                | WireRequest::SessionLoginByName { .. }
                                | WireRequest::SessionAuthenticate { .. }
                        );
                        let _is_permission_op = matches!(
                            &parsed.inner,
                            WireRequest::WorkGrab { .. }
                                | WireRequest::WorkRevise { .. }
                                | WireRequest::WorkSetReadClub { .. }
                                | WireRequest::WorkSetEditClub { .. }
                                | WireRequest::WorkRelease { .. }
                        );
                        // #141: ops with outbound network IO take the
                        // async path (snapshot → fetch off-lock →
                        // apply) so a hung peer can never hold the
                        // server write lock.
                        let result = if dispatch_network::is_network_op(&parsed.inner) {
                            dispatch_network::dispatch_network(&state, session_id, parsed.inner)
                                .await
                        } else {
                            dispatch::dispatch(&state, session_id, parsed.inner)
                        };

                        if let Err(ref err) = result {
                            let mut sec = state.security.lock().unwrap_or_else(|e| e.into_inner());
                            let code = ErrorCode::from_server_error(err);
                            match code {
                                ErrorCode::NotAuthorized => {
                                    // Use generic error categories for security logging to avoid leaking internal details
                                    let error_category = {
                                        let request_type_clone = request_type.clone();
                                        if request_type_clone.contains("create") {
                                            "document_creation_failed"
                                        } else if request_type_clone.contains("edit") {
                                            "document_edit_failed"
                                        } else if request_type_clone.contains("read") {
                                            "document_read_failed"
                                        } else if request_type_clone.contains("delete") {
                                            "document_deletion_failed"
                                        } else if request_type_clone.contains("admin") {
                                            "admin_operation_failed"
                                        } else {
                                            "operation_failed"
                                        }
                                    };

                                    if is_auth_op {
                                        sec.on_auth_failure(session_id, remote_addr, error_category.to_string());
                                    } else {
                                        sec.on_permission_denied(session_id, remote_addr, error_category.to_string());
                                    }

                                    // Log detailed error only to debug level
                                    tracing::debug!(
                                        session_id = %session_id,
                                        request_type = %request_type,
                                        error = %err,
                                        "Detailed authorization error (debug only)"
                                    );
                                }
                                ErrorCode::NotGrabbed | ErrorCode::AlreadyGrabbed => {
                                    sec.on_grab_conflict(session_id, remote_addr, "resource_conflict".to_string());
                                }
                                _ => {}
                            }
                            if sec.should_disconnect(session_id, remote_addr) {
                                let bytes = codec
                                    .encode_error(req_id, code, &err.to_string())
                                    .unwrap_or_default();
                                let _ = out_tx.send(bytes);
                                break;
                            }
                        } else if is_auth_op {
                            let mut sec = state.security.lock().unwrap_or_else(|e| e.into_inner());
                            sec.on_auth_success(session_id, remote_addr, "login".to_string());
                        }

                        let bytes = match result {
                            Ok(value) => codec.encode_response(req_id, &value),
                            Err(err) => {
                                let code = ErrorCode::from_server_error(&err);
                                codec.encode_error(req_id, code, &err.to_string())
                            }
                        };
                        if let Ok(b) = bytes {
                            let _ = out_tx.send(b);
                        }
                    }
                    IncomingMessage::Subscribe(parsed) => {
                        let req_id = parsed.request_id;
                        let target_id = parsed.subscribe.target_id;
                        let det_type = parsed.subscribe.detector_type;
                        let sub_id = SUBSCRIPTION_COUNTER.fetch_add(1, Ordering::Relaxed);

                        match det_type {
                            DetectorType::Status | DetectorType::Revision | DetectorType::Fill => {
                                let detector: Box<dyn crate::server::Detector> = Box::new(
                                    ChannelDetector::new_with_sub(session_id, sub_id, event_tx.clone()),
                                );
                                let result = match det_type {
                                    DetectorType::Status => {
                                        state.server.with_server(|srv| srv.add_status_detector(target_id, detector))
                                    }
                                    DetectorType::Revision => {
                                        state.server.with_server(|srv| srv.add_revision_detector(target_id, detector))
                                    }
                                    DetectorType::Fill => {
                                        state.server.with_server(|srv| srv.add_fill_detector(target_id, detector))
                                    }
                                    _ => unreachable!(),
                                };
                                let resp = match result {
                                    Ok(()) => {
                                        subscriptions.insert(sub_id, (det_type, target_id));
                                        codec.encode_response(req_id, &ResponseValue::Humber(sub_id as u64))
                                    }
                                    Err(err) => {
                                        let code = ErrorCode::from_server_error(&err);
                                        codec.encode_error(req_id, code, &err.to_string())
                                    }
                                };
                                if let Ok(b) = resp {
                                    let _ = out_tx.send(b);
                                }
                            }
                            DetectorType::ContentTranscluders | DetectorType::ContentWorks => {
                                let kind = match det_type {
                                    DetectorType::ContentTranscluders => crate::edition::RecorderKind::Transcluders,
                                    DetectorType::ContentWorks => crate::edition::RecorderKind::Works,
                                    _ => unreachable!(),
                                };
                                tracing::debug!(target: "xudanu::content_watch",
                                    target_id, ?det_type, "Subscribe content watch");
                                let (fossil_id, initial_results, content_elements, watched_words) = state.server.with_server(|srv| {
                                    let content_elements: Vec<crate::edition::RangeElement> = srv
                                        .get_edition(target_id)
                                        .ok()
                                        .flatten()
                                        .map(|ed| {
                                            ed.all_entries().iter().map(|(_, c)| c.element.clone()).collect()
                                        })
                                        .unwrap_or_default();
                                    let watched_words: std::collections::HashSet<String> = srv
                                        .get_edition(target_id)
                                        .ok()
                                        .flatten()
                                        .map(|ed| ed.word_set())
                                        .unwrap_or_default();
                                    tracing::debug!(target: "xudanu::content_watch",
                                        count = content_elements.len(), word_count = watched_words.len(), "Content elements extracted");
                                    let query = crate::edition::RecorderQuery {
                                        kind,
                                        region: None,
                                        direct_only: false,
                                        authority_clubs: Vec::new(),
                                        endorsement_filter: None,
                                        watched_content: content_elements.clone(),
                                    };
                                    let fossil_id = srv.recorder_create_for_content(query.clone(), target_id);
                                    srv.recorder_plant(target_id, fossil_id, &query.watched_content);
                                    let fossil = match srv.recorder_get(fossil_id) {
                                        Some(f) => f,
                                        None => {
                                            tracing::warn!("fossil {} not found after creation", fossil_id);
                                            return (fossil_id, Vec::new(), content_elements, watched_words);
                                        }
                                    };
                                    let results = fossil.results.clone();
                                    tracing::debug!(target: "xudanu::content_watch",
                                        fossil_id, result_count = results.len(), "Initial results");
                                    (fossil_id, results, content_elements, watched_words)
                                });
                                content_subscriptions.insert(sub_id, (fossil_id, target_id, content_elements));
                                fossil_to_sub.insert(fossil_id, sub_id);
                                let resp = codec.encode_response(req_id, &ResponseValue::Humber(sub_id as u64));
                                if let Ok(b) = resp {
                                    let _ = out_tx.send(b);
                                }
                                let event_codec: Box<dyn WireCodec> = if is_text_writer {
                                    Box::new(JsonCodec)
                                } else {
                                    Box::new(BinaryCodec)
                                };
                                for result in initial_results {
                                    let edition_be_id = result.source_edition_id.unwrap_or(target_id);
                                    if edition_be_id == target_id {
                                        tracing::debug!(target: "xudanu::content_watch",
                                            edition_be_id, "Skipping self-match in initial results");
                                        continue;
                                    }
                                    if !watched_words.is_empty() {
                                        let match_words: std::collections::HashSet<String> = state.server.with_server(|srv| {
                                            srv.get_edition(edition_be_id)
                                                .ok()
                                                .flatten()
                                                .map(|ed| ed.word_set())
                                                .unwrap_or_default()
                                        });
                                        if !match_words.is_empty() {
                                            let sim = crate::edition::jaccard_similarity(&watched_words, &match_words);
                                            if sim < 0.05 {
                                                tracing::debug!(target: "xudanu::content_watch",
                                                    edition_be_id, sim, "Skipping initial match below Jaccard threshold");
                                                continue;
                                            }
                                        }
                                    }
                                    tracing::debug!(target: "xudanu::content_watch",
                                        edition_be_id, "Sending initial content match");
                    let (work_be_id, title) = state.server.with_server(|srv| {
                        srv.find_work_for_edition(edition_be_id)
                            .map(|(wid, t)| (Some(wid), Some(t)))
                            .unwrap_or((None, None))
                    });
                                    let wire_event = WireEvent {
                                        subscription_id: sub_id,
                                        event: EventPayload::ContentMatch {
                                            fossil_id,
                                            edition_be_id,
                                            is_direct: result.is_direct,
                                            work_be_id,
                                            title,
                                        },
                                    };
                                    if let Ok(bytes) = event_codec.encode_event(&wire_event) {
                                        let _ = out_tx.send(bytes);
                                    }
                                }
                            }
                        }
                    }
                    IncomingMessage::Unsubscribe(parsed) => {
                        let req_id = parsed.request_id;
                        let sub_id = req_id;
                        if let Some((det_type, target_id)) = subscriptions.remove(&sub_id) {
                            state.server.with_server(|srv| {
                                srv.remove_detector(det_type, target_id, sub_id);
                            });
                        }
                        if let Some((fossil_id, edition_id, content)) = content_subscriptions.remove(&sub_id) {
                            fossil_to_sub.remove(&fossil_id);
                            state.server.with_server(|srv| {
                                srv.recorder_unplant(edition_id, fossil_id, &content);
                                srv.recorder_extinguish(fossil_id);
                            });
                        }
                        if let Ok(bytes) = codec.encode_response(req_id, &ResponseValue::Void) {
                            let _ = out_tx.send(bytes);
                        }
                    }
                }

                drain_fn(&fossil_to_sub, &out_tx, is_text_writer);
            }
            _ = drain_interval.tick() => {
                if last_activity.elapsed() > WS_READ_TIMEOUT {
                    tracing::info!(
                        session_id = %session_id,
                        idle_secs = last_activity.elapsed().as_secs(),
                        "WebSocket idle timeout, closing"
                    );
                    break;
                }
                drain_fn(&fossil_to_sub, &out_tx, is_text_writer);
            }
        }
    }

    writer_task.abort();
    for (sub_id, (det_type, target_id)) in subscriptions.drain() {
        state.server.with_server(|srv| {
            srv.remove_detector(det_type, target_id, sub_id);
        });
    }
    for (_sub_id, (fossil_id, edition_id, content)) in content_subscriptions.drain() {
        fossil_to_sub.remove(&fossil_id);
        state.server.with_server(|srv| {
            srv.recorder_unplant(edition_id, fossil_id, &content);
            srv.recorder_extinguish(fossil_id);
        });
    }
    if !fossil_to_sub.is_empty() {
        let remaining_fossils: std::collections::HashSet<_> =
            fossil_to_sub.keys().copied().collect();
        state.server.with_server(|srv| {
            srv.drain_content_notifications_for(&remaining_fossils);
        });
    }
    let awareness_removals = state
        .server
        .with_server(|srv| srv.disconnect(session_id).unwrap_or_default());
    for (work_id, relay_to) in &awareness_removals {
        for (relay_sid, _) in relay_to {
            let ev = EventMessage {
                session_id: *relay_sid,
                subscription_id: 0,
                event: EventPayload::CrdtAwarenessRemove {
                    work_id: *work_id,
                    session_id: session_id.as_u64(),
                },
            };
            state.send_to_session(relay_sid, ev);
        }
    }
    {
        let mut sec = state.security.lock().unwrap_or_else(|e| e.into_inner());
        sec.on_session_closed(session_id, remote_addr, "connection closed".to_string());
    }
    drop(out_tx_clone);
    state_cleanup.unregister_session_sender(&session_id_cleanup);
}

/// HTTP blob upload — accepts raw body as image data.
/// Much more efficient than WebSocket for large binary files.
async fn blob_upload_handler(
    State(state): State<SharedState>,
    headers: axum::http::HeaderMap,
    body: axum::body::Bytes,
) -> axum::response::Json<serde_json::Value> {
    let content_type = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/png")
        .to_string();

    let session_id: SessionId = match headers
        .get("x-xudanu-session")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok())
    {
        Some(id) => SessionId(id),
        None => {
            return axum::response::Json(serde_json::json!({
                "error": "missing X-Xudanu-Session header"
            }));
        }
    };

    // Use the server's blob store directly via the shared state
    let data = body.to_vec();
    match state
        .server
        .with_server(|srv| srv.blob_upload(session_id, data, content_type.clone()))
    {
        Ok(meta) => {
            let hash_u64 = meta.hash_u64();
            axum::response::Json(serde_json::json!({
                "content_hash": hash_u64.to_string(),
                "byte_size": meta.byte_size,
                "mime_type": meta.mime_type,
                "width": meta.width,
                "height": meta.height,
            }))
        }
        Err(e) => axum::response::Json(serde_json::json!({
            "error": e.to_string()
        })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- tumbler notation ----

    #[test]
    fn tumbler_notation_roundtrip() {
        for s in ["1:5", "2:7,8", "0:1", "0:-1,5", "3:", "0:-1,0,7,8"] {
            let parsed = parse_tumbler_notation(s).unwrap_or_else(|| panic!("parse failed: {s}"));
            assert_eq!(format_tumbler_notation(&parsed), s, "notation round-trip");
        }
    }

    #[test]
    fn tumbler_notation_rejects_garbage() {
        assert!(parse_tumbler_notation("15").is_none());
        assert!(parse_tumbler_notation("a:5").is_none());
        assert!(parse_tumbler_notation("1:x").is_none());
        assert!(parse_tumbler_notation("1:2,").is_none());
    }

    #[test]
    fn tumbler_vectors_handler_math() {
        // The §5.5 oracle set — same math the /vectors endpoint runs.
        let a = parse_tumbler_notation("1:5").unwrap();
        let b = parse_tumbler_notation("0:1").unwrap();
        assert_eq!(format_tumbler_notation(&a.minus(&b)), "0:-1,5");
        let a2 = parse_tumbler_notation("2:7,8").unwrap();
        assert_eq!(format_tumbler_notation(&a2.minus(&b)), "0:-1,0,7,8");
        assert_eq!(format_tumbler_notation(&a.plus(&b)), "0:1,5");
        assert_eq!(a.minus(&b).plus(&b), a, "round-trip");
    }

    // ---- parse_work_id ----

    #[test]
    fn parse_work_id_plain_lowercase_hex() {
        assert_eq!(parse_work_id("deadbeef"), Some(0xdeadbeef));
    }

    #[test]
    fn parse_work_id_strips_0x_prefix() {
        assert_eq!(parse_work_id("0xcafe"), Some(0xcafe));
        assert_eq!(parse_work_id("0x0"), Some(0));
    }

    #[test]
    fn parse_work_id_accepts_uppercase() {
        assert_eq!(parse_work_id("0xDEADBEEF"), Some(0xdeadbeef));
        assert_eq!(parse_work_id("FF"), Some(255));
    }

    #[test]
    fn parse_work_id_max_u64_value() {
        assert_eq!(parse_work_id("ffffffffffffffff"), Some(u64::MAX));
    }

    #[test]
    fn parse_work_id_empty_returns_none() {
        assert_eq!(parse_work_id(""), None);
    }

    #[test]
    fn parse_work_id_non_hex_returns_none() {
        assert_eq!(parse_work_id("xyzzy"), None);
        assert_eq!(parse_work_id("12g4"), None);
    }

    #[test]
    fn parse_work_id_overflow_returns_none() {
        // 17 hex digits exceeds u64::MAX
        assert_eq!(parse_work_id("10000000000000000"), None);
    }

    // ---- is_valid_email ----

    #[test]
    fn is_valid_email_simple() {
        assert!(is_valid_email("user@example.com"));
        assert!(is_valid_email("a@b.co"));
    }

    #[test]
    fn is_valid_email_subdomain() {
        assert!(is_valid_email("name@sub.domain.co.uk"));
    }

    #[test]
    fn is_valid_email_missing_at_returns_false() {
        assert!(!is_valid_email("noatsign.com"));
    }

    #[test]
    fn is_valid_email_empty_local_returns_false() {
        assert!(!is_valid_email("@example.com"));
    }

    #[test]
    fn is_valid_email_no_dot_in_domain_returns_false() {
        assert!(!is_valid_email("user@example"));
    }

    #[test]
    fn is_valid_email_multiple_at_returns_false() {
        assert!(!is_valid_email("a@b@c.d"));
    }

    #[test]
    fn is_valid_email_empty_returns_false() {
        assert!(!is_valid_email(""));
    }

    // ---- hex_encode ----

    #[test]
    fn hex_encode_empty() {
        assert_eq!(hex_encode(&[]), "");
    }

    #[test]
    fn hex_encode_known_bytes() {
        assert_eq!(hex_encode(&[0x00, 0xff, 0x0a, 0xab]), "00ff0aab");
    }

    #[test]
    fn hex_encode_single_byte_leads_zero() {
        assert_eq!(hex_encode(&[0x05]), "05");
        assert_eq!(hex_encode(&[0x5]), "05");
    }

    // ---- safe_content_type ----

    #[test]
    fn safe_content_type_valid_mime_passes_through() {
        let hv = safe_content_type("image/png");
        assert_eq!(hv.to_str().unwrap(), "image/png");
    }

    #[test]
    fn safe_content_type_invalid_falls_back_to_octet_stream() {
        // newline is forbidden in an HTTP HeaderValue, forcing fallback
        let hv = safe_content_type("bad\nvalue");
        assert_eq!(hv.to_str().unwrap(), "application/octet-stream");
    }

    // ---- html_page ----

    #[test]
    fn html_page_returns_ok_html_response() {
        let resp = html_page("Hello", "world");
        assert_eq!(resp.status(), axum::http::StatusCode::OK);
        let ct = resp
            .headers()
            .get(axum::http::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default();
        assert!(
            ct.starts_with("text/html"),
            "expected text/html content-type, got {}",
            ct
        );
    }

    // ---- WsQuery deserialization ----

    #[test]
    fn ws_query_empty_object_all_none() {
        let q: WsQuery = serde_json::from_str("{}").unwrap();
        assert!(q.format.is_none());
        assert!(q.version.is_none());
        assert!(q.csrf_token.is_none());
        assert!(q.token.is_none());
        assert!(q.login.is_none());
    }

    #[test]
    fn ws_query_parses_known_fields() {
        let q: WsQuery =
            serde_json::from_str(r#"{"format":"json","version":2,"login":"public"}"#).unwrap();
        assert_eq!(q.format.as_deref(), Some("json"));
        assert_eq!(q.version, Some(2));
        assert_eq!(q.login.as_deref(), Some("public"));
        assert!(q.csrf_token.is_none());
        assert!(q.token.is_none());
    }

    #[test]
    fn ws_query_version_out_of_u8_range_fails() {
        assert!(serde_json::from_str::<WsQuery>(r#"{"version":300}"#).is_err());
    }
}
