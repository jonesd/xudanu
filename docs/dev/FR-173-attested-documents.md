# FR-173: Attested Documents — Whole-Work Receipts on MCP

- **ID:** FR-173
- **Status:** Implemented (2026-12-07, same day as the design; suite
  green, live-proofed end-to-end against a real server + binaries)
- **Parent:** FR-171 (attested tool results — the deferred adoption,
  lifted from spans to the unit agents actually consume)
- **Lineage:** FR-141 (Docuverse MCP server), FR-159 (agent skills),
  FR-160 (MCP read-surface batch), the HTTP public work API
  (`GET /api/public/work/{id}` — the document-attestation precedent
  this FR brings to MCP), FR-63 (forensic integrity — adjacent,
  post-hoc detection, stays out of the read path)

## Problem

FR-171 made spans provable: `attest_span` mints a server-signed
receipt a client can verify offline, and `read_span` carries it. But
the span is the quoting unit — the unit an AI agent actually consumes
is the document. `read_work` returns `text, title, revision_count,
uri, span_ranges` and nothing else: **no hash, no signature** — the
one MCP tool every agent reaches for first is the one tool that
proves nothing. An agent (and the human behind it) must trust the
relay: nothing in the response shows the text is really what work N
says, at the state claimed.

Meanwhile "normal documents" already carry crypto two other ways:
the HTTP public API returns `content_hash_blake3` plus
`server_signature` (Ed25519 over `content_hash|namespace|revision`),
and the write path signs every revision. The machinery exists; it is
simply not attached to the MCP document read.

The strategic frame (2026-12-07): **AI use of MCP servers is the
audience.** Every other MCP server returns tamperable, fabricatable
tool results; prompt-injection through tool outputs is a live
ecosystem anxiety with no cryptographic answer deployed. The pitch
xudanu can make alone: *the MCP server whose results an agent can
prove.* A span receipt serves the quoting agent; a document receipt
serves every agent — and it must be **agent-executable to verify**:
the tool descriptions state the guarantee, the guide carries a
self-contained verification snippet, and the offline CLI stays the
strong path.

## Key insight

The receipt machinery generalizes without new cryptography.
`RangeNotarization` proves "work W, chars [s,e), this state";
a `WorkNotarization` proves "work W, revision R, this whole text"
under the same discipline FR-171 settled:

- **sign what IS** — the server resolves the current reading at
  response time and signs what it read, never client-asserted content;
- **domain separation** — a new signing domain, so a span receipt
  can never be replayed as a work receipt or vice versa;
- **self-describing** — the receipt's claim is exactly its fields
  (work, revision, content hash, char count, root crum, timestamp),
  never the minting tool, so cross-tool replay cannot inflate a claim;
- **state honesty** — a stale receipt reports its state ("true at
  revision R"), never pretending freshness;
- **strict parse** — malformed receipts never verify;
- **fixed canonical form** — fixed field order, strings/ints/hex
  only, mapping onto a future JCS-based standard mechanically.

## What exists (inventory — no new cryptography needed)

- `RangeNotarization` + domains + strict JSON: `src/edition/notarize.rs`
- Signing entry point pattern: `Server::notarize_range`
  (`src/server/server.rs:10791`, SECURITY log, sign-at-response-time),
  `verify_notarization` :10846
- Local MCP join point: `mcp.rs::call_tool` — `read_work` :724
  (the unattested document read), `attest_span` :836, `verify_receipt`
  :902, shared verifier `verify_receipt_value` :1785
- Remote MCP join point: `mcp_ws.rs` — `read_work` :295,
  `attest_span` :386, `wire_verifying_key` :236
- Wire op pattern: `NotarizeRange` opcode `0x1e05`
  (`transport/protocol.rs:834`, read-only dispatch
  `transport/dispatch.rs:5663`)
- Offline verifier: `xudanu-verify --receipt <file> --key <hex>`
- Key surfacing: `serverInfo.verifying_key` on `initialize`
  (both paths), `/.well-known/xudanu-server.json` (pre-pin path)
- HTTP public work API precedent: `Server::public_work_edition`
  (`server.rs:9590`) — `content_hash_blake3`, span provenance,
  `server_signature`; stays as shipped (its signature form predates
  the receipt discipline; MCP gets the stronger shape, additive)
- Tamper-test discipline: `tests/attestation-fixtures/`
- The guide: `docs/mcp-guide.html` — the published user-facing
  contract, already documenting FR-171's attested reads

## Design

1. **`WorkNotarization` (notarize.rs).**
   `{work_id, revision, content_hash [32], char_count, root_crum [32],
   timestamp, signature [64]}`. `content_hash` = BLAKE3 under domain
   `xudanu-work-content-v1` over the resolved visible text (the same
   reading `read_work` returns — transclusions resolved, the reading
   an agent actually quotes); `root_crum` = the edition's orgl crum
   (the state the reading came from). Signature domain:
   `xudanu-work-notarization-v1`, over `notarization_payload()` in
   fixed field order. JSON form carries `"type": "work"`; verifiers
   route on that field (span receipts predate it, carry no type, and
   stay valid unchanged; a work receipt stripped of its type falls to
   the range parser and fails closed).

2. **`Server::notarize_work(work_id)` (server.rs, beside
   `notarize_range`).** Resolves the current reading through the same
   resolver `read_work` uses, hashes what it resolved, signs, logs
   `SECURITY:notarize_work`. Not `&self`: the resolver materializes
   virtual elements (lazy pinned-resolution), so this takes `&mut
   self` — like `resolve_inline_transclusions`; the op itself mutates
   no semantic state.

3. **`attest_work` tool, both paths.** Returns what `read_work`
   returns — full text, `content_hash`, revision, uri — plus the
   signed `attestation` and `server_id` (TOFU; pre-pin via
   well-known). Truncation honesty: a work whose reading exceeds
   `MAX_TOOL_TEXT_CHARS` is not attestable by this tool — the error
   names `attest_span` for range receipts; `read_work` carries the
   attestation only on fresh, untruncated reads (honest silence
   otherwise, mirroring `read_span`'s revision-pinned honesty). Both
   relay paths guard the pairing before returning (`verify_content`).

4. **Wire op `notarize_work`** (opcode `0x1e06`, after `0x1e05`;
   mutable dispatch like `ResolveInlineTransclusions` — the
   materializing resolver — though the op mutates no semantic state;
   the read path keeps a defensive stub that errors clearly) so
   remote MCP clients reach the same receipts; contract pin updated.

5. **Verification, all three routes.** `verify_receipt` (in-band,
   circularity still labeled) and `xudanu-verify --receipt` learn
   work receipts — signature against the pinned key, `content_hash`
   against the text (the client-checkable half: no document, no data
   dir), live-state report for staleness. Shared `verify` functions
   in notarize.rs, like `verify_excerpt`/`verify_signature`/
   `verify_against_edition`.

6. **The AI-legible surface.** `attest_work`/`read_work` tool
   descriptions state exactly what is proven (bit-identity with the
   attested state under the server's identity key), what is not
   (trust-root, freshness), and the offline verify route.
   `MCP_INSTRUCTIONS` gains the document-level line. The guide gains
   an "Attested documents" section with a self-contained verification
   snippet an agent can run (receipt + pinned key + text → verdict),
   because the pitch only lands if the agent can DO the proof, not
   just read about it.

## Claims (honest, per the claim-strength discipline)

What this proves: the returned document text is bit-identical to the
work's attested state at revision R; the binding is to the server's
identity key.

What it does NOT prove: that the server deserves the key→identity
trust root (TOFU edge, honestly labeled; pre-pin is the strong path);
freshness beyond the signed timestamp; that a truncated reading is
the whole document (refused, not fudged).

## Effort

Small-medium: one struct + one signing function + one wire op + two
tool arms + verifier extension + guide/doc updates, all following
FR-171's proven pattern. No new primitives — another joining move.

## What shipped (2026-12-07)

**Pieces**

- `WorkNotarization` + domains (`xudanu-work-content-v1`,
  `xudanu-work-notarization-v1`) + strict JSON (`"type": "work"`)
  + `verify_content`/`verify_signature` — `src/edition/notarize.rs`
- `Server::notarize_work` (materializing resolver, `&mut self`,
  `SECURITY:notarize_work` log) — `src/server/server.rs`, beside
  `notarize_range`; reads `revision_count` AFTER resolution
  (materialization can bump it)
- Wire op `notarize_work` — opcode `0x1e06`, mutable dispatch arm
  beside `ResolveInlineTransclusions` + defensive read-path stub;
  codec payload arm; contract pin `(0x1e06, "NotarizeWork")` in
  `tests/wire_contract.rs`
- `attest_work` tool (local + remote relay, pairing guard incl.
  revision, TOFU `server_id`); `read_work` (both paths) now returns
  `content_hash` (BLAKE3 of the returned text, read_span's
  convention) and `attestation` on fresh untruncated reads;
  works over `MAX_TOOL_TEXT_CHARS` are refused by `attest_work`
  (error names `attest_span`), truncated `read_work` stays
  unattested
- `verify_receipt` (in-band, both paths) + `verify_receipt_value`
  (the `xudanu-verify --receipt` engine) route on `"type": "work"`;
  work reports carry `revision`/`char_count`/`text_matches`/
  `char_count_matches`, range reports unchanged + additive
  `receipt_type`
- `MCP_INSTRUCTIONS` + tool descriptors state the guarantee and its
  bounds; `xudanu-verify.rs` doc comment updated (code shared)
- Guide `docs/mcp-guide.html`: `attest_work`/`read_work`/
  `verify_receipt` table rows + "Attested documents" section with
  the verify snippet

**Tests**

- notarize.rs: 5 new (domain separation, payload commits every
  field, JSON roundtrip, malformed-receipt rejection, content
  verify) — 10 total
- mcp.rs: 8 new — receipt verifiability + key closes with the
  well-known document + cross-kind replay fails closed; tamper +
  wrong-key; read_work carries attestation; truncation honesty;
  in-band verify (live, stale, lying text); offline verify through
  the public path (whole response AND bare receipt, tampered text,
  forged signature, span back-compat); fixture generator +
  committed-fixture contract pin — 58 total
- tests/mcp_ws.rs: `remote_attest_work_verifies_offline` (real
  server + relay, offline verify, tamper detection, in-band
  verify) + read_work roundtrip assertion — 4 total
- Full suite: lib 3913/3913, integration 349/349, wire_contract
  1/1. Fixtures generated and committed
  (`mcp-work-receipt-{valid.json,valid.pubkey,forged.json}`)

**Live proof (real binaries, remote path)**: fresh server on 8099 →
`xudanu-mcp --server` (initialize carries the key; create_work;
attest_work returns type "work", rev 0) → `read_work` carries the
attestation → `xudanu-verify --receipt` exit 0 on the clean
artifact → exit 1 after a one-word case change (signature still
valid, `text_matches: false` — the receipt is real, the text
isn't what it attests). Server SECURITY log shows the
`notarize_work` events. No deployment: production 8080 and both
public doors keep their current binaries — a door swap is the
operator's deliberate call, per the 8080-swap discipline.

## Deferred (deliberate, out of this commit)

- Remaining read tools adopt receipts one commit at a time (FR-171's
  deferred adoption: search results, trails, licensing…)
- The public-door binary swap (xudanu.com runs pre-FR-171; operator's
  deliberate call, 8080-swap discipline) — the feature is invisible
  to real AI clients until then
- Publishing the guide at dgjones.info (the URL the server banner
  already advertises; the local copy is the source)
- Essay 04 tie-in: "the server whose results an agent can prove"
