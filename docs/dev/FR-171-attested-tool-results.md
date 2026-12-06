# FR-171: Attested Tool Results — Every MCP Read Proves Itself

- **ID:** FR-171
- **Status:** Proposed (drafted 2026-12-06)
- **Parent:** FR-141 (Docuverse MCP server), FR-160 (MCP read-surface
  batch)
- **Lineage:** FR-157 (endorsement trust fabric — dormant), FR-61
  (provenance validation kit), FR-163 (mirror-fetch — the
  content-addressing insight this FR extends to tool results)

## Problem

MCP read tools return docuverse content with integrity but no
authenticity. The agent — and the human behind it — must trust the
relay: nothing in the response proves the text is really what work N
says, at the state claimed. The machinery to prove it exists, but is
not attached:

- `read_span` already returns a BLAKE3 `content_hash` and pins the
  revision — the integrity half, and the right discipline (its
  description: "quote from this, not from memory"). But the hash is
  self-reported: the same server that could lie computed it. A hash
  without a signature cannot detect a lying relay, only a corrupt
  one.
- `read_work` (resolved reading) returns no hash at all.
- The provenance self-check tool is **in-band** — the server vouching
  for itself through the same channel it could be lying through.
- `xudanu-verify` is independent, but needs the data dir — local
  clients only. Remote MCP clients (WebSocket path) have no
  verification route at all.
- The write path already signs (revisions are signed as LLM-authored);
  the read path is mute.

This is the web-link shape exactly: one-way, unverifiable, the
intermediary trusted because there is nothing else to be. Every other
MCP server in the ecosystem has the same hole — tool results are
tamperable and fabricatable, which is a live anxiety (prompt
injection through tool outputs) with no cryptographic answer
anywhere. Nobody can write that answer without a document store that
already attests its content. We have one.

## Key insight

Attestation inverts the trust requirement (FR-163's insight, moved
from mirrors to tools): **you do not need to trust the MCP relay,
only the signature.** `read_span` already embodies the hash half —
verify content, don't trust the channel. The missing half is the
signature: a self-reported hash catches corruption, only a signature
under the server's identity key catches a lie. And the notarization
receipt already proves "this passage existed in this work, in this
state" to anyone holding the server's public key — *without access
to the document* (`excerpt_hash + range_crum + root_crum`). Read
responses just don't carry it yet. This FR attaches it.

## What exists (inventory — no new cryptography needed)

- `read_span`'s BLAKE3 `content_hash` + revision pinning: the
  integrity half, shipped and taught in the tool description
- Notarization receipts: `notarize.rs`, server-key-signed passage
  proofs designed for third-party verification without the document
- Server identity keys: `crypto/server_identity.rs` (+ rotation
  proofs in `key_history`)
- Content addressing: BLAKE3 fingerprints (already the basis of the
  `verified` state)
- Signed-response precedent at the federation boundary:
  `federated_search` returns signed peer responses
- Standalone verifier: `xudanu-verify` (data-dir integrity, chained
  logs, key rotation, per-work signatures)
- Provenance export/self-check MCP tools (PROV-JSON, live-vs-drifted
  transclusions)
- Tamper-test discipline: `tests/attestation-fixtures/`
  (forged-signature, tampered-content, broken-chain, unsigned-spans)
- 23 MCP read tools on both paths (local data-dir, remote WS), per
  FR-159/160

## Design sketch

1. **Attested response envelopes.** Read tools return, alongside
   content, an `attestation` object: work id, span/revision state,
   BLAKE3 of the returned content, the notarization-style receipt,
   and the server's signature over the whole envelope. Start with
   `read_span` — the hash half already ships there, so the envelope
   is purely additive — then `read_work` and `search_works` (the
   tools whose output gets quoted); the envelope type is shared so
   the remaining read tools can adopt it one commit at a time.

2. **Independent verification, two routes.**
   - `xudanu-verify --response <saved.json> --key <pinned.pub>`:
     verifies a saved response offline — no server, no data dir.
     This is the strong path.
   - An MCP `verify_attestation` tool for in-band convenience,
     labeled honestly as convenience — in-band verification of the
     channel is circular; the docuverse answer is out-of-band keys.

3. **Key distribution.** The server's public identity key surfaces in
   the MCP initialize handshake and in the server directory (FR-6).
   Clients pin on first use (TOFU) or pre-pin from the directory.
   Rotation proofs already exist (`key_history`), so pinning survives
   key rotation. Honest note: TOFU is the weak edge; pre-pinned
   directory keys are the strong path; both are offered.

4. **State pinning.** The envelope names the work's state (edition /
   revision) so "read at version V" is reproducible — the same
   content fingerprints the `verified` state already uses.

## Claims (honest, per the claim-strength discipline)

What this proves: the response content is bit-identical to the
attested state; the binding is to the server's identity key.

What it does NOT prove: the server remains the key→identity trust
root (compromised server = compromised attribution — same conditional
claim as the core provenance table); availability and freshness are
different claims (a server can decline to serve, or serve stale —
attestation makes the staleness *visible*, not impossible);
timestamps remain server-clocked.

Reconcile before the essay: the claims doc lists external timestamp
anchoring as a gap while FR-81 cites OTS anchoring (FR-60) as
in-tree — one is stale.

## Effort

Small-to-medium: one envelope type, one signing path (reuse
`server_identity`), one verify function shared by the CLI and the
tool, key surfacing in the handshake/directory, and tests extending
`attestation-fixtures` (`mcp-tampered-response.json`,
`mcp-forged-envelope.json`, `replayed-attestation.json`). No new
primitives — a joining move.

## After it ships

Essay 04 — *Attested tool access* (see
`~/Documents/xudanu-outreach/essay-queue.md`): the web link was
one-way and mute; tool results are one-way and mute the same way;
the Gold link's answer was both-ends-know, and the answer for
machine readers is both-ends-can-prove. Strongest told running.
