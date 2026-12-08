# FR-174: Receipt-Only Attestations and Uniform Span Caps

- **ID:** FR-174
- **Status:** Implemented (2026-12-07, same day; suite green, local
  and remote relay paths both covered)
- **Parent:** FR-173 (attested documents — this closes its size gap)
- **Lineage:** FR-171 (attested tool results — the text budget
  `MAX_TOOL_TEXT_CHARS` came from there), FR-34 (privacy property:
  proving content never requires shipping the document — this FR
  lifts it from spans to whole works)

## Problem

FR-173 left two size inconsistencies on the MCP tool surface:

1. **`attest_work` refused oversized works outright.** A reading over
   `MAX_TOOL_TEXT_CHARS` (100,000 chars) could not get a whole-document
   receipt at the tool layer — even though the wire op
   `notarize_work` (0x1e06) has *no* size cap and returns a small,
   constant-size receipt. The capability existed; the tool refused to
   relay it. The refusal was the honest v1 choice (a receipt next to
   truncated text invites treating the shown part as the attested
   whole), but it was a missing *mode*, not a missing *capability*:
   FR-34's property — proving content never requires shipping the
   document — was already true for spans and false for documents.

2. **The span tools had no cap at all.** The 100k budget exists to
   keep one tool response from eating an agent's context window;
   `read_work` truncates, `attest_work` refused, `create_work`/
   `revise` reject oversized inputs — but `read_span` and
   `attest_span` would happily return a 10MB span. The one guard
   protecting agents from context blowout had a bypass.

## Design

Three moves, one commit:

1. **`attest_work` oversized → receipt-only.** Over the limit, the
   response carries the signed receipt, `content_hash` (raw BLAKE3 of
   the FULL reading, the visible convention — so a holder can re-hash
   its own copy and compare, text attached or not), `char_count`,
   `uri`, `receipt_only: true`, and a `note` stating the verification
   recipe (hash + char count, `xudanu-verify --receipt --text`),
   chunked `read_span` reassembly, and `attest_span` for ranges. No
   `text`, no `span_ranges`. The receipt still attests the WHOLE
   reading, never a truncation; the pairing guard
   (`verify_content` + revision match) still runs server-side over
   the full resolved reading before anything is returned.

2. **Span caps at 100k, both span tools, both paths.** `read_span`
   and `attest_span` error on spans over `MAX_TOOL_TEXT_CHARS`
   (local: the const; remote: literal `100_000`, this file's style),
   with an error that names the limit, the chunking remedy, and the
   receipt-only whole-document path. A span exactly at the limit is
   an ordinary attested read.

3. **The truncated `read_work` note.** A truncated read stays
   unattested (honest silence about the receipt — a receipt over part
   of the reading would claim the whole), but it now *says so* in a
   `note` pointing at `attest_work`'s receipt-only mode. Both paths.

The wire op stays uncapped (deliberate — receipts are
constant-size; the limits are tool-layer context economics, not
notary machinery limits). Descriptors, `MCP_INSTRUCTIONS`, and the
guide state the new behavior.

## Claims (honest, per the claim-strength discipline)

What this adds: every document, any size, can obtain a
whole-reading receipt — small ones as text + receipt, large ones as
receipt only. No tool can silently return unbounded text into an
agent's context.

What it does NOT change: the truncated-read honesty rule (truncated
`read_work` still carries no receipt), the trust root (TOFU key,
pre-pin for the strong path), freshness (receipt-only receipts say
nothing about current state beyond the signed timestamp), and the
burden on the holder — receipt-only mode requires the verifier to
already hold (or assemble) a copy to check; the response itself
proves only what the receipt always proved.

## What shipped (2026-12-07)

**Pieces**

- `mcp.rs` (local): `read_span` + `attest_span` 100k caps;
  `attest_work` receipt-only branch (pairing guard unchanged, runs
  over the full reading); truncated-`read_work` note; 4 tool
  descriptors + `MCP_INSTRUCTIONS` updated
- `mcp_ws.rs` (remote relay): the same four arms — span caps,
  receipt-only branch (no `title`, mirroring remote full mode),
  truncated-read note
- `docs/mcp-guide.html`: `attest_work`/`read_span`/`attest_span`
  table rows; "Attested documents" section gains a "Large documents"
  paragraph with the holder recipe
- No changes to notarize.rs, server.rs, the wire protocol, or
  `xudanu-verify` — receipt-only files already verify
  (signature-only) through `verify_receipt_value`, because the work
  branch reads text from `--text` or the file's `text` field and
  reports `text_matches: null` when neither is present

**Tests**

- mcp.rs: `read_work_truncated_stays_unattested_and_attest_work_refuses`
  rewritten as `oversized_work_truncates_on_read_and_attests_receipt_only`
  (receipt-only shape, full-reading hash + receipt covers the big
  text, note content, offline verify with `Some(&big)` passes / a
  one-char-short copy fails) + new
  `span_tools_reject_oversized_ranges_and_allow_the_limit`
  (both caps fire with the whole-document pointer; at-limit span
  attests normally) — 59 total in the module
- tests/mcp_ws.rs: new `remote_attest_work_oversized_receipt_only`
  (real server + relay: receipt-only shape, offline holder verify,
  lying copy detected, truncated read note, both span caps fire over
  the wire) — 5 total; setup gains a 150k fixture work (created via
  the internal API — the MCP tool layer caps inputs — found by its
  marker word, invisible to the other tests' searches)
- Full suite: run green before commit (lib + integration)

**Not deployed**: production 8080 and both public doors keep their
current binaries — a door swap is the operator's deliberate call,
per the 8080-swap discipline.

## Deferred (deliberate, out of this commit)

- The public-door binary swap and guide publishing (unchanged from
  FR-173's deferred list — the feature is invisible to real AI
  clients until then)
- Attesting historical revisions (receipt-only mode still attests
  only the current state, like the full mode)
- A chunked-assembly helper tool (an agent composes `read_span`
  calls today; if the pattern proves common, a `read_work_chunks`
  iterator is the natural next joining move)
