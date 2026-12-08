#![no_main]
use libfuzzer_sys::fuzz_target;
use xudanu::server::transport::codec::{BinaryCodec, WireCodec};

// FR-175: the binary wire codec parses UNTRUSTED network bytes —
// every WebSocket frame from any client. Two invariants:
//   1. decoding never panics (errors are data, not crashes);
//   2. decoding is deterministic — the same bytes always produce
//      the same message.
fuzz_target!(|data: &[u8]| {
    let first = BinaryCodec.decode_request(data);
    let second = BinaryCodec.decode_request(data);
    match (&first, &second) {
        (Ok(a), Ok(b)) => assert_eq!(format!("{:?}", a), format!("{:?}", b)),
        (Err(_), Err(_)) => {}
        _ => panic!("decode_request is not deterministic"),
    }
});
