# Changelog

All notable changes to **xudanu** — a hypertext document store (Rust server + React frontend). Items are summarized from the commit history; the date beside each version is when that tag was created (some are approximate). Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

GitHub releases: https://github.com/jonesd/xudanu/releases

---

## [v1.23.5] — 2026-12-09

### Fixed
- **Three remote tools that silently lied — found by attacking our own agent surface.** A new adversarial suite (four live probes driving the relay the way a hostile or clumsy host would, asserting on the *values* tools return, not just success) caught all three in one evening; each was a misread of a wire wrapper in the relay's remote tool layer (`mcp_ws.rs`). `get_prov` always returned `prov:""` — the `prov_json_export` wrapper carries the string under `prov_json`, and the tool serialized the wrapper object instead of reading it, so provenance was unreachable for relay-based agents. `get_version_info` always reported `revision_count: null` — `work_summary`'s field is `version_count`, and no wire op exposes a title, so the old shape lied twice; it maps `version_count` now and omits title honestly. `detector_ack` always reported `acked:0` — the wrapper is `{acked: N}`, and `as_u64()` on the object returned 0 even when hits were consumed (the ack itself always worked). The wire was honest in all three cases; only the tool layer's reads were wrong. Why they lived so long: the unit tests cover the local-mode tool layer, and the remote path — host → relay stdio → WebSocket → server → back — had zero coverage. The suite now lives in the repo (`scripts/mcp-adv/`, results and findings in `docs/dev/mcp-adversarial-suite.md`) so the next change to the relay gets attacked the same way: 37 checks across accuracy (identity MITM, in-flight severed writes, receipt tampering, drift reporting), ease (cold start, idle healing, error quality including the strict-server refusal), the Xanadu-lineage features (transclusion window-tracking and pin, PROV-JSON with the llm stamp, cross-agent watch+ack, offline verification with the *shipped* release binaries), and performance — all green from the repo location. The suite also recorded four open findings as FR candidates, not drive-by fixes: backlinks lose the semantic link type (a "comment" comes back as `hyperlink_incoming`); the strict-server refusal doesn't say why or name the policy; `--enable-agent-writes` gates *advertising* only in remote mode, not execution (the server's edit policy is the real gate on the far end); and transclusion drift is undetectable through the relay (`verify_work` has no wire op, and `span_ranges.source_changed` flags span movement, not content rewrite).

Relay-only release: the fixes ship in the `xudanu-mcp` binary — server-side code is untouched and no door needs anything.

## [v1.23.4] — 2026-12-09

### Added
- **The relay now survives mid-session connection death — transparent reconnect (FR-182).** When the connection drops mid-session (server restart, network drop, the server's absolute 1h session TTL closing without a close frame), the relay used to serve dead lines forever: every tool call failed until the host restarted it. Now it re-establishes transparently: a fresh WebSocket (~10s bound), a fresh session, public login, author-type re-stamp in write mode, and a key-continuity check — the reconnect compares the server's key against the one learned at initialize and screams on stderr if it changed (a mid-session key change is a rotation or man-in-the-middle signature, exactly the moment initialize's cross-check cannot run again; one scream per change, the adopted key does not re-scream). Pure-read tools — the searches, reads, trails, attest/verify, backlinks/transclusion/prov/version/license/compare, `detector_events`, `list_servers` — reconnect and retry once on a drop; state-changing calls fail honestly instead (the operation may have applied server-side, so a blind retry could double-apply). `watch_work` never auto-retries for a sharper reason: public sessions share one detector owner, so watches, their unread counts, and hits that fire during the gap survive server-side — re-planting would duplicate them (probed live; the same probe showed two independent anonymous agents see each other's watches — the public sandbox's nature, now documented). Idle drops heal on the keepalive tick (one bounded attempt per 20s — the tick is the backoff rhythm); a server down for minutes yields honest per-call errors, retried each tick. Server-side, one knob: `XUDANU_SESSION_TTL_SECS` overrides the absolute session TTL (default 3600, unchanged) for testing and tight deployments — the TTL stays absolute by design, absorbed by reconnect rather than extended. No door update is required: reconnect is client-side state re-establishment and works against every server version. Proven live: a connection severed mid-session (read after the drop succeeds via reconnect+retry, watch listed exactly once); a full server kill-and-restart (reconnect to the new process, watch survived with the same detector id); session-TTL recycling at 15s (60s of continuous calls, 30/30 succeeded, watch unduplicated); and a mid-session key change (exactly one scream with both keys, the call still completes). Honest limits are in the FR record: strict doors re-demote the fresh session to read-only (session-ticket auth in the relay is the future upgrade path); the relay holds no push subscriptions, so a drop costs at most one failed non-retry-safe call, never watch data.

## [v1.23.3] — 2026-12-09

### Added
- **The relay cross-checks the server's verifying key at initialize (FR-181).** New in the `initialize` handshake: `serverInfo.key_binding`. The relay fetches the origin's `/.well-known/xudanu-server.json` over HTTP(S) — a connection separate from the WebSocket — and compares the document's `server_id` against the key the server reported (`verifying_key`, FR-171). Statuses: `verified` (TLS origin, keys match); `verified-plaintext` (keys match over a plaintext origin — a network man-in-the-middle could make both sides agree, so a plaintext match never earns plain "verified"; loopback is labeled safe, non-loopback gets a visible stderr note); `mismatch` (the two disagree — a possible man-in-the-middle; the relay warns loudly on stderr with both keys and advises pinning nothing from that connection); `unreachable` (no usable identity document — honest degrade to TOFU). A mismatch never fails the connection — the signal is the agent's to act on. The handshake instructions now steer agents to the field, and the binding carries the server's version from its identity document. Honest limit, stated in the guide and the FR record: the check runs inside the relay, so it cannot catch a lying relay itself — an agent's own HTTPS fetch of the well-known document remains the strongest anchor; this is the default tripwire. Relay-only release: server-side code is untouched and servers need nothing new — every server already publishes the document the check reads. Proven live: `verified` against the demo door; `mismatch` plus the stderr warning against a simulated man-in-the-middle (WebSocket forwarded untouched, only the identity document lied); `unreachable` against a 404.

## [v1.23.2] — 2026-12-09

### Fixed
- **Sessions now survive quiet connections — the 120s kill beneath v1.23.1's 90s fix (FR-180).** A server-side reaper removes any session whose `last_seen` is older than 120 seconds — even while the connection is live — and `last_seen` was refreshed only by write-path dispatch: read-only operations and heartbeat frames never touched it. So a relay, an idle browser tab, or an agent actively making read-only tool calls was silently disconnected about two minutes after its last write (no close frame; the client sees 1006/EOF). v1.23.1's "the relay survives an agent's thinking time" was true only for gaps under ~2 minutes — this release is the correction. Every incoming frame now refreshes `last_seen` (folded into the per-frame session check, one lock acquisition); a genuinely vanished client still freezes and is reaped. The relay's keepalive also became a fire-and-forget `session_connect` request — the cheapest dispatched operation, exercising the full request path. Proven live against a fixed scratch server: heartbeat-frames-only, read-only-requests-only, and the relay itself under five minutes of host silence all survived (identical probes died at +127s/+182s/+263s on the demo door, attributed from server-side logs). Server-side fix: the public doors pick it up on their next server-binary update; until then, keep thinking gaps under ~2 minutes against those doors.
- **Span reads no longer fail on mixed-content works through a remote connection (FR-179).** Any work containing a transclusion — the defining feature of this corpus — read as "work has 0 chars" through the relay: `read_span`/`attest_span` hit `span out of bounds`, and `verify_receipt`'s live-state check silently degraded to "not checked". The relay's edition decoder only recognized a plain `{"text": …}` entry shape the server never sends; the real tagged-enum entries reconstructed as empty text, so the bounds check saw a zero-char work. Fixed to match `Edition::to_text()` semantics exactly (transclusions contribute nothing to raw-text length — a transcluded passage is span-addressable only in its source work), with unit tests pinning the live wire shapes. Found by dogfooding: an opencode agent hit it on its fifth tool call while quoting the corpus.

Unlike v1.23.1 (relay-only), this release changes server code too — the FR-180 session fix is what makes long agent sessions reliable, and both public doors carry the bug until their next server-binary update.

## [v1.23.1] — 2026-12-09

### Fixed
- **The relay now survives an agent's thinking time (FR-177).** The server drops a silent WebSocket after 90 seconds (`WS_READ_TIMEOUT`, enforced by a drain tick — no close frame, so clients see an abrupt 1006). An MCP host sends nothing while it reasons between tool calls, so the relay's connection died mid-session and every later tool call failed until the host restarted it — any agent that thinks for two minutes between calls was guaranteed to hit this on its second step. The relay now sends the same 20-second fire-and-forget heartbeat the browser clients always have. Attributed live at three vantage points (both public doors plus a VPS loopback bypassing the proxy), and proven fixed against the demo door: tool call → 100 seconds of host silence → tool call, succeeds.
- **Remote `tools/list` now advertises only tools the relay can actually forward (FR-178).** Three advertised tools (`verify_work`, `create_reasoning_path`, `create_evidence_set`) had no remote forwarding arms, and the initialize instructions even recommended one of them — steering every remote agent into a dead end on its first quote check. Remote mode now advertises exactly the 24 forwardable tools (20 read-only), and the instructions point quote-confirmation at `attest_span` + `verify_receipt`, the signed-receipt path. Validated against the official MCP Inspector and the official TypeScript SDK client (v1.32.2).

Both fixes ship in the `xudanu-mcp` relay binary — server-side code is untouched, so no door redeployment is needed. This is the first release whose relay is ready for agents on the public servers.

## [v1.23.0] — 2026-12-08

### Added
- **Attested tool results — every MCP read proves itself (FR-171/173/174).** The MCP read surface now returns Ed25519-signed receipts alongside content, so a quote can be checked without the document and a lying relay becomes detectable, not just a corrupt one. `attest_span` returns a span plus a receipt (work, span, excerpt hash, state commitment, timestamp, signature) that verifies offline against a pinned key; `attest_work` covers whole documents with a constant-size receipt (proving content never requires shipping the document); fresh `read_work`/`read_span` responses carry signed attestations inline. `verify_receipt` reports live state in-band, and `xudanu-verify` does offline CLI verification. FR-174 adds receipt-only mode (an oversized work can be attested without shipping its text) and uniform 100,000-char span caps across the read tools. An attesting server publishes its key as `verifying_key` in the `initialize` handshake — this is the first tagged release whose binaries carry the attest tools.
- **First Steps: a docent for the reading room (FR-172).** Six seeded teaching works walk a new reader from the first connection through end-sets and gathering (seeded via `scripts/seed-first-steps.mjs`; live on demo.xudanu.com), plus a glossary that landed in the shelf — the concepts a visitor needs now arrive announced instead of unannounced-at-the-moment-of-use.
- **Classic reading season.** The arrival mark (a landed work stays tellable for a reading window); the stack remembers why each work arrived (captions on folded rows); named spreads — an arrangement kept and summoned; columns name themselves and beams move only when followed; identity is visible wherever a thing is shown; the windows posture opens one satellite per work, not per connection; the similar-passage tool explains itself instead of reading as a dead click; a re-opened work says so and a held connection labels the docuverse.
- **The detector layer (FR-175).** A cargo-deny job gates every push (licenses, bans, sources, advisories) with matching pre-push steps (cargo audit + deny); the wire parsers get coverage-guided fuzzing — binary codec, JSON codec, LEB128 varints — with committed seeds and a weekly workflow. The fuzzer's first run caught a real bug (see Fixed). The engine crate split rlib/cdylib (rlib-only engine + `xudanu-engine-wasm` wrapper for wasm-pack) so sanitizer builds link cleanly.

### Dependencies (security)
- **serde_json 1.0.151 → 1.0.157** (RUSTSEC-2026-0649/0650 — the JSON wire codec's exact parsing surface; heals the red CI audit job). **zip** now `default-features = false, features = ["deflate"]` — the OCF epub container defines Stored + Deflate only, so bzip2 (and its license question), zstd, lzma, xz, ppmd, and aes-crypto left the tree. Dead dependencies removed (machete-verified): `hmac`, `oauth2`, `tokio-rustls`, `ring`.

### Fixed
- **Varint canonicality — found by the new fuzzer on its first run (2026-12-08).** `decode_varint` accepted padded LEB128 (`80 80 00` decoded as zero in three bytes) and silently wrapped the tenth byte's upper bits; both are now errors (`VarintError::NonCanonical` / `Overflow`), pinned by unit tests and a committed regression seed.
- The epub importer gained a Deflate-compressed fixture test — every existing fixture wrote Stored entries, so a zip-feature regression would have passed the suite while breaking real-world imports.

## [v1.22.6] — 2026-11-25

### Fixed
- **Classic: browser back destroyed the reading session (PR #283)** — following a connection opened the far end in column B with no history entry (only pane-A opens pushed one), so the browser's back landed on the entry from *before* the session: one tap wiped the panes to the trail view, a second left the app. On a phone this hits the most habitual gesture there is (edge-swipe, bottom-bar back). Every column open — follow, search result, trail stop, beam-panel end — now pushes an entry carrying a layout snapshot (the stack depths before the open, plus the followed connection); restoring truncates to the snapshot and re-opens the work, so back from a follow closes the far column and keeps the reading view, and forward reopens it with its beam. Cold deep links enrich their entry at boot; reconnects no longer re-open the hash's work into column A; popstate/hashchange double-fires are deduped by a nav key and in-flight async restores are superseded by newer navigations. New `e2e/history.spec.ts` (search-open → follow → back/forward; trail → lesson → follow → back keeps reading, back again shows the trail), suite 14/14; WebKit at phone dimensions: back closes card B, the deck re-focuses card A, forward reopens B — zero console errors.

## [v1.22.5] — 2026-11-25

### Added
- **Classic mobile reading deck (PR #278)** — the 1972 posture translated for the phone rather than squeezed onto it. Below 720px width (or landscape-phone height) the parallel pages become a scroll-snap card deck: portrait cards 86vw, landscape 58vw, the next card peeking at the edge so the spread's promise stays visible. Following a connection names itself in words — a follow-chip ("reference → Lesson Companion") slides up along the bottom edge while the deck swipes to the far passage — because a beam drawn between off-screen pages cannot be honest. The shelf collapses to a scrollable strip with a persisted ☰ toggle; ghost panes and beams are suppressed below the threshold. Desktop is untouched (everything lives in `@media` queries): classic e2e 12/12 and phone-dimension WebKit walks with zero overflow in both orientations.
- **Phone pass 2 (PR #279)**, from the deck's first real-device session (the author's iPhone over WiFi against a LAN-served build): the windows posture is desktop-first — its satellites park past a phone's edge, leaving content on the left and a dead stage on the right — so phones now boot into the deck regardless of a stored `windows` preference and the posture toggle hides below the deck threshold; the workspace link compacts onto the header's button row (the reading-room label hides on phones; the connect gate already states the posture); symmetric deck spacers plus `safe center` center a lone card instead of it hugging the left edge with dead paper beside it. The same session gave the reconnect machinery its live-fire proof: screen lock → "connection dropped — reconnecting…" → page restored with its open work — and identified an earlier desktop "underline doesn't register" report as a silently-dead socket on a slept tab, not a code path.

### Fixed
- **Scroll undulation on touch devices (PR #280)** — transclusion identity boxes and search highlights were drawn as overlays *outside* `.pane-scroll` and re-positioned on every scroll tick to chase the text. Discrete wheel steps hide the one-frame lag; continuous touch scrolling exposes it (first seen live: the yellow search highlight wobbling behind the link line in the gallery's Six Voices). Both layers now live inside the scroller (`position: relative`), laid out in content coordinates and moving with the text natively — the drawing code is unchanged, the same rect-minus-layer-origin formula simply yields content coordinates now. Only the beams still chase a scroll, the one overlay that genuinely lives in viewport space (drawn between columns); resize keeps the full redraw, correctly, since reflow changes content coordinates too. e2e asserts the layer's parent is the scroller and that a box stays within 2px of its words at a real 600px scroll offset (suite 12/12); WebKit at phone dimensions: search highlight dx=0/dy=0 at a genuine 86px offset, Nelson boxes within 0.1px of their line tops at offsets 0/80/135 with box positions tracking the scroll deltas exactly.

## [v1.22.4] — 2026-11-22

### Dependencies (security)
- **First `cargo audit` pass over the workspace lockfile (PR #273)** — cleared all 5 error-level RustSec advisories every other check was green on: ammonia mutation-XSS via embedded SVG/MathML (RUSTSEC-2026-0533, 4.2.4 → 4.2.5), quick-xml `NsReader` unbounded namespace allocation + quadratic duplicate-attribute scan (RUSTSEC-2026-0195/0194, 0.36.2 → 0.41.0), quinn-udp receive-loop spin after truncated datagram (RUSTSEC-2026-0538, 0.5.15 → 0.5.16), url stack overflow on nested `blob:` URLs (RUSTSEC-2026-0592, 2.5.8 → 2.5.9), tokio `AsyncFd` I/O-safety violation (RUSTSEC-2026-0386, 1.53.1 → 1.53.3).
- **quick-xml 0.36 → 0.41 port** in the EPUB importer (`src/server/epub.rs`): 0.41 emits entities as separate `Event::GeneralRef` events and `decode()` no longer resolves them — `dc:title` text truncated at the first entity (`Cats &amp; Dogs` → `Cats`). Text + entity refs now accumulate until the element's true End (inline markup tolerated), and `extract_text` resolves refs via `quick_xml::escape::unescape` with the `escape-html` XHTML entity set enabled; unknown entity names pass through verbatim rather than failing an import. Regression tests for both paths.
- **CI**: new `Cargo audit` job (SHA-pinned `taiki-e/install-action`) gates every PR and push to main on RustSec vulnerabilities — a vulnerable lockfile can no longer ride a green CI. The 17 remaining unmaintained/yanked warnings stay non-failing (tracked; the chacha20 yank needs upstream movement).

### Fixed
- CLI test helpers (`migration_cli`, `recover_cli`) resolved the server binary through a typo'd runtime env var (`CARGO_BIN_EXTR_`, which cargo never sets) and a repo-root-relative fallback path — broken under `CARGO_TARGET_DIR` redirection (all 7 upgrade tests + recover_cli failed with NotFound before spawning). Now a compile-time `option_env!("CARGO_BIN_EXE_xudanu-server")` that cargo guarantees wherever the target dir lives.

## [v1.22.3] — 2026-11-22

### Security
- **SSRF hardening of the backlink-notify channel (CodeQL #538, Critical).** `/api/backlink-notify` is unauthenticated and accepts an attacker-chosen origin address; the fetch layer already blocked private ranges post-DNS, but (1) **IPv4-mapped IPv6 literals** (`[::ffff:169.254.169.254]`) parsed as V6 and slipped past every check while the OS routed them to the embedded v4 address — `is_ip_blocked`/`is_ssrf_address` now classify mapped literals as their v4 address, and multicast/reserved/documentation ranges are blocked too; (2) the handler now pre-checks the origin before the `.well-known` fetch (mirroring the cross-server-reference path) with a `SECURITY:ssrf_blocked` audit event, keyed off the per-server `allow_loopback_cross_server` field so the decision is deterministic per deployment; (3) `origin_work_id` is hex-validated like `target_work_id`. Correctly-signed notifies naming loopback or mapped-metadata origins now 403 at the guard. Follow-up audit of all fetch call sites: #271.

### Fixed
- CodeQL cleanups: transpointing docs page `textContent`→`innerHTML` interpolations escaped (#534); accidentally-tracked `web/app/coverage/` untracked and ignored (#535); unused `activeTitle` imports removed from classic e2e specs (#536/#537).

## [v1.22.2] — 2026-11-14

### Fixed
- **Classic: dead clicks on connections.** Three silent failure modes in the panes reader, all in `follow()`: (1) every underline in **column C** was mis-wired as column A (`closest("#pane-b") ? "b" : "a"` never yields C), so after two reading-stream hops all third-column underlines silently no-opped — now resolved via a `colOf()` that matches the actual pane container; (2) re-following a connection whose far work was already open re-activated it with zero visual change — now reported ("already open in column B"); (3) every early return and fetch failure was swallowed (`void follow(...)` eating throws) — now each path sets a status line, including fetch errors. Found from a live reader report on production (Room 12 / Lobby); server-side fetch path verified healthy (work_get_edition ~130ms) before the client was suspected.

## [v1.22.1] — 2026-11-13

### Fixed
- **The Docker image now contains the classic reader.** The frontend stage built only `web/app`; the classic→`web/app/dist/classic` merge lived solely in pre-push.sh's local rsync, which the server-side image build never runs (and vite empties `dist/` on build). Production consequences, all verified: no `/classic/` in the image, an empty `/classic/index.html` on disk, and the classic-first landing silently disabled since v1.18.1 — `index_handler` redirects `/` → `/classic/` only when the static tree carries `classic/index.html`. Verified live after deploy: `/` → 307 `/classic/`, classic populated, WS handshake 101.

### Internal
- AGENTS.md gains the production deploy runbook (topology, binary+dist swap, classic-in-image rule, verify-as-a-reader checks): CI green ≠ production serving.

## [v1.22.0] — 2026-11-12

### Registered
- **IANA provisional registration of the `xudanu` URI scheme** completed 2026-11-09 (IANA ticket #1496237). The registry entry is live at <https://www.iana.org/assignments/uri-schemes/prov/xudanu> and points at the shipped specification (<https://dgjones.info/xudanu/uri-scheme.html>). The scheme was already emitted and parsed across the MCP surface and the CLI (`xudanu://work/{id}[?rev=N][#span=s,e]`); the registration makes the name official and citable.

### Fixed
- **Classic client now performs the CSRF handshake.** The classic reader opened its WebSocket bare, so any server started with `--csrf-token` silently 403'd the upgrade — classic showed only "websocket connect failed". Since the overlay ribbon's click-through lands on classic, the entire FR-79 production flow dead-ended at connect on CSRF-enabled servers. Classic now fetches `/csrf-token` first and appends the token, mirroring the main app's `crdt_sync.ts`. Found by the FR-79 Stage 2 manual walkthrough (a real Chrome, a real click), not by any harness.
- **`deploy.sh` now refreshes the static dist.** The systemd unit serves `--static-dir dist` from the host, but the deploy script only swapped the binary — the frontend tree never updated. Production `/classic/index.html` was an empty file and `/` served a pre-classic-first workspace. The dist is now extracted from the same build image as the binary, swapped with a timestamped backup.

### Added
- **Web overlay production flow complete (FR-79 Stage 2).** Extension manifest gains icons (16/32/48/128) and `homepage_url`; the options page's Enable runs `permissions.request` inside the click handler (an MV3 user gesture does not survive the `sendMessage` hop to the service worker) with a `permissions.contains` guard on the worker side; store listing and per-permission audit shipped as `STORE.md` (privacy statement verified against the handler: overlay url + page_text are transient, in-memory only, never persisted or logged); 12/12 extension harness including the options flow; full E2E manual walkthrough passed in a real browser — page → ribbon → classic → connect → far work displays.

### Internal
- FR-167 tumbler residency design notes (docs only).
- Attribution epoch test deflake (test-only).

## [v1.21.0] — 2026-10-30

The **opt-ins** release: license posture becomes a first-class, inspectable fact — what this installation chose, and what it declined — alongside the editor, offline-editing, and durability work that landed since v1.20.0.

### License posture (FR-156)
- **License & Opt-ins tab** on the admin screen: what THIS installation opted into, and what it declined. Both states are always listed — absence of surprise is information too
- One registry (`src/server/license.rs`), three renderings: `admin_license_posture` endpoint (op `0x0f2c`, admin-gated), the boot log line (`license posture: …`), and `docs/dev/FR-156-admin-license-posture.md`
- **Mirror, not a switch**: the panel confirms choices; changing an opt-in stays in build/config — the deliberate act. A web regression test pins that no state-changing control ever renders
- First entry: `heif` — MIT libheif-rs bindings link the LGPL-3.0-or-later libheif C library; state computed by `cfg!` so each build reports its own posture
- Corrected the stale GPL story in `Cargo.toml`: `epub-parser` is MIT and standard in the server feature; the historical `epub-2.x` GPL path is long gone
- Fixed: the dashboard crashed to a blank screen when `/health` or `admin_clubs_list` omitted a field (unguarded `toLocaleString` on wire data)

### Editor (FR-150)
- Lexical authoring surface merged **behind a sticky flag** (`?editor=lexical`); classic remains the default until the flag flips
- One-in-flight delta queue: concurrent `work_revise_delta` raced on the server and produced mirrored text (the iOS bug)
- Caret-preserving rebuilds (only on genuine text change) + echo guard — no more caret jumps between paragraphs
- Rich text: `#`/`##`/`###` heading shortcuts with round-trip-safe markers; format-bar ops render through server annotations

### Offline editing
- Type without a server connection; edits persist to IndexedDB and replay on reconnect
- Optimistic overlay rebase; offline annotation replay no longer drops ops on transient errors
- `crdt_sync` decomposed (EditSyncEngine + protocol + position-transform)

### Durability & data plane (FR-154)
- Checkpoint bookkeeping self-heals; checkpoint health visible in `/health`
- Annotations no longer lost on work switch; per-work data loads on the work-OPENED event
- Federation: blob and transclusion data plane respects `read_club` (#224)
- Work list pagination: no more silent 1,000-work truncation

### Engine (FR-148)
- Verified document viewer: fetch → wasm blake3 gate → render; tampered/unverifiable content fails closed, never renders as text
- Engine measurement harness with CI-asserted budgets (blake3 600MB/s, unframe 3.4GB/s, 200-span materialize 0.58ms)

### Mobile
- Doc header collapses on scroll; panes get a draggable divider (touch + mouse); selection/format toolbars and welcome page tailored for phone screens

### Dependencies & docs
- zip 2→9 (dev), rustls 0.23.46, rustls-webpki 0.103.16, webpki-roots 1.0.11 (#225); vite 8.3.5, vitest 4.1.12 + undici 7.30.1 — Dependabot alerts closed
- Essays: 001 — dark-line coverage forensics on the PBFT core (#226); FR-152 recovery guide, FR-153 id-formatting convention

---

## [v1.20.0] — 2026-10-20

The **verified network** release: cross-server exchanges are now authenticated end to end, the federation test bed runs a genesis-pinned BFT mesh, network search is bloom-routed and signature-verified, and the engine compiles for the browser (wasm) — the foundation of the mobile track.

**⚠ Upgrade note:** backlink notifications are now **required to be signed** (Ed25519, key-bound to the origin's published `.well-known`). Mixed-version pairs — an old sender to a new receiver — will be rejected with 401. Upgrade linked servers together.

### Cross-server trust
- Signed backlink notifications: body signature + `.well-known` key binding; unsigned/foreign-key sends rejected (401/403)
- Trust ladder for search + backlinks: add-time directory **pin** anchors everything; fetched keys must match the pin or hash to the recorded identity; signed `.well-known` documents (tamper-evident routing filters); stripped-signature detection (signing peers returning unsigned results are rejected, never silently downgraded)
- Directory pins are the routing endpoints again (public_address is identity, not transport — fixes `host:port:port` URLs); `split_host_port` tolerates repeated ports + IPv6
- PBFT equivocation detection: conflicting signed votes recorded, voter suspended (CRDT-safe), security event journaled
- Bounded backlink storage (200/work, 10k total) — forged-notify floods can no longer grow the corpus
- Genesis-pinned docker test bed: 4-node BFT mesh forms (pool=4, quorum=3), survives restarts; single-node.yml for content-plane joins

### Network search (FR-91a, delta on FR-41 S1)
- Bloom-routed fan-out: peers publish 4096-bit filters; no-match peers are not queried (1h cache); density-anomaly + audit-sampling defenses against lying filters
- Signed, freshness-bound search responses (replay/cross-query/forgery rejected); legacy peers degrade to annotated `verified:false`
- Tumblers in remote results (linkable from search)

### Runtime honesty + liveness
- `/health` federation section: per-peer connection state, governance liveness (view/sequence/sealed), notify counters
- Rate-limited connections die with a parseable `rate_limited` error frame (was: silent empty-frame kill)
- Blackholed receivers surface as reachability errors, not "HTTP 0"; notify outcomes survive sender restart (restore round-trips)
- Fix: WS request ids wrap at u16 (long sessions no longer self-destruct into protocol violations); security-log checkpointing tolerates legacy seedless deployments

### Wasm engine (FR-88/148a)
- `engine` feature seam: chunk store, storage traits, and the enfilade core compile for wasm32; browser tests prove bit-identical blake3/framing with native
- npm `build:engine` (wasm-pack); `engine-wasm-loader` (browser + Node)

### Tooling & docs
- `deploy.sh` rewritten for the real systemd topology (host binary swap, live-data backup, rollback hint)
- New docs: join-the-network (public operator guide, live at dgjones.info), FR-91a/148/149/150/151 cards, always-on mobile exploration (crum wake protocol)

## [v1.19.0] — 2026-10-15

The **attribution** release: per-passage authorship identification, detection, and audit — the infrastructure for accountable machine reasoning.

### Added
- **Agent reasoning chains** (FR-58 extension): `create_reasoning_path` and `create_evidence_set` MCP tools — agents produce structural reasoning objects (ordered paths through sources, unordered evidence collections), each span carrying its own provenance
- **Stylometric analysis**: probabilistic AI-content detection — burstiness, vocabulary fingerprint, paragraph uniformity — pure statistics, no ML dependency. Returns likelihood score + explainable matched terms.
- **Self-declaration**: MCP tools accept optional `declared_author_type` and `declared_model` — the submitter's explicit claim, recorded alongside the interface-inferred type. Mismatches are flagged, not blocked.
- **Paste-match detection** (FR-58 extension): `paste_match_check` wire op — detects when text matches existing docuverse content across authorship boundaries. NFD paste (macOS) matches NFC source (FR-90 bridging).
- **NFC normalisation** (FR-90): all text entering the model is Unicode NFC — the same visible text always produces the same BLAKE3 hash, regardless of platform. Deployed ASCII corpus unaffected (zero crums changed).
- **Comprehensive document audit**: `verify_work` MCP tool now returns provenance signatures + declaration + stylometric analysis + paste-match results + transclusion status in a single call
- **Op-code collision protection**: tests enforce globally unique wire op codes and correct allocation sequence (prevents protocol regressions)
- **FR-91 distributed docuverse spec** + FR-91-P2 design brief (BeBe protocol, promise layer, Miller lineage)
- **AI attribution robustness analysis** (docs/dev/ai-attribution-robustness.md)

### Fixed
- NFC × paste-match bridging: NFD paste from macOS now matches NFC-normalised stored content (both are normalised before comparison)

## [v1.17.3] — 2026-10-06

The **durability** release: four data-loss mechanisms fixed, and the
test instruments that enforce the fix forever (FR-142).

### Fixed
- **WAL torn-tail poisoning**: a crash mid-append left a partial
  line and every later append landed behind it, unreachable — the
  next crash silently discarded everything written since. `WalLog::
  open` now sanitizes to the last valid entry boundary before
  appending. Found by the new chaos harness on its first run.
- **WAL coverage gaps**: `trail_publish`, `work_license_set`,
  `work_kind_set` were checkpoint-only; `trail_rename` was WAL'd but
  never replayed. All four now appended, replayed, crash-tested.
- **Checkpoint no longer destroys recovery material**: the WAL
  rotates (`wal.log.1..3`) instead of truncating to zero; rotated
  manifests are archived (`archive/manifests/`) instead of deleted.
- **Binary skew guard**: every manifest carries a writer
  fingerprint (git hash + profile + dirty via new `build.rs`);
  restore refuses data written by a different build unless
  `XUDANU_ALLOW_FOREIGN_WRITER=1`.
- **Trails sidecar restore is a merge** — resurrects trails lost
  from WAL and manifest, never drops manifest trails (the old
  replace-if-bigger heuristic could wipe newer trails).
- Content-index timing test is build-aware (no more debug-build
  flakes under parallel load).

### Added
- `tests/durability.rs` — 20 deterministic crash tests; three
  failure scenarios per op class plus sidecar-rescue and
  writer-gate tests. **A failure there is a data-loss bug by
  definition.**
- `tests/durability_chaos.rs` — seeded, model-checked chaos harness
  (14 op classes × crash/checkpoint/torn-tail/corrupt-byte).
- `docs/dev/persistence-map.md` — every data kind: saved, loaded,
  recovered, failure modes; recovery-manager design.
- `docs/dev/FR-142-storage-durability.md` — the contract and the
  test-driven iteration record.

---

## [v1.17.2] — 2026-10-06

The **agents can actually connect** release: MCP over TLS, model
guidance in the handshake, observability for operators — plus TCo as
the default license and a batch of UX fixes.

### Added
- **MCP over `wss://`** (#204): the MCP client previously could not
  reach any TLS-hosted server. TLS with webpki-root validation,
  scheme-aware CSRF fetching, and an Origin header derived from the
  target host (satisfying `--allowed-origin` gates).
- **MCP instructions** (#208): the initialize handshake now carries
  the house method for agents — search → read (transclusions
  resolve) → quote via `read_span` with revision pinning → confirm
  with `verify_work` → cite `xudanu://` refs — plus the
  untrusted-corpus warning.
- **MCP observability** (#209): `xudanu-mcp/<version>` User-Agent,
  one aggregate WebSocket-connect log line, and an "agents welcome"
  startup splash naming the on-ramp.
- **Docs**: the [MCP Guide](https://dgjones.info/xudanu/mcp-guide.html)
  (client setup for Claude Desktop / Cursor, tool catalog, trust
  model) and [the pattern-language page](https://dgjones.info/xudanu/pattern-language.html)
  mapping Maggie Appleton's eleven Xanadu patterns to live
  implementations (#203, #207).

### Changed
- **Transcopyright is the default license** (#202): new works are
  created as TCo — the posture the Xanadu design intended for a
  transclusion-native medium. Opt out per work at any time; all five
  licenses unchanged. FR-24 decision record updated (#200).

### Fixed
- **Web-link pre-fill** (#206): selecting a URL and choosing "Link to
  a website" now pre-fills the URL field instead of forcing a retype.
- **Login autofill** (#205): the identity field no longer advertises
  `autoComplete="username"`, so browsers stop pre-filling stale club
  names from previous server lifetimes.
- **Friendlier AI-disabled message** (#210): users clicking Suggest
  Connections without an LLM configured now get a plain-language
  note instead of raw env-var instructions.

---

## [v1.17.1] — 2026-10-05

The reliability-and-provenance patch: an intermittent checkpoint
failure under lazy restore is fixed at the root, the new-user
walkthrough auto-serves the full UI from release binaries, and the
demo texts are back on solid provenance ground.

### Fixed
- **Lazy-restore checkpoint race** (#197): under
  `XUDANU_LAZY_RESTORE=1`, the background verification thread's
  `ChunkStore::open` ran `cleanup_tmp_files`, reaping in-flight
  `.tmp` chunk files of a concurrent checkpoint — the rename then
  failed with ENOENT (the intermittent
  `network_toggle_default_off_admin_gated_persists` CI failure, and
  a real boot-time autosave hazard). Tmp cleanup is now age-gated
  to a 60s grace window; in-flight files are never touched.
- **New-user walkthrough** (from v1.17.0 hotfix): plain `run` now
  auto-detects and serves the built `dist/` beside the binary
  instead of the spartan embedded page; edit policy persists across
  restarts; a warning fires when serving the degraded UI.

### Changed
- **Demo provenance** (#198): the 90-second walkthrough, quickstart,
  and video script now use our own example sentences (forged
  titanium vs sintered steel) in place of the pair copied from the
  Xanadu demo literature, with lineage notes crediting *The Open
  Society and Its Media* §16.10; the WidgetPerfect saga seed cites
  its source explicitly.

---

## [v1.17.0] — 2026-10-03

The **agents welcome** release: the docuverse becomes an MCP tool
source, provenance survives crashes, and FR-80 detectors fire the
way Gold intended.

### FR-141 — Docuverse MCP server (all four phases)
- New `xudanu-mcp` binary: MCP (Model Context Protocol) server over
  stdio JSON-RPC. Agents read, quote, link, and watch the docuverse
  with every action signed as LLM-authored (`AuthorType::Llm` +
  model identity).
- Phase 1 read tools: `search_works`, `read_work` (transclusion-
  resolved), `read_span` (revision-pinned, BLAKE3-hashed),
  `find_backlinks`, `who_transcluded`, `get_prov` (W3C PROV-JSON),
  `get_version_info`. Span references use a new canonical scheme:
  `xudanu://work/<id>?rev=<n>#span=<s>,<e>`.
- Phase 2 mutation tools behind `--enable-agent-writes`:
  `create_work`, `transclude` (quotation as a live window onto its
  source — hash-pinned, drift-detected), `create_link` (typed),
  `revise`, `compare_versions` (provenance-labeled hunks).
- Phase 3 detectors: `watch_work` / `detector_events` /
  `detector_ack` / `unwatch_work` — the WidgetPerfect loop with
  agents as the watchers.
- Phase 4 verification kit: `verify_work` tool and standalone
  `xudanu-verify` binary — chunk store, chained security +
  attribution logs, key rotation chain, per-work provenance
  signatures and transclusion drift (live / drifted / pinned
  fallback), both legacy and root-chunk storage formats; exit-code
  contract for CI.
- Live-server transport: `xudanu-mcp --server ws://host:port`
  talks to a RUNNING xudanu server (v2 JSON WebSocket with CSRF +
  origin handling); data-dir mode opens a restored store directly.
  Verified against a production-configured server.

### Durability — provenance survives the crash window
- WAL `work_create` entries now carry the full edition snapshot
  (entries, element structure, span provenance) instead of text
  only; crash-before-checkpoint no longer loses provenance or
  transclusion elements. Legacy text-only entries still replay.
- `xudanu-mcp` flushes a checkpoint at stdin EOF so agent writes
  are never left WAL-only after a quick session.

### FR-80 fixes (found via FR-141 testing)
- Link detectors now fire on link **creation**, not only on
  `link_set_types` — the `HyperLink::make` path previously
  bypassed the hook entirely.
- `fire_link` resolves the acting work from the link's origin
  (LeftEnd) instead of HashMap iteration order — the self-watch
  suppression was nondeterministic for two-ended links.

### Deep-dive fixes from the Gold comparison
- `work_delete_admin` now removes deleted works' link ids from
  every affected work's link set (was keyed by link id in a
  work-keyed map — stale entries lingered).
- Transclusion depth limit is fail-visible: chains past
  `INLINE_MAX_DEPTH` render a `…[transclusion depth limit]…` marker
  instead of silent truncation; the dead `MAX_TRANSCLUSION_DEPTH`
  constant is removed and the limit is empirically stack-safe
  (256 with ~40% headroom; the old 1000 overflowed before firing).
- Links surface as `"link"` instead of `"unknown"` in transcluder
  queries.
- Drift verification checks the pinned-revision original for
  relocation heal, not the current-range excerpt.

### Docs
- `docs/FR-141-docuverse-mcp-server.md` — full design record.
- `docs/demo-bidirectional-links.md` — the 90-second wow demo
  (one command, seeded Links Course, browser).
- AGENTS.md corrected: depth-guard semantics documented accurately.

### Tests
- 3,729 lib tests green (was 3,725 with 3 stale WAL-count failures
  — updated to the post-b498c9d4 durability contract), 327
  integration, 32 MCP unit + 2 live-server MCP integration.

---

## [v1.16.0] — 2026-10-01

The **working-together** release: split-document authoring,
argument structure, and the LLM reader-critic — three views of the
same idea that documents answer each other.

### FR-86 — LLM reader-critic (end to end)
- Server: `llm_propose_connections` (0x0f2a) reads the work, its
  connected works, existing link summaries, and the library
  catalog (context strategy C — the experiments' winner), then
  returns typed proposals. No links created — the human decides.
- Client: "✨ Suggest connections" in the Links panel (75s
  timeout — the model reads for up to a minute); proposal cards
  with type badge, far-end work, excerpt, reasoning; dashed
  borders and "not yet links" keep proposals visually distinct
  from real links; Confirm = ordinary `link_create` with types in
  one round trip, excerpt re-anchored against live text first
  (misanchoring refused loudly); unmatched far-end titles disable
  confirm
- Prompt engineering findings: few-shot example with filled
  `far_end_title` is the single biggest fix; explicit cross-work
  instruction second. 1.5B model with good prompts outperforms 8B
  with bad prompts. Best laptop model: mistral-nemo (6.7GB) —
  produced the first cross-work Disagreement with cited evidence
- 18 new frontend tests (llm-proposals.ts pure module); 2 server
  tests (context loading)

### FR-85 Phase 3a — exact argument chains
- `responds_to` link property: `link_set_responds_to` (0x0f2b) —
  a rebuttal names the disagreement it answers; persisted on
  LinkEntry + LinkSnapshot (serde-defaulted, old checkpoints
  restore unchanged); dangling targets rejected
- Client chain computation prefers the exact property; the
  type+direction+origin heuristic remains only for legacy links
- "↩ respond" affordance on awaiting-response chains: creates the
  response link from the current work (active selection rides as
  the excerpt)
- Phase 3b (Guides) remains

### Federation "regression" — root-caused, was a test bug
- New trace-capture harness in the integration tests: federation
  dial/handshake/endorsement exchange was invisible (no tracing
  subscriber in the test binary) — now captured and dumped on
  failure
- The capture showed the protocol working as designed: closed
  mode with empty `pinned_members` can never converge (a fresh
  peer's self-endorsement isn't from a known member; the first
  endorsement would need a member that doesn't exist yet). Fixed
  by pinning each server as the other's genesis member, as FR-75's
  genesis-pinning design intends. Test converges instantly and is
  un-#[ignore]]d after months

### Internal
- Fixed `llm_propose_connections` dispatch arity error hidden by
  `server` feature gating (plain `cargo check` skips src/server/* —
  use `cargo check --features server`)
- `linkCreate` client method accepts link types (wire supported
  them; the method didn't)
- 3,691 lib tests green in BOTH eager and lazy restore modes;
  325 integration; 969 frontend

---

## [v1.15.0] — 2026-09-30

The **don't-wait** release: migration auto-migrate, lazy restore
(opt-in), overlay Stage 2, and the abstract rung.

### FR-82 — data migration
- Auto-migrate at startup: backup → migrate → verify → stamp, with
  rollback on failure; MIGRATION.lock (PID-keyed, stale-steal)
  prevents concurrent races; `--no-auto-migrate` /
  `XUDANU_NO_AUTO_MIGRATE=1` opt-out
- Multi-revision step chains (MigrationStep registry +
  apply_steps_with walker); VERSION sidecar stamps format history
- 38 tests; both suites green in eager AND lazy modes

### FR-83 — lazy restore (opt-in)
- Metadata-only Works at boot; 74s → 2.82s (release, 499-work
  corpus). Thaw via the lossless chunk path; debug_assert choke
  point + full suite under `XUDANU_LAZY_RESTORE=1` enforces the
  gates mechanically; quarantine-on-thaw preserves the eager-mode
  corruption contract; post-bind background verification surfaces
  in /health

### FR-79 — overlay Stage 2
- POST /api/overlay/marks (public, rate-limited 60/min/IP, CORS,
  ETag + max-age=30, 2MB cap); overlay_anchor resolver (contiguous
  → space-joined → collapsed passes, whitespace/case tolerant)
- MV3 browser extension (web/extension/): highlight tint + margin
  ribbons, hover tooltip, click-through to `?work=0x…#C…`;
  Playwright harness green on three fixture pages

### Also
- Abstract rung: one-line previews in library listings (semantic
  zoom)
- CI integration job + lazy lib suite (first time integration
  tests ran in CI — surfaced the federation test gap and an SSRF
  test's parallel-unsafe precondition)

## [v1.13.0] — 2026-09-12

The **tumbler** release: hierarchical universal addresses become
load-bearing end to end — every work has a permanent identity,
regions ARE address prefixes, links address tumblers, versions are
addressable, and Gold's Sequence algebra is active. Also: H(G)
profiling, regions, forensics, and daily history from the interim
tag. *(Supersedes the interim `v1.12.1` tag, which was cut before
the version files were bumped — this entry covers everything since
v1.12.0.)*

### Tumbler arc (Phases A–F)
- **A — identity stamps**: every work carries its creating server's
  identity (public address, or key-derived `ns-` form); replicas
  preserve the ORIGIN's full tumbler transitively; stamps persist
  through checkpoint/restore; legacy backfill at checkpoint makes
  pre-existing works addressable after one cycle
- **B — `xan://` navigation**: URI codec (`xan://host/path`,
  `?rev=N` qualification on the query layer — paths stay purely
  positional); `GET /api/public/resolve` resolves addresses to
  works (and works to addresses); search-overlay address mode;
  `?tumbler=` deep links; CLI `show <address>`
- **C — prefix regions**: clubs carry tumbler prefixes;
  `region_create`/`region_list` (0x0360/0x0361); works in region
  context allocate `[prefix, be_id]` paths; nested visibility
  (region [2] sees [2,1] works); region addresses resolve
- **D — tumbler link targets**: link ends carry permanent origin
  tumblers; BeIds become remappable caches; cross-server arrival
  remaps to local works (original or replica) — the anti-fork
  property, tested
- **E — version dimension**: `?rev=N` qualified addresses; pinned
  transclusion sources addressable (`xan://server/1004.0.5?rev=7`);
  reverse resolution with revision; work list + public API carry
  addresses
- **F — Sequence algebra activation**: `Sequence::between` (the
  never-renumber allocation primitive, property-tested);
  `region_insert_between` (0x0362) its production caller; tumblers
  totally ordered via Sequence comparison; region containment via
  `SequenceRegion::prefixed_by`; region members returned in address
  order
- **Usage layer**: region write enforcement (permeability principle
  — reads/transclusions cross regions, writes don't); `xan_resolve`
  wire op (0x0363); addresses surfaced in Settings, connections
  panel, and transclusion sources (copy affordances)
- Postcard serialization rule learned and codified in AGENTS.md:
  `serde(default)` only, never `skip_serializing_if` on positional
  formats

### From the interim (v1.12.1-tagged) work
- **H(G) profiling**: `hg-profile` subcommand (10 coordinates,
  per-author sub-profiles — first measured θ > 0);
  `--region`/`--region-prefix` scoping; induced-subgraph fix
  (per-region profiles exclude cross-region edges)
- **Regions Phase 1**: session region context (0x035F), work region
  stamping, region-scoped work lists
- **FR-63 forensics Phase 1**: chain probe, generation anomalies,
  orphan scan, anchor verification
- **Daily narrative history**: topic-clustered summaries on
  checkpoint
- **Session author_type** (0x035E): provenance carries
  Human/Llm/Historical per span
- Representative corpora + docuverse synthesizer generators
- Paper draft (`docs/papers/xanalogical-paper-draft.md`)
- Repo hygiene: public tree kept technical; working notes moved
  local (gitignored)

---

## [v1.12.0] — 2026-09-07

The **provenance** release: the lattice cutover completes, reuse
suggestions arrive, revision compare goes structural, and every
timestamp claim gets a Bitcoin floor.

### FR-51: lattice cutover complete
- All six phases (C-0..C-5) merged; the switch is operable:
  lattice-primary reads on every text path (current text, ranges,
  the flat-text helper behind transclusion sources/diff/search)
- Promotion set persists across restarts (root chunk + snapshot +
  manifest); shadows rebuild from editions at restore
- Wire ops `lattice_primary_promote/demote` (0x0356/0x0357),
  admin-gated; shadow status reports `lattice_primary`

### FR-58: reference-over-copy suggestions
- E-0 experiment passed (n=6 word n-grams: fires at first probe,
  p99 ~130µs); gate runs as living armor
- Reuse index service (lazy per-work reindex) + suggestion wire ops
  (0x0358/0x0359); unreadable works never surfaced
- Frontend: ghost-text card, accept-as-transclusion (reuses inline
  transclusion machinery verbatim), Settings toggle, off by default
- Seeded corpus pair (essay + critique) and multi-revision doc for
  trying it

### FR-59: provenance-based revision compare
- `revision_compare` (0x035A): hunks from crum_diff between
  historical editions — structural, exact, no text alignment;
  author + timestamp per hunk from span provenance
- History tab two-revision picker with attribution chips

### FR-60: OpenTimestamps anchoring
- The attribution chain head anchors to Bitcoin via OTS calendars
  (default OFF: `--ots-anchor`); receipts stored, upgraded
  pending→confirmed, `/health` exposes status for monitoring
- Full OTS binary-format parser, live-verified against the real
  calendar; admin ops 0x035B–0x035D; `verify` reports the floor
- Deployment anchor policy documented: client prod = TSA primary +
  Bitcoin beside (S5 when a client names their TSA)

### Compare overhaul
- Readable What-differs encoding (diff washes + per-column stats),
  verdict banners, word-level Myers aligned-diff fallback with
  auto mode selection

### Security & hygiene
- 41 CodeQL hard-coded-crypto alerts cleared (fn-return fixture
  pattern; derived near-miss tests); 2 JS alerts fixed, 2 dismissed
  as false positives; browserslist bumped (Dependabot)
- ws-link-probe.mjs committed (was referenced but untracked)

### Docs
- Provenance flow + claim-strength analysis (the honest claims
  table + landscape check); 5-minute demo script; FR-57 (tombstone
  GC), FR-61 (validation kit) specs

## [v1.11.0] — 2026-09-05

The **links-and-gold** release: the complete Gold link model
shipped end-to-end, the Gold tree fully adopted, and the demo
that teaches it — inside the binary.

### FR-40: Links complete (the Gold/Green link model)
- **Multi-ended links** — any number of named ends, wire ops
  0x0707/0x0708, persisted with WAL
- **Gathered end-sets** (FR-40 S6) — one END holds multiple
  passages; `link_end_add_attachment`/remove (0x0709/0x070A);
  per-attachment matching; the "sentence with blanks" model
- **Links-to-links** (FR-40 S7) — `HyperRefKind::LinkAttachment`;
  cycle detection at create/add
- **Enfiladic matching** — `LinkCanopy`: work-range arena tree
  with OR-ed type bits; link queries prune subtrees (3x measured
  at 3k links); equivalence-proven vs scan
- **Home documents** (FR-40 S3) — links live in works
- **Four-set query** (FR-40 S4) — from/to/type/home matching
- **Descriptor ends** — winfe FELink:Descriptor pattern; tooltips
  fall back to descriptor text
- **Solo/focus mode** — hover dims every other link's rendering
- Frontend: gathered markers share one colour, gutter badges
  ("i/N"), bottom-bar with jump buttons, span-level Gather from
  the selection bar, comment-on-link, comparison view with
  gathered-end awareness
- Links Course ships inside the binary: `--seed-links-demo`

### FR-52: Gold core adoption (the dormant machinery activated)
- **A-2: Set/Path range elements** — `RangeElement::Set/Path`,
  `SpanRef`; wire transport; CRDT alignment tests
- **A-3: canopy on the enfilade** — `OwnerSet` crums on every
  Loaf; enfiladic descent for license queries; flat-overlay cache
  retired; equivalence-proven; P4 closed by design (copy-on-write
  subsumes widdershin)
- **A-1 P1/P2: fulltrace** — every work gets a TracePosition;
  club branches (works under a club = subtree visibility query);
  DagWood serialization (snapshot/restore); persistence through
  manifest → checkpoint payload → root chunk → restore
- Final Gold tree sweep: urdi/stubble/infra rejected with
  rationale; the tree is exhausted — every concept has a verdict

### Gold link model archaeology
- `docs/gold-link-model.md` — the complete model from source
  (FeHyperLink, FeMultiRef, IDSpace end-sets, descriptor ends,
  winfe application patterns)
- FR-40 UX feedback log — the hands-on session findings (label
  overlap fix, colour identity, solo/focus, blanks vocabulary)

### Demo & docs
- `--seed-links-demo` — five-lesson course + sandbox + published
  trail, seeded natively at startup, idempotent
- `demo-links-reset.sh` — one command to a fresh demo
- `docs/links-gallery.md` + `screenshot-links.mjs` — progressive
  visual introduction with collector
- `docs/architecture.html` — styled architecture guide with SVG
  diagrams (runtime, modules, enfilade, link model, fulltrace,
  data flow)
- `docs/headless-guide.html` — running without a UI
- Nelson's 17 rules: 8 Done, 9 Partial, 0 Not Started
  (upgraded from 6/9/2 after the code audit)

### Fixes
- Label overlap: deterministic pairwise-disjoint placement
- Gather button: green, discoverable, legible disabled state
- Label boxes: adaptive fill (opaque in margin, translucent over
  text)
- Pre-existing wasm regression (lattice_wire postcard gating)
- Abbreviated persistent ID with click-to-copy full xan:// URI

### Performance
- Link queries: enfiladic matching (3x at 3k links, pruning widens
  with corpus size)
- License queries: O(log n) descent replaces O(n) overlay rebuild
- Attribution: span migration O(E²) → O(E) per link per delta

### Design decisions recorded
- Domain tumblers confirmed; numeric conversion rejected
- Widdershin closed by design (copy-on-write subsumes incremental
  patching for the enfilade)
- Regrid deferred post-FR-51-cutover
- Docs-site rule: fancy HTML docs are HTML-only, never create a
  matching .md

## [v1.9.0] — 2026-08-30

The performance-and-correctness release, driven by the FR-50
verification audit and the FR-51 enfilade-native lattice: two
long-standing CRDT bugs fixed, attribution queries 10x faster, and
the new dual-write lattice shadow running inside the server (default
off). Every number below is measured and lives in the committed
bench ledger (`docs/bench/results.jsonl`; `xudanu-bench report`).

### Correctness
- **fix: nondeterministic merge duplication (FR-50 F6)** — a session's insert could be silently absorbed into an adjacent copied carrier whenever their full provenance (including the wall-clock timestamp) compared equal. Segmentation became timing-dependent: the same edit script produced different documents per server process, and on repeated content a single merge duplicated ~100 chars (observed 3-5 garbles in 8 runs). Absorption now happens only within one op (deterministic); copied carriers keep their identity and provenance (also fixes a silent attribution-timestamp skew). Merged placements now honor op offsets exactly.
- **fix: merge-cost compounding under interleaved sessions (FR-50 F10)** — span-provenance fragmented per merge and never re-merged; per-op merge cost doubled roughly every two ops (14.8s/op measured at op 52). Same-author touching fragments now coalesce to their hull: 120 interleaved ops run flat (worst 112ms).
- **fix: link spans never migrated on insert-only deltas; annotation hull drops (F8/F8b/A1, audit)** — included from the earlier audit pass.

### Performance (all measured, ledger-backed)
- **attribution queries: 15.8ms → 1.6ms @256k** (10-rep mean); warm queries 16ms → 21µs. Signature verification hashed the whole span's fingerprint set per query; now memoized per edition (invalidates correctly on re-signing).
- **link-span migration loop: O(E²) map clones → single pass**; also removed a stray debug print that had shipped in the hot loop.
- **lattice substrate: flat keystrokes** (~2µs insert / ~4µs delete at every size 1k-256k) via a weight-balanced order-statistic index.

### New: FR-51 dual-write lattice shadow (default off)
- The enfilade-native lattice CRDT now runs inside the server as a per-work shadow: `--lattice-shadow` run flag, admin wire ops (enroll 0x0353 / status 0x0354 / clear 0x0355). Shadows are ephemeral and rollback is dropping them. On interleaved two-session traffic the shadow mirrors at **~73µs/op vs 49ms/op** for the live engine (~670x) while producing length-exact results — it is now the correctness oracle for the CRDT (it caught F6 above). Memory telemetry included (~39x retained history after 120 concurrent ops; compaction is the known lever).

### Tooling
- **bench results ledger** — every run appends JSONL records (per scenario, per engine variant, dev-mac/aws-official); `xudanu-bench report` prints side-by-side comparisons, trends, and the XPI blended index. Seeded with the findings history (F1/F2/F5/F10 pre/post).

---

## [v1.8.1] — 2026-08-29

Two layout fixes found within the hour of v1.8.0 shipping:

- **fix: narrowed desktop window could squeeze the editor to zero width** — the doc column was `minmax(0,1fr)`; between ~768–1100px the side columns consumed the middle and the editor silently vanished. The column now floors at 320px; in the narrow band the right panel yields first (below ~1080px), then the left rail (below ~900px), both reopenable via their collapse controls.
- **fix: search trigger wrapped to three lines when the top bar crowded** — long identity names (OAuth sign-in brings emails) squeezed the shrinkable search box and its placeholder wrapped, breaking the bar. Now `nowrap` + overflow hidden: it shrinks gracefully.

---

## [v1.8.0] — 2026-08-29

The mobile client release: the phone went from blank page to a full
client, OAuth sign-in went live end-to-end, and the demo server got
terms, an intro landing, and a working interactive demo.

### Mobile (the headline)
- **fix(mobile):** Safari with blocked storage (private mode, strict ITP) crashed React's first render on an unguarded `localStorage` read — blank page on iOS. All storage access now goes through guarded wrappers; blocked browsers degrade to session-only state. Found by driving real-device Safari via WebDriver.
- **feat(mobile): the real collaborative editor on phone** — the plain-text reader overlay was retired; it had been papering over an editor that was CSS-hidden (display:none on a collapsed grid column), never actually broken. Attribution colours, markers, and touch editing all live.
- **feat(mobile): real panels in the bottom sheet** — the sheet's tabs were static placeholder copy; they now render the full desktop panel body (607-line JSX extraction, single source). Sheet scrolls, 56vh cap.
- **fix(mobile): compose builder** — full-screen sheet on phone (was a 179px sliver: `min(560px, 46vw)`), source picker in-flow with touch-sized rows, quoted-passages panel spans width, 16px inputs (no iOS focus-zoom), compose always lands on an editable document.
- **feat(mobile): title line regroup** — ©/★/⋯ right-aligned beside the title; long titles ellipsize (one line, hover shows full).

### Identity and sign-in
- **feat: OAuth sign-in (GitHub + Google), adaptive UI** — `/health` advertises configured providers; the sign-in panel renders exactly those buttons. Credentials are the per-server toggle: `XUDANU_GITHUB_CLIENT_ID`/`_SECRET`, `XUDANU_GOOGLE_CLIENT_ID`/`_SECRET` env vars; absent = fully off, local in-app identities remain the default and are always available.
- **fix: OAuth new-account creation was always rejected** — the callback session is born anonymous but club creation demanded a logged-in session (every WS client performs the public login first; the callback never did). Only pre-existing OAuth links could sign in. Public login now performed on the callback session. Regression test covers both sides.
- Operator walkthrough: console steps for both providers, callback URLs, Testing/Publish modes, env wiring — [terms for operators](https://dgjones.info/xudanu/terms-for-operators.html).

### Attribution
- **fix: attribution panel empty for CRDT-edited works** — `attribution_query_resolved` did not materialize the edition before walking entries (the plain query arm does); works edited through the CRDT path returned zero spans while the ledger held every entry. Server: materialization guard mirrored; client: falls back to the plain query on empty. Diagnosed by wire-probe (server logged 245 entries; client panel showed 0).

### Demo and landing
- **feat: demo seeder creates the five typed links it describes** — fresh installs seeded the demo text but no link records; new self-hosters got a bare demo until links were hand-made. One link per built-in type between real passages; regression test.
- **fix: welcome screen visible on first visit (phone)** — the welcome lives in the doc column, which the phone grid squashes to ~2px; first-time visitors saw an empty page. Now full-area with capability cards, demo/docs/GitHub/terms links.
- **fix: PWA install** — malformed `apple-mobile-web-app-capable` meta (parsed as a fake element wrapping the app), real 180px touch icon regenerated from the SVG mark, terms link added.

### Docs, terms, legal
- **Terms of use for the demo server** + operator notes (content ownership, licence-to-operate grant naming transclusion and provenance display, "the server never handles money" by design, moderation, takedown contact, removal-on-request).
- Explainer: [What people said killed Project Xanadu — and what happened when we built it anyway](https://dgjones.info/xudanu/xanadu-explainer.html), with the authoritative Green/88.1 and Gold/92.1 lineage (both released August 23, 1999).
- FR-48 research checklist (tumbler alignment), FR-49 (mobile transclusion flow).

### Fixes
- Doc title unreadable in dark mode (inherited the paper's ink colour; now theme-aware `--text`).
- Prov button unreadable in light mode (dropped the yellow inline override).
- Builder header/menu geometry; identity modal scrolls (Sign Out was below the fold).

### Known issues
- Phone: link-lane markers overflow the viewport; kebab overflow menu for header actions pending (FR-49).
- Attribution dispatch-level regression test owed (server-side guard is tested; wire-level not).
- OAuth provider badge in the identity panel (which door you signed in with) pending.

---

## [v1.7.0] — 2026-08-20

### FR-40: Green/Gold Link Constructs (heritage link model)
- **feat(links):** Multi-ended links on the wire — `link_add_end`/`link_remove_end` fully live: named ends register in every end's work Connections, `named_ends` serialized on all link payloads, removing an end degrades to a valid N−1-ended link (never a broken one). WAL, snapshot, and manifest persistence all round-trip named ends.
- **feat(links):** Type ends unify with FR-39 definitions — links materialize a derived `type_ends` entry per registered type with a definition work (Green's three-set, computed on read, never stored twice). Multi-typed links render stacked chips and filter under any of their types.
- **feat(links):** Link home documents — `link_create` gains optional `home_document`; a homed link appears in its home's Connections, is hidden while the home is archived (reversibly, never deleted), and unhomed links behave exactly as before. Back-compat by default.
- **feat(links):** Green's four-set link matching — new `link_query` op (0x070C): from/to/type/home specs (work-ids or author-club), answers heritage questions directly ("everywhere A quotes B", "every Disagreement homed in H"). Multi-ended links match a to-spec via any named end. Honest: linear scan, not enfiladic.
- **feat(links):** Cross-server sender feedback — backlink notify is now synchronous, status-aware, and bounded: the creating user sees `cross_server_notify_accepted` + a human-readable `cross_server_notify_error` (receiver rejection with its reason, or sender-side reachability error) persisted on the link. All outbound HTTP paths gained connect timeouts (a network blackhole can no longer stall dispatch for minutes).

### FR-39: Link Types as Documents (registration hardening)
- **feat(types):** User-defined link types are safe by construction — built-in ids 1–7 are admin-only to redefine; custom type ids must equal their definition work's id (the work IS the type — no squatting); dangling definition works are rejected; names validated.
- **feat(types):** `link_type_list` returns definition works; seeding of built-in definition works on fresh data dirs.

### Persistence (critical fix)
- **fix(persist):** Root-chunk corruption — `skip_serializing_if` attributes on postcard-serialized structs (introduced with the link-type registry) silently omitted fields and misaligned every subsequent field on read, corrupting all checkpoints written since 2026-08-20. Fixed for `ServerRootChunk.link_type_registry` and `LinkTypeRegistryEntry.definition_work`; no on-disk data predates the bug (verified against local data dirs), so no migration needed.

### Tests
- **test:** 13 new FR-40/FR-39 tests — multi-end add/remove over the wire, home-document lifecycle (archive/unarchive reversibility), four-set query corpus (heritage queries), type-end derivation, registration hardening (hijack/squat/dangling rejection), cross-server notify feedback (healthy/rejected/unreachable), snapshot round-trips for named ends + home + notify outcome. Suites: 3,168 lib + 310 integration, zero failures (was 43 + 16 failing on the persistence bug).

---

## [v1.6.0] — 2026-08-19

### Adversarial Resilience (security hardening)
- **feat(sec):** Document structure invariants — a total (never-panics) validator over entries, spans, transclusions, and provenance; 18 violation codes, size caps against resource exhaustion, all violations reported together (no probe-order oracle). Wired into every untrusted boundary: client wire (`work_create`/`work_revise`/`work_save_and_release`/`edition_store`/`edition_rebind`) and federation import. See `docs/adversarial-resilience.md` for the method and findings.
- **feat(sec):** Mutation-corpus tests — every corruption class (reversed ranges, NUL bytes, self-cycles, absurd ranges, forged keys) caught over the live wire, with nothing stored and no panic. Property tests guarantee no false positives.
- **feat(sec):** Signed identity exchange — `/api/public/identity` responses signed with the server Ed25519 key; fetchers verify against the directory key (plain-HTTP tampering yields unverifiable payloads), enforce a freshness window, validate peer-served keys, cap names, and refuse cross-server attestation overwrites. Club/identity adversarial review: `docs/club-identity-adversarial-review.md`.
- **feat(sec):** `web_fetch_sanitize` op — SSRF-guarded (IPv6-hardened) fetch + ammonia HTML cleaning + readability-lite extraction; optional import as frozen source work.
- **fix(sec):** Web links open externally only for well-formed `http(s)` URLs; `--admin-passphrase` operator break-glass; seed credentials scrubbed from the repo (generated locally, gitignored).

### Provenance (attribution integrity)
- **feat(prov):** Span splitting — an edit inside an author's passage splits the span into fragments covering exactly their surviving text; the editor's insertion is not misattributed. The H1 incident (silent authorship loss on within-passage edits) is fixed and regression-locked.
- **feat(web):** Provenance underlines on by default — light authorship strip floating below each passage, hover shows author + verification. Renamed panel tab to Attribution; authors summary (proportional coverage bar) atop the History tab.
- **feat(server):** `seed_demo_attribution` generalized to N authors with natural (weighted) region sizes; signatures now verify against the stored edition.

### Server & federation
- **feat(server):** `work_set_source` — freeze/unfreeze any work by owner or admin (immutable content; links/notes stay open). Owner-facing ❄ button in the UI.
- **feat(server):** `gc_idle_empty_drafts` — reversible archival of empty, revision-free, dependent-free, idle drafts (revision history and links always protect).
- **feat(demo):** "Start Here" trail + frozen showcase documents seeded on xudanu.com.

### Web UI
- **feat(web):** Change-password in the Identity panel (re-verifies current password, strength meter).
- **feat(web):** Related pages as a swipeable single-row strip (scroll-snap; no more multi-row footer).
- **fix(web):** Note click highlight is a gentle fade gesture; note rows expand to full text. Native cursor everywhere (no more question-mark cursor). Compact author tooltip (`Name ✓`). Author hover zones built from all visible line rects.
- **fix(web):** SPA deep links serve the shell (crawlers get 200+HTML; real assets unaffected); real title/meta/robots.txt on xudanu.com.

---

## [v1.0.1] — 2026-07-25

### Block Formatting (Headings, Lists, Blockquotes, Code Blocks)
- **feat(editor):** Format bar with H1/H2/H3, bullet list, blockquote, code block buttons — always visible above editor
- **feat(styled-text):** `buildStyledText` detects Markdown markers (`# `, `## `, `### `, `- `, `> `, ```` ``` ````) at line start, renders with inline spans (no block tags — preserves contentEditable behavior)
- **feat(editor):** Hidden marker spans — `# ` etc. invisible but preserved in `textContent` for round-trip editing
- **feat(editor):** Auto-continue bullet lists — Enter after `- item` adds `- ` to new line; double Enter exits list
- **feat(editor):** `handleToggleBlock` reads cursor from DOM directly (no stale React state)

### Reactive UI (Zustand Store)
- **feat(store):** Global `useWorkStore` with reactive updates — kind/license changes, star/unstar, work creation all propagate instantly to graph, work list, and panels. No page reload needed.
- **feat(ui):** Recent Documents panel in left rail — top 15 most recently updated works, starred works pinned to top

### Selection UX
- **fix(editor):** Transclude/Link bar only appears on text selection, positioned above format bar
- **fix(editor):** Selection cleared on mouseup (no flicker during drag-select)

### Image Rendering
- **fix(blob):** `RangeElementPayload` field names corrected (`blob_hash`/`blob_mime`/`blob_size`) — elementInsert was silently failing
- **fix(blob):** Blob hash hex conversion via BigInt (was truncated by JSON.parse)
- **fix(blob):** `BlobEntry.content_hash` sent as hex string to avoid JS precision loss
- **fix(blob):** `/blobs` proxy added to Vite config (was missing — all images broken)
- **fix(blob):** Session ID preserved as string for HTTP blob uploads (u64 precision loss)

### Authentication Fixes
- **fix(auth):** Session ID captured from raw WebSocket text before JSON.parse
- **fix(auth):** Session reset on WebSocket close (recaptured on reconnect)
- **fix(auth):** Annotations re-fetched after login

### Persistence Fixes
- **fix(persist):** WorkKind and License now restored on server restart (`work.set_kind()` + `work.set_license()`)
- **fix(persist):** CRDT text fallback to edition text when CRDT returns empty
- **fix(persist):** Source license stamped into attribution log for transclusion irrevocability

### Transcopyright Licensing (FR-24)
- **feat(license):** Phase 3 complete — ARR warning on transclusion, compliance badges, source license stamping
- **docs:** FR-24 design document with architectural boundary (server never handles money)

### Markdown Editor Option
- **feat(editor):** `?mde` flag activates `@uiw/react-md-editor` — split view (edit + preview), toolbar, Markdown text persists directly via CRDT

### Other
- **feat(scripts):** `./scripts/stop.sh` for clean server shutdown (SIGTERM, 10s wait, force kill)
- **fix(ci):** HEIC support moved to separate `heif` feature (not part of `server`)
- **test:** 412 frontend tests (+52 block formatting), 2444 backend tests

---

## [v1.0.0] — 2026-07-23

First stable release. All core Xanadu document model features implemented and tested.

### Transcopyright Licensing (FR-24)
- **feat(license):** Per-work license metadata — 5 options (All Rights Reserved, Transcopyright, CC-BY, CC-BY-SA, Public Domain/CC0). Defaults to ARR (Berne Convention). Wire ops `work_license_get/set` (0x0B05-06). License picker in document header with help modal and canonical license URL links.
- **feat(compliance):** Transclusion compliance badges — green "✓ Licensed" when all transclusion sources permit reuse, amber "⚠ ARR source" when any source is ARR. Warning dialog when transcluding from ARR-licensed works.
- **feat(attribution):** Source license stamped into attribution log entries (`src_work`, `src_lic` fields). Tamper-evident proof of license at time of transclusion. Backward-compatible with existing log format.
- **feat(display):** License badges on work list cards, links, backlinks, and transclusion entries. Populated from graph data (zero extra API calls).
- **design:** FR-24 design document with TCo vs CC comparison, architectural boundary (server never handles money), 4-phase rollout plan.

### Image Rendering (Phase 3)
- **feat(images):** Layout mode — toggle between edit and layout views. In layout mode, images render inline at their exact `char_position` in the document, interleaved with text segments.
- **feat(crop):** Canvas-based crop tool with visual selection rectangle and range sliders. Crops client-side, uploads as new blob, replaces via `element_update`.
- **feat(resize):** Drag-to-resize handle on each image. Display widths stored in component state.
- **feat(lightbox):** Full-screen image overlay with dimensions, caption, and "Open full" button.
- **feat(reorder):** ↑/↓ buttons to swap adjacent images in the document.
- **feat(caption):** Caption persistence — captions stored in `RangeElement::Blob` and survive restarts via `element_update` wire op (0x0C0C).
- **fix(payload):** `RangeElementPayload` was silently dropping blob width/height during wire serialization. Fixed to carry all blob metadata.

### Critical Fixes
- **fix(persistence):** `WorkKind` was not restored on server restart — `restore_from_data_dir` loaded `Work` from chunks (always defaults to Document) and never called `work.set_kind()`. Added `work.set_kind(work_entry.kind)` + `work.set_license(work_entry.license)`. Same pattern applied to License.
- **fix(codeql):** Unused variable `data` in `image_dimensions()` when image feature disabled. Added `#[cfg(not(feature = "image"))] let _ = data;`.

### Other Changes (since v0.9.7)
- EPUB import (cli-epub-to-text + epub crate, HTTP upload)
- Revision metadata persistence to manifest (created_at, description, is_notable)
- `prev_chunk_history` preserves old chunk refs across restarts
- AttributionPanel, Mention/Tag, Connections tab, LinkCreator in workspace
- Connection overlay redesign (blue "Connecting…" on startup)
- Persistent IDs use server Ed25519 key hash
- HEIC/HEIF image support via libheif-rs
- Dependabot/CodeQL fixes (npm audit, unused variables)
- 6 palette themes, concept seeding, graph scoring with kind colors

### Stats
- **2444** backend tests (0 failures)
- **360** frontend tests (1 pre-existing compound-panel failure)
- **24** feature requirement documents (FR-1 through FR-24)

---

## [v0.9.7] — 2026-07-20

### Workspace Shell (FR-18) — new UI at /explore
- **feat(workspace):** New `WorkspaceShell` component with 4-zone layout (top bar, left rail with graph + concepts, document surface, right panel with tabs). Route at `/explore` alongside existing AppShell at `/`.
- **feat(theme):** Six palette themes (Midnight, OLED Black, Slate, GitHub Light, Solarized, Paper) with picker dropdown in TopBar. Persisted to localStorage.
- **feat(graph):** Relevance-filtered mini graph (FR-21) — 9-node display with force-directed layout, kind-colored nodes with icons, light dotted edges, position clamping, related concepts panel. 65 unit tests for scoring functions.
- **feat(concepts):** WorkKind backend (FR-22) — Document, Note, Person, Concept, Collection, Commentary. Wire ops for get/set kind. 41 seeded default concepts (hypertext/PKM/writing). Kind picker in document header and work list.

### Revision System (FR-23) — Phase A + C
- **feat(revisions):** 5 wire ops (work_revisions_list, work_text_at_revision, work_revision_describe, work_revision_mark_notable, work_revision_rollback). Auto-recording metadata in revise_work (timestamp, author, change summary, auto-notable detection). 19 backend tests.
- **feat(timeline):** Revision Timeline component in right panel History tab. View past revisions read-only, add descriptions, mark notable, non-destructive rollback.

### Connections + Links
- **feat(connections):** Connections tab with outbound links, backlinks, and transclusion spans. Link delete (× button). Web link URLs visible.
- **feat(linkcreator):** LinkCreator wizard integrated into workspace for typed link creation between works.

### Critical Bug Fixes
- **fix(codec):** Trail publish/unpublish/update/listPublished wire ops were missing from codec.rs — requests silently failed with "missing payload." Added handlers for all 5 ops. This was the root cause of trail publish not persisting.
- **fix(compound-builder):** Source loading uses textRange (ensure_can_read) instead of crdt_sync_open (ensure_logged_in). Anonymous users can now load compound sources.
- **fix(router):** App.tsx simplified — removed pushState/replaceState override that caused session churn (101 sessions/sec).

### Other
- **feat(trails):** Trail publish/unpublish from workspace badge with error handling. Trails tab shows all trails (not filtered by current work).
- **feat(anon-warning):** Amber banner when browsing anonymously — "Sign in to save links, edits, and revisions."
- **feat(work_set_text):** New wire op for batch text setting (bypasses grab requirement). Used for concept seeding.
- **docs:** 8 design documents (FR-18 through FR-23, versioning design, cross-server resolution).
- **test:** 2438 backend tests (+19 revision, +65 graph scoring), 360 frontend tests.

---

## [v0.8.1] — 2026-06-30

### Federation Activation (FR-3) — cluster goes live
- **feat(federation): FR-3 activation layer** — outbound dialer with exponential backoff reconnect, client-side mutual handshake (Ed25519/X25519 + ChaCha20-Poly1305 AEAD), `PeerPool` for broadcast, periodic sync/heartbeat loop (30s heartbeat, 60s content+membership+state+endorsement sync), donated-host join initiator (`MembershipJoinRequest` after initial sync), and PBFT `GovernancePrePrepare` broadcast via `governance_tx` channel.
  - New module: `src/server/transport/federation_active.rs` (~550 lines).
  - Shared `process_federation_frame` extracted from inbound handler (all 30+ frame types) for reuse by outbound connections.
  - `--trusted-peer-key <hex>` CLI flag (repeatable) — fixes the `is_peer_known` reject-all trap.
  - `membership_bootstrap_init()` called at startup when federation enabled.
  - Server verifying key logged at startup for operator cross-registration.
  - Standalone mode unaffected: all new paths gated behind `federation_is_enabled()`.
- **test(federation):** Two real two-server integration tests (`federation_activation_content_replication_end_to_end`, `federation_activation_membership_converges`) — exercise the actual dialer, handshake, sync, and convergence. Pass in <1s.
- **fix(persist):** `RemoteOriginRegistry` used `HashMap<[u8;32], _>` which serde_json cannot serialize as JSON object keys — replaced derived `Serialize`/`Deserialize` with manual impls that convert to/from `Vec` of pairs. Fixes manifest checkpoint failures (`"key must be a string"`) seen in Docker cluster.

### Docker federation test bed
- **build(docker):** Multi-stage Dockerfile (Vite frontend + Rust release binary + debian:trixie-slim runtime). `docker-compose.yml` runs 3 full-node peers on a bridge network (ports 8081/8082/8083) with cross-registered verifying keys. Working end-to-end: Dracula.txt uploaded on peer1 appears on peer2 via federation sync.

### Documentation
- **docs:** Expanded `federation-activation.html` (196→693 lines) with PBFT introduction + 3-phase consensus diagram, broadcast/sync mechanism diagram, chunk replication flow diagram, failure & recovery scenarios (partition, crash, Byzantine, split-brain, slow node), scaling guide with O(n²) mesh analysis and bandwidth estimates, and problem checklist organized by cluster size (2–50+ nodes).
- **docs:** `index.html` Federation card now links to `federation-activation.html`.

---

## [v0.8.0] — 2026-06-29

### UI Redesign
- **feat(ui): AppShell redesign** — identity panel (username, club ID, public verifying key with copy, clubs-you-can-access, capped roster), ⌘K search overlay with title matching, library slide-out with hover tooltips (last-edited + revision count), transclusion fully ported into the shell (hold selection → place at cursor → markers/links).
- **fix(ui):** Identity-modal clipping, dark-on-dark text, duplicate link key warnings, read-only cursor styling.

### Backend
- **feat(backend):** `WorkListEntry.updated_at` (last revision timestamp), `club_verifying_key_hex` accessor, capped `club_roster` wire request. `ClubRoster` in wire protocol.
- **feat(verification): Email verification backend (FR-2 slice 1)** — `Club.email`/`verified` fields with manifest snapshot round-trip, `verification/` module (token store + `DevProvider` + `EmailProvider` trait), `/signup`, `/verify`, `/resend-verification` endpoints.
- **revert:** Dropped the edit-protection signing-key gate in `ensure_can_edit` (commit 01901728 broke ~93 tests). Will be re-introduced gated on `verified` status in FR-2 slice 4.

### Documentation
- **docs:** FR-1 (signature verification tool), FR-2 (account verification & edit gate), FR-3 (federation activation) functional requirement specs.
- **docs:** "Xudanu at a Glance" clickable architecture hero diagram on `index.html`.

---

## [v0.7.9] — 2026-06-22

### Archive / Soft-Delete (#25)
- feat(work): `is_archived` + append-only `lifecycle_history` on `Work` (Archived/Unarchived events with actor + timestamp).
- feat(web): Archive/Unarchive in the More menu + Archived Works restore panel + confirmation toast.
- feat(archive): ghost rendering — references into archived works show dashed amber markers + "Archived work" tooltip.
- New ops: `WorkArchive` (0x031C), `WorkUnarchive` (0x031D), `WorkListArchived` (0x031E).
- Persisted via both manifest `WorkEntry` and snapshot `WorkStateSnapshot`.

### Comparison & Merge Tools (#21, #29)
- feat(web): visual diff UI — word-level LCS diff with green/red highlights.
- feat(web): fuzzy/exact paragraph matching toggle (Jaccard word similarity).
- feat(web): three-way merge tool — paragraph-level conflict detection with sentence-level auto-merge, per-segment resolution (Accept A/B/Base), bulk accept-all, and "Create Merged Document" with curator provenance.
- fix(web): split panes now use full height (was fixed 300px).
- style(web): softened diff highlight colors.

### Persistent WebSocket (major UX fix)
- fix(ws): single WebSocket connection persists across document switches — was tearing down + reconnecting on every click, causing the two-click bug and transclusion race conditions.
- CrdtSyncClient.switchWork(): closes old CRDT channel + opens new on the same connection.
- fix(compound): reset spansRef on work switch + sync from server — prevents compound edition corruption.

### Provenance & Attribution
- feat(attribution): transclusion placer provenance (`transcluded_by`), always-initialized attribution log, derivation-chain ancestry view.
- test(attribution): 3 regression tests (toggle+history, permission, persistence).

### Security
- fix(deps): bump undici 7.25.0 → 7.28.0 (6 dependabot vulns).
- fix(security): sanitize WS message logging in embedded fallback UI.
- fix(ci): pin third-party GitHub Actions to commit SHAs.
- fix(security,quality): clear CodeQL rust/unused-variable + JS findings.
- CodeQL report: 0 open alerts.

### Documentation
- docs: CHANGELOG.md (v0.1.1 → v0.7.7 history).
- docs: comparison-and-merge-guide.md (walkthrough of all comparison tools).
- docs: attribution-updates.md (provenance mechanism documentation).
- 19 GitHub releases populated with complete release notes.
- 26 Udanax-Gold feature-gap issues filed with effort estimates.

---

## [Unreleased] — 2026-06-17 →
- **feat(attribution):** transclusion placer provenance (`transcluded_by`), an always-initialized (in-memory, with on-disk fallback) attribution log, and a derivation-chain ancestry view (`provenance_ancestry` + `enrich_provenance_hops`).
- **fix(security):** sanitize WebSocket message logging in the embedded fallback UI (CodeQL log-injection).
- **fix(ci):** pin third-party GitHub Actions to commit SHAs (CodeQL unpinned-action).
- **fix(deps):** bump undici 7.25.0 → 7.28.0 (6 dependabot vulns).
- **fix(security,quality):** clear CodeQL `rust/unused-variable` + JS findings; add regression tests for the three provenance fixes.

## [v0.7.7] — 2026-06-17
- fix(ci): multiline matrix output for `GITHUB_OUTPUT`.

## [v0.7.6] — 2026-06-17
- feat: manifest migration framework + federation compatibility window.
- feat: 1-byte format tag on all chunks (breaking on-disk format change).
- feat: WAL version header for forward-only migration.
- fix(gc): abort on collection errors; protect backup-history chunks.
- fix: edition codec roundtrip + JSON pagination params.
- fix: update vite 8.0.8 → 8.0.16 (GHSA-fx2h-pf6j-xcff, GHSA-v6wh-96g9-6wx3).

## [v0.7.5] — 2026-06-16
- Maintenance release.

## [v0.7.4] — 2026-06-16
- fix: persist transclusion links across restarts.
- fix: WAL journaling for link creation.

## [v0.7.3] — 2026-06-15
- Maintenance/bugfix release.

## [v0.7.2] — 2026-06-14
- fix: editing UX, auth flow, Windows WAL, unused-code cleanup.

## [v0.7.1] — 2026-06-14
- feat: live transclusion rendering via the `CompoundEdition` layer.
- feat: recursive compound resolution with cycle detection.
- feat: delta-based span migration; pre-push validation script.
- fix: resolve TypeScript errors that had blocked the v0.7.0 release.

## [v0.7.0] — 2026-06-12
- feat: stars, trails, document map, content similarity, hardened persistence.
- feat: Phase A+C hardened checkpoint + dual-manifest persistence; Phase B Write-Ahead Log (WAL) for zero-loss persistence.
- feat: preflight check + schema-tolerant checksum validation.
- feat: CRDT duplication fix, author attribution, version timeline, document navigation.
- fix: graceful shutdown with checkpoint wait; star persistence/flicker fixes.

## [v0.6.4] — 2026-06-08
- fix: resolve all TypeScript errors for release builds.

## [v0.6.3] — 2026-06-08
- fix: upgrade oauth2 4 → 5 (rustls-webpki vulnerabilities).
- fix: extend a short test password to satisfy CodeQL.

## [v0.6.2] — 2026-06-08
- fix: CI test passwords and TypeScript errors for release builds.

## [v0.6.1] — 2026-06-08 (includes v0.6.0)
- feat: v0.6.0 — cookie auth, annotations, O-tree merge, private documents.
- fix: source-work switching, scroll speed, canvas click-through.

## [v0.5.0] — 2026-06-07
- feat: backlinks, endorsements with persistence, revision browser, find-similar.
- feat: undo/redo, text-based compare, attribution span splitting.
- feat: OAuth2 (GitHub/Google), compare view, provenance widgets, read-first server endpoints.
- feat: automatic source detection and attribution on paste.
- feat: source-work read-only viewer with full provenance persistence; author persistence.
- feat: RwLock migration (concurrent reads via `with_server_ref`).

## [v0.4.3] — 2026-06-01
- fix: raise excerpt-match limit (120 → 4096 bytes) for transclusion markers.

## [v0.4.2] — 2026-06-01
- feat: Tier A features — backlinks, annotations, link context, pagination, awareness identity.
- fix: adapt frontend to paginated `work_list` / `link_list_for_work` responses.

## [v0.4.1] — 2026-06-01
- feat: build the React frontend and include it in release artifacts.
- fix: persistence docs and WebSocket protocol for HTTPS.

## [v0.4.0] — 2026-05-31
- feat: Phase H — compound documents with live span resolution.
- feat: Phase G — hover tooltips, click-to-navigate markers, backlinks sidebar.
- feat: Phase F — provenance chain ("golden thread") for transclusion ancestry.
- feat: Phase E — version DAG wire protocol, transitive ancestors/descendants, trace position.
- feat: Phase C — server-side excerpt positions; Phase B — content-type endorsement stamps.
- feat: historical-author system, source-work import, author browser.
- feat: transclusion UI with bidirectional links and margin markers.
- feat: run-length carrier (Phases 1/2/4) with coalescing and batched delta application.
- feat: `.xchunk` extension, rsync backup, artifact attestations, startup verification + fsync durability.
- release 0.3.0: panic hardening, UTF-8 safety, feature-status document.

## [v0.3.5] — 2026-05-26
- feat: content-addressed ChunkStore (Phases 1–6) replacing `server.json`; Manifest; chunk serialization.
- feat: yrs CRDT collaboration layer with federation sync; `work_revise_delta` real-time editing.
- feat: cryptographic author attribution with transparency log; multi-user per-author signing.
- feat: club identity, credentials, CSRF, security logging (rate-limited login, Argon2id, ChaCha20-Poly1305 AEAD).
- feat: collaborative editing UI with awareness indicators; attribution panel.
- feat: content-watch with Jaccard similarity.
- feat: LLM integration (GitHub Models Phase 6; OpenRouter), writing feedback, document sharing, ARM64 release build.
- feat: multi-user collaborative editing with per-author attribution (Phases 4/5).
- feat: O-tree three-way merge engine with position mapping.
- fix: persistence hardening (atomic key history, orphaned-chunk GC, mutex-poisoning resilience).

## [v0.1.1] — 2026-05-11
- feat: federation foundation (Phases 14–18) — types/identity/wire ops, server-to-server transport, content replication (G-Set CRDT + BLAKE3), DagWood reconciliation, cross-server transclusion.
- feat: trust & membership (Phase 19a) — web-of-trust join protocol, membership CRDT; governance & BFT (Phase 19b) — PBFT consensus.
- feat: crash-safe persistence (Phase 21) — checkpoint, grab timeout, health endpoint, structured logging; keypair/blobs/federation state survive restart.
- feat: modern encryption (Phase 12); endorsement authority validation + wire ops (Phase 13).
- feat: recorder/fossil/agenda system with admin monitoring (Phase 11).
- feat: transclusion queries + bundle stepper (Phases 8–10); shared-content mapping (Phase 9).
- feat: label system and identity unification (Phase 7).
- feat: Phases 1–6 — path navigation, snapshots, endorsements, mapping algebra, FeText, FeWrapper, club hierarchy.
- feat: BackfollowEngine — unified transclusion index (Phase A); endorsement stamps, H-tree edges, trail-based backfollow (Phase B); element-level comparison (Phase C); reactive recorder (Phase D); ENT version DAG (Phase E).
- feat: Rule 8 publication model — read-club-as-publication, read-permission gates, wire codec.
- feat: split-pane compare view with colored shared regions; grab-request queuing, federation CLI.
- feat: versioned snapshot data format with migration support.
- TLS tests, Caddy auth proxy, browser fixes.
- fix: transclusion backfollow work-club preservation; `find_text_transcluders` substring correctness.

## [core-ent] — 2026-04-18
- Initial core/entity foundations. Earliest commit history begins 2026-04-21.

---

### Versioning notes
- Patch releases on the same day (e.g. v0.6.1–v0.6.4, v0.4.1–v0.4.3) were typically quick follow-up fixes to get a clean release build.
- The v0.1.1 release encompassed the bulk of the foundational subsystem build (Phases 1–22).

---

## [v0.9.8] — 2026-07-20

### EPUB Import
- **feat(epub):** EPUB file import via `cli-epub-to-text` + `epub` crates. Server-side extraction of text + metadata (title, author) from EPUB OPF. New `import_epub` and `extract_epub` wire ops. Follows existing `import_source_work` pipeline for source work creation with full attribution.

### Revision History Persistence Fix (critical)
- **fix(checkpoint):** Revision history was lost on server restart because `mark_dirty()` cleared `chunk_ref` without preserving old history. Added `prev_chunk_history` field to `WorkState` — old chunk references are preserved through `mark_dirty()` and merged during checkpoint via new `work_to_chunks_with_history()`. Old revisions now survive restarts.

### Attribution Panel
- **feat(attribution):** Full `AttributionPanel` in workspace Provenance tab — coverage bar, derivation chains, signature validity, per-span timeline, author badges (historical/LLM/signed/unsigned). Security-critical view for verifying provenance.
- **fix:** `refreshAttribution()` now called on every work load (was missing in workspace).

### Persistent ID Fix
- **fix:** Persistent IDs now use server's Ed25519 verifying key hash when no `--public-address` is configured. Globally unique (like Tor onion addresses) instead of `localhost`.

### Mentions & Tags
- **feat:** 👤 Mention and 💡 Tag buttons in selection popover. Lookup-or-create-and-link pattern for Person/Concept works. Toast notifications.

### Trail Codec Fix (critical)
- **fix(codec):** `TrailPublish`, `TrailUnpublish`, `TrailUpdate`, `TrailListPublished`, `TrailListCategories` were missing from codec.rs — trail publish silently failed. All 5 ops now have proper JSON codec handlers.

### Other
- **feat:** Library sort dropdown (recently updated, title A-Z, most revisions, work ID)
- **feat:** Connections tab with links, backlinks, transclusions + delete
- **feat:** LinkCreator wizard in workspace
- **feat:** Anonymous warning banner
- **feat:** Bold/Italic buttons restored in selection popover
- **feat:** `work_set_text` wire op for batch text setting
- **fix:** CompoundBuilder uses `textRange` instead of `crdt_sync_open` (anonymous users can load sources)
- **test:** 2440 backend tests (+22 revision/history), 360 frontend tests
