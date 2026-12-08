pub fn encode_varint(value: u64, buf: &mut Vec<u8>) {
    let mut v = value;
    loop {
        let mut byte = (v & 0x7F) as u8;
        v >>= 7;
        if v != 0 {
            byte |= 0x80;
        }
        buf.push(byte);
        if v == 0 {
            break;
        }
    }
}

/// Decode a LEB128 varint from the front of `data`.
///
/// Canonical form only (FR-175, fuzz_varint's first catch): the
/// decoder rejects padded encodings (`0x80 0x80 0x00` is not a valid
/// encoding of 0) and any 10th byte claiming bits at 64+ (silent
/// wraparound before the fix). `encode_varint` is the reference
/// producer; decode-accepts ⟺ encode-reproduces.
pub fn decode_varint(data: &[u8]) -> Result<(u64, usize), VarintError> {
    let mut value: u64 = 0;
    let mut shift: u32 = 0;
    for (i, &byte) in data.iter().enumerate() {
        if shift >= 70 {
            return Err(VarintError::Overflow);
        }
        // 10th byte (shift 63): only bit 63 is representable in u64.
        // A byte >= 0x02 claims bits at 64+ — overflow, not wraparound.
        if shift == 63 && (byte & 0x7F) > 1 {
            return Err(VarintError::Overflow);
        }
        value |= ((byte & 0x7F) as u64) << shift;
        if byte & 0x80 == 0 {
            // A terminated varint whose final byte is zero is a padded
            // encoding — only value 0 ends in 0x00, and its minimal
            // form is the single byte 0x00.
            if byte == 0x00 && i > 0 {
                return Err(VarintError::NonCanonical);
            }
            return Ok((value, i + 1));
        }
        shift += 7;
    }
    Err(VarintError::Truncated)
}

#[derive(Debug, Clone, PartialEq)]
pub enum VarintError {
    Truncated,
    Overflow,
    NonCanonical,
}

impl std::fmt::Display for VarintError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            VarintError::Truncated => write!(f, "varint truncated"),
            VarintError::Overflow => write!(f, "varint overflow"),
            VarintError::NonCanonical => write!(f, "varint not in canonical (minimal) form"),
        }
    }
}

impl std::error::Error for VarintError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_zero() {
        let mut buf = Vec::new();
        encode_varint(0, &mut buf);
        assert_eq!(buf, vec![0x00]);
        let (v, n) = decode_varint(&buf).unwrap();
        assert_eq!(v, 0);
        assert_eq!(n, 1);
    }

    #[test]
    fn encode_small() {
        let mut buf = Vec::new();
        encode_varint(127, &mut buf);
        assert_eq!(buf, vec![0x7F]);
        let (v, n) = decode_varint(&buf).unwrap();
        assert_eq!(v, 127);
        assert_eq!(n, 1);
    }

    #[test]
    fn encode_128() {
        let mut buf = Vec::new();
        encode_varint(128, &mut buf);
        assert_eq!(buf, vec![0x80, 0x01]);
        let (v, n) = decode_varint(&buf).unwrap();
        assert_eq!(v, 128);
        assert_eq!(n, 2);
    }

    #[test]
    fn encode_large() {
        let mut buf = Vec::new();
        encode_varint(300, &mut buf);
        let (v, n) = decode_varint(&buf).unwrap();
        assert_eq!(v, 300);
        assert_eq!(n, 2);
    }

    #[test]
    fn encode_u64_max() {
        let mut buf = Vec::new();
        encode_varint(u64::MAX, &mut buf);
        let (v, n) = decode_varint(&buf).unwrap();
        assert_eq!(v, u64::MAX);
        assert_eq!(n, 10);
    }

    #[test]
    fn decode_truncated() {
        let data = vec![0x80];
        let result = decode_varint(&data);
        assert_eq!(result.unwrap_err(), VarintError::Truncated);
    }

    // FR-175: found by fuzz_varint on its first run (2026-12-08) —
    // the lenient decoder accepted padded (non-minimal) encodings,
    // breaking the canonical roundtrip contract.
    #[test]
    fn decode_rejects_padded_zero() {
        let data = vec![0x80, 0x80, 0x00]; // 0, padded
        assert_eq!(decode_varint(&data).unwrap_err(), VarintError::NonCanonical);
    }

    #[test]
    fn decode_rejects_padded_value() {
        let data = vec![0x81, 0x80, 0x00]; // 1, padded
        assert_eq!(decode_varint(&data).unwrap_err(), VarintError::NonCanonical);
    }

    // The 10th byte contributes only bit 63; a byte >= 0x02 claims
    // bits at 64+ and silently wrapped into bit 63 before the fix.
    #[test]
    fn decode_rejects_tenth_byte_overflow() {
        let mut data = vec![0xFF; 9];
        data.push(0x02);
        assert_eq!(decode_varint(&data).unwrap_err(), VarintError::Overflow);
    }

    #[test]
    fn decode_accepts_maximal_minimal_form() {
        let mut data = vec![0xFF; 9];
        data.push(0x01); // u64::MAX, minimal 10-byte form
        let (v, n) = decode_varint(&data).unwrap();
        assert_eq!(v, u64::MAX);
        assert_eq!(n, 10);
    }

    #[test]
    fn round_trip_values() {
        let values: Vec<u64> = vec![
            0,
            1,
            127,
            128,
            255,
            256,
            16383,
            16384,
            1_000_000,
            u32::MAX as u64,
            u64::MAX,
        ];
        for val in values {
            let mut buf = Vec::new();
            encode_varint(val, &mut buf);
            let (decoded, _) = decode_varint(&buf).unwrap();
            assert_eq!(decoded, val, "round trip failed for {}", val);
        }
    }
}
