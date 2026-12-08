# FR-171: Attested Tool Results — Every MCP Read Proves Itself

- **ID:** FR-171
- **Status:** Implemented (2026-12-06) — both MCP paths, offline CLI
  verification, wire op, fixtures; suites green; live-proven with
  the real binaries (see What shipped). Deployed 2026-12-08: both
  public doors (xudanu.com, demo.xudanu.com) run v1.23.0 — the
  first tagged release carrying the attest tools — with the
  identity keys unchanged across the swap (receipts verify against
  the same published `server_id` as before the deploy) and the
  attest round trip verified live against both. Remaining:
  adoption by remaining read tools.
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

## Design (settled by code recon + standards review, 2026-12-06)

The envelope already exists: `RangeNotarization` (notarize.rs) —
canonical `notarization_payload`, `verify_excerpt`,
`verify_signature`, `verify_against_edition`. This FR is a joining
move: produce notarizations at the MCP layer, and give verifiers a
route that needs neither the document nor the data dir.

1. **An `attest_span` tool, both paths.** One new MCP tool,
   `attest_span(work, start, end, revision?)`, returning what
   `read_span` returns — the verbatim slice, its BLAKE3
   `content_hash`, revision pin, uri — plus an `attestation` object:
   the `RangeNotarization` (excerpt_hash, range_crum, root_crum,
   work/revision state) signed by the server's identity key. The
   server re-reads the span from the edition at response time and
   signs what it read — never client-asserted content (the
   `materialize_with_provenance` discipline: sign at the moment of
   state transition). Quoting agents make one call and carry the
   receipt with the quote. Local path: `mcp::call_tool` (the single
   choke point; `AgentSession` holds the `Server` and its keypair);
   remote path: `mcp_ws::call_tool_remote`. `read_span`'s response
   gains the same object (shared construction, purely additive);
   remaining read tools adopt it one commit at a time.

2. **Offline verification: `xudanu-verify --receipt`.**
   `--receipt <saved.json> --key <pinned.pub>` verifies a saved
   attestation with no server and no data dir: the signature against
   the pinned key, the `excerpt_hash` against the quoted text. The
   receipt is the portable artifact — the thing a citation carries.
   This is the strong path; an in-band `verify_receipt` tool is
   convenience, labeled honestly (verifying the channel through the
   channel is circular; the docuverse answer is out-of-band keys).

3. **Key distribution — existing routes, no new surface.** The
   verifying key is already served by `well_known_identity()` at the
   HTTP transport (handler.rs:325). Additive surfacing: the stdio
   MCP `initialize` response's `serverInfo` gains the key (our
   server implements the 2025-era handshake, which SDK v2 hosts
   still serve; under the 2026-07-28 stateless revision identity
   rides `_meta` serverInfo instead — both routes carry the same
   key), plus the server directory (FR-6). Clients pin on first use
   (TOFU — the weak edge, honestly labeled) or pre-pin (the strong
   path). Rotation proofs already exist (`key_history`), so pinning
   survives rotation.

4. **Self-describing receipts (domain separation, as shipped).**
   The receipt's claim is exactly its fields — work, span, root
   crum, excerpt hash, timestamp — and never mentions the minting
   tool, so cross-tool replay cannot inflate a claim: a receipt
   minted for `attest_span` proves only "work W, chars [s,e), this
   state," and nothing about search results or anything else.
   Separation from every other crum use is `NOTARIZATION_DOMAIN`
   (`xudanu-notarization-v1`, unchanged — pre-existing receipts
   stay valid). Span-specificity is tested: a receipt for [0,5)
   fails the excerpt check for any other text.

5. **State honesty.** A stale receipt is not rejected, it reports
   its state: "true at revision R." Verification states exactly
   what is proven (bit-identity with the attested state) and what
   is not (freshness, availability, server trust-root).

6. **Canonical form.** The receipt is a fixed struct; the signed
   bytes are its canonical serialization in fixed field order (the
   RFC 8785 JCS discipline applied to a fixed schema — no
   arbitrary-JSON canonicalization needed). All fields are
   strings/integers/hex, so mapping onto a future JCS-based MCP
   attestation standard is mechanical.

## Standards posture (reviewed 2026-12-06)

**"MCP 2": there is no 2.0.** MCP versions by date. Current
revision: 2026-07-28 — the stateless overhaul (no initialize
handshake on HTTP transports; protocol version + identity ride
`_meta`; `structuredContent`/`outputSchema`; Roots/Sampling/Logging
deprecated). SDK v2 lines serve both eras. The Nov 24, 2026
anniversary features (Skills over MCP beta, Tasks + Elicitation GA,
File Uploads soon) are extensions, not a new revision; next spec
2027-03-30, then six-monthly. Nothing in this FR depends on an era:
additive result fields are ignored by unextended hosts in both.

**Core spec: conform; extend only through sanctioned channels.**
The attestation rides the tool-result JSON (declared in the tool's
output schema; `structuredContent` in the new era); the JSON-RPC
envelope is untouched; any `_meta` keys follow the reverse-domain
convention (`io.dgjones.xudanu/...`). Unknown-field tolerance is
what makes the addition backward- and forward-safe.

**Signed results are not standardized yet — align, don't wait.**
The ecosystem is converging on exactly this problem:
- SEP-2787 (tool-call attestation, Extensions Track): call-side
  signed envelopes in `_meta`, JCS canonical JSON, detached
  signatures — the precedent for evidence riding `_meta`
- SEP-2828 (server-signed execution records; withdrawn as a SEP,
  shipping in Vaara): decision + outcome records with a commitment
  over the *result* — result-side, commitment-only for privacy
- #3354 (verifiable tool results — ZK/TEE proofs attached to
  tools/call results; closed, pre-SEP): negotiated via the
  extensions capability map, vendor-prefixed namespace
- SEP-2809 ATSA (merged): offline-signed server clearance published
  at a well-known URI, checked against a pinned trust root — the
  same shape as our `well_known_identity` route
- SEP-2817 (merged): client-asserted audit context in `_meta`,
  explicitly "not authorization evidence" — the honest separation
  of what was claimed from what is proven

No final standard exists for signed results (even the File Uploads
draft asks whether results' `_meta` is the right place). The
convergent conventions — evidence in result JSON/`_meta`, canonical
form, detached signatures, namespaced keys — are exactly what this
FR adopts, so xudanu receipts map onto whatever lands.

**Adjacent standards reused, not reinvented:** Ed25519 (RFC 8032)
via the existing `sign.rs` wrapper; BLAKE3; W3C PROV-JSON (already
exported — the receipt's semantic home); C2PA as the asset-level
complement (per the claims-doc landscape).

## What shipped (2026-12-06)

- **`attest_span` tool, both paths** — the quoting read: verbatim
  slice, BLAKE3 `content_hash`, uri, the signed `RangeNotarization`
  as `attestation`, and `server_id` (the verifying key hex, for
  TOFU; pre-pin from `/.well-known/xudanu-server.json` for the
  strong path). The server signs what IS: it re-reads the span at
  response time; both paths guard that the returned text pairs with
  the receipt (`verify_excerpt`).
- **`read_span` carries the receipt on fresh reads** (the current
  state is what a receipt can attest); revision-pinned reads stay
  unattested — honest, and `attest_span` refuses a `revision`
  argument outright.
- **`verify_receipt` tool, both paths** — signature, excerpt, and
  live-state report, with the in-band circularity labeled in the
  tool description. Stale receipts report state, not failure.
- **`xudanu-verify --receipt <file> --key <hex>`** — the strong
  path: fully offline, no server, no data dir. Accepts the whole
  attest_span response (embedded text) or a bare receipt. Exit
  0/1, JSON report.
- **`notarize_range` wire op** (`0x1e05`, contract pin updated) so
  remote MCP clients reach the same receipts; read-only dispatch;
  `notarize_range` is now `&self` (it never mutated).
- **Key surfacing**: the stdio `initialize` response's `serverInfo`
  gains `verifying_key` (local: from the server; remote: fetched
  over the wire via `crypto_get_public_key`).
- **Receipt JSON form** on `RangeNotarization` (`to_json` /
  `from_json`, strict parse — malformed receipts never verify).
- **Fixtures**: `tests/attestation-fixtures/mcp-receipt-valid.json`
  (+ pinned `.key`) and `mcp-receipt-forged.json`, generated from a
  real run by an ignored generator test; a consumer test pins the
  receipt contract in CI.
- **Live proof, real binaries**: fresh data dir → `xudanu-mcp`
  creates a work and attests a span over stdio → the saved response
  verifies offline (`xudanu-verify --receipt`, exit 0) → a
  one-character tampered quote fails the excerpt check (exit 1) →
  a wrong pinned key fails the signature. Remote path proven by
  `tests/mcp_ws.rs` against a real Axum + WebSocket server.

Suites: lib 3900/3900, integration 349/349, mcp_ws 3/3,
wire_contract, wire_doc, transport_sweep all green.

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

Small: one tool + one attached field (shared construction), one
signing call (reuse `notarize.rs` + the server keypair), one verify
function shared by the CLI and the in-band tool, key surfacing in
initialize/well-known, and tests extending `attestation-fixtures`
(roundtrip; one-bit tamper; wrong key; cross-tool domain confusion;
stale-revision honesty). No new primitives — a joining move.

## After it ships

Essay 04 — *Attested tool access* (see
`~/Documents/xudanu-outreach/essay-queue.md`): the web link was
one-way and mute; tool results are one-way and mute the same way;
the Gold link's answer was both-ends-know, and the answer for
machine readers is both-ends-can-prove. Strongest told running.
