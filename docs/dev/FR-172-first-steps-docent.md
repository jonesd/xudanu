# FR-172 — First steps: a docent for the reading room

**Status:** draft (design, 2026-12-06; rev 2 — lineage and shape
control folded in after the design-ancestry review; phase 1 built
the same day — §4.1's six works + seeder, §4.2's gate/home, §4.3's
spreads/prompt/gather line, §5's `seats`; the glossary landed
2026-12-07 in the shelf, resolving open question 1 — operator
review after the phase-1 demo chose shelf placement over the
header `?`, and standalone naming over the gallery wing)
**Related:** FR-40 (the link model — gathering is end-sets), FR-71
(open-ended links), FR-169 (temporal link state — must stay
designed-not-built in any teaching copy), the gallery seeder,
`tour72` (recorded video tour — complementary, stays separate),
essay 03 (the ninety-second walk, whose language the docent reuses)

## 1. Why

The classic client's polish landed; its discoverability didn't. A
new visitor meets a one-sentence home article ("Search, or follow a
trail. Underlines are live connections…"), a connect gate with no
next step, and then every concept arrives unannounced at the moment
it is used — or never arrives at all.

The concrete map (verified in the code, 2026-12-06):

- **Spreads sit three layers deep.** The `☰` nav-toggle carries no
  label (title text only); it opens a shelf headed "docuverse" that
  lists every work; the "spreads" section is a small heading below
  the fold of that list. The word "spread" is visible nowhere until
  a reader has opened the shelf *and* scrolled. Live evidence: a
  user told exactly where spreads live could not find them.
- **Gathering first appears mid-authoring.** The gather panel —
  "or gather this passage into an existing end" — renders only while
  a connection draft is held and a passage selected. End-sets,
  multi-ended links, the `2/3` ordinals on gathered passages: none
  of it is introduced before the reader is already deep in an
  authoring flow they may have entered by accident.
- **The gallery is a museum without a docent.** The corpus already
  teaches — "A Link About a Link," "Genealogy of a Quotation," the
  echo chain — but nothing routes a first-time reader into it, and
  the concepts a reader most needs named (twin passage,
  transclusion, spread, arrival mark) are named only incidentally,
  inside works they may never open.

The design insight is the user's own: the intro should be very
similar to the actual three-column tool. The medium teaches itself.

## 2. Design in one sentence

Training scenarios are corpus works, performed in the real tool —
short works whose underlines are the exercise — while the client
surfaces the path (gate + home article) and the buried affordances
(spreads, gather context, a glossary); a first-run overlay that
drives the real UI is phase 2, built only if the path proves
insufficient.

## 3. Lineage — where the decisions come from

Four ancestors, consulted during design (2026-12-06). Each anchors
a decision in this FR; none of it is decorative.

**Miller columns (Mark S. Miller, 1980).** Invented at Yale, used
at Project Xanadu, generalized at Datapoint from trees to directed
graphs — labeled nodes and arcs, a browser for *links* — then
NeXT's File Viewer (1986) set a **shelf** above the columns, and
Finder inherited both. Descending from this line:

- **The rotation is a named move.** The Miller family's canonical
  flaw is depth: more columns, narrower, horizontal scroll; the
  family answered with keyboards and scrolling. Ours answers with
  bounded breadth by rotation (a→b→c→a). That is a real design
  position — currently unnamed and untaught. The docent teaches it
  as a move: "follow a third and it comes home."
- **Spreads are the shelf.** NeXT's formula — columns plus a
  persistent row of kept places above them — is forty years of
  precedent that surfacing the save affordance (§4.3) is not scope
  creep, and that it belongs above or alongside the columns, not
  buried in a side panel.
- Miller also gave us tumblers: `xan://ns-…/1018` is his
  addressing scheme wearing our namespace.

**Apple Piles (Salomon, Mander, Wong — CHI '93).** "Casual
organization": piles demand zero filing cost and meaning accrues
from use — and they died at the rummage, because an unlabeled
stack is linear to search. Our stacks answer the rummage with no
machinery at all: **the deposit act is the metadata**; every
folded row carries its why (⌕ snippet, twin-passage dot).
Decisions: caption visibility is load-bearing, not garnish — the
cure for the disorganized feeling is *more* caption, never less
stacking. And a pile gets its name exactly when it earns one: the
spread is the promotion valve — which is why training work 4
exists and why the one-time save prompt fires at second-column
fill, the moment gels happen.

**ZigZag (Ted Nelson, from 1981 — conceived at Datapoint, the same
office, give or take a year, where Miller generalized his columns
into a graph browser; the two lineages are siblings of one
building, and the two men knew each other — Miller became
Xanadu's Hacker).** Cells connected along dimensions, at most one
neighbor per direction — a *rank*, which our stacks satisfy
verbatim; views project any two dimensions at a time and pivot
others in. Structurally the reading room is a zzStructure view:
stacks are ranks, end-sets are ranks on a gather dimension, twin
passages are d.clone, beams are the dimension ZigZag would have
pivoted away, drawn on screen instead. The history is the lesson:
ZigZag was structure-first — total projection freedom, no committed
posture — and it baffled everyone; the one demo that landed (the
family tree) was one structure in one fixed projection. Nelson's
own patch was the **applitude**: views and operations fixed for a
purpose. The classic client is an applitude. Decisions:

- **Scenario-first teaching.** ZigZag led with axioms and died of
  comprehensibility. The docent must never lead with the model —
  this FR's shape (works whose underlines are the exercise) is the
  anti-ZigZag.
- **Definitions at the moment of meeting.** A front-loaded
  glossary sheet risks being the room's own little Axioms page
  (feeds open question 1).
- **Don't build the projector.** Letting readers re-project
  arbitrary dimensions into the columns is the exact freedom that
  killed ZigZag. The fixed three-seat grammar is the feature (see
  non-goals).

**The desk's three-tier memory** (a summary of the line, not one
ancestor): the layer remembers why it arrived (the event writes
it); the column remembers what happened, in order (the session
writes it); the arrangement remembers what it means (the reader
names it, at recognition). The failure mode to design against is
the **unnamed gel** — an arrangement that earned a name while the
naming affordance sat three layers deep. That is §1's finding, now
with its ancestry attached.

## 4. Phase 1 — the path and the surfaced affordances

### 4.1 The First Steps series (corpus)

A seeded series of six short works (~15–25 lines each), each one
scenario, each written to be *performed*, not read:

1. **Follow your first underline** — the work contains a live
   underline; clicking it opens the far work in column B and draws
   the beam. The lesson is the click itself.
2. **Where the latest landed** — teaches the arrival mark: follow
   two more connections, then stop and glance across the columns —
   everything that just arrived is still tinted.
3. **Why each thing is there** — sends the reader to search a word;
   the hit stacks into the focused column with its ⌕ snippet, and
   the column reads as a trail of *why*.
4. **Keep the shape you made** — the reader builds a small spread
   across the three columns, names it, saves it, restores it — the
   affordance performed instead of hidden. Honest only once §5's
   seats field lands (it has): keep the staging, not just the cast.
5. **The twin passage** — what a quotation here really is: a live
   window that follows its original through edits (the echo chain),
   not a copy.
6. **Make a connection · gather into an end** (authoring pair,
   writable doors only) — select a passage, hold a connection,
   choose the far end; then gather a second passage into an
   existing end, and watch the `2/3` ordinal appear.

The series rides the seeder (idempotent, like the gallery). Works
1–5 run on any door; the authoring pair is gated by edit policy —
on read-only doors the work says so and points at the demo sandbox
("this door is read-only — the sandbox lets you practice"); on
writable doors it invites the reader to do it themselves.

### 4.2 Gate and home article

- The gate gains one quiet second line: **"new here? take the
  ninety-second walk"** — opening First Steps 1 directly in column A
  after connect. Same language as essay 03; no modal, no wizard.
- The empty-state home article grows from one sentence to a short
  paragraph: the walk first, then the existing search/trail line.

### 4.3 Surfaced affordances

- **Spreads come up out of the basement.** The spreads section moves
  to the top of the shelf (above the docuverse list), and `☰` gains
  a visible label ("shelf"). One layer saved, the word visible.
- **The standing save affordance becomes findable when it matters.**
  The first time a second column fills (an arrangement worth
  keeping exists), one quiet status-line prompt: *keeping this
  shape? name it a spread* — once per session, dismissible forever.
  Not a modal; the room doesn't shout. *(Built interpretation: the
  prompt fires once per session when column B holds a work while
  column A still stands and no spread is saved yet, ~1.5s after the
  arrival so it never clobbers the follow's own status. The
  dismissal is the act itself — saving any spread retires it
  permanently; a reader who saves nothing hears it once per session.
  No extra localStorage key: the spreads map is the memory.)*
- **Gather gets its one line of context.** The gather panel's first
  appearance in a session carries one sentence above the chips: an
  end of a link can hold several passages; gathering adds this
  passage to an existing end.
- **A glossary in the shelf.** The room's vocabulary in its own
  words: gathering, end-set, twin passage, transclusion, echo,
  spread, arrival mark. Quiet panel, typographic, dismissible —
  the terms a reader meets in the gallery, defined where they are
  met. *(Built 2026-12-07, in the shelf rather than behind a header
  `?` — open question 1 resolved by operator review after the
  phase-1 demo: one pane, more room, no header crowding. A
  collapsed `<details>` section between spreads and docuverse, so
  the shelf pays one line until a reader asks — the
  no-front-loaded-sheet rule (§3) holds even in the shelf's own
  placement. "beam" joined the designed term list: it is the first
  term the walk meets (work 1 names it), and the terms sit in the
  walk's order of meeting. The open state rides the native toggle
  event, so re-renders never collapse the panel under a consulting
  reader; nothing persists — fresh visits start closed. The copy
  stays inside §8's honest bounds: the twin names the ↩ tab,
  end-set names the ordinals, spread says "kept in this browser"
  and that aged spreads report loss.)*

## 5. Shape control — the aha and its promotion

Audited 2026-12-06 (`main.ts`, the layout code). Split verdict:
reaching the aha is steerable; **keeping it was not, until this
FR's `seats` field landed** (the first gap below is now closed; the
windows-posture gap remains open).

**What the reader controls today** — genuine material control:
what arrives (underlines chosen, search words chosen), where it
lands (search and library clicks stack into the *focused* column,
steered with the ←/→ keys — the focused pane wears the accent
border), reorder (↑ ↓), evict (×), fold (▾), more material (≈),
keep (named spread; restore is stash-safe and honest about loss).
A reader who walks, evicts the noise, reorders the keepers, and
focuses before searching can deliberately compose the small
document that is their reading. That is more control than Piles
ever specified.

**Two real gaps, both landing on the promotion moment:**

1. **The saved spread captures the cast, not the staging.**
   `currentLayout()` writes `{cols, expanded}` — membership and
   fold states only. No scroll positions, no entry spans. The
   in-session arrangement keeps everything (per-column scroll
   survives re-renders; twin passages self-center on arrival), but
   restore re-opens works fresh: beams re-anchor wherever their
   passages now sit, and the passage alignment the reader tuned by
   hand — the alignment that made the spread *mean* — is gone.
2. **The windows posture cannot be kept at all.** Neither the mode
   nor window geometry is captured by the layout value. The
   strongest aha-shape the product can produce — the crooked
   composition of the 1972 drawing itself — is the one that cannot
   be promoted to a spread.

**The fix, in priority order:**

- **`seats` in `SavedLayout` — built.** Per-column scroll offsets
  (the DOM has one scroller per column, not one per work, so the
  design's first sketch of "work-id → offset" corrected to column
  tags during implementation), written by `currentLayout()` while
  the old DOM still stands, replayed by the render that follows a
  restore; older or corrupt entries heal to top, the same tolerance
  the layout parser already shows. One field, and the spread
  reproduces the staging, not just the cast. ZigZag's views were
  cursor-centric — the cursor position *was* the view state — so a
  spread without positions is, in those terms, a connectivity list,
  not a view. This is the prerequisite for work 4 teaching honestly:
  promoting a shape that hands back less than was saved teaches a
  small disappointment.
- **Windows-posture capture.** Mode plus window geometry in the
  layout value, gated on posture. Larger; sketched here, designed
  when phase 1 lands, and split to its own FR if it grows.

**Out of scope by design:** arbitrary re-projection — more than
three columns, reader-chosen axes, dimension pivoting. The
projector is the freedom that killed ZigZag (§3).

## 6. Phase 2 — first-run overlay (sketch only)

A dismissible coach layer that spotlights the real UI step by step
(connect → an underline → the far column and the mark → search →
the shelf → save a spread), driven against the live interface, not
mockups. Skippable at every step, remembered in localStorage
(`xudanu_classic_walk_done`, alongside the skin and spread keys —
same pattern, same privacy posture). Design settles after phase 1
ships and field observation shows what is *still* confusing.

## 7. Doors and capability tracks

- **xudanu.com (strict, read-only visitors):** works 1–5; the
  authoring pair explains and redirects to the sandbox. Adding the
  series to the public corpus is an operator action on the VPS
  (deliberate, like the static-dir flip; recipe in AGENTS.md).
- **demo.xudanu.com (public-sandbox):** the full six, practiced for
  real — this is where gathering is rehearsed.
- **Local 8080:** as the operator seeds; the seeder is the same one
  the gallery uses.

## 8. Non-goals / honest bounds

- No server endpoints; no accounts; no progress tracking. The only
  state is localStorage — matching the desk's memory philosophy:
  enough to read by, not enough to surveil anyone with.
- The docent does not teach the workspace or the editor — classic
  only; the `workspace ↗` head-link already carries that hand-off.
- Teaching copy must not overclaim: spreads age and report loss
  honestly, and corpus-as-of-a-time (FR-169) stays
  designed-not-built. The glossary says what things *are*, not what
  they might someday be.
- `tour72` remains a recorded artifact for docs/marketing; the
  docent is interactive and in-product. No overlap.
- No arbitrary re-projection: no fourth column, no reader-chosen
  dimension axes, no free-floating pane grids. The three-seat
  grammar is fixed on purpose (§3, §5) — the projector is the
  feature that killed ZigZag.

## 9. Test plan

Corpus-agnostic e2e probes (title lookup, not ids — they must run
against any door, per the VPS lesson):

- **walk-probe:** gate → "take the walk" → column A shows First
  Steps 1 → its underline opens column B with a beam.
- **spreads-surface-probe:** open the shelf → spreads section
  visible without scrolling; the one-time prompt fires when a second
  column fills, and not twice.
- **gather-context-probe:** the authoring flow shows the context
  line once per session; the ordinals render on the gathered work.
- **spread-staging-probe:** save a spread with distinct per-column
  scroll positions, restore it, and the positions return (§5's
  seats field); the heal path — a spread with junk seat entries
  still restores, scrolled to top.
- **glossary-probe:** the shelf carries the room's words —
  collapsed by default, between spreads and docuverse, complete
  (eight terms in the walk's order), honest (the ↩ tab, the
  ordinals, "kept in this browser"), and still open after a
  re-render.
- Existing live probes (arrival, captions) keep passing — the
  surfaced affordances must not disturb the reading posture.

## 10. Open questions

- Header real estate: does `?` fit beside `☰` without crowding, or
  does the glossary live inside the shelf (one pane, more room)?
  The lineage leans away from a front-loaded sheet (§3, ZigZag's
  axioms-first failure) — shelf or in-context placement keeps
  definitions at the moment of meeting. *Resolved 2026-12-07: the
  shelf — operator review after the phase-1 demo; built as §4.3's
  collapsed section.*
- Does the one-time save prompt ship in phase 1 or defer to phase 2
  with the overlay (it is the most "helpful" — i.e. the most
  intrusive — of the affordances)? *Resolved by building: it shipped
  in phase 1 (once per session, ~1.5s delayed, dismissal = the act
  of saving — see §4.3's built interpretation). Reversible in one
  line if field reading says it intrudes; the e2e pair that pins it
  (fires once; never once a spread exists) would go with it.*
- Naming: standalone "First Steps" series, or a gallery wing
  ("Wing III · First Steps") so the museum metaphor stays whole?
  *Resolved 2026-12-07: standalone — the operator's read after the
  phase-1 demo; the museum metaphor stays with the gallery.*
