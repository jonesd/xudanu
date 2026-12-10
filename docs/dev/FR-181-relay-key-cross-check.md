# FR-181: Relay key cross-check — the well-known document at initialize

- **ID:** FR-181
- **Status:** shipped 2026-12-09. Code + unit tests + a live matrix:
  the public demo door, a scratch loopback instance, and a simulated
  man-in-the-middle.
- **Parent:** FR-171 (verifying key surfaced in the initialize
  handshake) — this closes the gap FR-171 named but left as client
  discipline: "cross-check it against the server's
  /.well-known/xudanu-server.json". Now the relay does it
  opportunistically.
- **Lineage:** from the same day's assessment of the trust layer —
  "the genuinely weak spot isn't cryptography, it's defaults." The
  crypto core was already proven to discriminate (wrong key and
  tampered text both fail offline verification); what was missing was
  a default that steers agents onto the strong path.

## Problem

FR-171 surfaces the server's Ed25519 verifying key in
`serverInfo.verifying_key`, and the docs tell agents to pin it. But
nothing makes the strong path the default:

- TOFU is the de facto flow. An agent that pins what the handshake
  shows is protected against a relay that goes bad *after* first
  contact — not one that was bad *at* first contact.
- The strong path — fetch `/.well-known/xudanu-server.json` over
  HTTPS and compare — was recipe-level discipline. A lazy agent
  never does it; a diligent one has to know to.
- The gap is exactly relay-shaped: the relay is a man-in-the-middle
  by design and controls every byte the agent sees, *including the
  handshake key*. It cannot forge the server's Ed25519 signature —
  but if it can substitute the pinned key itself, it never has to.

## Fix

The relay (`xudanu-mcp --server` mode) cross-checks at initialize:

- `mcp_ws.rs`: `WsDocuverse` keeps the URL it connected to (`url`
  field + accessor).
- `mcp.rs`: after learning the key via `crypto_get_public_key`
  (FR-171's path), the relay derives the HTTP(S) origin from the WS
  URL (wss→https, ws→http; path/query/fragment dropped), fetches
  `/.well-known/xudanu-server.json` over a separate HTTP(S)
  connection (reqwest blocking, 8s timeout), and compares the
  document's `server_id` to the server-reported key.

The result lands in `serverInfo.key_binding` — omitted honestly in
local data-dir mode (the key is read straight from the data dir: no
relay, no TOFU window) and whenever the key itself is unavailable
(the pre-FR-171 doors):

```json
{
  "status": "verified | verified-plaintext | mismatch | unreachable",
  "origin": "https://demo.xudanu.com",
  "transport": "tls | plaintext",
  "well_known_server_id": "…",
  "server_version": "1.23.2",
  "note": "…"
}
```

Statuses — a **plaintext origin never earns plain `verified`**:
over `ws://` the well-known fetch runs on the same channel a
network man-in-the-middle controls, so a match there proves less.

- `verified` — TLS origin, keys match.
- `verified-plaintext` — plaintext origin, keys match. The note
  distinguishes loopback (traffic never leaves this machine) from
  non-loopback (TOFU-equivalent; prefer `wss://` or a tunnel on
  untrusted networks), and non-loopback plaintext also gets a
  visible stderr note at initialize.
- `mismatch` — the two disagree: an attack signature. LOUD multi-line
  stderr warning with both keys and do-not-pin guidance. The
  connection is **not** failed — the agent decides what to do with a
  suspected MITM; the transport's job is to make the signal
  impossible to miss.
- `unreachable` — no usable document at the origin (network error,
  non-200, bad JSON, missing `server_id`): honest degrade, TOFU
  remains, nothing screams.

`MCP_INSTRUCTIONS` gained one sentence steering agents to read the
field. The binding carries `server_version` from the identity
document — the *server's* version, complementing `serverInfo.version`
which (per MCP semantics) is the relay's own.

## Verification

Unit (`cargo test --features server --lib server::mcp` — 69 green;
3 new tests, 1 extended):

- `well_known_origin` maps wss/ws URLs, strips path/query, rejects
  non-WebSocket and malformed URLs.
- `is_loopback_host` covers 127.0.0.0/8, `::1`, `localhost`,
  host:port and `[v6]:port` forms; rejects LAN hosts.
- `key_binding_value` covers the matrix: verified, mismatch (both
  keys surfaced), verified-plaintext with the loopback note and the
  TOFU note, unreachable for both the missing and the unusable
  document.
- initialize in local mode: `key_binding` stays absent.

Live (the rebuilt relay, 2026-12-09):

| target | expected | observed |
|---|---|---|
| `wss://demo.xudanu.com` (public door, v1.23.2) | `verified` | `verified`, transport `tls`, origin `https://demo.xudanu.com`, `server_version 1.23.2`, well-known id == verifying key (`1c82e40b…6068b`) |
| `ws://127.0.0.1:8199` (fresh scratch server) | `verified-plaintext` | `verified-plaintext`, loopback note, no stderr noise |
| MITM simulator, fake identity doc | `mismatch` + scream | `mismatch`; loud stderr with both keys; fabricated id surfaced in the binding |
| MITM simulator, 404 on well-known | `unreachable` | `unreachable`, honest degrade, no scream |

The MITM simulator is a TCP proxy that forwards the WebSocket
untouched to the real server but answers the well-known path itself —
exactly the channel split a real network attacker controls. The
WebSocket stayed honest in that test (the key came through from the
real server); only the identity document lied. Both probe scripts
live in the session's relay-smoke scratch dir, not the repo.

## Honest limits

- **This binds the WebSocket channel to the origin's TLS identity.
  It cannot catch a lying relay itself.** A malicious relay could
  fetch the real document, echo `verified`, and still substitute the
  key it shows the agent. The agent's own HTTPS well-known fetch
  remains the anchor; the relay-side check is the default tripwire,
  not the root of trust — which is why the guide keeps "pre-pin it
  yourself" as the strongest path.
- A mismatch never fails the connection — deliberate. The status and
  the scream are the signal; deciding what to do about a suspected
  MITM belongs to the agent and its host, not the transport.
- The well-known document is self-attested by the same server. TLS
  gives domain continuity ("same operator as before"), not
  truthfulness: `verified` means *I know who I'm talking to*, not
  *what they say is true*.
- Key rotation is not handled specially: a rotated key reads as
  `mismatch`, deliberately — a MITM rotating your pin is exactly what
  a mismatch should catch. Re-pinning after a legitimate rotation is
  a human decision.
- The 8s fetch timeout adds at most 8s to initialize when the origin
  hangs. Servers need nothing new — the check only reads what every
  server already publishes.
- Loopback `ws://` stays allowed (and labeled): it is the workhorse
  for scratch servers and e2e, and loopback traffic never crosses a
  network. Enforcing TLS-only was considered and rejected — it would
  break the daily workflow for zero threat-model gain, and a hard
  fail is inconsistent with the never-fail-closed shape of the check
  itself. A `--require-tls` flag remains a cheap follow-up if strict
  mode is ever wanted.

## Deployment note

Relay-side fix: ships with the next relay build (v1.23.3) — agents
get it by downloading a v1.23.3+ relay from the releases. Servers
need no update: the demo door (v1.23.2) already verifies end-to-end
against the shipped well-known document. The xudanu.com door
(pre-FR-171 server) reports no key at all, so `key_binding` stays
absent there — honest, and itself the signal that the door predates
attestation. Local 8080 and both doors are untouched server-side by
this FR.
