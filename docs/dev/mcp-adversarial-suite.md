# The MCP adversarial suite — attacking our own agent surface

- **Location:** `scripts/mcp-adv/` (five probes + a shared lib + a
  severing proxy + `before-after.mjs`, the essay-05 before/after
  driver; run in place, nothing installs)
- **Status:** promoted into the repo 2026-12-09 after an all-green
  37-check run from this location. The same probes, run before the
  promotion, found three real bugs in the remote tool layer —
  fixed in `f274fd86`, shipped in v1.23.5.
- **Parent:** FR-182 (relay mid-session reconnect). The suite was
  built to attack the whole FR-177–182 agent surface end to end,
  the way a hostile or clumsy host would.
- **Why it exists:** the unit tests cover the local-mode tool layer
  (`mcp.rs` against an in-process server). The remote path — host →
  relay stdio → WebSocket → server → back — had zero coverage, and
  that is exactly where three silent liars lived: `get_prov` always
  returned `prov:""`, `get_version_info` always reported a null
  `revision_count`, `detector_ack` always reported `acked:0`. The wire
  was honest in all three cases; only the tool layer's reads of the
  wire wrappers were wrong.
- **See also:** [Three tools that lied](../three-tools-that-lied.md)
  — the essay written from this suite: the three bugs, the
  before/after pair (shipped v1.23.4 vs v1.23.5 relays, generated
  by `before-after.mjs`), and the dogfood record.

## How to run

Node ≥ 22 (uses the global `WebSocket`). From `scripts/mcp-adv/`:

    node accuracy.mjs   # 13 checks — the surface never lies
    node ease.mjs       #  7 checks — an agent can actually use it
    node unique.mjs     # 12 checks — the Xanadu-lineage features
    node perf.mjs       #  5 checks — agent-visible latency

Each probe pre-kills ports 8199/8099, spawns a scratch
`xudanu-server` on a fresh temp data dir (`--seed-links-demo
--edit-policy public-sandbox` — the write probes need the wiki-style
policy a fresh strict server would refuse), drives an `xudanu-mcp`
relay over stdio JSON-RPC, kills everything it spawned, and exits
0 (all pass) / 1 (any failure). Skips are honest and exit clean.

Environment:

- `XUDANU_SERVER_BIN` / `XUDANU_MCP_BIN` — default to the repo debug
  builds (`/Volumes/netac-1-ssd/rust-target/debug/…` on this machine;
  override for any other checkout).
- `XUDANU_ADV_LOGDIR` — where server logs go (fresh temp dir by
  default; the path is printed on failure).
- `XUDANU_RELEASE_DIR` — an **extracted release tarball** (default
  `/tmp/x1234`, the v1.23.4 aarch64-macos one). `unique.mjs` X6 runs
  the *shipped* `xudanu-verify` against receipts from the shipped
  server+relay — without the dir those three checks SKIP; `perf.mjs`
  falls back to the debug binaries and says which stack it measured.

**Safety:** the suite kills whatever holds ports 8199/8099 and writes
receipt files into `XUDANU_RELEASE_DIR`. It never touches 8080
(local production) or any public door — but don't run it anywhere
those ports mean something to you. Probe hygiene learned the hard
way: redirect stdout to a log file and `cat` it after (node buffers
through grep pipes), and run under a timeout — a wedged probe should
die, not hang.

## What each probe attacks

### accuracy.mjs — the surface never lies (13 checks)

- **A1 identity MITM:** the proxy rewrites the server's
  `/.well-known/xudanu-server.json` to a different key. The relay
  must report `key_binding: "mismatch"` at initialize and scream on
  stderr — but never fail-closed (the agent decides).
- **A3 in-flight severed write:** the proxy drops the response to a
  `work_create` mid-call. The write may have applied server-side, so
  the relay must FAIL honestly (no fake success, no blind retry),
  then heal the connection, then report server-side truth — and the
  next write must still land.
- **A5 span exactness:** `read_span` returns the exact substring of
  `read_work` for overlapping ranges; out-of-bounds and reversed
  spans get clean op errors, not garbage.
- **A6 receipt tampering (4 modes):** an honest receipt verifies;
  altered quote text flips `excerpt_matches` while the signature
  stays valid (the receipt is honest about the past); tampered
  signature fails; tampered `excerpt_hash` (signed content) fails.
- **A7 drift:** a receipt attested before a revision still verifies
  as a receipt of the past and separately reports that live state
  has moved on (`live_state.unchanged=false`).

### ease.mjs — an agent can actually use it (7 checks)

Cold start (spawn → initialize → first tool result), an idle relay
healing across a proxy-forced connection drop (the FR-180/182
keepalive path), the `tools/list` contract (mutators hidden by
default, present with `--enable-agent-writes`), and error quality —
missing-arg, unknown-work, and the strict-server (owner-only)
refusal, which must be clean and fast, not a hang or a crash.

### unique.mjs — the Xanadu-lineage features (12 checks)

- **X1 two-way linking:** a comment links to an essay; the essay's
  backlinks show it without the essay ever being touched.
- **X2 transclusion:** create → read IS the source span (quotation
  by reference); `who_transcluded(SOURCE)` shows the quoting work;
  the span **moves with its content** through a delta-mapped revise
  (prefix grows, same content still resolves); and the **pin holds**
  — after the quoted content is rewritten in the source, the
  transclusion serves exactly what was quoted.
- **X3 provenance:** `get_prov` exports real PROV-JSON
  (prefix/entity/agent/activity) with the LLM authorship stamped.
- **X4 versioning:** `revision_count` is real;
  `compare_versions` returns inserted/deleted hunks where every hunk
  carries `author_pk_hex` + timestamp.
- **X5 cross-agent watch:** agent A's watch fires when agent B, on an
  independent relay, links the watched work; the ack reports the
  consumed count and clears the unread hits.
- **X6 offline verification:** attest through the **shipped release**
  relay → save the receipt → kill relay AND server → the **shipped**
  `xudanu-verify` proves it offline with the pinned key (exit 0);
  a tampered quote and a tampered signature both fail (exit 1).

### perf.mjs — agent-visible latency (5 checks)

Measured host → relay stdio → WebSocket → server → back, on the
release binaries: `search_works` ×100 and `read_work` ×50
distributions, `attest_span` vs `read_span` on the same span (the
price of a signed receipt), tools/list size, and the one-time cost
of healing a mid-session drop (through the severing proxy) versus
steady-state.

## Results (2026-12-09, run from `scripts/mcp-adv/`)

All 37 checks pass. Binaries: accuracy/ease/unique ran the repo
debug builds (self-report 1.23.4, include the `f274fd86` fixes);
perf and X6 ran the shipped v1.23.4 release stack from
`/tmp/x1234` (its relay predates the fixes — neither probe touches
the three fixed tools). Single-run numbers, localhost, this Mac:

- **ease:** cold start 78 ms total (spawn→init 63 ms, init→first
  tool 15 ms); an idle relay heals a forced drop and answers in
  33 ms; strict-server write refusal in 4 ms; 20 tools read-only,
  24 with writes.
- **perf (release stack):** `search_works` p50 1.0 ms / p95 1.2 ms;
  `read_work` p50 0.3 ms; `attest_span` ≈ 1.3× a plain read
  (Ed25519 sign + hash); a mid-session drop heals in one
  reconnect+retry, ~10–14 ms vs 1.0 ms steady-state p50;
  `tools/list` is 20 tools / 9.2 KB, every tool described.
- **unique:** transclusion span [6,26) tracked to [16,36) with
  `source_changed=false` after a prefix insert; the pin held across
  a source rewrite; PROV-JSON export 2795 chars with the llm stamp;
  compare 0→2 gave +3/−2 hunks, all provenance-labeled,
  `unchanged_ratio=0.605`; X6 honest receipt exit 0, both tampers
  exit 1 — all with shipped binaries, server and relay dead.

**Release dogfood (2026-12-10):** re-run as the v1.23.5 release
check with every binary taken from the shipped tarball
(`XUDANU_SERVER_BIN`/`XUDANU_MCP_BIN`/`XUDANU_RELEASE_DIR` at the
extracted release) — all 37 green, zero skips. This is the run
that proves the three fixes in the release binaries themselves:
X3 (real PROV-JSON, llm stamp), X4 (`revision_count=2`), X5
(`acked:1`) against the shipped `xudanu-mcp`, and X6 offline
verification with the shipped v1.23.5 server+relay+verifier.

## Bugs it found (fixed)

All three in one commit, `f274fd86` (`src/server/mcp_ws.rs`),
each a misread of a wire wrapper — the probes caught them because
they assert on the *values*, not just success:

1. **`get_prov` always returned `prov:""`** — the
   `prov_json_export` wrapper carries the string under `prov_json`;
   the tool serialized the wrapper object instead of reading it.
   Provenance was unreachable for relay-based agents.
2. **`get_version_info` always reported `revision_count: null`** —
   `work_summary`'s field is `version_count`, and no wire op
   exposes a title, so the old shape lied twice. Maps
   `version_count` now; omits title honestly.
3. **`detector_ack` always reported `acked:0`** — the wrapper is
   `{acked: N}`; `as_u64()` on the object returned 0 even when hits
   were consumed (the ack itself always worked).

## Open findings (recorded, not fixed)

These are deliberate records, not drive-by fixes — each is an
FR-shaped decision:

- **F4 — backlinks lose the semantic link type.** A link created as
  a "comment" comes back in `find_backlinks` as
  `link_type: "hyperlink_incoming"`. The server builds
  `BacklinkEntryPayload` with `link_type: format!("hyperlink_{}",
  direction)` (`server.rs`, the `work_backlinks` path), discarding
  the link's actual semantic type. X1's check text carries this
  finding so it can't be forgotten.
- **F5 — the strict-server refusal doesn't say why.** A fresh
  server (owner-only policy) refuses a relay write with
  `"work_create failed: not authorized"` — true, but it names
  neither the policy nor the remedy. The policy is only visible via
  `/health`. Candidate: include the policy in the error.
- **F6 — `--enable-agent-writes` gates advertising, not
  execution, in remote mode.** The flag decides which tools appear
  in `tools/list` (`tool_descriptors`, `mcp.rs`) and, in local
  mode, `call_tool` refuses writes without it (`mcp.rs`). But the
  remote `tools/call` arm forwards ANY tool name to the server — a
  host that calls an unadvertised write tool gets it executed (the
  server's edit policy is the real gate on the far end). Either
  enforce at the relay or document that the flag is a UI hint, not
  a control.
- **F7 — transclusion drift is undetectable through the relay.**
  `verify_work` is a local-mode-only tool (no wire op), and
  `span_ranges.source_changed` flags the *span* moving, not the
  quoted *content* being rewritten. X2's pin-holds check
  demonstrates the stable pin — and notes that a relay-based agent
  cannot learn the source moved on. Candidates: forward
  `verify_work`, or surface content drift in `span_ranges`.

## Honest limits

- The MITM proxy is protocol-level — it rewrites JSON documents,
  drops responses, and severs TCP at chosen moments (with a
  frame-aware mode for masked WS frames). It does not attempt a
  cryptographic MITM; key compromise is out of scope.
- Write coverage asserts semantics (in-flight severing, strict
  refusal, advertising) but does not fuzz the tool argument space.
- The perf thresholds are generous ceilings (p95 < 250 ms etc.) —
  they catch regressions of 10–100×, not 20%. The distributions in
  the check details are the real record.
- X6 depends on a release tarball being present
  (`XUDANU_RELEASE_DIR`, default `/tmp/x1234`); without it, X6
  skips rather than fails — a re-run after each release is the
  dogfood step.
- All runs are localhost. Real-network latency, TLS, and proxy
  behavior are not measured here.
