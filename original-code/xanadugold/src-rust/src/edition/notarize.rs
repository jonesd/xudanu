//! FR-34 crum-path notarization: provable quotation with compact
//! commitments. A `RangeNotarization` binds three hashes — the
//! range crum (the ordered subtree crums covering [start, end)),
//! the edition's root crum, and the excerpt text hash — to a
//! server Ed25519 signature. Anyone can verify WHAT was quoted
//! (excerpt hash; no document needed) and THAT it was in the work
//! at notarization time (range crum recomputed against the edition,
//! or trust the signature). The privacy property: proving content
//! never requires shipping the document.
//!
//! FR-173 lifts the same discipline to whole documents: a
//! `WorkNotarization` binds the resolved reading (transclusions
//! resolved to their live source text — the unit an agent
//! consumes) by content hash and char count to the work's state
//! (revision + root crum), under the server's signature. The span
//! receipt proves a quotation; the work receipt proves the
//! document.

use crate::edition::Edition;

/// BLAKE3 domain separators (never cross-wired with other crum uses).
const RANGE_CRUM_DOMAIN: &[u8] = b"xudanu-range-crum-v1";
const EXCERPT_DOMAIN: &[u8] = b"xudanu-excerpt-v1";
const NOTARIZATION_DOMAIN: &[u8] = b"xudanu-notarization-v1";

#[derive(Debug, Clone, PartialEq)]
pub struct RangeNotarization {
    pub work_id: u64,
    pub char_start: usize,
    pub char_end: usize,
    /// Ordered fold of the crums of every entry overlapping the
    /// range (structural identity of the covered content).
    pub range_crum: [u8; 32],
    /// The edition's root crum at notarization time — the state the
    /// range was quoted from.
    pub root_crum: [u8; 32],
    /// BLAKE3 of the excerpt text (what the reader saw).
    pub excerpt_hash: [u8; 32],
    /// Server signature over all of the above.
    pub signature: [u8; 64],
    /// Unix seconds at notarization.
    pub timestamp: u64,
}

/// Compute the range crum over an edition: every entry whose char
/// extent overlaps [start, end), folded in document order.
pub fn range_crum(edition: &Edition, start: usize, end: usize) -> Option<[u8; 32]> {
    if start >= end {
        return None;
    }
    let mut hasher = blake3::Hasher::new();
    hasher.update(RANGE_CRUM_DOMAIN);
    hasher.update(&(start as u64).to_le_bytes());
    hasher.update(&(end as u64).to_le_bytes());
    let entries = edition.cached_entries();
    let starts = edition.cached_char_starts();
    let mut cum = 0usize;
    for (_, carrier) in entries {
        let len = carrier.char_len();
        if len == 0 {
            continue;
        }
        let entry_start = cum;
        let entry_end = cum + len;
        cum = entry_end;
        if entry_end <= start || entry_start >= end {
            continue;
        }
        // Entry crum: element fingerprint + provenance identity.
        let mut eh = blake3::Hasher::new();
        eh.update(b"xn-entry");
        eh.update(&carrier.element.content_fingerprint());
        if let Some(p) = &carrier.provenance {
            eh.update(&p.author_public_key);
            eh.update(&p.timestamp.to_le_bytes());
        }
        hasher.update(eh.finalize().as_bytes());
        let _ = starts;
    }
    Some(*hasher.finalize().as_bytes())
}

/// BLAKE3 of the excerpt text (the reader-visible content).
pub fn excerpt_hash(text: &str) -> [u8; 32] {
    let mut h = blake3::Hasher::new();
    h.update(EXCERPT_DOMAIN);
    h.update(text.as_bytes());
    *h.finalize().as_bytes()
}

/// The bytes a notarization signature commits to.
pub fn notarization_payload(n: &RangeNotarization) -> Vec<u8> {
    let mut v = Vec::with_capacity(160);
    v.extend_from_slice(NOTARIZATION_DOMAIN);
    v.extend_from_slice(&n.work_id.to_le_bytes());
    v.extend_from_slice(&(n.char_start as u64).to_le_bytes());
    v.extend_from_slice(&(n.char_end as u64).to_le_bytes());
    v.extend_from_slice(&n.range_crum);
    v.extend_from_slice(&n.root_crum);
    v.extend_from_slice(&n.excerpt_hash);
    v.extend_from_slice(&n.timestamp.to_le_bytes());
    v
}

impl RangeNotarization {
    /// Verify the quoted text matches the notarization (WHAT was
    /// quoted) — no document required.
    pub fn verify_excerpt(&self, text: &str) -> bool {
        excerpt_hash(text) == self.excerpt_hash
    }

    /// Verify the signature (THAT the server attested it).
    #[cfg(feature = "server")]
    pub fn verify_signature(&self, verifying_key: &ed25519_dalek::VerifyingKey) -> bool {
        let sig = ed25519_dalek::Signature::from_bytes(&self.signature);
        use ed25519_dalek::Verifier;
        verifying_key
            .verify(&notarization_payload(self), &sig)
            .is_ok()
    }

    /// Verify against a live edition: the range crum must
    /// recompute exactly (the content is still there, unchanged).
    pub fn verify_against_edition(&self, edition: &Edition) -> bool {
        match range_crum(edition, self.char_start, self.char_end) {
            Some(rc) => rc == self.range_crum,
            None => false,
        }
    }

    /// FR-171: portable JSON form. Fixed schema, all byte fields
    /// hex-encoded — any third-party verifier can re-derive the
    /// signed bytes from this shape without xudanu code (the
    /// canonical signed bytes are `notarization_payload`, whose
    /// field order mirrors this struct). The signature does NOT
    /// cover the JSON itself; it covers the payload these fields
    /// name.
    #[cfg(feature = "serde")]
    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "work_id": self.work_id,
            "char_start": self.char_start as u64,
            "char_end": self.char_end as u64,
            "range_crum": hex_encode(&self.range_crum),
            "root_crum": hex_encode(&self.root_crum),
            "excerpt_hash": hex_encode(&self.excerpt_hash),
            "signature": hex_encode(&self.signature),
            "timestamp": self.timestamp,
        })
    }

    /// FR-171: parse the portable JSON form. Strict: wrong-length
    /// hex, missing fields, or non-numeric values are errors, not
    /// silent defaults — a malformed receipt must never verify.
    #[cfg(feature = "serde")]
    pub fn from_json(v: &serde_json::Value) -> Result<Self, String> {
        let obj = v
            .as_object()
            .ok_or_else(|| "receipt must be a JSON object".to_string())?;
        let work_id = v
            .get("work_id")
            .and_then(|x| x.as_u64())
            .ok_or("receipt missing numeric work_id")?;
        let char_start = v
            .get("char_start")
            .and_then(|x| x.as_u64())
            .ok_or("receipt missing numeric char_start")? as usize;
        let char_end = v
            .get("char_end")
            .and_then(|x| x.as_u64())
            .ok_or("receipt missing numeric char_end")? as usize;
        let range_crum = obj
            .get("range_crum")
            .and_then(|x| x.as_str())
            .ok_or("receipt missing range_crum hex")?;
        let root_crum = obj
            .get("root_crum")
            .and_then(|x| x.as_str())
            .ok_or("receipt missing root_crum hex")?;
        let excerpt_hash = obj
            .get("excerpt_hash")
            .and_then(|x| x.as_str())
            .ok_or("receipt missing excerpt_hash hex")?;
        let signature = obj
            .get("signature")
            .and_then(|x| x.as_str())
            .ok_or("receipt missing signature hex")?;
        let timestamp = v
            .get("timestamp")
            .and_then(|x| x.as_u64())
            .ok_or("receipt missing numeric timestamp")?;
        Ok(RangeNotarization {
            work_id,
            char_start,
            char_end,
            range_crum: hex_decode(range_crum)?,
            root_crum: hex_decode(root_crum)?,
            excerpt_hash: hex_decode(excerpt_hash)?,
            signature: hex_decode(signature)?,
            timestamp,
        })
    }
}

/// BLAKE3 domain separators for whole-work notarization (FR-173;
/// never cross-wired with the span domains above).
const WORK_CONTENT_DOMAIN: &[u8] = b"xudanu-work-content-v1";
const WORK_NOTARIZATION_DOMAIN: &[u8] = b"xudanu-work-notarization-v1";

/// FR-173: whole-work notarization. The document-level sibling of
/// `RangeNotarization` — binds the RESOLVED reading (what
/// `read_work` serves: transclusions resolved to their live source
/// text) to the work's state at notarization time. Anyone can
/// verify WHAT was read (content hash; no document store needed)
/// and WHICH state it came from (revision + root crum, or trust the
/// signature).
#[derive(Debug, Clone, PartialEq)]
pub struct WorkNotarization {
    pub work_id: u64,
    /// The work's revision count at notarization time.
    pub revision: u64,
    /// Domain-separated BLAKE3 of the resolved reading.
    pub content_hash: [u8; 32],
    /// Char count of the resolved reading.
    pub char_count: u64,
    /// The edition's root crum at notarization time — the state the
    /// reading came from.
    pub root_crum: [u8; 32],
    /// Server signature over all of the above.
    pub signature: [u8; 64],
    /// Unix seconds at notarization.
    pub timestamp: u64,
}

/// BLAKE3 of the resolved reading (the reader-visible document).
pub fn work_content_hash(text: &str) -> [u8; 32] {
    let mut h = blake3::Hasher::new();
    h.update(WORK_CONTENT_DOMAIN);
    h.update(text.as_bytes());
    *h.finalize().as_bytes()
}

/// The bytes a work notarization signature commits to.
pub fn work_notarization_payload(n: &WorkNotarization) -> Vec<u8> {
    let mut v = Vec::with_capacity(160);
    v.extend_from_slice(WORK_NOTARIZATION_DOMAIN);
    v.extend_from_slice(&n.work_id.to_le_bytes());
    v.extend_from_slice(&n.revision.to_le_bytes());
    v.extend_from_slice(&n.content_hash);
    v.extend_from_slice(&n.char_count.to_le_bytes());
    v.extend_from_slice(&n.root_crum);
    v.extend_from_slice(&n.timestamp.to_le_bytes());
    v
}

impl WorkNotarization {
    /// Verify the document text matches the notarization (WHAT was
    /// read) — no document store required.
    pub fn verify_content(&self, text: &str) -> bool {
        work_content_hash(text) == self.content_hash
    }

    /// Verify the signature (THAT the server attested it).
    #[cfg(feature = "server")]
    pub fn verify_signature(&self, verifying_key: &ed25519_dalek::VerifyingKey) -> bool {
        let sig = ed25519_dalek::Signature::from_bytes(&self.signature);
        use ed25519_dalek::Verifier;
        verifying_key
            .verify(&work_notarization_payload(self), &sig)
            .is_ok()
    }

    /// FR-173: portable JSON form, the same discipline as the span
    /// receipt — fixed schema, hex byte fields; the signature
    /// commits to `work_notarization_payload` (whose field order
    /// mirrors this shape), never the JSON bytes themselves. The
    /// `"type": "work"` discriminator lets one verifier accept both
    /// receipt kinds; span receipts predate the field and remain
    /// valid unchanged.
    #[cfg(feature = "serde")]
    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "type": "work",
            "work_id": self.work_id,
            "revision": self.revision,
            "content_hash": hex_encode(&self.content_hash),
            "char_count": self.char_count,
            "root_crum": hex_encode(&self.root_crum),
            "timestamp": self.timestamp,
            "signature": hex_encode(&self.signature),
        })
    }

    /// FR-173: strict parse. Missing or wrong type discriminator,
    /// wrong-length hex, missing fields, or non-numeric values are
    /// errors, not silent defaults — a malformed receipt must never
    /// verify.
    #[cfg(feature = "serde")]
    pub fn from_json(v: &serde_json::Value) -> Result<Self, String> {
        let obj = v
            .as_object()
            .ok_or_else(|| "receipt must be a JSON object".to_string())?;
        match v.get("type").and_then(|x| x.as_str()) {
            Some("work") => {}
            Some(other) => return Err(format!("receipt type is {:?}, expected \"work\"", other)),
            None => return Err("work receipt missing type discriminator".to_string()),
        }
        let work_id = v
            .get("work_id")
            .and_then(|x| x.as_u64())
            .ok_or("receipt missing numeric work_id")?;
        let revision = v
            .get("revision")
            .and_then(|x| x.as_u64())
            .ok_or("receipt missing numeric revision")?;
        let content_hash = obj
            .get("content_hash")
            .and_then(|x| x.as_str())
            .ok_or("receipt missing content_hash hex")?;
        let char_count = v
            .get("char_count")
            .and_then(|x| x.as_u64())
            .ok_or("receipt missing numeric char_count")?;
        let root_crum = obj
            .get("root_crum")
            .and_then(|x| x.as_str())
            .ok_or("receipt missing root_crum hex")?;
        let timestamp = v
            .get("timestamp")
            .and_then(|x| x.as_u64())
            .ok_or("receipt missing numeric timestamp")?;
        let signature = obj
            .get("signature")
            .and_then(|x| x.as_str())
            .ok_or("receipt missing signature hex")?;
        Ok(WorkNotarization {
            work_id,
            revision,
            content_hash: hex_decode(content_hash)?,
            char_count,
            root_crum: hex_decode(root_crum)?,
            signature: hex_decode(signature)?,
            timestamp,
        })
    }
}

#[cfg(feature = "serde")]
fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

#[cfg(feature = "serde")]
fn hex_decode<const N: usize>(s: &str) -> Result<[u8; N], String> {
    let bytes = s.as_bytes();
    if bytes.len() != N * 2 {
        return Err(format!("expected {} hex chars, got {}", N * 2, bytes.len()));
    }
    let mut out = [0u8; N];
    for (i, chunk) in bytes.chunks(2).enumerate() {
        let hi = (chunk[0] as char).to_digit(16).ok_or("invalid hex")? as u8;
        let lo = (chunk[1] as char).to_digit(16).ok_or("invalid hex")? as u8;
        out[i] = (hi << 4) | lo;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_crum_covers_only_the_range() {
        let ed = Edition::from_text("hello world");
        let full = range_crum(&ed, 0, 11).expect("full range");
        let part = range_crum(&ed, 0, 5).expect("partial");
        assert_ne!(full, part);
        assert_eq!(range_crum(&ed, 3, 3), None, "empty range");
        // Same range on identical content: deterministic.
        let ed2 = Edition::from_text("hello world");
        assert_eq!(part, range_crum(&ed2, 0, 5).unwrap());
        // Different covered content: different crum. ([0,5) is
        // "hello" in both — only the tail differs, so quote the
        // tail.)
        let ed3 = Edition::from_text("hello worlds");
        let tail = range_crum(&ed, 9, 11).unwrap();
        assert_ne!(tail, range_crum(&ed3, 10, 12).unwrap());
        // Equal covered content in different-length docs: equal.
        assert_eq!(part, range_crum(&ed3, 0, 5).unwrap());
    }

    #[test]
    fn excerpt_hash_is_domain_separated() {
        assert_eq!(excerpt_hash("text"), excerpt_hash("text"));
        assert_ne!(excerpt_hash("text"), excerpt_hash("texu"));
        // Not equal to a raw blake3 of the same bytes.
        assert_ne!(excerpt_hash("text"), *blake3::hash(b"text").as_bytes());
    }

    #[test]
    fn payload_commits_to_every_field() {
        let base = RangeNotarization {
            work_id: 1,
            char_start: 0,
            char_end: 5,
            range_crum: [1; 32],
            root_crum: [2; 32],
            excerpt_hash: [3; 32],
            signature: [0; 64],
            timestamp: 42,
        };
        let p0 = notarization_payload(&base);
        let mut m = base.clone();
        m.work_id = 2;
        assert_ne!(p0, notarization_payload(&m));
        let mut m = base.clone();
        m.char_start = 1;
        assert_ne!(p0, notarization_payload(&m));
        let mut m = base.clone();
        m.range_crum = [9; 32];
        assert_ne!(p0, notarization_payload(&m));
        let mut m = base.clone();
        m.timestamp = 43;
        assert_ne!(p0, notarization_payload(&m));
    }

    #[cfg(feature = "serde")]
    #[test]
    fn json_roundtrip_preserves_every_field() {
        let n = RangeNotarization {
            work_id: 0xdeadbeef,
            char_start: 3,
            char_end: 9,
            range_crum: [0xab; 32],
            root_crum: [0xcd; 32],
            excerpt_hash: [0xef; 32],
            signature: [0x12; 64],
            timestamp: 1_700_000_000,
        };
        let v = n.to_json();
        let back = RangeNotarization::from_json(&v).unwrap();
        assert_eq!(n, back);
    }

    #[cfg(feature = "serde")]
    #[test]
    fn json_rejects_malformed_receipts() {
        // Missing field.
        let mut v = RangeNotarization {
            work_id: 1,
            char_start: 0,
            char_end: 5,
            range_crum: [1; 32],
            root_crum: [2; 32],
            excerpt_hash: [3; 32],
            signature: [4; 64],
            timestamp: 42,
        }
        .to_json();
        v.as_object_mut().unwrap().remove("signature");
        assert!(RangeNotarization::from_json(&v).is_err());
        // Wrong-length hex (tamper truncation).
        let mut v = RangeNotarization {
            work_id: 1,
            char_start: 0,
            char_end: 5,
            range_crum: [1; 32],
            root_crum: [2; 32],
            excerpt_hash: [3; 32],
            signature: [4; 64],
            timestamp: 42,
        }
        .to_json();
        v["range_crum"] = serde_json::json!("0123");
        assert!(RangeNotarization::from_json(&v).is_err());
        // Non-hex characters.
        v["range_crum"] = serde_json::json!("zz".repeat(32));
        assert!(RangeNotarization::from_json(&v).is_err());
        // Non-object root.
        assert!(RangeNotarization::from_json(&serde_json::json!("nope")).is_err());
    }

    #[test]
    fn work_content_hash_is_domain_separated() {
        assert_eq!(work_content_hash("text"), work_content_hash("text"));
        assert_ne!(work_content_hash("text"), work_content_hash("texu"));
        // Not equal to a raw blake3 of the same bytes.
        assert_ne!(work_content_hash("text"), *blake3::hash(b"text").as_bytes());
        // Not equal to the span receipt's excerpt hash.
        assert_ne!(work_content_hash("text"), excerpt_hash("text"));
        // Not equal to a DIFFERENT work's identical text? It is —
        // the hash covers content only; work identity is signed in
        // the payload, not the hash.
        assert_eq!(work_content_hash("a"), work_content_hash("a"));
    }

    #[test]
    fn work_payload_commits_to_every_field() {
        let base = WorkNotarization {
            work_id: 1,
            revision: 7,
            content_hash: [3; 32],
            char_count: 11,
            root_crum: [2; 32],
            signature: [0; 64],
            timestamp: 42,
        };
        let p0 = work_notarization_payload(&base);
        let mut m = base.clone();
        m.work_id = 2;
        assert_ne!(p0, work_notarization_payload(&m));
        let mut m = base.clone();
        m.revision = 8;
        assert_ne!(p0, work_notarization_payload(&m));
        let mut m = base.clone();
        m.content_hash = [9; 32];
        assert_ne!(p0, work_notarization_payload(&m));
        let mut m = base.clone();
        m.char_count = 12;
        assert_ne!(p0, work_notarization_payload(&m));
        let mut m = base.clone();
        m.root_crum = [9; 32];
        assert_ne!(p0, work_notarization_payload(&m));
        let mut m = base.clone();
        m.timestamp = 43;
        assert_ne!(p0, work_notarization_payload(&m));
    }

    #[cfg(feature = "serde")]
    #[test]
    fn work_json_roundtrip_preserves_every_field() {
        let n = WorkNotarization {
            work_id: 0xdeadbeef,
            revision: 6,
            content_hash: [0xab; 32],
            char_count: 1234,
            root_crum: [0xcd; 32],
            signature: [0x12; 64],
            timestamp: 1_700_000_000,
        };
        let v = n.to_json();
        assert_eq!(v["type"], "work");
        let back = WorkNotarization::from_json(&v).unwrap();
        assert_eq!(n, back);
    }

    #[cfg(feature = "serde")]
    #[test]
    fn work_json_rejects_malformed_receipts() {
        let sample = WorkNotarization {
            work_id: 1,
            revision: 7,
            content_hash: [3; 32],
            char_count: 11,
            root_crum: [2; 32],
            signature: [4; 64],
            timestamp: 42,
        };
        // Missing field.
        let mut v = sample.to_json();
        v.as_object_mut().unwrap().remove("signature");
        assert!(WorkNotarization::from_json(&v).is_err());
        // Missing type discriminator.
        let mut v = sample.to_json();
        v.as_object_mut().unwrap().remove("type");
        assert!(WorkNotarization::from_json(&v).is_err());
        // Wrong type discriminator (a span receipt relabeled).
        let mut v = sample.to_json();
        v["type"] = serde_json::json!("span");
        assert!(WorkNotarization::from_json(&v).is_err());
        // Wrong-length hex (tamper truncation).
        let mut v = sample.to_json();
        v["content_hash"] = serde_json::json!("0123");
        assert!(WorkNotarization::from_json(&v).is_err());
        // Non-hex characters.
        v["content_hash"] = serde_json::json!("zz".repeat(32));
        assert!(WorkNotarization::from_json(&v).is_err());
        // Non-numeric revision.
        let mut v = sample.to_json();
        v["revision"] = serde_json::json!("seven");
        assert!(WorkNotarization::from_json(&v).is_err());
        // Non-object root.
        assert!(WorkNotarization::from_json(&serde_json::json!("nope")).is_err());
    }

    #[test]
    fn work_verify_content_checks_the_reading() {
        let n = WorkNotarization {
            work_id: 1,
            revision: 7,
            content_hash: work_content_hash("the document"),
            char_count: 12,
            root_crum: [2; 32],
            signature: [0; 64],
            timestamp: 42,
        };
        assert!(n.verify_content("the document"));
        assert!(!n.verify_content("the documenX"));
        assert!(!n.verify_content("the document "));
    }
}
