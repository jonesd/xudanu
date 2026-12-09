# FR-177: Relay idle keepalive — survive the server's 90s WS drop

- **ID:** FR-177
- **Status:** shipped 2026-12-09. Code + tests + live proof against
  the public demo door.
- **Parent:** FR-141 (the MCP relay); FR-171 (the agent-ready doors
  this keeps alive)
- **Lineage:** the browser clients solved the same problem first —
  `web/classic/src/client.ts` and the modern app both send a 20s
  heartbeat, with a comment naming WS_READ_TIMEOUT. This FR gives the
  relay the same treatment.

## Problem

The server drops a silent WebSocket after 90 seconds
(`WS_READ_TIMEOUT`, `transport/handler.rs`: a 200ms drain tick checks
`last_activity`, then breaks the socket loop — without a close
frame, so the client sees an abnormal 1006).

An MCP host thinks between tool calls. While it thinks, the relay
sends nothing; after 90 seconds of host thinking the connection is
dead, and the relay has no reconnect logic — every subsequent tool
call fails until the host restarts the relay process. Any agent that
reasones for two minutes between calls — the normal cadence for real
work — was guaranteed to hit this on its second step.

Attribution was verified live (2026-12-08, all three vantage points):

| vantage | path | result |
|---|---|---|
| demo.xudanu.com | Caddy → docker | closed +91.0s, code 1006 |
| xudanu.com | Caddy → native | closed +90.8s, code 1006 |
| VPS loopback 127.0.0.1:8081 | no Caddy, no docker | died inside 120s |

The loopback test attributes the kill to the server, not to Caddy,
docker, or the network.

## Fix

`WsDocuverse::heartbeat()` (mcp_ws.rs) sends the same fire-and-forget
wire frame the browser clients send: `{"v": 2, "id": 0, "type":
"heartbeat"}`. The server's response (id 0) is skipped by the next
`request()`'s id-matching read loop, which only accepts ids ≥ 1.

The relay's main loop (xudanu-mcp.rs) moves stdin to a reader thread
and wakes on `recv_timeout(20s)`: a line is processed as before; a
timeout fires the heartbeat (remote mode only). Heartbeat failure
logs to stderr and the relay keeps serving — the next tool call
surfaces the dead connection to the host.

## Verification

- Unit: `cargo test --features server --lib server::mcp` — 62/62.
- Live (relay-keepalive-proof.mjs, 2026-12-09): relay →
  wss://demo.xudanu.com — initialize, tools/list, tool call, **100s
  of host silence**, tool call — post-idle call succeeded. The
  pre-fix relay died at +91s under the identical test.

## Honest limits

- **Amended 2026-12-09 by FR-180:** the 90s fix was real but
  incomplete — a second idle-death layer beneath it (the 120s session
  zombie pruner) still killed quiet connections at ~2min despite
  heartbeats. The 100s live proof below sat inside the surviving
  window. FR-180 is the full fix; see its record for the attribution.
- No mid-session reconnect: a connection lost anyway (network blip)
  still means tool errors until the host restarts the relay.
  Reconnecting and re-logging-in mid-session is future work.
- Heartbeat fires at most every 20s of idle — well inside the 90s
  budget, but a tool call that takes >90s server-side with no
  intermediate frames is pre-existing behavior, unchanged here.

## Deployment note

Server-side code is untouched: this ships to agents via the relay
binary in the next release (no door deployment, no binary swap).
