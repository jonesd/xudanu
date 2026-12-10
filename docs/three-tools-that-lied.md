# Three tools that lied

Status: essay (canonical) · Date: 2026-12-10

*The wire was honest. The tool layer wasn't.*

---

Essay four gave machine readers receipts: every passage an agent
quotes can arrive with a signature it verifies offline, against a
key it pinned. This piece is about the layer underneath the
receipt — the tool itself — and about the evening we found three
of ours lying.

Not failing. **Lying.** The distinction is the whole subject.

A tool that errors is honest. It says *I could not* and the model
routes around it. A tool that returns a success-shaped response
with garbage inside is worse than a crash, because nothing
downstream routes around it: the model reads
`"revision_count": null`, shrugs, and repeats it to a human as
fact. Failures are visible. Lies wear the shape of answers.

## The week that set the trap

The backstory is one week of work, five tagged releases in a
single day. The relay — the `xudanu-mcp` binary that lets an AI
agent work a docuverse through MCP — had been made
agent-ready: a heartbeat so the server's idle timeout stops
killing it mid-thought, span reads that don't lie about
mixed-content works, a tools list that advertises only tools
that actually forward, a key cross-check at handshake, and at
last a transparent reconnect when the connection dies
mid-session, which it always eventually does.

That is a lot of trust to accumulate in a week. And at the end
of it, the right next move wasn't another feature. It was an
attack.

## The adversary

We built the thing we were afraid of: a probe suite that drives
the relay the way a hostile or clumsy host would. Its
man-in-the-middle proxy rewrites the server's identity document
to a different key, drops a write's response while the write is
in flight, severs the connection at chosen seconds. Four
probes, thirty-seven checks, spanning accuracy, ease of use,
the lineage's unique features, and performance.

The design decision that carried everything: **assert on
values, not on success.** A check that says *the call returned*
passes a liar. A check that says *the call returned the real
PROV-JSON, with the LLM authorship stamped* cannot. Every check
in the suite asserts on the contents of the answer.

That principle found things we were not looking for.

## The three liars

Here is the same operation, run through two shipped release
binaries against identically-seeded servers — one work, created
and revised once, with a watch on it that has earned one real
hit. Left: v1.23.4, released that morning. Right: v1.23.5,
released that night.

**`get_prov`** — a work's provenance, exported as W3C PROV-JSON:

```json
// v1.23.4                              // v1.23.5
{ "prov": "",                           { "prov": {
  "uri": "xudanu://work/1040",            "activity": { …
  "work_id": 1040 }                        "xudanu:signing:1040_…": … },
                                           "agent": { … } },
                                           …
                                         "uri": "xudanu://work/1040",
                                         "work_id": 1040 }
```

Sixty-six characters versus four thousand three hundred and
eighty-eight. Every remote provenance export was returning an
empty string. Provenance — authorship, attribution, derivation,
the machinery this system exists to keep — was unreachable for
any relay-based agent, and nothing had ever complained.

**`get_version_info`** — how many revisions does a work have?

```json
// v1.23.4                              // v1.23.5
{ "revision_count": null,               { "revision_count": 1,
  "title": null,                          "uri": "xudanu://work/1040",
  "uri": "xudanu://work/1040",            "work_id": 1040 }
  "work_id": 1040 }
```

The work has two revision states. The wire operation reports
`version_count`; the tool read `revision_count` — a field that
does not exist — and reported `null` for every work in every
corpus. The `title: null` is a second lie from the same
misreading: no wire operation exposes a title at all, so the
honest shape omits it rather than asserting a null.

**`detector_ack`** — acknowledge the hits on a watch. This one
is the best story. Before the ack, both versions of the server
report the watch's unread hits: one. The ack is called. The hits
are consumed — the server's own state confirms it, unread drops
to zero, the operation *worked* — and here is what the tool
says:

```json
// v1.23.4                              // v1.23.5
{ "acked": 0, "detector_id": 0 }        { "acked": 1, "detector_id": 0 }
```

An operation that succeeds and reports that it didn't. An agent
reading v1.23.4 would conclude its ack failed and retry — and
learn nothing from the retry either.

## The wire was honest

Read the three carefully and a pattern appears: **the server
never lied once.** The wire operations returned correct data in
all three cases — the provenance string, the version count, the
acknowledged count. The relay's tool layer then misread the
wire's wrappers: a string inside an object, read as the object;
a field named `version_count`, read as `revision_count`; a
number inside an object, coerced from the object itself.

Translation errors between honest layers. The most dangerous
bug class I know, because every layer passes its own tests. And
ours did: the unit tests cover the local-mode tool layer, where
an agent session and the store live in one process. The remote
path — host to relay stdio to WebSocket to server to wire
wrapper and back — had zero coverage. The three liars lived
exactly there, and only there.

The suite caught them for a simple reason. Its checks assert
values: *the PROV-JSON contains the LLM stamp; the revision
count equals the revisions made; the ack reports the count it
consumed.* When the values came back empty, the checks failed.
A suite of success-shaped assertions would have passed all
three bugs and reported green.

## One commit, then the dogfood

The fixes are one commit, one file, twenty-three lines: read
the wrapper fields the wire actually sends. What happened next
is the part worth copying. We did not trust the fix in the
debug build and call it done — we re-ran the entire suite with
every binary taken from the extracted v1.23.5 release tarball:
server, relay, offline verifier, all as shipped. Thirty-seven
of thirty-seven. The pair of outputs above is not a mockup: every field is
verbatim output of a driver committed beside the suite —
[scripts/mcp-adv/before-after.mjs](https://github.com/jonesd/xudanu/blob/main/scripts/mcp-adv/before-after.mjs) —
run against the two public release tarballs, with the full output
archived at
[essay-art/essay05-before-after.json](essay-art/essay05-before-after.json).
You can run it yourself and watch v1.23.4 lie and v1.23.5 tell
the truth.

The suite is in the repository now, not in a scratch directory.
Every future change to the relay gets attacked the way a
stranger would use it.

## What we found and did not fix

The suite surfaced four more findings, and we deliberately
fixed none of them. The posture: a finding written down is a
debt acknowledged; a finding fixed in passing is a decision you
never made. Recorded with code references, as FR candidates:

- Backlinks report every link as `hyperlink_incoming` or
  `hyperlink_outgoing` — a link created as a *comment* comes
  back anonymous. The semantic type is discarded server-side.
- The strict server's write refusal says `not authorized` —
  true, and useless. It names neither the policy nor the
  remedy.
- `--enable-agent-writes` decides which tools are *advertised*,
  not which are executed: a host that calls an unadvertised
  write tool gets it executed anyway. The server's edit policy
  is the real gate; the flag is a UI hint wearing a uniform.
- Transclusion drift is undetectable through the relay: a
  pinned quote holds what it quoted — correctly — but no
  reachable operation tells the agent the source has moved on.

Each is small. Each will become a deliberate change or a
documented no. None will become a silent fix.

## The rest of the report

The thirty-seven checks tell the rest of the story, all green:
a cold relay is answering tool calls seventy-eight milliseconds
after spawn; an idle relay heals a forced connection drop and
answers in thirty-three; search round-trips at a millisecond
median; a signed receipt costs about 1.3× a plain read; the
whole tool contract is 9.2 KB. The man-in-the-middle's identity
lie produces a screaming `mismatch` label at handshake — and
never a severed connection: the system reports trust states and
lets the agent decide, because a door that fails closed is a
door that fails. A write severed in flight fails *honestly* —
no fake success, no blind retry — because the operation may
have applied server-side, and a retry could double-apply it.
The next write lands.

## The door

Essay one asked whatever happened to Project Xanadu. Essay two
showed the reading machine running. Essay four gave machine
readers receipts — both ends can prove. This one is the
unglamorous sequel: point the skepticism inward. The receipts
prove the *server's* answers; nothing proves the plumbing
between the server and the model except someone attacking that
plumbing and asserting on what survives.

If you build an agent surface, the general findings are yours
to take: your integration path is where your tests aren't;
assert values, not success; the worst bugs translate honestly
between honest layers. And attack yourself before your users
do — an evening of adversarial probing found what a week of
feature work and a full unit suite had walked past.

You can check all of me: the suite is
[scripts/mcp-adv](https://github.com/jonesd/xudanu/tree/main/scripts/mcp-adv)
in the public repository, with its results and honest limits;
the two tarballs that produced the before/after pair are public
releases; the verifier is open source.

Xudanu is an independent project — not affiliated with,
endorsed by, or sponsored by Ted Nelson or Project Xanadu; the
trademark belongs to its holders, and the lineage is
acknowledged with gratitude, not claimed as authority.

The door is open: **https://xudanu.com**
