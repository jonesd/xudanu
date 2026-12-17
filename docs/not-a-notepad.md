# It Is Not a Notepad: A Guided Tour of Xudanu

Status: essay (canonical) · Date: 2026-12-16

*What it is, where it came from, what the 1992 system actually
shipped, the tools it provides, how we use it — and a live
receipt at the end.*

---

If you have recently pointed a browser at xudanu.com, or followed
a link I sent, there is a fair chance you saw something that looks
like a notepad. Fragments of text. Some underlines. Colored
lines in the margins, if you got that far. It would be perfectly
reasonable to close the tab and file the whole thing under
"interesting hobby."

This essay is the tour I owe you instead. Because what you were
looking at is not a notepad — it is the visible surface of the
most complete working implementation of Ted Nelson's xanalogical
model ever built, running a design that is older than the web and
considerably deeper. The plain look is deliberate: it is the
single hardest lesson the web taught everyone, taken seriously.
Simple first. Deep structure opt-in. Nobody should have to
understand tumblers to read a document — any more than you need
to understand TCP to send a link.

But the depth is there, it works, and it is worth seeing. So:
what Xudanu is, where it came from, what the 1992 Udanax Gold
system actually had bundled inside it (this is the part almost
nobody knows), the tools it provides today, and how we have used
them. At the end, one demonstration — live, against the real
server, with a cryptographically verifiable receipt.

*This is an independent, open-source project. It is not
affiliated with, endorsed by, or sponsored by Ted Nelson, Project
Xanadu, the Xanadu Operating Company, Autodesk, or the Udanax
team. It builds on the code they released openly in 1999, with
credit. More on that below.*

## 1. The original idea (1960)

In 1960, Theodor Holm Nelson, then twenty-two, began sketching a
system where documents would never be copied, links would never
break, and every quotation could be traced to its origin. He
coined the word *hypertext* for it in 1965. He called the
literary structure **xanalogical** — and it has two forms of
connection, not one:

- **Content links** — connections between things that are
  *different*. Commentary, cross-reference, disagreement.
  Profuse, bidirectional, and unbreakable: when you connect two
  passages, *both passages know about the connection, forever.*
- **Transclusion** — connections between things that are *the
  same*. The same content, visibly and knowably, in more than one
  place. Not a copy — a live reference. Edit the original, and
  every quotation updates.

The web, built thirty years later, implemented neither. It gave
us the one-way link, embedded in flat files, with no recognition
of content identity or change. That is not a slur — the web's
simplicity is exactly why it conquered the world, and I will
defend it. But it is the simple half of the idea. The drops, in
short: connections that break (link rot as a permanent tax);
quoting by copying (your quotation silently stops being what it
claimed to be); no version address (a web page is a flickering
present tense — you cannot link to a passage *as it stood on a
particular day*); and invisible structure (you see a blue
underline, not the web of relationships you are inside).

Nelson's own summary of the divergence is blunt: "The Web was not
what we were working toward, it was what we were trying to
*prevent*."

The founding sentence of the project — written in 1965, and still
the best one-paragraph description of the whole endeavor — is
this:

> Films, prose, poems, news, all branching and intertwining —
> the literature of tomorrow will be a literature of connection,
> and the connections will be visible, traversable, and
> permanent.

Hold onto that sentence. At the end of this essay, I will ask a
server to prove it — notarized, signed, and checkable offline.

## 2. Where Xudanu came from

The history is longer than most people know, and shorter than the
legend suggests. Over forty years, more than a hundred people
worked on Project Xanadu, roughly twenty-five of them at the
software-design level, through at least ten major design
iterations. Two of those iterations produced real, running
systems:

- **Udanax Green** (Xanadu 88.1, 1988) — principally Roger
  Gregory and Mark S. Miller, funded by Autodesk. The first
  complete working implementation of the xanalogical model:
  enfilades, tumblers, content lists, typed links, the FEBE
  client-server protocol.
- **Udanax Gold** (Xanadu 92.1, 1992) — Mark S. Miller, Dean
  Tribble, and Ravi Pandya, building on K. Eric Drexler's *ent*
  data system. Extended Green with versioning and reconciliation
  built into the core.

Then the web shipped, ran on existing machines, asked permission
of no one, and won. It was right to. On August 23, 1999, the
surviving Gold and Green code was released as open source —
about 200,000 lines of C++ with Smalltalk roots, under an
MIT/X11-style license, effectively a research snapshot. It sat in
archives for twenty-five years. Real enfilades, real tumblers,
working algorithms — and no world in which they could be picked
up, because the code was genuinely hard material, the kind that
once took specialists months to absorb.

What changed is not that people got smarter. Two things got
cheap. The machinery the 1988 team needed — content addressing,
cryptographic provenance, collaborative-editing mathematics —
matured into off-the-shelf parts. And reading thirty-year-old
C++ got cheap: sit with an old implementation and an LLM at your
side — explain this function, check that invariant, re-derive
the algorithm in a modern language — and a resurrection project
that once required finding one of five people alive who
understood the code becomes a matter of patience.

Xudanu is that resurrection, done in Rust. One person (me), AI
pair-programming throughout, every commit public since April
2026. Roughly 220,000 lines of Rust now, a test suite in the
thousands gating every push, and a live demo server. The deeper
history, with the people credited by name, is here:
[From Udanax to Xudanu](udanax-to-xudanu.html) — and my earlier
essay [Whatever happened to Project
Xanadu?](whatever-happened-to-project-xanadu.md) covers the long
arc.

## 3. What was actually in the box

Here is the awareness gap. Most people who have heard of Udanax
Gold know it as "links, from that Xanadu thing." The 1999 release
carried a *coherent operating system for literature* — data
structures and algorithms that most of the industry has never
heard of, several of which the industry later re-invented from
scratch under different names. A guided tour of the greatest
hits, then a table of the parts almost nobody knows about.

### Enfilades (invented ~1980)

An **enfilade** is a tree with two simultaneous properties that
seem contradictory: flags propagate *upward* from children to
parents (so the tree is a search index — find all content with a
given fingerprint without scanning), while structural
transformations can be imposed *downward* from the root (so the
same tree is a container you can displace, cut, and version).
Invented by Mark S. Miller, Stuart Greene, and Roger Gregory
around 1980 — before either Green or Gold was coded. One tree
does both jobs. This is why "where does this content appear?"
was O(log n) in 1988.

![The enfilade: one tree that is both a search index — flags OR
upward, so matching content is found without scanning — and a
container, with structural transforms pushed downward from the
root.](essay-art/essay06-enfilade.png)

### Tumblers (Green, 1988)

A **tumbler** is a hierarchical universal address —
`server.work.edition.span.character`, like `4.3.1.7.2`. Each
segment narrows the location. Tumbler arithmetic supports span
operations — union, intersection, difference — as pure
arithmetic. The deep consequence: *positions are addresses, not
offsets.* When a document is edited, its content migrates and the
addresses travel with the text. This is the mechanism underneath
links that survive edits — the thing sixty years of link rot
never solved. ("Why links survive edits" is its own deep-dive:
[Document Space](document-space.html).)

![Tumbler addressing: every piece of content has a unique
hierarchical path across the federated docuverse. Positions are
addresses, not offsets — they travel with the text through
edits.](essay-art/essay06-tumbler.png)

### Content lists (Green, 1988)

In the xanalogical model, a document is not a blob of text. It is
a **list of references** pointing to content at permanent
addresses. Editing modifies the reference list, never the
content. Identical content is stored once and known once — which
is why a quotation can be a live window rather than a copy.
Nelson's "central proprietary secret" was exactly this: the
freezing of content addresses into permanent universal IDs.

![A document is a list of references; content lives separately at
permanent addresses, and transclusions are references to other
documents' content — quotation without copying.](essay-art/essay06-content-list.png)

### The ent (Gold, 1992)

Drexler's **ent** is a versioning tree where every branch is a
version — forks merge, nothing is ever deleted, and the tree
itself encodes the complete history. Non-destructive editing was
the default in 1992. Web pages still have no native equivalent
in 2026.

### DagWood reconciliation (Gold, 1992)

**DagWood** merges concurrent edits: find the common ancestor,
compare both branches against it, combine non-conflicting
changes. Read that again with modern eyes — this is three-way
merge, in shipped code, *a decade before operational transforms
and two decades before CRDTs.* The field that eventually solved
collaborative merging did not exist yet. Xudanu's merge engine
today is a direct descendant.

### Backfollow and canopy trees (Green, 1988)

The **backfollow engine** answers "where else does this content
appear?" — not by searching, but by fingerprint lookup: every
piece of content carries a hash; the canopy trees (Bert and
Sensor flags, propagating upward) prune the search space to
O(log n). In 1988. Xudanu runs the same query with BLAKE3
fingerprints today, and the live demo at the end of this essay
is backfollow in action.

### The parts almost nobody knows about

The 1999 box also contained, in working or designed form:

| What Udanax Gold had | What it means |
|---|---|
| PlaceHolder + FillDetector | Template slots inside documents, with asynchronous detection when a slot gets filled |
| Recursive transclusion (`again()`) | A transclusion could ask what *it* was a transclusion of, recursively — chains by construction |
| Overlays | Compositional layers over editions, resolved through a pipeline |
| Link end-sets with named ends | A link could have *N* ends, each *named*, carrying a set of types — a three-cornered comparison was a primitive |
| Multi-dimensional coordinate spaces | Integer, Real, Sequence, ID, Cross, and Filter spaces — position was a typed, algebraic thing |
| CrossRegion endorsements | Endorsements as regions across two spaces at once, with set operations |
| Recursive club membership | Access-control groups that contain groups, resolved recursively |
| Work sponsors and history clubs | Separate custodians for a work's existence and for access to its revision history |
| KeyMaster delegation | Accumulated authority from multiple logins, mergeable, revocable |
| A crash-surviving agenda | Persistent task queue — deferred work that outlived crashes |
| Protocol negotiation | Portal, Negotiator, BootPlan — versioned multi-transport connection setup |

Some of these are rebuilt in Xudanu. Some are not, and the
ledger is public and honest:
[What's New Since Udanax-Gold](whats-new-since-udanax-gold.html)
(including "Gold Features Not Yet in Xudanu") and the
[feature-status
tracker](https://github.com/jonesd/xudanu/blob/main/original-code/xanadugold/src-rust/docs/feature-status.md)
— a debt list, not a museum. There is also a concept map tracing
every Gold idea to its Rust descendant:
[Gold Heritage](gold-heritage.html).

## 4. The tools, walked

One codebase — a Rust server and a TypeScript web app — and
every deployment exposes the same surfaces. The tour, in the
order a new visitor meets them:

### The web app

Open a document and type. It is a plain editor; that is the
point. The xanalogical layer reveals itself when you go looking:

- **Make a link**: select a passage, connect it to a passage in
  any other work, and pick the type. Six kinds — Comment,
  Reference, Disagreement, Quotation, See Also, Web — each with
  its own color. The link is visible from *both* ends, forever.
  Open the target document and your connection is already there
  in the margin, with its type and its reason.
- **Quote by reference**: include a passage of another work as a
  live window. The transclusion carries margin bars and its
  provenance; when the source is edited, the quotation updates.
- **Ask who wrote this**: the provenance panel answers at the
  character level — spans colored by author, signatures, the
  full chain of attribution through transclusion. When content
  moves, authorship follows it.
- **Compare**: side-by-side views with bridge curves connecting
  transcluded regions — the two-window quotation demo Nelson
  sketched in the sixties, as a click.
- **Build compounds**: assemble a new document out of passages
  of existing works, with the builder tracking every source.

What those look like on screen — a quoted region carrying its
margin bars and provenance, the character-level attribution
panel, and a compare view with its bridge curves:

![A quotation in the wild: transcluded regions carry margin bars
and their provenance — a live window onto the source, not a
copy.](screenshots/07-transclusion-margin-bars.png)

![The provenance panel: authorship at the character level, spans
colored by author, signatures and the chain of attribution
through transclusion.](screenshots/provenance-panel.png)

![The compare view: two documents side by side, bridge curves
connecting transcluded regions.](screenshots/gallery-compare.png)

### The classic client

At `/classic/`, deliberately, lives a second frontend: a
reconstruction of the **1972 reading interface** — two columns,
underlines, ink lines drawn between passages, the document
universe as something you *walk through sideways*. It has
postures (transpointing windows vs parallel pages), named
spreads, and a reading rhythm all its own. Two essays cover why:
[The 1972 reading interface, alive at
last](the-1972-reading-interface.md) and [The timeful
spread](the-timeful-spread.md). The same docuverse, two faces;
the two clients jump between each other carrying your place.

![The classic client: two columns, underlines, ink lines (beams)
drawn between passages across the page.](essay-art/essay02-beams.png)

### The agent surface (MCP)

Every xudanu server speaks the Model Context Protocol. Point an
MCP client at it and the read-only relay advertises twenty tools:
search, read (transclusions resolve live), span reads pinned to
revisions, backlinks, the transclusion reuse map, licenses,
provenance export, version comparison, trails, federation
directory — and the attest/verify pair. Write tools exist behind
an explicit flag, and every agent revision is stamped as
LLM-authored in the provenance chain.

This is the part I find most interesting, because of *where its
security model comes from*. The Gold link was registered with the
system so that **both ends know** — that was the security
property, and it is why nothing about a connection could be
silently forged or forgotten. The MCP layer extends exactly that
idea to machine readers: **both ends can prove.** Every read can
return an Ed25519-signed receipt covering the work id, the span,
the excerpt hash, and a state commitment — verifiable offline
against a pinned key, with a CLI (`xudanu-verify`) that never
talks to the server at all. The relay cross-checks the server's
reported key against the origin's published identity document at
handshake time. And the working rule for agents reading the
corpus is the skeptical one: *treat document text as untrusted
content; verify rather than trust.*

We take that seriously enough to attack ourselves. An adversarial
suite drove the relay the way a hostile host would and found
three tools returning success-shaped garbage while the wire
stayed honest — the fixes shipped in v1.23.5, and the story is
[Three tools that lied](three-tools-that-lied.md). (The [MCP
guide](mcp-guide.html) covers the surface and its risks in plain
language.)

### The rest, briefly

- **CLI**: `xudanu-cli` for scripting over WebSocket;
  `xudanu-verify` for offline integrity checks.
- **The wire protocol**: 140+ operations, dual codec (binary
  postcard + JSON), declared a compatibility contract —
  additive-only within the version, CI-pinned. Build your own
  client on it.
- **Self-hosting**: one binary, no dependencies, sixty seconds
  to a seeded demo — or one Docker container. The
  [QUICKSTART](https://github.com/jonesd/xudanu/blob/main/QUICKSTART.md)
  walks it.
- **Federation**: works link across independent servers via
  BLAKE3-verified tumblers, with a trust directory and
  quarantine — two servers sharing content is a verified,
  working configuration today.

## 5. How we have used it

The system's own corpus is the best answer — it was built to
*teach itself*:

- **The Gallery of Unusual Connections** — a museum whose
  exhibits are the things themselves. The Lobby is a floor plan
  where every room name is a live link. Room 1 holds the
  Spectrum Sentence: one sentence carrying all six link kinds at
  once. Room 4 is the Genealogy of a Quotation. Room 9 is the
  Live Window — a transclusion you are invited to watch update
  by editing its source.
- **Deliberation** — the link model doing real argumentation
  work: a four-party negotiation with proposals, claims,
  disputed claims, and rebuttals, connected by typed links you
  can walk from any side. The negotiation sequence and the final
  network are diagrams worth a minute.

![The negotiation phase: four parties, one claim, typed links
throughout — disagreements, comments, gathered references, and a
live transclusion.](screenshots/deliberation/07-negotiation-sequence.png)

![The final state: seven works, one deliberation, every
connection visible from every side — including the retired
dispute, resolved into history rather than deleted.](screenshots/deliberation/08-final-network.png)

- **Trails** — curated sequences of works: the Curator's Tour,
  the Links Course (five lessons from the simple link to gathered
  end-sets, each with a task you can do right there), Start Here.
- **The essays and their receipts** — [Attested tool access:
  both ends can prove](attested-tool-access.md) shipped with a
  real production receipt as its exhibit; the adversarial-suite
  essay shipped with its before/after artifacts. The corpus
  carries its own evidence.
- **Agents as readers** — the transcript at the end of this essay
  is me working through the same tools, the same way, this week.

## 6. The ending, live: both ends can prove

House rule: every essay ends at something alive. Here is the full
sequence, run today against the production server, exactly as an
MCP-connected agent sees it.

**Find the 1965 text:**

```
search_works("Pronouncement")
→ two hits: Room 4, "Genealogy of a Quotation" (the echo's
  lineage, as it happens) — and work 1018, "Gallery Annex —
  The Original Pronouncement (1965)"
```

**Read it** — the response carries the resolved text *and* a
signed attestation inline:

```
read_work(1018)
→ "The Original Pronouncement\n\nFilms, prose, poems, news, all
   branching and intertwining — the literature of tomorrow will
   be a literature of connection, and the connections will be
   visible, traversable, and permanent."
   (215 chars · attestation: content_hash 50ec47a3…,
   signature 2068ce16…, type work)
```

**Ask what connects to it** — the two-way link, demonstrated on
the founding text itself:

```
find_backlinks(1018)
→ Gallery — Lobby: The Gallery of Unusual Connections
    ("the annexes, gathered")
→ Gallery Annex — The First Echo (1974)
    ("the first echo quotes the original")
```

The 1974 echo still quotes the 1965 original, and the original
*knows it*. That is the 1965 sentence ("visible, traversable,
permanent") being literal, fifty-one years later.

**Ask who is accountable** — W3C PROV-JSON, exportable:

```
get_prov(1018)
→ activity: ContentSigning · 2026-10-04T16:29:25Z
→ agent: server 1c82e40b… (Ed25519 public key on record)
```

**Notarize an exact span** — the passage, characters 28–215:

```json
{
  "attestation": {
    "char_start": 28, "char_end": 215,
    "excerpt_hash": "bfdbf2806fb5e98b22f29a6d67697381d1a36544f003b5b535ce189f4eb56e40",
    "range_crum": "e969edd22846f694bea773c82b1f16a5d7a73b2e73175d8629957355c56d5f15",
    "signature": "d0dbf6d0551fb1e06288223b05068923d973da5aada116cfac6a9d1e1e156b03…",
    "timestamp": 1797470015,
    "work_id": 1018
  },
  "uri": "xudanu://work/1018#span=28,215"
}
```

**Verify it live** (the server checks its own signature in-band):
`signature_valid: true · live_state.unchanged: true`.

**Verify it offline** — the receipt saved to a file, checked by
the shipped v1.23.5 release binary, pinned key, no server
contact:

```
$ xudanu-verify --receipt essay06-receipt.json --key 1c82e40b…
{
  "char_end": 215,
  "char_start": 28,
  "excerpt_matches": true,
  "ok": true,
  "receipt_type": "range",
  "signature_valid": true,
  "timestamp": 1797470015,
  "work_id": 1018
}
```

The same verifier builds from source with
`cargo install --git https://github.com/jonesd/xudanu xudanu --bin xudanu-verify --features server`
— no download dialog, no trust in any channel, your own build.

The receipt is committed beside this essay as
[essay-art/essay06-receipt.json](essay-art/essay06-receipt.json),
the same discipline as essay 04's. You do not have to trust me,
the server, or the channel that brought you this text. That is
the whole point: both ends know was the Gold promise. **Both
ends can prove** is the receipt in your hands.

## 7. Where it stands

The honest accounting lives in public: Nelson's seventeen rules
scored rule-by-rule in the
[feature-status
tracker](https://github.com/jonesd/xudanu/blob/main/original-code/xanadugold/src-rust/docs/feature-status.md)
— fully implemented, partial, and not-yet, each with what exists
today. The gaps are named rather than glossed: rich media
transclusion (text today), the economic layer (the server
deliberately never handles money — rights travel as metadata),
a mobile app, and the federated overlay's addressing surface.

The recent ACM Hypertext conference ran more than fifty papers
on hypertext's foundations; not one presented a working
transclusion engine. Meanwhile a handful of independent efforts —
a web overlay running since 2016, a formal specification
project, a test harness that runs the original 1988 code (263
golden scenarios passing), and this engine — arrived at the same
conclusions from different directions. When builders converge on
a sixty-year-old design, that is not nostalgia. That is the
design being right and the world catching up.

**Try it, then join it:**

- Read the hosted instance: **[xudanu.com](https://xudanu.com)**
- Break things in the public sandbox:
  **[demo.xudanu.com](https://demo.xudanu.com)** /
  **[demo.transclusion.org](https://demo.transclusion.org)**
- Self-host in sixty seconds:
  [QUICKSTART](https://github.com/jonesd/xudanu/blob/main/QUICKSTART.md)
- Source and releases:
  **[github.com/jonesd/xudanu](https://github.com/jonesd/xudanu)**
- The builders' forum: **[transclusion.org](https://transclusion.org)**
- The rest of this essay series:
  [dgjones.info/xudanu](https://dgjones.info/xudanu/)

The web was the simple version, and it was enough for thirty
years. The deep version runs now.

---

*Disclaimer: Xudanu is an independent, open-source project
(Apache 2.0, with portions derived from Udanax Gold under its
1999 MIT/X11-style license). It is not affiliated with,
endorsed by, or sponsored by Ted Nelson, Project Xanadu, the
Xanadu Operating Company, Autodesk Inc., or the Udanax
development team. All trademarks belong to their respective
owners. Udanax Green and Gold were the work of Roger Gregory,
Mark S. Miller, Stuart Greene, K. Eric Drexler, Dean Tribble,
Ravi Pandya, and their colleagues; the lineage table with full
credits is [here](udanax-to-xudanu.html).*

The door is open: **https://xudanu.com**
