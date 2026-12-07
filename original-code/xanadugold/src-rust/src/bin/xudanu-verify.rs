//! FR-141 Phase 4: standalone docuverse verifier. Runs without a
//! server: chunk-store integrity, chained security + attribution
//! logs, key rotation chain, and (optionally, per work) provenance
//! signature and transclusion-hash checks.
//!
//! FR-171 adds offline receipt verification: `--receipt` checks a
//! saved attest_span attestation against a pinned key — no server,
//! no data dir.
//!
//! FR-173 extends receipts to whole documents: an attest_work
//! response (or its bare attestation, recognized by the
//! `"type": "work"` discriminator) verifies the same way.
//!
//! Usage:
//!   xudanu-verify <data-dir> [--work <id>...]
//!   xudanu-verify --receipt <saved.json> --key <hex64> [--text <quote>]
//!
//! The receipt file may be the whole attest_span / attest_work
//! response (it carries `attestation` and optional `text`) or the
//! bare attestation object. Exit 0 when every check passes, 1
//! otherwise. Report is printed as JSON on stdout; diagnostics go
//! to stderr.

use std::path::Path;

fn main() {
    let mut data_dir: Option<String> = None;
    let mut works: Vec<u64> = Vec::new();
    let mut receipt_path: Option<String> = None;
    let mut key_hex: Option<String> = None;
    let mut text: Option<String> = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--work" => match args.next().and_then(|w| w.parse::<u64>().ok()) {
                Some(w) => works.push(w),
                None => {
                    eprintln!("--work requires a numeric work id");
                    std::process::exit(2);
                }
            },
            "--receipt" => match args.next() {
                Some(p) => receipt_path = Some(p),
                None => {
                    eprintln!("--receipt requires a file path");
                    std::process::exit(2);
                }
            },
            "--key" => match args.next() {
                Some(k) => key_hex = Some(k),
                None => {
                    eprintln!("--key requires a 64-hex-char Ed25519 verifying key");
                    std::process::exit(2);
                }
            },
            "--text" => match args.next() {
                Some(t) => text = Some(t),
                None => {
                    eprintln!("--text requires a value");
                    std::process::exit(2);
                }
            },
            other if data_dir.is_none() && other.starts_with(|c: char| c != '-') => {
                data_dir = Some(other.to_string())
            }
            other => {
                eprintln!("unknown argument: {}", other);
                std::process::exit(2);
            }
        }
    }

    // FR-171: receipt mode — fully offline, no data dir, no server.
    if let Some(path) = receipt_path {
        let key = match key_hex {
            Some(k) => k,
            None => {
                eprintln!("--receipt requires --key <hex64> (pin the server's verifying key)");
                std::process::exit(2);
            }
        };
        let file = std::fs::read_to_string(&path).unwrap_or_else(|e| {
            eprintln!("cannot read {}: {}", path, e);
            std::process::exit(2);
        });
        let value: serde_json::Value = serde_json::from_str(&file).unwrap_or_else(|e| {
            eprintln!("{} is not valid JSON: {}", path, e);
            std::process::exit(2);
        });
        let report = xudanu::server::mcp::verify_receipt_value(&value, &key, text.as_deref());
        let ok = report["ok"].as_bool().unwrap_or(false);
        println!(
            "{}",
            serde_json::to_string_pretty(&report).unwrap_or_else(|_| report.to_string())
        );
        std::process::exit(if ok { 0 } else { 1 });
    }

    let data_dir = match data_dir {
        Some(dir) => dir,
        None => {
            eprintln!(
                "usage: xudanu-verify <data-dir> [--work <id>...]\n       xudanu-verify --receipt <saved.json> --key <hex64> [--text <quote>]"
            );
            std::process::exit(2);
        }
    };
    let report = xudanu::server::mcp::verify_data_dir(Path::new(&data_dir), &works);
    let ok = report["ok"].as_bool().unwrap_or(false);
    println!(
        "{}",
        serde_json::to_string_pretty(&report).unwrap_or_else(|_| report.to_string())
    );
    std::process::exit(if ok { 0 } else { 1 });
}
