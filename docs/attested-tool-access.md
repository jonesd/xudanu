# Attested tool access: both ends can prove

Status: essay (canonical) · Date: 2026-12-06

*Machine readers finally get what the Gold link promised human readers: text that answers for itself.*

---

Start with the shape of the problem, because you have met it
before.

1965. Ted Nelson's spec for the link was exacting: a connection
between two passages, known to both ends, visible from both ends.
The web shipped in 1989 with the hard half dropped: a link points,
the target never knows it was pointed at, and nothing about the
connection can be proved by anyone. We have spent thirty-seven
years living inside that decision, mostly without noticing.

Now look at what your AI assistant does all day. It calls a tool
— "read document 1018, characters 28 to 215" — and a server
somewhere returns text. The model quotes it. You act on it.

Stop and ask the 1965 question: *what proves that?* The text
arrived through a relay. The same channel that delivered the
quote could have altered it. The model has no way to check; you
have less. Today's tool ecosystems — MCP included — handle this
the way the early web handled links: trust the intermediary,
verify nothing, move on. Integrity without authenticity. A hash
fixes nothing here: a lying relay can hash its lie.

This is the one-way, mute connection all over again, wearing a
new interface. And the fix is the same shape it always was:
**both ends know** — upgraded for machines to **both ends can
prove.**

## The receipt

Here is what a xudanu server returns when a machine reader asks
for a passage to quote. The passage is the Original
Pronouncement — the statement of purpose that opens the
project's docuverse — requested through the MCP tool
`attest_span`, exactly as an agent would:

```json
{
  "attestation": {
    "char_end": 215,
    "char_start": 28,
    "excerpt_hash": "bfdbf2806fb5e98b22f29a6d67697381d1a36544f003b5b535ce189f4eb56e40",
    "range_crum": "e969edd22846f694bea773c82b1f16a5d7a73b2e73175d8629957355c56d5f15",
    "root_crum": "d510e6d55dbeb28f522c7b58207faefe87e9cbd421121efab65f4678ffec4c7b",
    "signature": "cf0982f9eccdbbcfd1effdc52ae35c590a5425428127f388f7fc46616e0bd8e2cfaebd6c2610461b01a1b427ec1713ae16ef3ac2b6d8f072882b6622be4d050f",
    "timestamp": 1796579957,
    "work_id": 1018
  },
  "content_hash": "e03499954c1717264cd8bb67bd321967aef9d68b45bfc3dc67b8f0485092a5e6",
  "end": 215,
  "server_id": "4d45b658efde68fa0f9166b44140e2540e993d815c68e6a0b233537914779fb3",
  "start": 28,
  "text": "Films, prose, poems, news, all branching and intertwining \u2014 the literature of tomorrow will be a literature of connection, and the connections will be visible, traversable, and permanent.",
  "uri": "xudanu://work/1018#span=28,215",
  "work_id": 1018
}
```

That is a real response from the server this project runs — not
a mockup. Read it as three layers:

- **The quote** — `text`, plus its BLAKE3 `content_hash`. The
  hash alone is the old world: self-reported, proves nothing
  about the relay.
- **The attestation** — work, span, the excerpt hash, a
  commitment to the work's whole state at read time (the root
  crum), a timestamp, and an Ed25519 **signature** over the
  canonical payload of all of it. This is the new half. The
  server did not sign what the client claimed; it re-read the
  passage and signed *what is*.
- **The key** — `server_id` is the server's public verifying
  key, the same key it publishes in its identity document at a
  well-known URL. Pin it once and you never trust-on-first-use
  again.

The receipt is the artifact a citation should have always
carried. Save the response. Quote the text. Months later, with
the server gone, you can still prove, offline, with no server
and no copy of the document: the signature checks against the
pinned key; the text you quoted is bit-identical to the attested
excerpt; and — under that signature — that the passage was part
of work 1018's attested state at that timestamp. One command:

```
xudanu-verify --receipt saved.json \
  --key 4d45b658efde68fa0f9166b44140e2540e993d815c68e6a0b233537914779fb3
```

Exit 0, or exit 1. A one-character edit to the quote — one
accent mark — flips it to 1.

## Why this was cheap here and expensive elsewhere

The unglamorous truth: none of the cryptography is new. The
machinery — Ed25519 identity keys, BLAKE3-hashed editions,
commitment structures over character ranges — already existed,
because this system was built for *quoting with proof* from the
start; the notarization was there for human-facing forensics.
What was missing was the door: the machine-read path (MCP
tools) never reached it.

So the development was a joining move. One new tool,
`attest_span`: the read you were already doing, plus the receipt
the system could already mint. One wire operation so remote
agents can reach it. One offline verifier mode. Fresh reads
carry the attestation automatically; an agent that quotes gets
a receipt whether it asked or not.

That asymmetry — hard elsewhere, cheap here — is the whole
argument for building the substrate first. Most systems would
need to invent per-passage commitments, identity keys, and a
canonical form before writing line one of this feature. Here it
was plumbing.

## What the receipt does not claim

The claims discipline, stated plainly, because a provenance
feature that overclaims is worse than none:

- **It does not prove the server is honest.** The trust root is
  the server's key. A compromised server can mint true-looking
  receipts for content it controls — the same conditional claim
  every certificate architecture carries. What changes: the
  *relay* in the middle, the thing that actually touches your
  model's inputs, can no longer alter or fabricate undetected.
- **It does not prove freshness.** A receipt says *true at this
  state*. The work may have moved on. Stale receipts are not
  rejected — they report their state, and verification tells
  you if the live span still matches. Staleness becomes visible
  instead of invisible.
- **The timestamp is the server's clock.** Signed, but
  self-asserted. The machinery to anchor the audit log's chain
  head to Bitcoin exists in the codebase and is live-verified;
  it is opt-in, and receipts are not yet chained into it. When
  that lands, "when" becomes externally checkable too.
- **In-band verification is convenience, not proof.** There is
  a `verify_receipt` tool on the same server; its description
  says what it is: circular. The honest path is out-of-band —
  the pinned key, the offline verifier.

## Meanwhile, at the standards bodies

There is no MCP 2.0. MCP versions by date; the current revision
(2026-07-28) made the HTTP core stateless, and the November
anniversary features — Skills, Tasks, Elicitation, file
uploads — are extensions, not a rewrite. Relevant here: **there
is no standard for signed tool results yet.** The proposals in
flight are converging from different directions — call-side
attestation envelopes riding result metadata (SEP-2787),
zero-knowledge and TEE-verified results (explored, shelved),
server clearance documents at well-known URLs (SEP-2809,
merged — the same shape as this server's identity route), audit
context that explicitly declines to be authorization evidence
(SEP-2817, merged).

The convergent conventions are visible: evidence rides the
result payload, signatures are detached, canonicalization is
strict, keys are namespaced. Every one of those is a property
xudanu's receipts already have — not by anticipating a
standard, but by doing what the 1965 spec would have demanded.
So when a standard lands, the mapping is mechanical. Align,
don't wait.

## The door

Essay one asked whatever happened to Project Xanadu. Essay two
showed the reading machine running. This one is about the
reader you cannot see: the agent, mid-task, holding a passage
it is about to repeat to a human who will act on it.

For that reader, the question "how do you know that's what the
document says?" finally has an answer that isn't *the server
told me so*. The passage arrives with its proof attached. Quote
and receipt travel together. Anyone downstream — the human,
another agent, a court, a skeptic — can check, without the
server's cooperation, without the document, without trusting
the channel that carried it.

You can check me. The receipt above is real — it is also saved
verbatim as
[essay-art/essay04-receipt.json](essay-art/essay04-receipt.json);
the key is the one this server publishes at its well-known
identity URL; the verifier is open source. Build the verifier,
run the command from the previous section against that file, and
watch it exit 0. Then change one character of the quote and
watch it exit 1. That pair of exits is the whole argument. To
point your own agent at a server like this one, start with
[the MCP guide](mcp-guide.html) — the attested tools are
documented there.

Xudanu is an independent project — not affiliated with,
endorsed by, or sponsored by Ted Nelson or Project Xanadu; the
trademark belongs to its holders, and the lineage is
acknowledged with gratitude, not claimed as authority.

The door is open: **https://xudanu.com**
