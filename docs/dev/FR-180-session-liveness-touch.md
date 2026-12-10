# FR-180: Session liveness — the 120s zombie kill under the 90s fix

- **ID:** FR-180
- **Status:** shipped 2026-12-09. Code + tests + live proof against a
  scratch instance of the fixed binary; pre-fix deaths reproduced live
  on the demo door with server-side log correlation.
- **Parent:** FR-177 (relay keepalive) — this is the second idle-death
  layer beneath the one FR-177 fixed. It is the honest amendment to
  FR-177's claim.
- **Lineage:** found the same way as FR-179 — by dogfooding the relay
  from a real agent host until it died, then attributing the death
  from three vantage points.

## Problem

After FR-177, the relay survived 90s of host thinking — but live
sessions still died at ~2–3 minutes despite 20-second heartbeats:

| client (2026-12-09, demo door) | death | server-side evidence |
|---|---|---|
| relay, 20s heartbeats | heartbeat EPIPE +263s | audit `connection closed` |
| reading client, 25s heartbeats, 5 answered | EOF +127.0s | audit close +126.1s |
| read-only requests every 60s | EOF +182.0s | audit close +181.3s |

The docker logs showed the **server** closing each connection (plain
`SessionClosed` audit, no stream-error, no idle-timeout line, no close
frame — the client saw 1006/EOF).

## Root cause

Three facts that only line up when read together:

1. `prune_disconnected_sessions` runs every **5s** (a tokio task in
   `xudanu-server.rs`) and removes any session whose `last_seen` is
   older than `ZOMBIE_SESSION_TIMEOUT = 120s` — **even while
   connected** (`Session::is_connected()`).
2. `last_seen` is refreshed only by `touch_session`, called from
   exactly one place: `dispatch_inner` — the **write path**. The read
   path (`dispatch_inner_read`) takes `&Server` and *cannot* touch.
   Heartbeat frames are handled inline in the socket loop and never
   touched anything.
3. The socket loop's per-frame session check —
   `srv.session(id).map(|s| s.is_valid()).unwrap_or(false)` — runs on
   **every incoming frame**. The first frame after the prune fails
   the check, the loop breaks, and the connection closes silently.

So a quiet-but-alive client (heartbeat-only: the relay, an idle
browser tab) was reaped 120s after its last *write-path* op. Worse: an
agent actively making **read-only** tool calls — search, read_span,
attest_span — was reaped mid-work the same way, since reads never
touch. FR-177's 100-second live proof sat inside the surviving window;
gaps longer than ~2 minutes still died. v1.23.1's "relay survives an
agent's thinking time" was true only up to that invisible budget —
this FR is the correction.

## Fix

Fold the touch into the per-frame session check
(`transport/handler.rs`): every incoming frame — heartbeat, ping,
read request, write request — now refreshes `last_seen` before the
validity check, in one write-lock acquisition (a `get_mut` +
assignment; the check was already per-frame, so no new lock traffic
per idle client).

The pruner's real job is intact: a *vanished* client (crash, network
partition) sends nothing, `last_seen` freezes, and it is still reaped
at 120s. Quiet-but-alive is no longer confused with dead.

The relay's keepalive also changed shape (mcp_ws.rs): the bare
heartbeat frame became a fire-and-forget `session_connect` request —
the cheapest dispatched op (it echoes the session id), exercising the
full request path. Its response is discarded by the next `request()`'s
id-matching read loop, exactly as the heartbeat response was.

## Verification

Live, against a scratch instance of the fixed binary (127.0.0.1:8099,
fresh data dir, 2026-12-09), three clients in parallel:

- heartbeat **frames** only, 25s apart, 4 min (the browser-tab case;
  pre-fix death +127s)
- read-only **requests** only, 60s apart, 4 min (the active read-only
  agent case; pre-fix death +182s)
- the **relay** itself, 5 min of host silence (pre-fix death +263s)

All three survived. The server-side log shows no closes during the
runs; the three `SessionClosed` audits it does contain are the
probes' own teardown disconnects, each timestamped after that
probe's final verdict (process exit). Pre-fix deaths for the
identical probes are documented in the table above (demo door,
same day).

Unit: `cargo test --features server --lib server::transport` (312) and
`server::mcp` (66) green.

## Honest limits

- The 3600s session TTL (`expires_at`, set at connect, never extended)
  still applies: any single connection dies at 1h, by design. Hosts
  and browsers reconnect; the relay's mid-session reconnect remains
  future work. *Update 2026-12-09: FR-182 ships it — the relay now
  reconnects transparently (fresh session, watch state survives
  server-side), absorbing this TTL; see
  `FR-182-relay-mid-session-reconnect.md`.*
- Against **pre-FR-180 servers** (both public doors as of 2026-12-09),
  the relay's keepalive fixes only the 90s socket layer — a >2min
  thinking gap still ends the session. No safe cheap fix exists on the
  relay side: the only cheap touching ops are write-path auth ops, and
  re-sending `session_login_public` every 20s would clobber the
  session's identity (and spam the auth audit log). The doors need
  this server fix to be fully agent-ready.
- The pruner's 120s and the 90s read timeout are unchanged; only the
  liveness signal feeding them is corrected.

## Deployment note

Server-side fix: ships in the release binaries (v1.23.2). **Deployed
to the demo door 2026-12-09** (image rebuilt from the v1.23.2 tag at
/opt/xudanu/repo on the VPS; container recreated — which also
re-resolves the shared static bind mount — demo-data volume
preserved, 251 works restored, edit policy public-sandbox intact;
rollback image `xudanu:v1.23.0-door` tagged on the VPS). Verified
live on the public door, three clients in parallel, all surviving:

- heartbeat frames only, 4 min (pre-fix death +127s on this door)
- read-only requests 60s apart, 4 min (pre-fix death +182s)
- the relay, 5 min of host silence (pre-fix death +263s, EPIPE)

xudanu.com (native binary, pre-FR-171) still carries the bug — its
update remains the deliberate separate decision; until then, agents
on that door should keep thinking gaps under ~2 minutes or retry on
failure. Local 8080 production likewise runs a pre-FR-180 binary;
the deliberate local swap is pending.
