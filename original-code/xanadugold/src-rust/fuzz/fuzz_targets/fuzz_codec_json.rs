#![no_main]
use libfuzzer_sys::fuzz_target;
use xudanu::server::transport::codec::{JsonCodec, WireCodec};

// FR-175: the JSON wire codec parses UNTRUSTED text frames (the
// ?format=json WebSocket path — also the transport the MCP remote
// relay speaks). Arbitrary bytes in, errors out — never a panic.
// This exercises our hand-written Deserialize impls
// (WireFrame/WireRequest/SubscribeRequest) on hostile input.
fuzz_target!(|data: &[u8]| {
    let _ = JsonCodec.decode_request(data);
});
