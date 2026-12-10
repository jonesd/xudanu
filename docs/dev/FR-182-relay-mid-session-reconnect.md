# FR-182: Relay mid-session reconnect — absorbing connection death

- **ID:** FR-182
- **Status:** shipped 2026-12-09. Code + unit tests (72 green, 3 new)
  + four live probes: a connection severed mid-session, a full server
  kill-and-restart, session-TTL recycling at 15s, and a mid-session
  server key change.
- **Parent:** FR-180 (session liveness) — its honest-limits section
  said "the relay's mid-session reconnect remains future work"; this
  is that work. It also absorbs the 3600s session TTL that FR-180
  documented as still applying to every connection.
- **Lineage:** FR-177/178/179 made hour-long agent sessions possible
  at all (keepalive, forwarded tools, span reads); FR-181 verified the
  key at initialize; this makes the connection itself resilient
  mid-session — the last leg of "agents can run for hours."

## Problem

When the connection died mid-session, the relay served dead lines
forever:

- The 1h session TTL is absolute: `expires_at` is set once at session
  creation and `touch()` never extends it. Any connection is
  guaranteed to die at the 1h mark — the server closes it **without a
  close frame** (the client sees 1006), by design, as the backstop
  against abandoned-but-alive sessions.
- Server restarts, network drops, and laptop sleeps do the same thing
  sooner.
- The relay's keepalive failure path logged one line and kept
  serving: *"Reconnecting and re-logging-in mid-session is future
  work"* (the comment in `bin/xudanu-mcp.rs`). Every tool call after
  the drop failed until the host restarted the relay.

For an agent working an hour-long problem — read, think, write, think
— the connection was guaranteed to die under it.

## Recon (what grounded the design)

- **No session-resume op exists.** The session is born server-side at
  WS-open, before any frame is read (`handler.rs`, the
  `srv.connect()` call in the connection setup); `session_connect`
  is a pure echo of the connection-bound id and carries no payload. A
  client cannot name a session id to adopt. So "reconnect" means a
  fresh session plus state re-establishment, not resumption.
- **Both browser clients already survive exactly this way.** Classic
  reconnects with 5 linear-backoff attempts and a fresh session per
  attempt; the modern app retries forever with capped exponential
  backoff and a 3s connected-debounce that hides the blip, carrying
  *identity* (not sessions) across reconnects via 7-day session
  tickets. Their behavior is the tested answer the relay mirrors.
- **Detector watches are keyed to the author's club, not the
  session.** `resolve_author_club` maps a public session to the
  shared system public club. Probed live (2026-12-09, scratch
  server): two independent public sessions see each other's watches;
  a watch survives the planter's connection death *and* a full server
  restart (`[restore] detectors: N registered` at boot). Therefore
  **re-planting watches on reconnect would duplicate them** — the
  correct move is to re-plant nothing.

## Fix

All in the relay, plus one default-preserving server knob:

- `mcp_ws.rs`: `WsDocuverse` now carries `url`,
  `author_type` (to re-stamp after a reconnect), and
  `expected_key_hex` (the key initialize learned — FR-182's
  continuity check).
- **`reconnect()`**: bounded (~10s) fresh WebSocket → fresh session →
  `session_login_public` → author-type re-stamp in write mode → key
  continuity check. Never re-plants watches.
- **Key continuity:** after reconnecting, the relay asks
  `crypto_get_public_key` and compares against the key learned at
  initialize. On change it screams on stderr — a mid-session key
  change is a rotation or man-in-the-middle signature, exactly the
  moment initialize's cross-check cannot run again — then adopts the
  new key as the expectation: one scream per change, so a legitimate
  rotation does not re-scream on every later reconnect.
- **Transport-error marking:** connection-level failures inside
  `request()`/`keepalive()` are prefixed `transport: `; op-level
  failures stay `{op} failed: …`. `is_transport_error()` pins the
  contract.
- **`RETRY_SAFE_TOOLS`** — 17 pure-read tools (searches, reads,
  trails, attest + verify, backlinks/transclusion/prov/version/
  license/compare, `detector_events`, `list_servers`): a transport
  drop mid-call heals transparently — reconnect once, retry once.
  Everything state-changing fails honestly: the op may have applied
  before the drop, and a blind retry could double-apply. `watch_work`
  is the sharpest exclusion — a retry could duplicate a detector in
  the list every session shares.
- **Idle drops** (`bin/xudanu-mcp.rs`): keepalive failure now heals
  the connection immediately (bounded ~10s); one attempt per 20s
  keepalive tick is the backoff rhythm. A server that is down for
  minutes yields honest per-call errors, retried each tick.
- **`session.rs`:** `XUDANU_SESSION_TTL_SECS` env override of the
  absolute TTL (default 3600, unchanged) — for testing and tight
  deployments. The TTL stays absolute by design: reconnect absorbs
  it, and it remains the backstop against abandoned-but-alive
  sessions that the zombie pruner (disconnected-only) cannot cover.

## Verification

Unit (`cargo test --features server --lib server::mcp` — 72 green;
3 new):

- `pure_reads_are_retry_safe` — the 17-tool membership.
- `state_changing_tools_are_not_retry_safe` — `watch_work`,
  `detector_ack`, `unwatch_work`, and the mutations.
- `transport_errors_classify_by_prefix` — `transport: …` vs
  op-level `… failed: …`; empty string classifies as op-level.

Live (fresh debug builds, scratch server on 127.0.0.1:8199,
public-sandbox, 36 seeded works; probe scripts in the session's
relay-smoke scratch dir, not the repo):

| probe | scenario | result |
|---|---|---|
| (a) severed connection | a TCP proxy forwards both channels honestly, then destroys the connection at 8s while its listener stays up | read before the drop; read **after** the drop succeeds via reconnect+retry (stderr: "connection dropped mid-call; reconnected, retrying search_works once"); watch planted before the drop still listed exactly once after |
| (b) server kill + restart | SIGKILL the server, restart it on the same data dir, tool call | the call reconnects to the **new server process**; the watch survived the restart with the **same detector_id**; no duplicates |
| (c) TTL recycling | server with `XUDANU_SESSION_TTL_SECS=15`, one retry-safe call every 2s for 60s | 30/30 calls succeeded across ~4 expiries (3 transparent mid-call reconnects, 0 failures); the watch planted at t=0 was still listed, exactly once, at t=60 |
| (d) mid-session key change | server A killed; server B (fresh data dir, fresh identity key) takes the port | the next call still completes — a scream is a signal, not a block; `KEY CHANGED MID-SESSION` screamed exactly once with both keys and do-not-pin guidance; a second reconnect against the adopted key stayed silent |

## Honest limits

- **In-flight writes fail, and honestly.** A mutation that was in
  flight when the connection died reports failure — but it may have
  applied server-side. The relay never blind-retries state-changing
  ops; reads retry because they are idempotent. That asymmetry is the
  design, not a gap.
- **`watch_work` / `detector_ack` / `unwatch_work` never auto-retry.**
  Re-planting duplicates in the shared detector list; ack and unwatch
  outcomes are state-dependent. The agent gets the transport error
  and decides.
- **No exponential backoff inside the relay.** One bounded (~10s)
  reconnect attempt per trigger — mid-call, or one per 20s keepalive
  tick; the tick *is* the backoff rhythm. The browsers run fancier
  loops because they are UIs; the relay is a tool server — a call
  either answers or fails honestly.
- **Key continuity is a comparison, not a re-verification.** The
  reconnect compares the new key to the initialize-learned one; the
  FR-181 well-known cross-check does not re-run (it would double
  latency and needs the HTTP channel). A scream means *changed* —
  rotation and man-in-the-middle look identical; deciding which is
  the agent's job, which is why the scream says so explicitly.
- **Public-door detector scoping.** All anonymous sessions share one
  detector owner (the public club), so watches planted by any
  anonymous agent are visible to every other anonymous agent via
  `detector_events` — the sandbox's nature, now documented with
  evidence. Session-crossing watch continuity is the upside of the
  same property.
- **Strict doors re-demote after reconnect.** The relay re-logs in as
  public: on a strict-edit-policy server the fresh session is
  read-only until re-authenticated. The modern app carries identity
  across reconnects with 7-day session tickets; wiring ticket auth
  into the relay is the future upgrade path.
- **The TTL knob changes nothing by default.** 3600s unless an
  operator sets `XUDANU_SESSION_TTL_SECS` (probe (c) used 15s).
- **Events during the gap are not lost, but nothing streams either.**
  The relay holds no push subscriptions — detector hits are polled,
  and their state is durable server-side, so a drop costs at most one
  failed non-retry-safe call, never watch data.

## Deployment note

Relay + one server file: ships as **v1.23.4** (the relay's reconnect,
retry, and key-continuity; the server's `session.rs` gains only the
env knob with the default unchanged). No door update is required for
any of it — reconnect is client-side state re-establishment and works
against every server version. The demo door (v1.23.2) and local 8080
are untouched; xudanu.com's 2-minute session kill remains a
server-side behavior — whether a v1.23.4 relay absorbs its session
deaths depends on that old build closing the socket (newer builds
do), and is unprobed: the honest position is that the door update,
not the relay, is the fix there.
