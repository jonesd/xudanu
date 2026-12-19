# Your RAG stack is reinventing the receipt

Status: essay (canonical) · Date: 2026-12-19

*2026 rebuilt the verifier's half of citation checking — offsets,
ledgers, even one signed receipt. The source's half is the part
nobody shipped.*

---

This year, a genre appeared. Since February, at least sixteen
posts have shipped citation-verification machinery for RAG and
agent stacks: [duckweave's ten provenance
checks](https://medium.com/@duckweave/the-provenance-checks-your-rag-stack-is-missing-c4a6f17bc3e4),
[Parmar's three verification
layers](https://medium.com/@briskstrom10/the-citation-was-real-the-claim-wasnt-7b5ad0a72a1c),
[Tahseen's multi-agent control
plane](https://bilaltehseen.medium.com/how-to-prevent-llm-hallucinations-in-multi-agent-workflows-a8367bc121fd),
[Kamau's provenance/support split for a health assistant in
production in
Kenya](https://medium.com/@xander-aj/real-citations-wrong-claim-what-our-citation-check-proves-and-what-only-an-offline-eval-measures-d51e84183778),
[Provat's evidence-grounded search
engine](https://medium.com/@provatar0/building-betopia-ais-agentic-search-engine-from-web-search-to-evidence-grounded-research-f513badefbe0),
[Soter's benchmark of entailment
checkers](https://flosot.medium.com/who-checks-the-citations-nli-vs-jev-vs-llm-as-a-judge-for-rag-hallucination-detection-cdb5503dd906)
— and a wave behind them ([Chen](https://medium.com/@yixuanchy/beyond-the-source-list-building-verifiable-rag-with-in-text-citations-and-audit-trails-b512c4601e10),
[Shahid](https://medium.com/@eesha.shahid14/checking-every-citation-before-users-see-it-c220d2377290),
[Khaskheli](https://faheemkhaskheli9.medium.com/ai-agents-verifiable-rag-06dc70a4943a),
[Vipat](https://medium.com/@gargivipat/the-judge-was-fooled-the-verifier-wasnt-1c5ce18d0fae),
[marutitech](https://marutitech.medium.com/how-to-engineer-a-legal-research-ai-agent-a57cdee5bb3e),
[Rao](https://medium.com/@dandigam.raju/gemini-added-citations-the-answer-still-wasnt-safe-to-trust-42fa71d219d5)…).

The genre has a signature move: it ends by asking the reader how
they verify. Kamau asks whether your production citation check
"does it read the passage or only the link." Parmar offers the
menu — "verbatim check, an LLM judge, or nothing at all?" Provat
asks what's broken on your end.

This essay is the answer letter. **They built the verifier's
half. The missing half is the source's — and it isn't a proposal.
It's a running server.**

## The convergence

Start with duckweave's definition, because the genre agrees on
it: for every claim, which sources support it, where exactly in
the source, was it quoted or summarized, could it be outdated or
truncated. "If you can't answer those questions, you don't have
grounding. You have vibes."

Then watch what everyone builds, piece by piece, and a shape
appears.

**Span addresses.** duckweave's first check wants every claim
mapped to a document, a chunk, and "character offsets (start/end)
or a highlighted span." Shahid's validator matches [1] markers
against citation indexes and rejects chunk ids that were never
retrieved. Soter's benchmark judges claims sentence by sentence.
Parmar's demand is the sharpest: "nobody reads a whole chunk to
check one sentence. If you want users to verify, point at the
sentence, not the paragraph."

**Content binding.** Parmar's layer 2 is a verbatim substring
match after NFKC normalization, soft-hyphen removal,
hyphenated-linebreak repair — repairing a re-scrape until it can
match a quote. Soter linearises tables and prepends list
introductions so a model can read the premise at all. Betopia's
validators require every number, percentage, and currency to
exist in the cited evidence passage. Shahid found the same hole
from the inside: her instructions require each excerpt to be
copied exactly from the chunk, and "the validator never checks
that." Her fix is another normalize-and-substring.

**Ledgers and chains.** Tahseen appends every retrieval and tool
output to an append-only store keyed by run_id and content hash —
"the verifier compares against that bytes-in, not against the
model's memory of it." Betopia chains Claim to EvidenceID to
SourceID and calls the chain immutable.

And the vocabulary keeps arriving at the same place. Shahid: "A
citation is a claim about a claim." Tahseen: "A citation is not a
proof. A proof is: this span, these bytes, this proposition, this
entailment label, this policy about what to do on neutral."
Kamau: "Provenance asks whether a link came from this turn's
retrieval. Support asks whether the passage says what the
sentence says."

Everyone keeps arriving at the same field list from different
directions. That is what convergence on a primitive looks like.
([Essay 04](attested-tool-access.md) watched the MCP standards
bodies converge the same way on signed tool results. The RAG
stacks got there on their own.)

## The verifier half works

Credit where due, with numbers.

Soter benchmarked the entailment checkers on 480 labelled claims
over German regulatory PDFs. An LLM judge caught 92.5% of
injected errors with 0.8% false alarms. JEV, a typed decision
model, caught 85.0% with 8.3% (F1 0.88) at about $0.04 per 1,000
checks and 0.27 seconds — and the hybrid, JEV first with flags
escalated to the judge, kept 85% with no false alarms at all.
Entity swaps separate the field: 23% (mDeBERTa), 63% (JEV), 93%
(judge). Overgeneralization beats everyone — "Even the LLM judge
caught only 57%."

Vipat seeded three failures into a museum QA pipeline: citations
stripped from a correct answer, a system prompt that silently
never reached the model, a phantom record id. The deterministic
verifiers caught 3 of 3. The LLM judge passed 2 — and failed the
third for the wrong reason. Her lesson is the genre in
miniature: "A fluent answer and a correct answer look the same to
anything that only reads the text."

And Kamau's production numbers prove provenance pays: answers
whose citations all resolved were flagged unsupported 14.3% of
the time (9 of 63); answers with no citations at all, 60.9% (42
of 69). A retrieved link on an unsupported sentence is still an
unsupported sentence.

None of this is wrong, and most of it is good — the support half
is now measured, priced, and shipped. **What it cannot do is
tell you where the bytes came from.**

## Who vouches?

Run the survey again and ask one question of every system: who
vouches?

Kamau's check reads this turn's graph state. Shahid's judge reads
a registry built "from what the database actually returned to a
tool, not from anything the agent wrote" — the agent can't change
the evidence the judge reads, and nothing vouches for the
registry itself. Tahseen's ledger is append-only and
content-addressed, and keyed by run_id — it dies with the run.
Parmar's chunks live in a dict for one request. duckweave's
retrieval metadata is self-reported. Betopia's chain is real,
and the piece says so: "[1] is a user interface display detail.
The system's source of truth is the immutable chain connecting
the Claim to the EvidenceID and the SourceID." Immutable to
whom? It lives in their Postgres.

Here is the axiom the genre keeps circling without naming: **a
hash binds content to itself. A signature binds content to a
party.**

One system signs. [Solsona's
VIPR-Bio](https://medium.com/@enric.solsona/ai-citation-is-not-validation-a10fdced4aa2),
a biomedical RAG validation study, builds receipts properly: "For
each inference, it creates a signed receipt that commits to the
query and answer, the retrieved record identifiers and versions,
their content hashes, the model and generation settings, and a
snapshot of the corpus." Receipts link into a hash chain, with
"periodic checkpoints intended for publication outside the
operator's system." It is the closest thing in the genre to what
a citation should carry — and its own text draws the boundary:
"The receipt is evidence of what the operator committed to at
that time; it does not prove the operator was honest when
signing."

That is the whole picture, and it is one end short. The genre's
only signature is the consumer's. The operator can prove what it
fed the model — and Tahseen's authority transfer is the same hole
in agent clothing: "Agent B treats Agent A's output as ground
truth because it arrived as a structured JSON blob labeled
research_findings. … Validity is not veracity." A run-scoped
ledger cannot cross that gap; the bytes-in are the pipeline's
own. In none of the pieces above does the party that actually
holds the bytes — the server that serves them — sign anything.
"Both ends can prove" was [essay 04's
title](attested-tool-access.md).
The genre built one end of it.

One symmetry, stated honestly: VIPR-Bio's external checkpoints
and our OpenTimestamps anchoring are both on the roadmap and
neither is live. The field arrived independently at "receipts
need external time anchors."

## The source's half, live

The other half exists. It runs. `attest_span` is an MCP tool:
when a machine reader asks a xudanu server for a passage, the
server that holds the work — not the client, not the pipeline —
re-reads the span and signs what it serves. The receipt is a
standalone artifact.

The one below was minted today, publication day, from the live
public server — the passage is the Original Pronouncement, the
statement of purpose that opens the project's docuverse, requested
through `attest_span` exactly as an agent reader would:

```json
{
  "attestation": {
    "char_end": 215,
    "char_start": 28,
    "excerpt_hash": "bfdbf2806fb5e98b22f29a6d67697381d1a36544f003b5b535ce189f4eb56e40",
    "range_crum": "e969edd22846f694bea773c82b1f16a5d7a73b2e73175d8629957355c56d5f15",
    "root_crum": "d510e6d55dbeb28f522c7b58207faefe87e9cbd421121efab65f4678ffec4c7b",
    "signature": "30952514db79836ef714dec2e20cde4e4a7c547c225b6d592fcd45f2dc7c40c2818c64894ea631acbe101564f89932e6e1ffa618fa19d5280663c57db7d0d104",
    "timestamp": 1797714927,
    "work_id": 1018
  },
  "content_hash": "e03499954c1717264cd8bb67bd321967aef9d68b45bfc3dc67b8f0485092a5e6",
  "end": 215,
  "server_id": "1c82e40b8e7444647de03bef4f8f01e8512757fba7aba7f58933459c96b6068b",
  "start": 28,
  "text": "Films, prose, poems, news, all branching and intertwining — the literature of tomorrow will be a literature of connection, and the connections will be visible, traversable, and permanent.",
  "uri": "xudanu://work/1018#span=28,215",
  "work_id": 1018
}
```

Read its fields against the genre's field list. It is the same
list:

- duckweave's check 1 — "character offsets (start/end) or a
  highlighted span" — is `char_start` and `char_end`, issued by
  the server that holds the bytes.
- Parmar's layer 2 and Shahid's excerpt check normalize a
  re-scrape and hope it matches. `excerpt_hash` is over the
  source's canonical bytes. No normalization, because nothing was
  re-scraped.
- Tahseen's run ledger dies with the run. A signed receipt
  verifies offline, months later, after the pipeline is gone —
  and crosses org boundaries, because a signature rides any
  number of hops.
- duckweave's staleness check wants document timestamps and "as
  of" markers. The receipt carries a signed timestamp; re-attest
  for "now."
- duckweave's reproducibility check wants logged index versions.
  The root crum commits the work's whole attested state at read
  time.
- Betopia's immutable chain is immutable inside their store. A
  signature verifies outside every store, against a pinned key.

One command, offline, no server, no copy of the document:

```
xudanu-verify --receipt essay07-receipt.json --key 1c82e40b8e7444647de03bef4f8f01e8512757fba7aba7f58933459c96b6068b
```

Exit 0 as served. Flip one accent mark in the quoted text — one
— and it is exit 1.

Your agent can call the same tool against the public server
(demo.xudanu.com); [the MCP guide](mcp-guide.html) has the recipe,
and [essay 04](attested-tool-access.md) shows the path.

## What receipts don't claim

Claims discipline, from essay 04, restated because provenance
features fail by overclaiming:

Provenance is not support. A receipt proves the span is what the
source serves; it does not prove the passage supports the
sentence. Soter's benchmark is the support half — measured,
priced, latency-budgeted — and a receipt replaces none of it.
The composition: entailment over a signed span is strictly
stronger than entailment over a self-reported one.

The verifier's own checks_note says what it doesn't cover:
freshness (the work may have moved on; re-attest for "now"),
availability, and the binding of the key to the human identity
behind the server.

And the two ends compose: VIPR-Bio proves what the operator fed;
a source receipt proves what the server serves; a verifier that
checks one against the other has both ends. We don't do the
judge's job. They don't do the source's. The pair is complete.

## The answers

The genre asked. Answers, by name:

Kamau — does your check read the passage or only the link? The
receipt reads neither; it attests the span, from the end that
holds it. Your judge still reads the passage. Run both; that is
the whole system.

Parmar — verbatim check, an LLM judge, or nothing at all? A
fourth option: verify a signature.

Provat — what's broken on your end? The bytes have no sender.
Everything upstream of that, your pipeline already checks.

You can check me. The receipt above is real — minted today from
the live public server — and it is committed verbatim beside this
essay as
[essay-art/essay07-receipt.json](essay-art/essay07-receipt.json);
the key is the one the server publishes at its well-known
identity URL; the verifier is open source. Run the command above
against that file and watch it exit 0. Then change one character
of the quote and watch it exit 1. That pair of exits is the whole
argument. To point your own agent at the server, start with
[the MCP guide](mcp-guide.html) — the attested tools are
documented there.

Xudanu is an independent project — not affiliated with,
endorsed by, or sponsored by Ted Nelson or Project Xanadu; the
trademark belongs to its holders, and the lineage is
acknowledged with gratitude, not claimed as authority.

The door is open: **https://xudanu.com**
