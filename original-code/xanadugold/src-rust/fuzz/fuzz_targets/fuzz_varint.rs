#![no_main]
use libfuzzer_sys::fuzz_target;
use xudanu::server::transport::varint;

// FR-175: LEB128 varints are the length/opcode prefix language of
// the binary wire format — hand-rolled parsing where off-by-one and
// overflow bugs live. Roundtrip property: whatever decodes from a
// prefix must re-encode to exactly that prefix (canonical form), and
// decoding must never panic on any byte string.
fuzz_target!(|data: &[u8]| {
    if let Ok((value, consumed)) = varint::decode_varint(data) {
        assert!(consumed <= data.len());
        let mut reencoded = Vec::new();
        varint::encode_varint(value, &mut reencoded);
        assert_eq!(
            reencoded.as_slice(),
            &data[..consumed],
            "varint decode/encode is not canonical"
        );
    }
});
