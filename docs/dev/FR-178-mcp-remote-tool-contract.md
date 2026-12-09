# FR-178: Remote tools/list advertises only forwardable tools

- **ID:** FR-178
- **Status:** shipped 2026-12-09. Code + tests + live verification
  through two standard MCP clients.
- **Parent:** FR-141 (the MCP relay and its tool surface)
- **Lineage:** FR-171 (attest tools on the doors — the remote quote-
  confirmation story this FR now points agents at), FR-173/FR-174
  (read_span/attest content hashes and receipts)

## Problem

tools/list advertised 27 tools; `mcp_ws::call_tool_remote` forwards
24. The delta — `verify_work`, `create_reasoning_path`,
`create_evidence_set` — had no forwarding arms, so a remote agent
calling any of the three got `unknown tool: X` with `isError: true`
(a clean error, not a hang — verified in source).

The aggravator: the relay's `instructions` text (sent in
initialize) told agents to "confirm quotes with verify_work before
repeating them" — actively steering every remote agent into the
dead end on its first quote check. The MCP guide already documented
the limitation honestly ("over a server connection the equivalent
check is verify_receipt"); the protocol surface did not.

tools/list is a contract, not a wish list: hosts present advertised
tools to the model, and the model trusts the list.

## Fix

- `tool_descriptors(writes_enabled, remote)` drops the three
  unforwardable tools when `remote` — read-only remote now
  advertises 20 tools, write-enabled remote 24, exactly the set
  `call_tool_remote` can serve.
- `Docuverse::is_remote()` discriminates the modes; the tools/list
  route passes it.
- The instructions sentence now steers quote-confirmation at
  `attest_span` + `verify_receipt` — the signed-receipt path that
  works everywhere and is *stronger* than verify_work's recorded-hash
  check — with verify_work noted as a local data-dir-mode quick
  check. Compound builders are not lost remotely: they compose from
  `create_work` + `create_link`, which both forward.

## Verification

- Unit: `remote_tool_list_only_advertises_forwardable_tools` pins
  the remote 24-name contract exactly (the intended maintenance
  friction: adding a remote tool forces reading both sides);
  `local_tool_list_keeps_local_only_tools` and
  `instructions_point_quote_confirmation_at_receipts` guard the
  local surface and the reworded steer. 62/62 in server::mcp.
- Live, 2026-12-09, relay → wss://demo.xudanu.com:
  - Official MCP Inspector (CLI mode): tools/list returned 20 tools,
    tools/call `search_works` returned structured results.
  - Official TypeScript SDK client (v1.32.2, the library
    host applications are built on): connect, listTools (20, no
    verify_work), ping, callTool search_works, callTool read_work
    (attestation present), clean isError on an unknown work.

## Honest limits

- GUI hosts (Claude Desktop, Cursor) were not driven directly —
  they are interactive apps. The Inspector + SDK pair covers the
  reference tool and the canonical client library; a manual smoke
  in a GUI host remains a one-minute check for an operator.
- Local (data-dir) mode is unchanged: 21 read + 6 mutation tools,
  including the three that are local-only.
