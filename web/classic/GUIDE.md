# Xudanu Classic — a reader's field guide

The classic client is a reading-and-connecting surface: three columns
of works, underlines that are live connections, and a connect flow
that starts from any selected passage.

## Getting in

The first screen is a gate — click **connect** to open a public
session. Then:

- **Search** — type in the box and press Enter; click a result to
  open it in column a. The URL hash (`#w…`) points at the open work.
- **Columns & stacks** — opening more works stacks them; the newest
  sits on top, earlier ones collapse to one line. Click a collapsed
  row to expand it back. `↑ ↓` reorder, `×` removes, the column's
  list shows what it holds.
- **The layout survives a reload** — the whole arrangement (which
  works stand in which columns, their order, what's expanded) is
  remembered per server. Reloading — or following a shared `#w…`
  link — brings your columns back exactly as they stood; the linked
  work simply opens on top.

## Making a connection (typed links)

1. **Select a passage** in any open work. A floating
   **⧉ connect this selection** button rides the selection — click it
   (or the ⧉ in that work's header). The status line says
   *origin held*, and the passage stays highlighted.
2. **Choose the far end**, either way:
   - Select a passage in another column and click
     **⤳ make this the far end**, or
   - Search for the other work and click it in the results.
3. **Choose the kind of connection** — a panel appears with all six
   built-in kinds. Click one; the connection is made.

| kind | color |
| --- | --- |
| comment | blue |
| reference | green |
| disagreement | red |
| quotation | gold |
| see also | purple |
| web | cyan |

Servers can also register their **own kinds** (the gallery's
"Gathers" is one — there, the work IS the type). They appear in the
panel's second group, labeled *registered on this server*, and carry
their own stable hue in underlines, beams, and chips.

Shortcuts while holding a draft: selecting passages in two columns
and clicking **⧉ link these two passages** pairs them in one click.
**Esc** drops the draft.

Both postures work: in **⧉ windows** the connection starts from the
center window, and the panel appears over the stage; the new
connection arrives as a chip on the center.

## Gathering more passages into one end

If the origin work already carries a connection, selecting another
passage and clicking ⧉ offers **+ gather** picks — the passage joins
that end of the existing link and takes an ordinal (2, 3, …).

## Undo

**⌘Z** (ctrl+Z) takes back the last committed connection or gather —
the underline, the beam, and the server record all leave. Press
again to walk back further (newest first, up to ~10 moves). It is
per-session: after a reload there is nothing to undo, and while a
text field or the editor holds the keyboard the key stays the
field's own undo.

## Transclusions

Classic *reads* transclusions: a work that includes one shows the
source passage's **live content inline** — not a placeholder — with
an identity box and a source tab over it. Click the tab to open the
source work beside, and stand in both places.

Creating one is a writing move, done in the **workspace** (the
`workspace ↗` link in the header): copy a passage from one document
and paste (⌘V) into another — it lands as a live transclusion rather
than a frozen copy.

## Editing

**✎** on a work (or Enter with a column focused) opens the editor;
**⌘↵** saves, **Esc** cancels. `+` in the header creates a new work.
On servers where writing is signed-in, classic shows a
**reading room** label — reading and connecting stay open to
everyone, writing happens in the workspace.

## Reading tools

- **Underlines** are live connections — click one and the far end
  opens in the next column, joined by a beam. Resting the pointer on
  one previews where the click lands.
- **Beams** — click the beam itself for the connection's panel: both
  ends, their passages, and jumps for note-style ends.
- **Lens** — on works whose authors are *named*, hovering a passage
  reveals its author in the margin, with ✓ for a cryptographically
  verified signature (fine pointers only). Works by unnamed authors
  show nothing — there is no one to tell apart.
- **⇄ find-similar** — select a passage (10+ characters) and click
  ⇄ on that work's header for paragraph-level matches.
- **Windows posture ⧉** — the top work becomes the center; its
  connections are chips — click one to unfold the far work as a
  satellite. `⌖` focuses a satellite, `×` closes it.
- **Trails** — the shelf's trails panel; opening a trail walks its
  stops.

## Keyboard map

| key | does |
| --- | --- |
| ⌘Z | undo the last connection/gather |
| Esc | drop a held draft, or cancel editing |
| ⌘↵ | save the editor |
| Enter | edit the focused work (panes) |
| ← → | move focus between columns |
| alt-← alt-→ | back / forward through the reading session |

Skins (**paper / ink**), the posture toggle, and the shelf (**☰**)
live in the header.
