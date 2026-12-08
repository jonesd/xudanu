//! FR-141 live-server transport tests: MCP tools driven over a real
//! Axum server + WebSocket, through the same handle_message path the
//! xudanu-mcp binary uses.

use xudanu::server::mcp::{handle_message, Docuverse};
use xudanu::server::mcp_ws::WsDocuverse;
use xudanu::server::transport::{build_router, AppState};
use xudanu::server::Server;

struct LiveServer {
    addr: std::net::SocketAddr,
    _keepalive: std::thread::JoinHandle<()>,
}

fn start_live_server() -> LiveServer {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = std::thread::spawn(move || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let addr = rt.block_on(async {
            let mut server = Server::new();
            let setup_sid = server.connect();
            server.login_public(setup_sid).unwrap();
            server
                .create_work(
                    setup_sid,
                    xudanu::edition::Edition::from_text("alpha beta gamma"),
                )
                .unwrap();
            server
                .create_work(
                    setup_sid,
                    xudanu::edition::Edition::from_text("beta refutes alpha's claim"),
                )
                .unwrap();
            // FR-174: oversized fixture (150k chars) for the
            // receipt-only remote test. Created via the internal
            // API because the MCP tool layer caps create_work
            // inputs at 100k chars; the marker word makes it
            // findable without touching the other tests' searches.
            server
                .create_work(
                    setup_sid,
                    xudanu::edition::Edition::from_text(&format!(
                        "bigworkmarker {}",
                        "z".repeat(150_000)
                    )),
                )
                .unwrap();
            let state = AppState::new(server).shared();
            let app =
                build_router(state).into_make_service_with_connect_info::<std::net::SocketAddr>();
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(async move {
                axum::serve(listener, app).await.unwrap();
            });
            addr
        });
        let _ = tx.send(addr);
        loop {
            std::thread::park();
        }
    });
    let addr = rx.recv().expect("server boot");
    LiveServer {
        addr,
        _keepalive: handle,
    }
}

fn remote_target(addr: &std::net::SocketAddr, writes: bool) -> Docuverse {
    let mut ws = WsDocuverse::connect(&format!("ws://{}/xudanu", addr)).expect("ws connect");
    ws.login_public().expect("login");
    if writes {
        ws.set_author_type("test-agent").expect("author type");
    }
    Docuverse::Remote {
        ws,
        writes_enabled: writes,
    }
}

fn call(target: &mut Docuverse, tool: &str, args: serde_json::Value) -> serde_json::Value {
    let frame = serde_json::json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": tool, "arguments": args}
    });
    let resp = handle_message(target, &frame.to_string()).expect("response");
    let v: serde_json::Value = serde_json::from_str(&resp).unwrap();
    assert!(
        !v["result"]["isError"].as_bool().unwrap_or(true),
        "tool {} errored: {}",
        tool,
        v["result"]["content"][0]["text"]
    );
    serde_json::from_str(v["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn remote_read_tools_roundtrip() {
    let live = start_live_server();
    let mut target = remote_target(&live.addr, false);

    let frame = r#"{"jsonrpc":"2.0","id":0,"method":"tools/list"}"#;
    let resp = handle_message(&mut target, frame).unwrap();
    let v: serde_json::Value = serde_json::from_str(&resp).unwrap();
    let names: Vec<&str> = v["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"read_span"));
    assert!(!names.contains(&"revise"), "read-only target");

    let search = call(
        &mut target,
        "search_works",
        serde_json::json!({"query": "beta", "max_results": 5}),
    );
    assert!(search["total"].as_u64().unwrap() >= 1);

    // Pick the "alpha beta gamma" work deterministically — "gamma"
    // matches only that fixture work (search result order is not
    // guaranteed; "beta" matches both).
    let gamma = call(
        &mut target,
        "search_works",
        serde_json::json!({"query": "gamma", "max_results": 5}),
    );
    let first = gamma["results"][0]["work_id"].as_u64().unwrap();
    let span = call(
        &mut target,
        "read_span",
        serde_json::json!({"work": first, "start": 0, "end": 5}),
    );
    assert_eq!(span["text"], "alpha");
    assert!(span["uri"].as_str().unwrap().starts_with("xudanu://work/"));
    assert!(!span["content_hash"].as_str().unwrap().is_empty());

    let read = call(&mut target, "read_work", serde_json::json!({"work": first}));
    assert!(read["total_chars"].as_u64().unwrap() >= 10);
    // FR-173: fresh remote document reads carry the whole-work
    // receipt — same shape as the local path.
    assert!(
        read["attestation"].is_object(),
        "fresh remote read_work carries attestation"
    );

    let reuse = call(&mut target, "find_transclusions", serde_json::json!({}));
    assert!(reuse["total"].is_u64(), "fresh corpus answers zero edges");
    assert!(reuse["edges"].as_array().unwrap().is_empty());
    let filtered = call(
        &mut target,
        "find_transclusions",
        serde_json::json!({"source": first}),
    );
    assert_eq!(filtered["total"], 0);

    // FR-171: fresh remote reads carry the server-signed receipt —
    // same shape as the local path.
    assert!(
        span["attestation"].is_object(),
        "fresh remote read_span carries attestation"
    );
}

#[test]
fn remote_attest_span_verifies_offline() {
    let live = start_live_server();
    let mut target = remote_target(&live.addr, false);

    // The remote initialize handshake surfaces the verifying key
    // (fetched from the running server over the wire).
    let resp = handle_message(
        &mut target,
        r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#,
    )
    .unwrap();
    let init: serde_json::Value = serde_json::from_str(&resp).unwrap();
    let wire_key = init["result"]["serverInfo"]["verifying_key"].as_str();
    assert!(
        wire_key.is_some(),
        "remote initialize carries verifying_key"
    );

    let gamma = call(
        &mut target,
        "search_works",
        serde_json::json!({"query": "gamma", "max_results": 5}),
    );
    let first = gamma["results"][0]["work_id"].as_u64().unwrap();

    let attested = call(
        &mut target,
        "attest_span",
        serde_json::json!({"work": first, "start": 0, "end": 5}),
    );
    assert_eq!(attested["text"], "alpha");
    let key = attested["server_id"].as_str().expect("server_id present");
    assert_eq!(Some(key), wire_key, "attest key == initialize key");
    assert!(attested["attestation"].is_object());

    // The receipt verifies OFFLINE — no server, no data dir — via
    // the same public path xudanu-verify --receipt uses.
    let report = xudanu::server::mcp::verify_receipt_value(&attested, key, None);
    assert!(report["ok"].as_bool().unwrap(), "report: {}", report);
    assert!(report["signature_valid"].as_bool().unwrap());
    assert!(report["excerpt_matches"].as_bool().unwrap());

    // A tampered quote fails the excerpt check.
    let mut tampered = attested.clone();
    tampered["text"] = serde_json::json!("alphX");
    let report = xudanu::server::mcp::verify_receipt_value(&tampered, key, None);
    assert!(!report["ok"].as_bool().unwrap());
    assert!(!report["excerpt_matches"].as_bool().unwrap());

    // In-band verify_receipt works over the wire too, and reports
    // the live state.
    let in_band = call(
        &mut target,
        "verify_receipt",
        serde_json::json!({"receipt": attested["attestation"].clone(), "text": "alpha"}),
    );
    assert!(in_band["signature_valid"].as_bool().unwrap());
    assert!(in_band["excerpt_matches"].as_bool().unwrap());
    assert!(in_band["live_state"]["checked"].as_bool().unwrap());
    assert!(in_band["live_state"]["unchanged"].as_bool().unwrap());

    // Revision pinning is honestly refused.
    let frame = serde_json::json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "attest_span", "arguments": {"work": first, "start": 0, "end": 5, "revision": 0}}
    });
    let resp = handle_message(&mut target, &frame.to_string()).unwrap();
    let v: serde_json::Value = serde_json::from_str(&resp).unwrap();
    assert!(
        v["result"]["isError"].as_bool().unwrap_or(false),
        "revision-pinned attest must error"
    );
    let err_text = v["result"]["content"][0]["text"].as_str().unwrap();
    assert!(err_text.contains("current state"), "got: {}", err_text);
}

#[test]
fn remote_attest_work_verifies_offline() {
    let live = start_live_server();
    let mut target = remote_target(&live.addr, false);

    // Pick the "alpha beta gamma" work deterministically.
    let gamma = call(
        &mut target,
        "search_works",
        serde_json::json!({"query": "gamma", "max_results": 5}),
    );
    let first = gamma["results"][0]["work_id"].as_u64().unwrap();

    let attested = call(
        &mut target,
        "attest_work",
        serde_json::json!({"work": first}),
    );
    assert_eq!(attested["text"], "alpha beta gamma");
    assert_eq!(attested["char_count"], 16);
    assert!(attested["revision"].as_u64().is_some());
    assert!(attested["attestation"].is_object());
    assert_eq!(attested["attestation"]["type"], "work");
    let key = attested["server_id"].as_str().expect("server_id present");

    // The receipt verifies OFFLINE — no server, no data dir — via
    // the same public path xudanu-verify --receipt uses.
    let report = xudanu::server::mcp::verify_receipt_value(&attested, key, None);
    assert!(report["ok"].as_bool().unwrap(), "report: {}", report);
    assert!(report["signature_valid"].as_bool().unwrap());
    assert!(report["text_matches"].as_bool().unwrap());
    assert!(report["char_count_matches"].as_bool().unwrap());

    // read_work (remote) carries the same receipt on fresh
    // untruncated reads, and the same visible content hash.
    let read = call(&mut target, "read_work", serde_json::json!({"work": first}));
    assert!(
        read["attestation"].is_object(),
        "remote read_work carries attestation"
    );
    assert_eq!(read["content_hash"], attested["content_hash"]);

    // A tampered document fails the content check.
    let mut tampered = attested.clone();
    tampered["text"] = serde_json::json!("alpha beta gammX");
    let report = xudanu::server::mcp::verify_receipt_value(&tampered, key, None);
    assert!(!report["ok"].as_bool().unwrap());
    assert!(!report["text_matches"].as_bool().unwrap());

    // In-band verify_receipt handles work receipts over the wire
    // too, and reports the live state.
    let in_band = call(
        &mut target,
        "verify_receipt",
        serde_json::json!({"receipt": attested["attestation"].clone(), "text": "alpha beta gamma"}),
    );
    assert!(in_band["signature_valid"].as_bool().unwrap());
    assert!(in_band["text_matches"].as_bool().unwrap());
    assert!(in_band["live_state"]["checked"].as_bool().unwrap());
    assert!(in_band["live_state"]["unchanged"].as_bool().unwrap());
}

#[test]
fn remote_write_tools_roundtrip() {
    let live = start_live_server();
    let mut target = remote_target(&live.addr, true);

    let created = call(
        &mut target,
        "create_work",
        serde_json::json!({"text": "agent brief via live server"}),
    );
    let brief = created["work_id"].as_u64().unwrap();
    let read_back = call(&mut target, "read_work", serde_json::json!({"work": brief}));
    assert_eq!(read_back["text"], "agent brief via live server");

    let search = call(
        &mut target,
        "search_works",
        serde_json::json!({"query": "gamma", "max_results": 5}),
    );
    let source = search["results"][0]["work_id"].as_u64().unwrap();

    let watch = call(
        &mut target,
        "watch_work",
        serde_json::json!({"work": source, "kind": "links"}),
    );
    assert!(watch["detector_id"].is_number());

    let link = call(
        &mut target,
        "create_link",
        serde_json::json!({"origin": brief, "destination": source, "link_type": "comment"}),
    );
    assert!(link["link_id"].is_number());

    let events = call(&mut target, "detector_events", serde_json::json!({}));
    assert!(
        events["detectors"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["unread"].as_u64().unwrap_or(0) >= 1),
        "detector should fire over live server: {}",
        events
    );

    let revised = call(
        &mut target,
        "revise",
        serde_json::json!({"work": brief, "text": "agent brief v2"}),
    );
    assert!(revised["revision"].is_number());
    let after = call(&mut target, "read_work", serde_json::json!({"work": brief}));
    assert_eq!(after["text"], "agent brief v2");

    let placed = call(
        &mut target,
        "transclude",
        serde_json::json!({"source_work": source, "start": 0, "end": 5}),
    );
    assert!(placed["work_id"].is_number());
    let reuse = call(
        &mut target,
        "find_transclusions",
        serde_json::json!({"source": source}),
    );
    assert_eq!(reuse["total"], 1, "remote path must see the placed edge");
    assert_eq!(
        reuse["edges"][0]["reuser"].as_u64().unwrap(),
        placed["work_id"].as_u64().unwrap()
    );
    assert_eq!(reuse["edges"][0]["span_count"], 1);
    assert!(reuse["edges"][0]["reuser_uri"]
        .as_str()
        .unwrap()
        .starts_with("xudanu://work/"));
}

#[test]
fn remote_attest_work_oversized_receipt_only() {
    let live = start_live_server();
    let mut target = remote_target(&live.addr, false);

    // The oversized fixture from setup, found by its marker word.
    let marker = call(
        &mut target,
        "search_works",
        serde_json::json!({"query": "bigworkmarker", "max_results": 5}),
    );
    let big = marker["results"][0]["work_id"].as_u64().unwrap();
    let big_text = format!("bigworkmarker {}", "z".repeat(150_000));

    // FR-174: over the limit, attest_work returns the receipt
    // WITHOUT the text — never a receipt over a truncation.
    let attested = call(&mut target, "attest_work", serde_json::json!({"work": big}));
    assert_eq!(attested["receipt_only"], true);
    assert!(
        attested.get("text").is_none(),
        "receipt-only mode never returns partial text"
    );
    assert_eq!(attested["char_count"], big_text.chars().count() as u64);
    assert!(
        attested["note"].as_str().unwrap().contains("content_hash"),
        "note tells the holder how to verify a copy: {}",
        attested["note"]
    );
    let key = attested["server_id"].as_str().expect("server_id present");

    // The holder's offline path — the whole point of receipt-only
    // mode: verify a copy YOU hold against the receipt.
    let report = xudanu::server::mcp::verify_receipt_value(&attested, key, Some(&big_text));
    assert!(report["ok"].as_bool().unwrap(), "report: {}", report);
    assert!(report["signature_valid"].as_bool().unwrap());
    assert_eq!(report["text_matches"], serde_json::json!(true));
    assert!(report["char_count_matches"].as_bool().unwrap());

    // A copy that quietly lost one char fails the content check.
    let lying = format!("bigworkmarker {}", "z".repeat(149_999));
    let bad = xudanu::server::mcp::verify_receipt_value(&attested, key, Some(&lying));
    assert!(!bad["ok"].as_bool().unwrap(), "report: {}", bad);
    assert_eq!(bad["text_matches"], serde_json::json!(false));

    // read_work on the same work truncates honestly and now points
    // at the receipt-only whole-reading proof.
    let read = call(&mut target, "read_work", serde_json::json!({"work": big}));
    assert_eq!(read["truncated"], true);
    assert!(
        read.get("attestation").is_none(),
        "truncated readings stay unattested"
    );
    assert!(
        read["note"].as_str().unwrap().contains("receipt-only"),
        "truncated read points at the whole-reading proof: {}",
        read["note"]
    );

    // The span caps fire over the wire too, naming the
    // whole-document path. (Error path, so no `call` helper.)
    for tool in ["read_span", "attest_span"] {
        let frame = serde_json::json!({
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": {"name": tool, "arguments": {"work": big, "start": 0, "end": 100_001}}
        });
        let resp = handle_message(&mut target, &frame.to_string()).unwrap();
        let v: serde_json::Value = serde_json::from_str(&resp).unwrap();
        assert!(
            v["result"]["isError"].as_bool().unwrap_or(false),
            "oversized {} must error",
            tool
        );
        let err_text = v["result"]["content"][0]["text"].as_str().unwrap();
        assert!(
            err_text.contains("receipt-only"),
            "{} error names the whole-document path: {}",
            tool,
            err_text
        );
    }
}
