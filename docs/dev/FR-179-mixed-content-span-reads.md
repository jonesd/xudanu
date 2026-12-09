# FR-179: Remote span reads on mixed-content works — the 0-chars bug

- **ID:** FR-179
- **Status:** shipped 2026-12-09. Code + unit tests pinning the live wire
  shapes; live re-verification of the dogfood quote flow on the demo door.
- **Parent:** FR-171 (attested remote reads) — this bug made the attest
  path unusable on exactly the works a hypertext system is about.
- **Lineage:** found by dogfooding — an opencode agent (this author's
  own session, relay hot-loaded via `opencode.json`) hit it on its
  fifth tool call. The probe that found it was a researcher's pass
  through the First Steps corpus.

## Problem

On a remote (WS) connection, every span tool fails on any
mixed-content work — a work containing a transclusion, which is the
defining feature of the corpus:

- `read_span` / `attest_span` → `span [s, e) out of bounds: work has
  0 chars`
- `verify_receipt` live-state silently degrades to
  `{"checked": false, "reason": …}`

Simple text-only works work fine, which made it worse: the failure
looked like a coordinate-system question, not a bug.

## Root cause

`EditionPayload::from_edition` (transport/protocol.rs) serializes an
edition in one of three wire shapes:

- `{"text": "…"}` — every entry is a `Text` element (the fast path)
- `{"entries": [[pos, element], …]}` — mixed content, per-char
  entries, `RangeElement` as a tagged enum:
  `{"Text": {"text": "F"}}`, `{"Transclusion": {…}}`, …
- `{"empty": …}` / null

The relay's `extract_edition_text` (server/mcp_ws.rs) recognized the
`text` fast path and an `entries` shape whose elements were plain
`{"text": …}` objects — a shape the server never sends. The real
tagged-enum entries reconstructed as `""`, so `read_span`'s bounds
check saw a 0-char work. All four call sites shared the broken
extraction (read_span, attest_span, verify_receipt live-state, and
the revision-read path).

## Fix

Recognize the tagged-enum `Text` element and concatenate those only —
matching `Edition::to_text()` semantics exactly: transclusions (and
blobs, sets, links) contribute nothing to raw text length. This also
keeps the coordinate system honest: spans address the raw-text base,
so a transcluded passage is addressable only in its *source* work
(the lighthouse passage lives at work 1250 span [101, 360); the
quoting work 1255 sees it only resolved, not span-addressable).

## Verification

- Unit (`server::mcp_ws::tests`): four tests pinning the live wire
  shapes — flat text, mixed-content entries reconstructing raw text,
  the exact work-1255 failure reproducing and healing, and the empty
  shapes. Shapes were captured from the live demo door
  (edition-probe.mjs, 2026-12-09), not invented.
- Live (2026-12-09, demo door, rebuilt relay): the dogfood quote
  flow that found the bug, re-run end-to-end — `read_span(1255, 0,
  80)` returns the work's real text (pre-fix: "span out of bounds:
  work has 0 chars" on every span); `attest_span(1250, 101, 360)`
  returns the verbatim 259-char lighthouse passage plus its signed
  receipt; `verify_receipt` on that receipt reports
  `excerpt_matches: true, live_state: {checked: true, unchanged:
  true}` (pre-fix: `checked: false` with a misleading reason).
  3/3 pass (`dogfood-quote-flow.mjs`, MCP JSON-RPC over stdio —
  the same wire flow a host makes).

## Honest limits

- The 100,000-char span cap and receipt-only mode behave as before.
- `verify_receipt`'s live-state on mixed-content works now checks
  real text; before the fix it reported `checked: false` with a
  misleading reason rather than an outright error.
