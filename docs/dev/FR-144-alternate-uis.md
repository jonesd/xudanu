# FR-144 — Alternate UIs: the classic Xanadu client

> **Status:** Proposed (2026-10-07). Enabled by the wire protocol
> contract (#219): within `api_version` 1 the operation table is
> frozen and additive-only, so a second client can be built without
> asking the server to change.
>
> **Related:** FR-143 (transpointing primitives — shared consumers),
> the pattern map's Pattern 10 (multiple views — conformity, not
> departure), `docs/dev/components-and-remixes.md` (protocol as
> product).

## Motivation

The current React workspace is the reference UI: it ships editing,
provenance panels, trails, the works. But the *classic* Xanadu
presentation — parallel documents, visible connections between
them, transpointing windows as the primary layout rather than a
supplement — is a different reading posture, and forcing it into
the workspace shell would compromise both. The wire contract makes
the right move cheap: **build the classic presentation as a second
client of the same frozen protocol.** Preserve the reference UI;
grow a sibling; never fork the server.

This is also pattern-conformant: Nelson's system insisted on
multiple views of the same structure. Two UIs over one docuverse is
not a concession — it is Pattern 10 done properly.

## Architecture

- **Both UIs are first-class clients** of the pinned wire contract.
  Neither may use private escape hatches; if a capability is
  missing, a new op goes through the contract process (appenditive,
  pin-updated, deliberate).
- **The reference UI keeps collaborative editing** (the CRDT client
  stays with it). The classic UI begins **read-only** — the easy
  class of client (search, read, links, trails, provenance; no
  CRDT, no grab/revise).
- **Shared pure logic, not shared shell:** the geometry and marker
  helpers with no React coupling (`link-markers`, beam geometry)
  extract into a small shared package consumed by both UIs — the
  beam you see in version-compare and the beam you see in the
  classic view are the same code.

## Phases

**A — Scaffold and handshake.** A second app (`web/classic`),
thin read-only client speaking the contract: well-known discovery,
`api_version` check (refuse mismatches — the contract's first real
consumer enforces it), session, search, read. *Acceptance: the
classic client reads a seeded docuverse end to end using only
pinned ops.*

**B — Parallel documents.** The classic reading surface:
side-by-side panes with visible connections between them —
originating as a re-skin of the shared beam/marker package over
the same link data. *Acceptance: any connection openable as two
panes joined by a beam that follows scroll; the gallery walkable
in this posture.*

**C — Transpointing-first layout.** The signature phase: windows
and pointing as the *primary* arrangement — open a work, unfold
its connections into windows around it, beams everywhere, the
Spectrum Sentence as six windows on one sentence. Consumes the same
concepts FR-143 builds in the reference shell. *Acceptance: the
entire Gallery of Unusual Connections navigable without leaving
the classic posture.*

**D — Editing, later.** Single-work editing via grab/revise (no
CRDT needed). Collaborative editing arrives only with the CRDT
client library extraction — build when wanted, not before.

## Phase D0 — connection writes (2026-11-30)

> **Status:** scoped 2026-11-30, build after FR-63 Phase 1. Picked up
> from the observation that the classic posture without any write is
> "a basic text viewer" — readers and annotators need to draw the
> beams, not just follow them.

**Where the phases actually landed.** Recording reality before
scoping the gap:

- Phases A–C shipped as written (handshake/version-refusal, parallel
  panes + beams, windows posture), plus trails, attribution lens,
  transclusion boxes, revision stack.
- Phase D ("editing, later") shipped *early and beyond*: the classic
  client speaks `work_create`, `work_grab`, `work_save_and_release`,
  `work_revise_delta` (the CRDT delta path) with its own editor —
  and `link_create` with the full two-stage draft gesture (hold
  origin → pick far end → choose type → the beam appears), plus
  `link_end_add_attachment` (gather). The "begins read-only" plan
  above is historical; the client.ts class comment still claiming
  "read-only" is stale and gets fixed with D0.

**The remaining gap — connection management and annotations.** What
a reader still cannot do from the classic posture:

1. **Take a connection back.** No `link_delete` (0x0704, pinned) in
   the client; a link made in classic can only be removed from the
   workspace UI. Retyping = delete + recreate (v1; no in-place
   `LinkUpdate` end surgery).
2. **Annotate.** No `annotation_create` / `annotation_list`
   (0x0c0f / 0x0c0a, pinned). Classic *displays* annotations-as-links
   (`annotationsOf`) but cannot write one. Span annotations render as
   margin notes — the margin already carries authorship, so the
   posture has a natural place for them. Private flag honored
   server-side, surfaced in the dialog like the workspace.

**Scope guardrails (what D0 explicitly is not):**

- No editing of end-sets in place; gather-into-existing-end stays as
  shipped.
- No three-ended/open-ended link *authoring* UI beyond existing
  gather.
- No `CrossServerLinkCreate` (0x0f0b) from classic — remote links
  stay follow-only in this posture.
- The anonymous reading-room promise holds: on `frozen` /
  `owner-only` servers no write affordance ever appears
  (`canConnect` / `canWrite` already gate this).
- No server changes: every op above is already pinned in the frozen
  table. The contract is the whole point — this phase is client-only.

**Acceptance:** in the classic posture on a public-sandbox server —
create a link, then delete it, and the beam disappears without a
reload; create a private annotation on a passage and read it back in
the margin while a second session cannot see it; e2e specs for both
alongside the existing columns suite. `xudanu.com` (read-only) shows
no write gestures.

**Sequencing:** after FR-63 Phase 1. Stacks on the parked
`exp/classic-collapsed-depth` branch (its changes are
render-side — collapsed depth, gathered ordinals, phone deck — no
overlap with the write-op surface); land that branch first, then D0.
Estimated half a day: one client method + a beam/underline gesture
for delete, a dialog + margin rendering for annotations.

## Findings from self-testing the release build (2026-11-30)

First reader session on the v1.22.6 tarball (FR-170 prototype
launcher). The stack/reading stream was discoverable by touch —
splitter, stacked titles, up/down steppers all found without docs.
One quiet failure found, worth folding into D0 or a small UX pass
before it:

- **Dead clicks don't speak.** Clicking an underline in a
  *stacked, non-active* work silently fails: the follow handler
  resolves the link against the column's ACTIVE work
  (`paneAt(from)`), not the stack entry that owns the mark — the
  bottom status line says "connection not found in this work,"
  easy to miss. Clicking plain (unlinked) text gives no feedback
  at all. The underline is the has-connections signal (correct —
  the visible-mark model), but its inverse ("this passage is the
  end of this path") is inaudible. Fix candidates: resolve marks
  against their own stack entry; a quiet status hint on plain-text
  clicks; make "already open in column B" visible enough that it
  doesn't read as nothing-happened. **Observed three times in the
  first reader session — the dominant friction of the reading
  posture; any fix should treat it as the top item.**
- **Follow is binary per click.** `farId` returns one far end
  (origin/destination), so a five-ended link opens one room per
  click; the other ends live in the Connections panel. Not a bug,
  but a surprise to a reader expecting the sideways walk to reveal
  the whole connection.

## Scenario coverage and discoverability (proposed 2026-11-30)

The reading stream is new to every reader and its state space is
nearly untested (nine e2e specs, ~one scenario each). Two tracks,
landing as one classic-client pass with the dead-click fix:

**Track 1 — scenario testing (the bug armor).** The column system
is a small state machine: 3 columns × bounded stacks (cap 8, index 0
= active) + focus + layout history. Two layers:

*Combinatorial strategy (the raw layout cross-product explodes —
tame it, don't enumerate it):*
- *Decompose by invariant locality.* Each invariant binds only a
  slice of state: the dead-click bug needs (grey work + its
  underline + a different active work), not a whole layout; back
  needs (layout, action) transitions; beams need column PAIRS,
  never the global product. Cover each local pattern exhaustively
  at the small sizes where it is enumerable.
- *Symmetry.* Follow targets rotate a→b→c→a, so the model layer
  carries a 3-cycle — canonical representatives under rotation
  divide the enumerated space by 3 (DOM layer keeps positions,
  but only samples).
- *Exhaustive-small, seeded-large.* A few works (≤4) across all
  stacks/positions: enumerable in the hundreds-to-thousands —
  every valid setup provably covered. Beyond that: seeded random
  walks (50 actions, thousands of seeds, reproducible by seed).
  The pure model runs these in seconds; Playwright samples
  ~100 seeds of the same scenarios.
- *Model as oracle.* The DOM layer does not re-derive layout
  logic — it asserts implementation matches the model's
  expectations, so the expensive layer stays thin.

- *Reference model, pure logic.* Model the intended semantics in
  TypeScript (no DOM); generate scenarios exhaustively for small
  layouts (every placement of a few works across stacks and
  positions) plus seeded random action walks (50 actions, thousands
  of seeds, reproducible by seed number). Assert invariants after
  every action: active work is always stack top; no duplicates;
  stack length respects the cap; back restores the exact prior
  layout; every stacked work is reachable by stepping; focus is
  always a valid column.
- *The real client, Playwright.* Drive the same seeded scenarios
  in the browser; assert in the DOM. The invariant that encodes
  the 2026-11-30 bug: every rendered `mark[data-link]` in every
  stack entry (`#work-{col}-{i}`, white or grey) must follow
  successfully — the status line must never show "connection not
  found in this work," and the far end must land. The session's
  three sightings become named regression scenarios.

**Track 2 — discoverability (obvious to first-time readers).** The
corpus is already the tutorial — every room teaches its own
gestures ("How to read it / What to try"). The reading stream has
no teaching room yet:

- A room (or Links Course lesson) for the stack itself: splitter,
  white/grey grammar, the arrows, the landing-stack model.
- A one-time first-run hint the moment a column's stack first
  grows to two ("an earlier read waits below — the arrows step
  the stack"), in the ghost-column hint's register.
- The "N works" stack badge becomes clickable — a mini list of
  the column's stack, jump to any entry.
- Definition of done extends the FR-170 friend test: a first-time
  reader finds the arrows without being told.

**Probe battery results (2026-11-30).** A live scenario probe —
`web/classic/e2e/probe-columns.mjs`, untracked, drives the release
client at `127.0.0.1:8080` via Playwright/Chrome — ran an 11-scenario
battery (boot, first open, follow + beam, idempotent re-open, deep
stack to cap 8, grey-work underline click, promotion via the real
reorder buttons, history back, C→A wrap, five-ended beam) against the
seeded docuverse: **10/11 behave as designed; the one FAIL (S6) is
the dead-click bug reproduced by automation** — grey
"Links Lesson 5" → "connection not found in this work" — now pinned
as the named regression scenario. The workaround is machine-verified
in the same run (S7: promote with ↑ clicks, then the same underline
follows cleanly). Findings beyond the bug:

- **Dead wiring**: `data-stack-pane` buttons (`stack-handle`/
  `stack-now` → `stepStack`, the revision stepper) are wired in
  `wireStacks()` but rendered nowhere in the panes view — unreachable
  UI. Remove or surface it.
- **Leaf works stop the chain**: a follow can land on a work with no
  outgoing links ("The Original Pronouncement" is one) — correct
  behavior, but probes (and the teaching room) must say "this road
  ends here" rather than leave the clicker guessing.
- **Stack headers show `firstLine(text)`, not the work title**
  (`fetchPane`): works whose text doesn't self-introduce read as
  sentence fragments in the stack — Room 7's header is
  "One connection, five named ends..." not its name. Track 2 item:
  show the real title (or title + first line).
- **Probe engineering notes** (for the Playwright layer): poll
  `#head-status` past the transient "opening…"; the library panel
  re-renders after every open — re-query element handles fresh each
  click; locate works by `data-work-id`, never by stack title text.

## Non-goals

- Replacing or degrading the reference UI (it stays the default)
- Full ZigZag spatial generality
- Mobile-first layout

## Why this ordering works

Every phase is a walking demo for a different audience: A proves
the contract, B is the "finally, side-by-side" moment for anyone
who has read the Xanadu literature, C is the answer to Maggie's
favorite pattern, and D arrives when someone actually needs to
edit from the classic posture. And because both UIs sit on the
frozen protocol, neither can drift: the pin is the constitution.
