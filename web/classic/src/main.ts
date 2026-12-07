import {
  ClassicClient,
  LINK_TYPE_NAMES,
  REGISTERED_LINK_TYPES,
  WireError,
  linkTypeFace,
  type AttributionSpan,
  type InlineTransclusions,
  type LinkEntryClassic,
  type TrailEntry,
} from "./client";
import { CrdtEditor, type WorkEditor } from "./editor";
import {
  type WorkListing,
  captionExcerpt,
  decimalWorkId,
  firstLine,
  libraryLabel,
  paneTitleFor,
  workIdChip,
} from "./identity";
import {
  type SavedLayout,
  columnIds,
  keptExpandedKeys,
  parseSavedLayout,
} from "./layout";
import { nextSweepDelay } from "./fresh";
import { WindowsView } from "./windows";

const app = document.getElementById("app")!;
let client: ClassicClient | null = null;
// Server edit policy from /health, fetched before the first render.
// null = unknown (older server, or /health unavailable) — assume open.
// "owner-only": anonymous sessions may read and connect, but not write.
// "frozen": museum mode — no mutations at all, connecting included.
let editPolicy: string | null = null;
const canWrite = (): boolean => editPolicy !== "owner-only" && editPolicy !== "frozen";
const canConnect = (): boolean => editPolicy !== "frozen";
let mode: "panes" | "windows" = localStorage.getItem("xudanu_classic_mode") === "windows" ? "windows" : "panes";
let skin: "ink" | "paper" = localStorage.getItem("xudanu_classic_skin") === "paper" ? "paper" : "ink";
if (localStorage.getItem("xudanu_classic_nav_collapsed") === "1") document.body.classList.add("nav-collapsed");
// The mobile deck query: narrow screens, and landscape phones (wide
// but short). Mirrors the CSS media queries — keep them in step.
const DECK_MQ = "(max-width: 720px), (orientation: landscape) and (max-height: 500px)";
const deckMode = (): boolean => window.matchMedia(DECK_MQ).matches;
// The windows posture is desktop-first (satellites live past a phone's
// edge); a phone reads in the deck regardless of a stored preference.
if (deckMode()) mode = "panes";
let winView: WindowsView | null = null;
let focusPane: Col = "a";
let stackRev: Partial<Record<Col, number | null>> = {};
let stackTextCache = new Map<string, string>(); // "workId:rev" -> text

/** Fetch a revision's text, cached. */
async function stackText(workId: number, rev: number): Promise<string> {
  const key = `${workId}:${rev}`;
  const hit = stackTextCache.get(key);
  if (hit !== undefined) return hit;
  const text = await client?.fetchRevision(workId, rev) ?? "";
  stackTextCache.set(key, text);
  return text;
}
let editor: WorkEditor | null = null;
let editing: { workId: number; pane: Col } | null = null;
/** A new-work draft in progress: the work does not exist yet. It is
 *  created only when the draft is saved with content — an abandoned
 *  draft leaves nothing in the docuverse (no nameless, empty,
 *  permanent entry). */
let drafting = false;
let statusTimer: number | null = null;

type LinkDraft =
  | { stage: "origin"; from: Col; fromWork: number; start: number; end: number; excerpt: string }
  | { stage: "far"; from: Col; fromWork: number; start: number; end: number; excerpt: string; farWork: number; farTitle: string; farRef?: { start: number; end: number; excerpt: string } };
let draft: LinkDraft | null = null;

/** The undo ledger: the last few committed authoring moves, newest
 *  last. ⌘Z walks it back one move at a time — the way back for a
 *  hand that slipped after the click (the classic surface's one
 *  irreversibility, closed). */
type UndoAction =
  | { kind: "link"; linkId: number; works: number[] }
  | { kind: "gather"; linkId: number; endName: string; attachment: { workContext: number; excerpt: string; start: number; end: number }; works: number[] };
const undoLog: UndoAction[] = [];

let lastSel: { pane: Col; work: number; start: number; end: number } | null = null;
let lastSelAt = 0;
/** The selection the current one replaced — "select both
 *  passages, then link" pairs it with the new one in a click. */
let prevSel: { pane: Col; work: number; start: number; end: number } | null = null;
let prevSelAt = 0;

document.addEventListener("selectionchange", () => {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) { hideSelConnect(); return; }
  for (const tag of COLS) {
    const hit = selectionInStack(tag);
    if (hit) {
      prevSel = lastSel;
      prevSelAt = lastSelAt;
      lastSel = { pane: tag, work: hit.pane.workId, start: hit.start, end: hit.end };
      lastSelAt = Date.now();
      showSelConnect(tag, hit.pane.workId, sel);
      return;
    }
  }
  hideSelConnect();
});

/** The connect button rides the selection itself: "select this
 *  sentence and click the Link button" — the lesson's promise,
 *  finally kept. The quiet ⧉ on the work's header remains for
 *  experts; this is the door a first-time reader can find. */
function showSelConnect(tag: Col, work: number, sel: Selection): void {
  if (!canConnect()) return;
  // While a connection is held, a selection in ANOTHER WORK — the
  // next column or a work stacked lower in this one — is the far
  // end: the ⤳ step the status line promises.
  const held = draft && draft.stage === "origin" ? draft.fromWork : null;
  const farEnd = held !== null && work !== held;
  let rect: DOMRect | null = null;
  try { rect = sel.getRangeAt(0).getBoundingClientRect(); } catch { rect = null; }
  hideSelConnect();
  const b = document.createElement("button");
  b.id = "sel-connect";
  b.textContent = farEnd ? "⤳ make this the far end" : "⧉ connect this selection";
  b.title = farEnd ? "connect the held passage to this one" : "make a connection from this passage";
  // A press on the pill must not eat the selection it rides: the
  // default action of mousedown (collapse the selection, take focus)
  // makes the app read "nothing selected anymore" and tear the pill
  // down mid-click — the click lands nowhere and the reader's
  // selection "doesn't stick". Preventing the default keeps the
  // selection alive through the press; the click still fires.
  b.onmousedown = (ev) => ev.preventDefault();
  b.onclick = (ev) => {
    ev.stopPropagation();
    hideSelConnect();
    if (farEnd) farFromPaneB();
    else beginLinkFromSelection(tag);
  };
  document.body.appendChild(b);
  const bw = b.offsetWidth;
  let x = rect ? rect.left : 8;
  let y = rect ? rect.bottom + 6 : 8;
  if (y + 34 > window.innerHeight - 8) y = rect ? Math.max(8, rect.top - 34) : 8;
  x = Math.min(Math.max(8, x), window.innerWidth - bw - 8);
  b.style.left = `${Math.round(x)}px`;
  b.style.top = `${Math.round(y)}px`;

  // "Select both passages, then link" — when no connection is held
  // but an earlier selection sits in another column, pair them in
  // one click: the previous selection becomes the origin, this one
  // the far end, and the type panel opens directly.
  if (!farEnd && prevSel && prevSel.pane !== tag && prevSel.end > prevSel.start
      && prevSelAt > Date.now() - 180_000
      && paneAt(prevSel.pane) && paneAt(tag)) {
    const other = prevSel.pane.toUpperCase();
    const p = document.createElement("button");
    p.id = "sel-connect-pair";
    p.textContent = "⧉ link these two passages";
    p.title = `pair this with the passage selected earlier in column ${other}`;
    // same rule as the pill it sits beside: the press must not eat
    // the selection it acts on
    p.onmousedown = (ev) => ev.preventDefault();
    p.onclick = (ev) => {
      ev.stopPropagation();
      hideSelConnect();
      const prev = prevSel!;
      beginLinkFromSelection(prev.pane, prev);
      farFromPaneB();
    };
    document.body.appendChild(p);
    const pw = p.offsetWidth;
    let py = y + 38;
    if (py + 34 > window.innerHeight - 8) py = Math.max(8, y - 38);
    p.style.left = `${Math.round(Math.min(Math.max(8, x), window.innerWidth - pw - 8))}px`;
    p.style.top = `${Math.round(py)}px`;
  }
}

function hideSelConnect(): void {
  document.getElementById("sel-connect")?.remove();
  document.getElementById("sel-connect-pair")?.remove();
}

/** Map the current DOM selection to character offsets in whichever
 *  work of the column's stack contains it — the top work or any
 *  expanded work below it. */
function selectionInStack(tag: Col): { pane: Pane; start: number; end: number } | null {
  const stack = stackAt(tag);
  for (let i = 0; i < stack.length; i++) {
    const hit = selectionInBody(`scroll-${tag}-${i}`, stack[i]);
    if (hit) return hit;
  }
  // The windows posture shows the stack-a top as the center window —
  // its body is this column's body in that costume. Without this
  // lookup, selecting in the center never offered the ⧉ at all.
  if (tag === "a" && stack.length > 0) {
    const hit = selectionInBody("body-center", stack[0]);
    if (hit) return hit;
  }
  return null;
}

/** A selection inside one work body (a stacked work's scroll div or
 *  the windows center), mapped to offsets in that work's text. */
function selectionInBody(id: string, pane: Pane): { pane: Pane; start: number; end: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.anchorNode) return null;
  const pre = document.getElementById(id)?.querySelector("pre") ?? null;
  if (!pre || !pre.contains(sel.anchorNode)) return null;
  const range = sel.getRangeAt(0);
  if (!pre.contains(range.startContainer) || !pre.contains(range.endContainer)) return null;
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let start = -1;
  let end = -1;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node === range.startContainer) start = pos + range.startOffset;
    if (node === range.endContainer) end = pos + range.endOffset;
    pos += node.length;
  }
  if (start < 0 || end < 0) return null;
  if (start > end) [start, end] = [end, start];
  if (start === end || end > pane.text.length) return null;
  return { pane, start, end };
}

function setStatus(msg: string): void {
  const el = document.getElementById("head-status");
  if (!el) return;
  el.textContent = msg;
  if (statusTimer !== null) window.clearTimeout(statusTimer);
  if (msg) statusTimer = window.setTimeout(() => { el.textContent = ""; }, 5000);
}

/** Why a work stands in a column: the fragment that pulled it in — a
 *  followed passage (with its connection's color), a search snippet, a
 *  similar card's excerpt. Collapsed rows show it as their caption, so
 *  the stack reads as short texts that build up, each opening into the
 *  work behind it. */
type StackEntry = { kind: "link" | "search" | "similar"; excerpt: string; color?: string };

interface Pane {
  workId: number;
  title: string;
  text: string;
  links: LinkEntryClassic[];
  inline?: InlineTransclusions;
  attribution?: AttributionSpan[];
  revisionCount?: number;
  entry?: StackEntry;
  _stackOldText?: string;
}

async function fetchPane(client: ClassicClient, workId: number): Promise<Pane> {
  const [raw, links, inline, attribution, revisionCount] = await Promise.all([
    client.readWork(workId),
    client.linksFor(workId),
    client.resolveInline(workId).catch((): InlineTransclusions => ({ text: "", spanRanges: [], sourceTitles: {} })),
    client.attribution(workId).catch((): AttributionSpan[] => []),
    client.revisionCount(workId).catch(() => 0),
  ]);
  // A transcluding work displays its RESOLVED text: the reader sees the
  // live window's content inline (Nelson's window, not a placeholder),
  // with identity boxes over the shared ranges.
  const text = inline.spanRanges.length > 0 && inline.text ? inline.text : raw;
  return { workId, title: paneTitleFor(worksList, workId, text), text, links, inline, attribution, revisionCount };
}

let stackA: Pane[] = [];
let stackB: Pane[] = [];
let stackC: Pane[] = [];
/** Earlier works render collapsed (one line) by default; these keys
 *  ("col:workId") are the ones the reader has expanded. Activation to
 *  the top of a column resets a work to collapsed. */
let expandedStack = new Set<string>();
/** The column-contents list: which column's stack list is open. */
let openStackList: Col | null = null;
const COLS = ["a", "b", "c"] as const;
type Col = (typeof COLS)[number];

/** The reading layout, written down: which works stand in which
 *  columns (index 0 = the top of the stack), and which stacked works
 *  are expanded. localStorage is per-origin, so each server
 *  remembers its own session. The shape, its tolerant reader, and
 *  the a-stack-is-a-set heal live in layout.ts (unit-tested). */
const LAYOUT_KEY = "xudanu_classic_layout";

/** The layout only becomes writable after the session's first
 *  complete render: interim renders (a registry refresh landing
 *  mid-boot) run with the client live but the stacks not yet
 *  restored, and would wipe the saved session with an empty one. */
let layoutLive = false;

/** Seats staged by a restore: the saved arrangement's reading
 *  positions, replayed by the render that rebuilds the columns and
 *  consumed there — never held across renders (a later render's
 *  keepScroll pass preserves whatever the replay established). */
let pendingSeats: SavedLayout["seats"] | null = null;
/** A restore is its own scroll history: the render that follows must
 *  NOT replay the displaced arrangement's offsets (the ordinary
 *  keepScroll pass) — it replays the saved seats, or top where the
 *  spread never recorded one. */
let restoringLayout = false;

/** The current arrangement as a value — the shape both the
 *  anonymous session slot and named spreads are made of. */
function currentLayout(): SavedLayout {
  // Seats are read while the OLD DOM still stands: currentLayout
  // runs at the top of render() and at spread-save time, both before
  // any rebuild. A column absent from the DOM (gate, home article)
  // has no seat — and no seat means top, which is what an absent
  // column honestly is.
  const seats: NonNullable<SavedLayout["seats"]> = {};
  for (const tag of COLS) {
    const sc = document.getElementById(`scroll-${tag}`);
    const top = sc ? Math.round(sc.scrollTop) : 0;
    if (top > 0) seats[tag] = top;
  }
  return {
    cols: {
      a: stackA.map((w) => w.workId),
      b: stackB.map((w) => w.workId),
      c: stackC.map((w) => w.workId),
    },
    expanded: [...expandedStack],
    seats,
  };
}

function saveLayout(): void {
  // Only a live session writes its layout down — the boot-time
  // renders (gate, home) run before any connection exists and would
  // otherwise wipe the saved session on every page load.
  if (!client || !layoutLive) return;
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(currentLayout()));
  } catch {
    /* private mode or full storage — the session just won't persist */
  }
}

/** A named spread: the arrangement written down on purpose, to be
 *  summoned back later. The anonymous slot above is the session's
 *  current arrangement (a reload returns to it); spreads are
 *  deliberate snapshots the reader can keep and revisit. localStorage
 *  is per-origin, so each server keeps its own set. */
interface SavedSpread extends SavedLayout {
  at: number;
}
const SPREADS_KEY = "xudanu_classic_spreads";
/** The arrangement displaced by a restore is stashed here — a
 *  restore must never silently destroy the reading state it
 *  replaced. One slot, always the last one displaced. */
const SPREAD_BACKUP = "(before restore)";

function loadSpreads(): Record<string, SavedSpread> {
  try {
    const raw = JSON.parse(localStorage.getItem(SPREADS_KEY) ?? "{}") as unknown;
    return raw && typeof raw === "object" ? (raw as Record<string, SavedSpread>) : {};
  } catch {
    return {};
  }
}

function storeSpreads(map: Record<string, SavedSpread>): void {
  try {
    localStorage.setItem(SPREADS_KEY, JSON.stringify(map));
  } catch {
    /* private mode or full storage — the spread just won't persist */
  }
}

/** FR-172 §4.3: the one-time save prompt. Fires once per session at
 *  the moment an arrangement worth keeping first exists — a second
 *  column filled while the first still stands, and no spread saved
 *  yet. Quiet by design: the status line, never a modal, and delayed
 *  ~1.5s so it cannot clobber the follow's own status. The dismissal
 *  IS the act — saving a spread retires it permanently (the
 *  empty-spreads check); a reader who saves nothing hears it once per
 *  session, which is the most the room will ever say about it. */
let spreadPrompted = false;
let spreadPromptTimer: number | null = null;
function maybeSpreadPrompt(): void {
  if (spreadPrompted) return;
  if (stackB.length === 0 || stackA.length === 0) return;
  if (Object.keys(loadSpreads()).length > 0) return;
  spreadPrompted = true;
  if (spreadPromptTimer !== null) window.clearTimeout(spreadPromptTimer);
  spreadPromptTimer = window.setTimeout(() => {
    spreadPromptTimer = null;
    setStatus("keeping this shape? name it a spread — shelf · spreads");
  }, 1500);
}

/** Rebuild the columns from a saved arrangement (the history entry
 *  restorer below is a different animal: depths and one work, not
 *  whole memberships). The shape rules live in layout.ts: the
 *  tolerant parse already ran, columnIds dedupes (a stack is a set),
 *  keptExpandedKeys drops keys for works that did not come back. A
 *  work the server no longer has is skipped, not fatal. Returns what
 *  came back and how many works were gone — the caller decides how
 *  loudly to say so (the boot path stays quiet, a named restore
 *  says it). */
async function restoreColumns(saved: SavedLayout): Promise<{ any: boolean; gone: number }> {
  if (!client) return { any: false, gone: 0 };
  // Stage the saved staging (§5 seats) and mark the next render as a
  // restore: it will replay these offsets — or top, where the spread
  // never recorded a seat — instead of preserving the displaced
  // arrangement's scroll positions.
  restoringLayout = true;
  pendingSeats = saved.seats ?? null;
  const nextExpanded = new Set<string>();
  let any = false;
  let gone = 0;
  await Promise.all(COLS.map(async (tag) => {
    const ids = columnIds(saved, tag);
    const panes = (await Promise.all(
      ids.map((id) => fetchPane(client!, id).catch(() => null)),
    )).filter((p): p is Pane => p !== null);
    gone += ids.length - panes.length;
    if (tag === "a") stackA = panes;
    if (tag === "b") stackB = panes;
    if (tag === "c") stackC = panes;
    if (panes.length > 0) any = true;
    for (const key of keptExpandedKeys(saved, tag, panes.map((p) => p.workId))) {
      nextExpanded.add(key);
    }
  }));
  expandedStack = nextExpanded;
  return { any, gone };
}

/** The anonymous session slot: whatever the last live render left.
 *  A cold boot returns to it. */
async function restoreSavedLayout(): Promise<boolean> {
  let raw: unknown = null;
  try {
    raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null");
  } catch {
    raw = null;
  }
  const saved = parseSavedLayout(raw);
  if (!saved) return false;
  return (await restoreColumns(saved)).any;
}

/** Summon a named spread: the columns become the saved arrangement.
 *  The arrangement being displaced is stashed in the reserved backup
 *  spread first — restoring answers visibly and is reversible, never
 *  a silent destruction of the current reading state. */
async function restoreNamedSpread(name: string): Promise<void> {
  // A corrupt spread entry heals the same way the anonymous slot does:
  // the tolerant reader turns it into nothing usable, and "no spread
  // called X" is the honest answer for nothing usable.
  const saved = parseSavedLayout(loadSpreads()[name] ?? null);
  if (!saved) { setStatus(`no spread called “${name}”`); return; }
  const displaced = { ...currentLayout(), at: Date.now() };
  const r = await restoreColumns(saved);
  storeSpreads({ ...loadSpreads(), [SPREAD_BACKUP]: displaced });
  openStackList = null;
  render();
  setStatus(r.any
    ? `spread restored — ${name}${r.gone > 0 ? ` (${r.gone} work${r.gone === 1 ? "" : "s"} gone since saving)` : ""}`
    : `nothing is left of “${name}” — every work in it is gone`);
}

/** Layout snapshot carried in a history entry: `s` is the nav
 *  sequence, `w` the work this entry opened, `col` the column it
 *  opened in, `d` the stack depths BEFORE the open (restoring
 *  truncates back to `d`, then re-opens `w`), `l` the followed
 *  connection so beams return with the layout, `t` a trail view. */
interface HistState {
  s: number;
  w?: number;
  col?: Col;
  d?: [number, number, number];
  l?: number | null;
  t?: number;
}
let navSeq = 0;
/** popstate and hashchange both fire for one navigation — the second
 *  event for the same entry is skipped. Set on every programmatic
 *  push too: pushState fires no events of its own. */
let lastNavKey = "";
/** Supersedes an in-flight async restore when a newer navigation lands. */
let navToken = 0;
function histKey(): string {
  const st = history.state as HistState | null;
  return st !== null && typeof st.s === "number" ? `s${st.s}` : `h${location.hash}`;
}

/** Every column open pushes a history entry carrying the layout it
 *  was pushed over — back from a follow closes the far column
 *  instead of leaving the app, and forward reopens it. */
function pushHist(workId: number, col: Col, linkId: number | null = null): void {
  const st: HistState = {
    s: ++navSeq,
    w: workId,
    col,
    d: [stackA.length, stackB.length, stackC.length],
    l: linkId,
  };
  history.pushState(st, "", `#w${workId}`);
  lastNavKey = `s${st.s}`;
}

const STACK_CAP = 8;

function stackAt(tag: Col): Pane[] {
  return tag === "a" ? stackA : tag === "b" ? stackB : stackC;
}

/** The active work in a column: the one last interacted with (or
 *  the most recently added). Receives beams, lens, boxes. */
function paneAt(tag: Col): Pane | null {
  const stack = stackAt(tag);
  return stack.length > 0 ? stack[0] : null;
}

/** Refresh one work's entry in a column's stack, wherever it sits —
 *  the top or an expanded work below it. A refresh replaces content,
 *  never the reason the work is here. */
function updateStackEntry(tag: Col, workId: number, pane: Pane): void {
  const stack = stackAt(tag);
  const i = stack.findIndex((w) => w.workId === workId);
  if (i !== -1) stack[i] = { ...pane, entry: stack[i].entry };
}

/** Replace the active work in a column. */
function setPane(tag: Col, p: Pane | null): void {
  const stack = stackAt(tag);
  if (p === null) {
    stack.length = 0;
  } else if (stack.length > 0) {
    stack[0] = p;
  } else {
    stack.push(p);
  }
}

/** Append a work to a column's stack — the reading stream gesture.
 *  If the work is already in the stack, activate it instead. The
 *  entry fragment rides along: the newest pull is the truest reason a
 *  work stands here; with no new one, the old reason survives the
 *  re-fetch. */
function appendToStack(tag: Col, p: Pane, entry?: StackEntry): void {
  const stack = stackAt(tag);
  const existing = stack.findIndex((w) => w.workId === p.workId);
  if (existing !== -1) {
    p.entry = entry ?? stack[existing].entry;
    // already in the stack: move it to the top (re-activate)
    stack.splice(existing, 1);
    stack.unshift(p);
    expandedStack.delete(`${tag}:${p.workId}`);
    return;
  }
  p.entry = entry;
  stack.unshift(p);
  if (stack.length > STACK_CAP) stack.pop();
}

/** A newly collapsed row can land below the fold, where the reader
 *  can't see the trail growing — a half-clipped line there reads as a
 *  bug, not as depth. After a stack grows, nudge the column's scroll
 *  just enough to peek the lowest line (roughly 28px of it). */
function peekStack(tag: Col): void {
  const scroll = document.getElementById(`scroll-${tag}`);
  if (!scroll) return;
  const rows = scroll.querySelectorAll(".stack-work");
  if (rows.length < 2) return;
  const last = rows[rows.length - 1] as HTMLElement;
  const hidden = last.getBoundingClientRect().top - scroll.getBoundingClientRect().bottom;
  const by = Math.round(hidden + 28);
  if (by > 0) scroll.scrollTo({ top: scroll.scrollTop + by, behavior: "smooth" });
}

/** A follow used to land the far work at the top of its column and
 *  stop — in a long document the twin passage can sit many screens
 *  below the fold, and the beam stretches off-canvas toward it.
 *  Landing the READER on the twin is what completes the connection:
 *  the far column centers the twin mark and pulses it, and the beam
 *  (which chases every column scroll) redraws end to end. A
 *  document-level end has no mark to land on; there the column
 *  still peeks its newest line. */
function revealTwin(tag: Col, workId: number, linkId: number): void {
  const scroll = document.getElementById(`scroll-${tag}`);
  // Scope to the far work's own card: the same link can render its
  // origin-side mark in this column too (a work may stand in two
  // columns) — the twin is the mark INSIDE the far end.
  const twin = scroll?.querySelector<HTMLElement>(`.stack-work[data-work-id="${workId}"] mark[data-link~="${linkId}"]`);
  if (!scroll || !twin) { peekStack(tag); return; }
  const delta = twin.getBoundingClientRect().top - scroll.getBoundingClientRect().top
    - (scroll.clientHeight - twin.offsetHeight) / 2;
  scroll.scrollTo({ top: scroll.scrollTop + delta, behavior: "smooth" });
  twin.classList.remove("flash-twin");
  void twin.offsetWidth;
  twin.classList.add("flash-twin");
}

/** The arrival mark. A click lands a work in a column the eye wasn't
 *  watching; the twin pulse that answers it dies in ~1.1s — before
 *  the reader has even decided where to look. The mark instead holds
 *  for a real reading window (FRESH_MS, kept in step with the
 *  arrival-fade animation in style.css): the landed row wears a quiet
 *  tint that survives re-renders (state, not a one-shot class — rapid
 *  follows keep the whole trail marked), retires when the row is
 *  approached (seen is seen), and retires on its own so an old mark
 *  never lies about being new. Navigation (URL, back, forward) never
 *  marks: the reader went there themselves. */
const FRESH_MS = 7000;
const freshArrivals = new Map<string, number>();
let freshTimer: number | null = null;

/** Mark a row as freshly landed; key is the stack key `${col}:${id}`. */
function markArrival(tag: Col, workId: number): void {
  freshArrivals.set(`${tag}:${workId}`, Date.now() + FRESH_MS);
  scheduleFreshSweep();
}

/** One self-rescheduling sweep: at the earliest expiry, forget the
 *  spent marks and strip their class from the live DOM (no re-render
 *  needed), then sleep until the next. */
function scheduleFreshSweep(): void {
  if (freshTimer !== null) return;
  const step = () => {
    freshTimer = null;
    const now = Date.now();
    for (const [k, exp] of freshArrivals) if (exp <= now) freshArrivals.delete(k);
    document.querySelectorAll<HTMLElement>(".stack-work.arrived").forEach((el) => {
      const key = el.dataset.arrival;
      if (!key || !freshArrivals.has(key)) {
        el.classList.remove("arrived");
        delete el.dataset.arrival;
      }
    });
    const delay = nextSweepDelay([...freshArrivals.values()], now);
    if (delay !== null) freshTimer = window.setTimeout(step, Math.max(delay, 50));
  };
  freshTimer = window.setTimeout(step, FRESH_MS + 300);
}

/** Activate a specific work within a stack (by index). */
let activeLink: LinkEntryClassic | null = null;
let inspectLink: number | null = null;

interface LinkEnd {
  workId: number;
  title: string;
  excerpt: string;
}

/** All ends of a link: origin, destination, and every attachment in
 *  end_sets (gathered passages + multi-ended connections). */
function allEndsOf(l: LinkEntryClassic): LinkEnd[] {
  const ends: LinkEnd[] = [];
  const seen = new Set<string>();
  const push = (workId: number | null, title: string | undefined, excerpt: string | null | undefined) => {
    if (workId === null || workId === 0) return;
    const key = `${workId}:${excerpt ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    ends.push({ workId, title: title ?? `work ${workId}`, excerpt: (excerpt ?? "").trim() });
  };

  // origin and destination with their primary refs
  push(l.origin, l.origin_title, l.origin_ref?.excerpt);
  push(l.destination, l.destination_title, l.destination_ref?.excerpt);

  // every attachment in end_sets (gathered members, extra ends)
  for (const [, refs] of l.end_sets ?? []) {
    for (const ref of refs) {
      push(ref.work_context ?? null, undefined, ref.excerpt);
    }
  }

  return ends;
}

function beamPanelHtml(): string {
  const id = inspectLink;
  const l = [paneAt('a'), paneAt('b'), paneAt('c')].flatMap((p) => (p ? p.links : [])).find((x) => x.link_id === id);
  if (!l) return "";
  const t = typeOf(l);
  const ends = allEndsOf(l);

  const rows = ends
    .map((e) => {
      const open = [paneAt('a'), paneAt('b'), paneAt('c')].some((p) => p?.workId === e.workId);
      return `<button class="bp-end" data-end-work="${e.workId}" ${open ? 'disabled' : ""} style="border-left:3px solid ${t.color}">
        <span class="bp-end-title">${esc(e.title.slice(0, 44))}</span>
        ${e.excerpt ? `<span class="bp-excerpt">“${esc(e.excerpt.slice(0, 60))}”</span>` : ""}
      </button>`;
    })
    .join("");

  const arity = ends.length > 2 ? ` · ${ends.length} ends` : "";
  const notes = annotationsOf(l.link_id);
  const notesHtml = notes.length > 0
    ? `<div class="bp-notes"><h4>${notes.length} annotation${notes.length > 1 ? "s" : ""} on this connection</h4>${notes.map((n) => {
        const nex = n.origin_ref?.excerpt?.trim() ?? n.destination_ref?.excerpt?.trim() ?? "";
        const nWork = n.origin_title ?? n.destination_title ?? `work ${n.origin}`;
        return `<button class="bp-end" data-note-link="${n.link_id}" style="border-left:3px solid ${typeOf(n).color}">
          <span class="bp-end-title">${esc(nWork.slice(0, 40))}</span>
          ${nex ? `<span class="bp-excerpt">“${esc(nex.slice(0, 60))}”</span>` : ""}
        </button>`;
      }).join("")}</div>`
    : "";
  return `<div class="beam-panel" id="beam-panel">
    <div class="bp-type" style="color:${t.color}">${esc(t.name)}${arity} · link ${l.link_id}</div>
    <div class="bp-ends">${rows}</div>
    ${notesHtml}
    <button id="beam-close" class="revise-btn ghosted" style="margin-top:8px">close</button>
  </div>`;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function typeOf(l: LinkEntryClassic): { name: string; color: string } {
  return linkTypeFace((l.link_types ?? [0])[0]);
}

interface Mark {
  start: number;
  end: number;
  link: LinkEntryClassic;
  ordinal?: { i: number; n: number };
}

function marksFor(pane: Pane): Mark[] {
  const out: Mark[] = [];
  for (const l of pane.links) {
    // Gathered ends: when the local end carries an end-set with
    // several passages, every member on this work is a mark with its
    // ordinal ("passage i of N") — the singletons are member 1 and
    // must not double-emit.
    const localEnd = l.origin === pane.workId ? "LeftEnd" : "RightEnd";
    const members = (l.end_sets ?? []).find(([name, refs]) => name === localEnd && refs.length > 1)?.[1];
    if (members) {
      members.forEach((m, i) => {
        if (m.work_context === pane.workId && m.start_position !== undefined) {
          out.push({ start: m.start_position, end: m.end_position ?? m.start_position, link: l, ordinal: { i: i + 1, n: members.length } });
        }
      });
      continue;
    }
    if (l.origin === pane.workId && l.origin_ref?.start_position !== undefined) {
      out.push({ start: l.origin_ref.start_position, end: l.origin_ref.end_position ?? l.origin_ref.start_position, link: l });
    }
    if (l.destination === pane.workId && l.destination_ref?.start_position !== undefined) {
      out.push({ start: l.destination_ref.start_position, end: l.destination_ref.end_position ?? l.destination_ref.start_position, link: l });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

function renderText(pane: Pane): string {
  const marks = marksFor(pane);
  // Live windows carry their identity tab in the text flow, on a line of
  // its own above the window — never as an overlay above the text, where
  // it would land on the link mark before the window and steal its clicks.
  const wins = (pane.inline?.spanRanges ?? [])
    .map((sp) => ({
      start: Math.max(0, Math.min(sp.flat_start ?? sp.char_start, pane.text.length)),
      end: Math.max(0, Math.min(sp.flat_end ?? sp.char_end, pane.text.length)),
      src: sp.source_work_id,
    }))
    .filter((w) => w.end > w.start)
    .sort((a, b) => a.start - b.start);
  const tabFor = (src: number): string => {
    const title = pane.inline?.sourceTitles[String(src)] ?? `work ${src.toString(16)}`;
    // Long corpus titles share a collection prefix ("Gallery Annex — ");
    // the tab should name its source, not the collection. The tooltip
    // keeps the full title.
    const label = title.replace(/^(?:Gallery Annex|Gallery)\s*[—-]\s*/, "").slice(0, 28).replace(/[\s(—-]+$/, "");
    return `<span class="tbox-tab" data-src="${src}" title="same content — live window onto: ${esc(title)}">↩ ${esc(label.slice(0, 28))}</span>`;
  };
  let html = "";
  let pos = 0;
  const flushWins = (upto: number): void => {
    while (wins.length > 0 && wins[0].start < upto) {
      const w = wins.shift()!;
      if (w.start < pos) continue;
      html += esc(pane.text.slice(pos, w.start)) + tabFor(w.src);
      pos = w.start;
    }
  };
  for (const m of marks) {
    if (m.start > pane.text.length) continue;
    flushWins(m.start);
    if (m.start < pos) continue;
    html += esc(pane.text.slice(pos, m.start));
    const t = typeOf(m.link);
    const ordAttr = m.ordinal ? ` data-ordinal="${m.ordinal.i}/${m.ordinal.n}"` : "";
    html += `<mark data-link="${m.link.link_id}"${ordAttr} style="border-bottom:2px solid ${t.color};background:color-mix(in srgb, ${t.color} 9%, transparent);cursor:pointer">${esc(pane.text.slice(m.start, Math.min(m.end, pane.text.length)))}</mark>`;
    if (m.ordinal) html += `<sup class="ord" title="gathered passage ${m.ordinal.i} of ${m.ordinal.n}">${m.ordinal.i}/${m.ordinal.n}</sup>`;
    pos = Math.min(m.end, pane.text.length);
  }
  flushWins(pane.text.length + 1);
  html += esc(pane.text.slice(pos));
  return html;
}

function farTitle(l: LinkEntryClassic, from: number): string {
  if (l.origin === from) return l.destination_title ?? `work ${l.destination}`;
  return l.origin_title ?? `work ${l.origin}`;
}

function farId(l: LinkEntryClassic, from: number): number | null {
  if (l.origin === from) return l.destination;
  return l.origin;
}

/** The label a work carries in a column lives in identity.ts (pure,
 *  unit-tested): the listing's title when it has one, else the first
 *  line of its resolved text. The sidebar shows the same title, so
 *  one work has one name everywhere. */

async function openWork(workId: number, pane: "A" | "B" | "C", push = true, entry?: StackEntry): Promise<void> {
  if (!client) return;
  if (editing) {
    await editor?.cancel(editing.workId);
    editor = null;
    editing = null;
  }
  const p = await fetchPane(client, workId);
  const col = pane.toLowerCase() as Col;
  if (push) pushHist(workId, col);
  appendToStack(col, p, entry);
  render();
  peekStack(col);
  deckFocus(col);
}


function paneHtml(tag: Col): string {
  const stack = stackAt(tag);
  const isEditingHere = !!editing && editing.pane === tag;
  // A pending new-work draft lives only in column A (the + button
  // creates there). It is not in the stack — no workId, no layout
  // footprint, nothing to save.
  const draftingHere = drafting && tag === "a";

  // column-level tools (only on the column header)
  const colTools: string[] = [];
  if (tag === "a" && !isEditingHere && canConnect()) {
    colTools.push(`<button class="close-pane" id="link-start" data-link-pane="a" title="connect this selection">⧉</button>`);
  }

  // if the stack is empty, show a ghost column (a draft still
  // stands on its own)
  if (stack.length === 0 && !draftingHere) {
    const hint = tag === "a"
      ? "Search or follow a trail to start reading."
      : tag === "b"
        ? "Click an underline, or search and click a result, to open a page here."
        : "Follow another connection or search for a third page.";
    return `<section class="pane ghost" id="pane-${tag}">
      <div class="col-label">${tag.toUpperCase()}</div>
      <div class="pane-head"><h2 class="quiet">—</h2></div>
      <div class="pane-scroll"><p class="quiet">${hint}</p></div>
    </section>`;
  }

  // render each work in the stack — earlier works collapse to one
  // line by default: depth stays real, but the column reads as one
  // page until the reader asks for what sits below it
  const worksHtml = stack.map((wk, i) => {
    const isActive = i === 0;
    const dimClass = isActive ? "" : " dimmed";
    const key = `${tag}:${wk.workId}`;
    const collapsed = !isActive && !expandedStack.has(key);
    const wTools: string[] = [];
    if (!isEditingHere) {
      if (!collapsed) {
        if (!isActive) wTools.push(`<button class="close-pane" data-stack-collapse="${key}" title="collapse to a line">▾</button>`);
        if (i > 0) wTools.push(`<button class="close-pane" data-reorder-pane="${tag}" data-reorder-idx="${i}" data-reorder-dir="up" title="move up">↑</button>`);
        if (i < stack.length - 1) wTools.push(`<button class="close-pane" data-reorder-pane="${tag}" data-reorder-idx="${i}" data-reorder-dir="down" title="move down">↓</button>`);
        wTools.push(`<button class="close-pane" data-similar-pane="${tag}" data-similar-idx="${i}" title="find more like this — select a passage first, then click">≈</button>`);
        if (canConnect()) wTools.push(`<button class="close-pane" data-link-pane="${tag}" data-work-idx="${i}" title="connect this selection">⧉</button>`);
        if (canWrite()) wTools.push(`<button class="close-pane" data-revise-pane="${tag}" data-revise-idx="${i}" title="revise this work">✎</button>`);
      }
      wTools.push(`<button class="close-pane" data-close-pane="${tag}" data-close-idx="${i}" title="remove from stack">×</button>`);
    }
    const body = isEditingHere && isActive
      ? `<textarea id="revise-text" class="revise" spellcheck="false">${esc(wk.text)}</textarea>`
      : `<pre class="prose">${renderText(wk)}</pre>`;

    const rowAttr = collapsed ? ` data-stack-expand="${key}"` : "";
    // The arrival mark rides the row while its window is open — a
    // freshly landed work stays tellable-from-where-the-change-set-in
    // for seconds, through re-renders, until approached or expired.
    const freshUntil = freshArrivals.get(key);
    const arrived = freshUntil !== undefined && freshUntil > Date.now();
    // Identity is visible wherever a thing is shown: the id chip rides
    // the title in both postures (collapsed and expanded), so near-twin
    // labels are tellable apart by construction, not by archaeology.
    const chip = workIdChip(wk.workId);
    // The caption: the fragment that pulled this work into the column,
    // shown only while the row is folded — the stack reads as short
    // texts that build up, each opening into the work behind it. The
    // glyph says HOW it arrived (a colored dot for a followed
    // connection, ⌕ for a search hit, ≈ for a similar card); the full
    // fragment rides the tooltip, the visible line is ellipsized.
    const ent = collapsed ? wk.entry : undefined;
    const capText = ent ? ent.excerpt.replace(/\s+/g, " ").trim() : "";
    const capGlyph = ent
      ? ent.kind === "link"
        ? `<span class="cap-dot"${ent.color ? ` style="background:${ent.color}"` : ""}></span>`
        : `<span class="cap-glyph">${ent.kind === "similar" ? "≈" : "⌕"}</span>`
      : "";
    const caption = ent && capText
      ? `<p class="stack-caption" title="${esc(ent.excerpt)}">${capGlyph}${esc(capText)}</p>`
      : "";
    return `<div class="stack-work${dimClass}${collapsed ? " collapsed" : ""}${arrived ? " arrived" : ""}" id="work-${tag}-${i}" data-work-id="${wk.workId}"${arrived ? ` data-arrival="${key}"` : ""}${rowAttr}>
      <div class="stack-work-head">
        <h3 class="stack-work-title">${collapsed ? `<span class="stack-cue">&#9656;</span>` : ""}${esc(wk.title)}${chip}</h3>
        <span class="win-tools">${wTools.join("")}</span>
      </div>
      ${caption}
      ${collapsed ? "" : `<div class="stack-work-body" id="scroll-${tag}-${i}">${body}</div>`}
    </div>`;
  }).join("");

  // The new-work draft stands at the top of column A. It is not a work:
  // no data-work-id, no stack membership, no layout footprint. It exists
  // only until ⌘↵ (creates with content) or esc (leaves nothing).
  const draftHtml = draftingHere
    ? `<div class="stack-work draft" id="work-a-draft">
      <div class="stack-work-head">
        <h3 class="stack-work-title"><span class="stack-cue">&#9998;</span>new work</h3>
      </div>
      <div class="stack-work-body"><textarea id="revise-text" class="revise" spellcheck="false"></textarea></div>
    </div>`
    : "";

  const editBar = isEditingHere
    ? `<div class="revise-bar"><button id="revise-save" class="revise-btn">save</button><button id="revise-cancel" class="revise-btn ghosted">cancel</button><span class="quiet small">editing — ⌘↵ saves · esc cancels</span></div>`
    : draftingHere
      ? `<div class="revise-bar"><button id="revise-save" class="revise-btn">save</button><button id="revise-cancel" class="revise-btn ghosted">cancel</button><span class="quiet small">new work — ⌘↵ creates it · esc leaves nothing</span></div>`
      : "";

  const focused = !isEditingHere && focusPane === tag ? " focused" : "";
  const countLabel = `${stack.length} ${stack.length === 1 ? "work" : "works"}`;
  const letter = tag.toUpperCase();
  return `<section class="pane${focused}" id="pane-${tag}">
    <div class="col-label">${letter}</div>
    <button class="stack-count" id="stack-count-${tag}" data-stack-list="${tag}" title="what's in column ${letter} — click to list and jump">${countLabel} ⌄</button>${openStackList === tag ? stackListHtml(tag, stack) : ""}
    <div class="pane-scroll" id="scroll-${tag}">
      <div class="searchhl-layer" id="searchhl-${tag}"></div>
      <div class="heldhl-layer" id="heldhl-${tag}"></div>
      <div class="tboxes" id="tboxes-${tag}"></div>
      ${draftHtml}${worksHtml}
    </div>
    ${editBar}
  </section>`;
}

/** Column contents: one entry per work in the column's stack —
 *  the reader can see everything piled in a column and jump to
 *  any of it, instead of discovering depth by scrolling. */
function stackListHtml(tag: Col, stack: Pane[]): string {
  const entries = stack.map((wk, i) => {
    const label = wk.title.length > 60 ? wk.title.slice(0, 60) + "…" : wk.title;
    return `<button class="stack-entry${i === 0 ? " on" : ""}" data-stack-jump="${tag}" data-jump-idx="${i}" title="${esc(wk.title)}">${i === 0 ? "▸ " : ""}${esc(label)}${workIdChip(wk.workId)}</button>`;
  }).join("");
  return `<div class="stack-list" id="stack-list-${tag}">${entries}</div>`;
}

function typePanelHtml(): string {
  const d = draft as Extract<LinkDraft, { stage: "far" }>;
  const btns = Object.entries(LINK_TYPE_NAMES)
    .map(([id, t]) => `<button class="type-pick" data-type="${id}" style="border-color:${t.color};color:${t.color}">${esc(t.name)}</button>`)
    .join("");
  // This server's own kinds, registered on the wire (the work IS the
  // type — its id is the definition work's). Offered in their own
  // group, apart from the universal built-ins.
  const regBtns = [...REGISTERED_LINK_TYPES.entries()]
    .map(([id, t]) => {
      const face = linkTypeFace(id);
      return `<button class="type-pick" data-type="${id}" style="border-color:${face.color};color:${face.color}" title="registered kind — the work IS the type (0x${id.toString(16)})">${esc(t.name)}</button>`;
    })
    .join("");
  const regGroup = regBtns
    ? `<div class="type-sep">registered on this server</div><div class="type-row">${regBtns}</div>`
    : "";
  return `<div class="type-panel" id="type-panel">
    <h3>connect · ${esc(d.farTitle.slice(0, 44))}</h3>
    <div class="type-row">${btns}</div>
    ${regGroup}
    <button id="link-cancel" class="revise-btn ghosted">cancel</button>
  </div>`;
}

interface GatherableEnd {
  linkId: number;
  endName: string;
  label: string;
  count: number;
  color: string;
}

/** Ends of existing links on the left work that this work's side
 *  can absorb another passage into (any end with members). */
function gatherableEnds(): GatherableEnd[] {
  const originDraft = draft && draft.stage === "origin" ? draft : null;
  const originPane = originDraft
    ? stackAt(originDraft.from).find((w) => w.workId === originDraft.fromWork) ?? null
    : paneAt("a");
  if (!originPane) return [];
  const origin = originPane;
  const out: GatherableEnd[] = [];
  const seen = new Set<string>();
  for (const l of origin.links) {
    const localEnd = l.origin === origin.workId ? "LeftEnd" : "RightEnd";
    if (l.origin !== origin.workId && l.destination !== origin.workId) continue;
    const key = `${l.link_id}:${localEnd}`;
    if (seen.has(key)) continue;
    const members = (l.end_sets ?? []).find(([n]: [string, unknown]) => n === localEnd)?.[1]
      ?? (l.origin === origin.workId
        ? (l.origin_ref ? [l.origin_ref] : [])
        : (l.destination_ref ? [l.destination_ref] : []));
    if (!members || members.length === 0) continue;
    seen.add(key);
    const mine = members.find((m: { work_context?: number }) => m.work_context === origin.workId) ?? members[0];
    out.push({
      linkId: l.link_id,
      endName: localEnd,
      label: (mine?.excerpt || farTitle(l, origin.workId) || `link ${l.link_id}`).slice(0, 40),
      count: members.length,
      color: typeOf(l).color,
    });
  }
  return out;
}

/** FR-172 §4.3: gather gets its one line of context. The panel that
 *  offers gathering renders only mid-authoring, deep in a flow a new
 *  reader may have entered by accident — and "an end can hold
 *  several passages" is exactly the concept that has no other
 *  introduction (§1's finding). The line rides the panel's FIRST
 *  appearances of the session and retires at the first successful
 *  gather: taught until practiced, then out of the way. Not
 *  persisted — a new session may teach again, which is the docent's
 *  right. */
let gatherTaught = false;

function gatherPanelHtml(): string {
  const ends = gatherableEnds();
  if (ends.length === 0) return "";
  const chips = ends
    .map((e) => `<button class="type-pick gather-pick" data-gather-link="${e.linkId}" data-gather-end="${e.endName}" style="border-color:${e.color};color:${e.color}">+ ${esc(e.label)} <span class="quiet">(${e.count})</span></button>`)
    .join("");
  const context = gatherTaught ? "" :
    `<p class="quiet small gather-context">an end of a connection can hold several passages — gathering adds this one to the end it names, and every member keeps its place as an ordinal (2/3)</p>`;
  return `<div class="type-panel" id="gather-panel">
    <h3>or gather this passage into an existing end</h3>
    ${context}
    <div class="type-row">${chips}</div>
  </div>`;
}

async function gatherDraftSelection(linkId: number, endName: string): Promise<void> {
  if (!client || !draft || draft.stage !== "origin") return;
  const d = draft;
  const originPane = stackAt(d.from).find((w) => w.workId === d.fromWork) ?? null;
  if (!originPane) { draft = null; render(); return; }
  draft = null;
  const attachment = { workContext: originPane.workId, excerpt: d.excerpt, start: d.start, end: d.end };
  try {
    await client.gatherInto(linkId, endName, attachment);
  } catch (e) {
    setStatus((e as Error).message);
    render();
    return;
  }
  undoLog.push({ kind: "gather", linkId, endName, attachment, works: [originPane.workId] });
  // Taught until practiced: the gather panel's context line retires
  // with this, the reader's first successful gather.
  gatherTaught = true;
  if (undoLog.length > 10) undoLog.shift();
  updateStackEntry(d.from, originPane.workId, { ...originPane, links: await client.linksFor(originPane.workId) });
  render();
  setStatus("gathered — the passage joined the end (⌘Z takes it back)");
}

function beginLinkFromSelection(from: Col = "a", hit?: { work: number; start: number; end: number }): void {
  if (!canConnect()) {
    setStatus("this server is read-only");
    return;
  }
  const stack = stackAt(from);
  if (stack.length === 0) return;
  const paneFor = (workId: number): Pane | null => stack.find((w) => w.workId === workId) ?? null;

  // An explicit hit (the pairing pill's earlier selection) skips
  // the live-DOM scan: the browser has since moved the selection.
  if (hit) {
    const pane = paneFor(hit.work);
    if (pane && hit.end > hit.start && hit.end <= pane.text.length) {
      draft = { stage: "origin", from, fromWork: pane.workId, start: hit.start, end: hit.end, excerpt: pane.text.slice(hit.start, hit.end) };
      render();
      setStatus("origin held — select a passage in another column or another work and click ⤳, or click any work");
      return;
    }
  }

  // Find which work in the stack contains the selection — the same
  // lookup the selectionchange handler uses, windows costume included
  const live = selectionInStack(from);
  const targetPane = live?.pane ?? null;
  const start = live?.start ?? 0;
  const end = live?.end ?? 0;

  if (!targetPane || end <= start || start < 0) {
    // The live selection can vanish when a button takes focus; the
    // recorded one (selectionchange) still holds the passage.
    if (lastSel && lastSel.pane === from) {
      const p = paneFor(lastSel.work);
      if (p && lastSel.end > lastSel.start) {
        draft = { stage: "origin", from, fromWork: lastSel.work, start: lastSel.start, end: lastSel.end, excerpt: p.text.slice(lastSel.start, lastSel.end) };
        render();
        setStatus("origin held — select a passage in another column or another work and click ⤳, or click any work");
        return;
      }
    }
    setStatus("select a passage in this column first");
    return;
  }

  draft = { stage: "origin", from, fromWork: targetPane.workId, start, end, excerpt: targetPane.text.slice(start, end) };
  render();
  setStatus("origin held — select a passage in another column or another work and click ⤳, or click any work");
}

function farFromPaneB(): void {
  if (!draft || draft.stage !== "origin") return;
  // The far end can sit in any column's stack — beside the origin,
  // or lower in the same column — in any expanded work.
  let farHit: { pane: Pane; start: number; end: number } | null = null;
  for (const tag of COLS) {
    const live = selectionInStack(tag);
    if (live && live.pane.workId !== draft.fromWork) { farHit = live; break; }
  }
  // The live selection can vanish when the button takes focus; the
  // recorded one (selectionchange) still holds the passage.
  const ls = lastSel;
  if (!farHit && ls && ls.end > ls.start && ls.work !== draft.fromWork) {
    const pane = stackAt(ls.pane).find((w) => w.workId === ls.work) ?? null;
    if (pane) farHit = { pane, start: ls.start, end: ls.end };
  }
  if (!farHit) return;
  const farP = farHit.pane;
  draft = {
    stage: "far",
    from: draft.from,
    fromWork: draft.fromWork,
    start: draft.start,
    end: draft.end,
    excerpt: draft.excerpt,
    farWork: farP.workId,
    farTitle: farP.title,
    farRef: { start: farHit.start, end: farHit.end, excerpt: farP.text.slice(farHit.start, farHit.end) },
  };
  render();
  setStatus("choose the kind of connection");
}

function chooseFarWork(workId: number, title: string): void {
  if (!draft || draft.stage !== "origin") return;
  draft = { stage: "far", from: draft.from, fromWork: draft.fromWork, start: draft.start, end: draft.end, excerpt: draft.excerpt, farWork: workId, farTitle: title };
  render();
  setStatus("choose the kind of connection");
  // A kind registered moments ago (in the workspace, another tab)
  // should be offerable without a reconnect: refresh the registry,
  // then show the panel again — the draft survives renders. Status
  // after the render: the header rebuilds the line empty.
  void client?.loadLinkTypes()
    .then(() => {
      if (draft && draft.stage === "far") {
        render();
        setStatus("choose the kind of connection");
      }
    })
    .catch(() => { /* op unknown on this server */ });
}

async function commitDraft(type: number): Promise<void> {
  if (!client || !draft || draft.stage !== "far") return;
  const d = draft;
  const originPane = stackAt(d.from).find((w) => w.workId === d.fromWork) ?? null;
  if (!originPane) { draft = null; render(); setStatus("the origin work is no longer open"); return; }
  draft = null;
  let linkId = 0;
  try {
    linkId = await client.createLink({
      origin: originPane.workId,
      destination: d.farWork,
      originRef: { excerpt: d.excerpt, start: d.start, end: d.end },
      destinationRef: d.farRef,
      linkTypes: [type],
    });
  } catch (e) {
    setStatus((e as Error).message);
    render();
    return;
  }
  undoLog.push({ kind: "link", linkId, works: [originPane.workId, d.farWork] });
  if (undoLog.length > 10) undoLog.shift();
  updateStackEntry(d.from, originPane.workId, { ...originPane, links: await client.linksFor(originPane.workId) });
  const farCol = COLS.find((tag) => stackAt(tag).some((w) => w.workId === d.farWork));
  if (d.farRef && farCol) {
    const farStackP = stackAt(farCol).find((w) => w.workId === d.farWork);
    if (farStackP) updateStackEntry(farCol, d.farWork, { ...farStackP, links: await client.linksFor(d.farWork) });
    render();
  } else if (mode === "windows") {
    // the windows posture keeps its center; the new connection
    // arrives as a chip on it, not as a column beside it
    render();
  } else {
    markArrival("b", d.farWork);
    await openWork(d.farWork, "B");
  }
  setStatus("connection made — ⌘Z takes it back");
}

function cancelDraft(): void {
  draft = null;
  render();
  setStatus("");
}

/** ⌘Z: take back the last committed connection or gather. The
 *  moves are independent server ops, so walking back through
 *  several is safe — each pop removes exactly what its commit
 *  added, nothing more. */
async function undoLast(): Promise<void> {
  if (!client) return;
  const a = undoLog.pop();
  if (!a) { setStatus("nothing to undo"); return; }
  let msg = "";
  try {
    if (a.kind === "link") {
      await client.deleteLink(a.linkId);
      msg = "connection taken back";
    } else {
      await client.removeFromEnd(a.linkId, a.endName, a.attachment);
      msg = "gather taken back — the passage left the end";
    }
  } catch (e) {
    render();
    setStatus((e as Error).message);
    return;
  }
  for (const wid of a.works) {
    for (const tag of COLS) {
      const p = stackAt(tag).find((w) => w.workId === wid);
      if (p) updateStackEntry(tag, wid, { ...p, links: await client.linksFor(wid) });
    }
  }
  render();
  // after the render — the header's status line is rebuilt empty
  setStatus(msg);
}

function gateSubtitle(): string {
  if (editPolicy === "owner-only")
    return "Reading and connecting are open to every visitor; writing signs in through the workspace.";
  if (editPolicy === "frozen") return "This server is running read-only.";
  return "Read, connect, and write — an open posture speaking the wire contract, api_version 1.";
}

function render(): void {
  // Write the reading layout down on every render: which works stand
  // in which columns, in order. The stacks are already final when
  // render runs — this is the moment the session is worth keeping.
  saveLayout();
  document.body.classList.toggle("paper", skin === "paper");
  if (!client) {
    app.innerHTML = `<div class="gate">
      <h1>Xudanu <span>classic</span></h1>
      <p class="quiet">A reading posture for the docuverse.<br>${gateSubtitle()}</p>
      <p class="quiet small gate-walk">new here? <a href="#" id="gate-walk">take the ninety-second walk</a> — three short works, one lesson each</p>
      <button id="connect">connect</button>
      <p id="gate-status" class="quiet"></p>
    </div>`;
    document.getElementById("connect")!.onclick = () => void connect();
    // The docent's front door (FR-172): connect, then open First
    // Steps 1. walkIntent defers the open until the session stands —
    // the work list must load before the title lookup can answer.
    document.getElementById("gate-walk")?.addEventListener("click", (ev) => {
      ev.preventDefault();
      walkIntent = true;
      void connect();
    });
    return;
  }

  const openTrail = openTrailId !== null ? trailCache.find((t) => t.trail_id === openTrailId) : undefined;
  const windowsMode = mode === "windows" && stackA.length > 0;
  // A pending new-work draft stands in column A: the panes must
  // render for it to exist on screen (an empty column A otherwise
  // falls through to the home article). The draft is client-side
  // only — it adds nothing to the stack, so every other stack-based
  // condition below is untouched by it.
  const main = windowsMode
    ? `<div id="stage" class="stage"></div>`
    : stackA.length > 0 || drafting
    ? `<div class="panes" id="panes" style="grid-template-columns:repeat(3,1fr)">
        ${paneHtml("a")}
        ${paneHtml("b")}
        ${paneHtml("c")}${
        "" /* close template cleanly */}
        <svg id="beams"></svg>
        ${similarResults !== null ? similarPanelHtml() : ""}
        ${inspectLink !== null ? beamPanelHtml() : ""}
      </div>`
    : openTrail
      ? trailArticle(openTrail)
      : `<article>
        <p class="quiet">New here? <a href="#" class="walk-link" id="home-walk">Take the ninety-second walk</a> — three short works, one lesson each.</p>
        <p class="quiet">Search, or follow a trail. Underlines are live connections —
          click one to open the far end beside this work, joined by a beam.</p>
      </article>`;

  // The draft panels are modals over the whole surface, not parts of
  // the panes grid: they render in BOTH postures. In the windows
  // posture the grid never exists — without this, a held connection
  // reached its "choose the kind" step and the choices simply never
  // appeared.
  const draftPanels =
    (draft && draft.stage === "origin" ? gatherPanelHtml() : "") +
    (draft && draft.stage === "far" ? typePanelHtml() : "");

  const keepDeck = document.getElementById("panes")?.scrollLeft ?? 0;
  // Each column keeps its own reading position: render rebuilds the
  // tree, and without this a reconnect-driven re-render would snap
  // every column back to the top mid-read.
  const keepScroll: Record<string, number> = {};
  for (const tag of COLS) {
    const sc = document.getElementById(`scroll-${tag}`);
    if (sc) keepScroll[tag] = sc.scrollTop;
  }
  app.innerHTML = `
    <header>
      <span class="mark">Xudanu <span>classic</span></span>
      <div class="head-right">
        <span class="navbtns">
          <button id="hist-back" title="back (alt-←)">‹</button>
          <button id="hist-fwd" title="forward (alt-→)">›</button>
          <button id="mode-toggle" title="switch posture">${mode === "windows" ? "⧉ windows" : "▤ panes"}</button>
          <button id="skin-toggle" title="switch skin — ink or the mockup paper look">${skin === "paper" ? "paper" : "ink"}</button>
          <button id="nav-toggle" title="show or hide the shelf">☰ shelf</button>
          ${canWrite() ? `<button id="new-work" title="create a new work in the docuverse">+</button>` : ""}
        </span>
        ${!canWrite() ? `<span class="quiet small room-label" title="${canConnect() ? "reading and connecting are open — writing is signed-in in the workspace" : "this server is read-only"}">${canConnect() ? "◦ reading room" : "◦ read-only"}</span>` : ""}
        ${paneAt("a") ? `<a class="head-link" href="/workspace?work=0x${paneAt("a")!.workId.toString(16)}" title="open this work in the workspace">workspace ↗</a>` : ""}
        <span id="head-status" class="quiet small"></span>
        <span class="quiet server-meta">${esc(client.serverName)} · v${esc(client.serverVersion || "?")} · api ${client.apiVersion}</span>
      </div>
    </header>
    <div class="frame">
      <nav>
        <form id="search"><input id="q" placeholder="search the docuverse" autocomplete="off"></form>
        <div id="results"></div>
        <div id="trails"></div>
        <div id="library"></div>
      </nav>
      <main>${main}</main>
    </div>
    ${draftPanels}`;
  // The deck keeps its place across a re-render (render rebuilds the
  // whole tree; without this every state change would snap back to A).
  if (keepDeck > 0) document.getElementById("panes")?.scrollTo({ left: keepDeck });
  if (restoringLayout) {
    // A restore is its own scroll history: the offsets captured above
    // belong to the displaced arrangement, which is gone. Replay the
    // saved seats — the staging, not just the cast — or top where the
    // spread never recorded one (and for every seat an older build
    // never wrote). Consumed here: later renders keep whatever this
    // one established, the ordinary way.
    restoringLayout = false;
    const seats = pendingSeats;
    pendingSeats = null;
    for (const tag of COLS) {
      const sc = document.getElementById(`scroll-${tag}`);
      sc?.scrollTo({ top: seats?.[tag] ?? 0 });
    }
  } else {
    for (const tag of COLS) {
      if (keepScroll[tag] !== undefined) {
        const sc = document.getElementById(`scroll-${tag}`);
        sc?.scrollTo({ top: keepScroll[tag] });
      }
    }
  }

  ensureTrails();
  ensureWorks();
  renderTrailsNav();
  renderLibraryPanel();
  wireSearch();
  wireMainWorkLinks();
  wireWalkLinks();
  wireHistoryButtons();
  wireRevise();
  wireLinkDraft();
  document.getElementById("mode-toggle")!.onclick = async () => {
    if (editing) {
      await editor?.cancel(editing.workId);
      editor = null;
      editing = null;
    }
    // A mode toggle re-renders from state; the draft's typed text lives
    // only in the DOM it would blow away. Dissolve it — esc semantics.
    if (drafting) drafting = false;
    mode = mode === "windows" ? "panes" : "windows";
    localStorage.setItem("xudanu_classic_mode", mode);
    render();
  };
  document.getElementById("skin-toggle")!.onclick = () => {
    skin = skin === "paper" ? "ink" : "paper";
    localStorage.setItem("xudanu_classic_skin", skin);
    render();
  };
  document.getElementById("nav-toggle")!.onclick = () => {
    document.body.classList.toggle("nav-collapsed");
    localStorage.setItem("xudanu_classic_nav_collapsed", document.body.classList.contains("nav-collapsed") ? "1" : "0");
  };
  const newWorkBtn = document.getElementById("new-work");
  if (newWorkBtn) newWorkBtn.onclick = () => createAndEdit();
  if (windowsMode) {
    const stage = document.getElementById("stage")!;
    winView = new WindowsView(
      stage,
      client,
      (workId) => void openWork(workId, "A"),
      { start: () => void startEditing(), save: () => void commitEditing(), cancel: () => void cancelEditing() },
      canWrite(),
      // one work, one name: the windows posture resolves titles through
      // the same listing join as the columns and the sidebar
      (workId, text) => paneTitleFor(worksList, workId, text),
    );
    void winView.setCenter(paneAt("a")!.workId);
  } else {
    winView?.destroy();
    winView = null;
    wireMarks();
    wireConns();
    wireClose();
    drawBeams();
  wireBeams();
  wireSimilar();
  wireReorder();
  wireStacks();
  wireStackList();
  wireAllLenses();
  observeBeams();
  drawAllTBoxes();
  drawAllSearchHl();
  drawAllHeldHl();
}
}

function wireLinkDraft(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-link-pane]").forEach((b) => {
    b.addEventListener("click", () => beginLinkFromSelection((b.dataset.linkPane ?? "a") as Col));
  });
  document.getElementById("link-far")?.addEventListener("click", farFromPaneB);
  document.getElementById("link-cancel")?.addEventListener("click", cancelDraft);
  document.querySelectorAll<HTMLButtonElement>("button.type-pick").forEach((b) => {
    b.onclick = () => void commitDraft(Number(b.dataset.type));
  });
  document.querySelectorAll<HTMLButtonElement>(".gather-pick").forEach((b) => {
    b.onclick = () => void gatherDraftSelection(Number(b.dataset.gatherLink), b.dataset.gatherEnd ?? "LeftEnd");
  });
}

function wireHistoryButtons(): void {
  document.getElementById("hist-back")?.addEventListener("click", () => history.back());
  document.getElementById("hist-fwd")?.addEventListener("click", () => history.forward());
}

/** The + button: open a draft entry at the top of column A. No server
 *  call — a work is created only when the draft is saved with content,
 *  so an abandoned draft leaves nothing in the docuverse. */
function createAndEdit(): void {
  if (!client) return;
  if (!canWrite()) {
    setStatus(canConnect() ? "writing is signed-in — open the workspace ↗" : "this server is read-only");
    return;
  }
  if (editing || drafting) return;
  if (mode !== "panes") {
    mode = "panes";
    localStorage.setItem("xudanu_classic_mode", mode);
  }
  drafting = true;
  render();
  const ta = document.getElementById("revise-text") as HTMLTextAreaElement | null;
  ta?.focus();
  setStatus("new work — write, ⌘↵ creates it · esc leaves nothing");
}

/** ⌘↵ on a new-work draft: the only moment the work comes to exist,
 *  born with its content already in place (the title derives from the
 *  first line). An empty draft creates nothing — esc dissolves it
 *  instead. (Not to be confused with commitDraft — the link draft's
 *  commit.) */
async function commitNewWork(): Promise<void> {
  if (!client) return;
  const ta = document.getElementById("revise-text") as HTMLTextAreaElement | null;
  if (!ta) return;
  const text = ta.value;
  if (!text.trim()) {
    setStatus("nothing written — nothing was created · esc leaves");
    return;
  }
  setStatus("creating…");
  let workId: number;
  try {
    workId = await client.createWork(text);
  } catch (e) {
    setStatus((e as Error).message);
    return;
  }
  drafting = false;
  // The docuverse just grew: refetch the listing so the sidebar shows
  // the new work immediately, titled by its first line.
  await ensureWorks(true);
  await openWork(workId, "A");
  setStatus("saved — a new work in the docuverse");
}

async function startEditing(pane: Col = "a"): Promise<void> {
  if (!client || editing || drafting) return;
  if (!canWrite()) {
    setStatus(canConnect() ? "writing is signed-in — open the workspace ↗" : "this server is read-only");
    return;
  }
  if (mode === "windows" && pane !== "a") return;
  const target = paneAt(pane);
  if (!target) return;
  setStatus("opening…");
  const ed = new CrdtEditor(client);
  try {
    await ed.begin(target.workId);
  } catch (e) {
    const we = e as WireError;
    if (we.code === "not_grabbed" || /not grabbed|is locked/i.test(we.message ?? "")) {
      setStatus("another session is editing this work — try again shortly");
    } else {
      setStatus(we.message ?? String(e));
    }
    return;
  }
  editor = ed;
  editing = { workId: target.workId, pane: mode === "windows" ? "a" : pane };
  if (mode === "windows" && winView) {
    winView.setEditing(paneAt("a")!.text);
    setStatus("editing — ⌘↵ saves · esc cancels");
  } else {
    render();
    setStatus("editing — ⌘↵ saves · esc cancels");
  }
}

async function commitEditing(): Promise<void> {
  if (drafting) return commitNewWork();
  if (!client || !editing || !editor) return;
  const ta = document.getElementById("revise-text") as HTMLTextAreaElement | null;
  if (!ta) return;
  setStatus("saving…");
  try {
    await editor.commit(editing.workId, ta.value);
  } catch (e) {
    setStatus((e as Error).message);
    return;
  }
  const { workId, pane } = editing;
  editor = null;
  editing = null;
  // A save can change the work's title (titles derive from the first
  // line), which re-sorts the docuverse listing: refetch before the
  // re-render so the sidebar reflects the new title and order.
  await ensureWorks(true);
  if (mode === "windows" && winView) {
    await winView.refreshCenter();
    winView.setEditing(null);
  } else if (pane !== "a" && paneAt(pane)) {
    setPane(pane, await fetchPane(client, workId));
    render();
  } else {
    setPane("a", await fetchPane(client, workId));
    render();
  }
  setStatus("saved");
}

async function cancelEditing(): Promise<void> {
  if (drafting) {
    // esc on a draft: it dissolves. Nothing was ever created — that
    // is the whole point of create-on-content.
    drafting = false;
    setStatus("");
    render();
    return;
  }
  if (!editing) return;
  const workId = editing.workId;
  await editor?.cancel(workId);
  editor = null;
  editing = null;
  setStatus("");
  if (mode === "windows" && winView) winView.setEditing(null);
  else render();
}

function wireRevise(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-revise-pane]").forEach((b) => {
    b.addEventListener("click", () => void startEditing(b.dataset.revisePane === "b" ? "b" : "a"));
  });
  document.getElementById("revise-save")?.addEventListener("click", () => void commitEditing());
  document.getElementById("revise-cancel")?.addEventListener("click", () => void cancelEditing());
  const ta = document.getElementById("revise-text") as HTMLTextAreaElement | null;
  if (ta) {
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void cancelEditing();
      } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void commitEditing();
      } else if (
        e.key === "ArrowRight" && !e.shiftKey &&
        ta.selectionStart === ta.value.length && ta.selectionEnd === ta.value.length
      ) {
        if (editing?.pane === "a" && stackAt("b").length > 0) {
          e.preventDefault();
          void (async () => {
            await commitEditing();
            await startEditing("b");
          })();
        }
      } else if (
        e.key === "ArrowLeft" && !e.shiftKey &&
        ta.selectionStart === 0 && ta.selectionEnd === 0
      ) {
        if (editing?.pane === "b") {
          e.preventDefault();
          void (async () => {
            await commitEditing();
            await startEditing("a");
          })();
        }
      }
    });
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
}

let searchQuery = "";
let capturedSelection = "";

// Find-similar: paragraph-level matches for a selected passage
let similarResults: Array<{ work_id: number; title: string; snippet: string }> | null = null;
let similarOrigin: { text: string; workId: number } | null = null;

/** The ≈ tool: more-like-this. The reader selects a passage; the
 *  most distinctive word in it searches the docuverse and the hits
 *  come back as cards. Returns false when nothing was searched (no
 *  selection, no work) so the caller can make the miss visible. */
async function findSimilarFromSelection(from: Col, idx = 0): Promise<boolean> {
  if (!client) return false;
  // the work the reader clicked ≈ on — not the column's top work
  // (a lower, expanded work's ≈ must search that work)
  const pane = stackAt(from)[idx] ?? paneAt(from);
  if (!pane) return false;
  // Use the captured selection (mouse-up) — the button click clears
  // the live selection before the handler runs
  let text = capturedSelection;
  if (text.trim().length < 10) {
    setStatus("select a passage first (10+ characters) — then ≈ finds more like it");
    return false;
  }
  capturedSelection = "";
  setStatus("searching for similar passages…");
  try {
    const results = await client.findSimilar(pane.workId, text);
    similarResults = results;
    similarOrigin = { text, workId: pane.workId };
    render();
    setStatus(`${results.length} similar passage${results.length === 1 ? "" : "s"} found`);
  } catch (e) {
    setStatus((e as Error).message);
  }
  return true;
}

function similarPanelHtml(): string {
  if (!similarResults || !similarOrigin) return "";
  const cards = similarResults
    .map((r, i) => `<button class="similar-card" data-similar-work="${r.work_id}" data-similar-idx="${i}" title="${esc(r.title)}">
      <span class="similar-title">${esc(r.title.slice(0, 36))}</span>
      <span class="similar-snippet">${esc(r.snippet.slice(0, 100))}…</span>
    </button>`)
    .join("");
  return `<div class="type-panel" id="similar-panel">
    <h3>similar passages — click to open the source work</h3>
    <div class="type-row similar-list">${cards}</div>
    <button id="similar-close" class="revise-btn ghosted" style="margin-top:6px">close</button>
  </div>`;
}
let worksList: WorkListing[] = [];
let worksLoaded = false;

/** FR-172 (the docent): the walk's first work, found by title
 *  prefix — corpus-agnostic, since ids differ per door (the VPS
 *  lesson). Seeded by scripts/seed-first-steps.mjs; on a door that
 *  carries no walk, the affordances degrade to a quiet note. */
const WALK_TITLE_PREFIX = "First Steps — 1";
function walkWorkId(): number | null {
  const w = worksList.find((x) => x.title.startsWith(WALK_TITLE_PREFIX));
  return w ? decimalWorkId(w.work_id) : null;
}
/** Set by the gate's "take the walk" line: connect first, then open
 *  the walk's first work. One shot — consumed on the booting
 *  connect, when the work list can answer the title lookup. */
let walkIntent = false;

let worksInFlight: Promise<void> | null = null;
function ensureWorks(force = false): Promise<void> {
  const c = client;
  if (!c) return Promise.resolve();
  if (worksInFlight && !force) return worksInFlight;
  if (worksLoaded && !force) return Promise.resolve();
  worksLoaded = true;
  worksInFlight = (async () => {
    try {
      worksList = await c.listWorks();
      // The server lists works sorted by title (work id as tiebreak) —
      // the sidebar renders that order directly. Do NOT re-sort here:
      // localeCompare treats punctuation (the "—" in "Gallery — …")
      // as sorting before letters, which scrambles reader expectation.
      renderLibraryPanel();
    } catch {
      worksList = [];
    } finally {
      worksInFlight = null;
    }
  })();
  return worksInFlight;
}

/** Open a work from a reader gesture — a docuverse click, a search
 *  result, a work link in the text. The work joins the FOCUSED
 *  column's stack: newest on top, existing works pushed down (cap
 *  STACK_CAP). A work already in the stack re-activates — moves to
 *  the top — and the gesture says so; silent, it reads as a dead
 *  click (the column count never moves). While a connection is held
 *  at its origin stage, the click handlers route the work to
 *  chooseFarWork instead — the far end of the link, not an open. */
async function openBeside(workId: number, entry?: StackEntry): Promise<void> {
  if (mode !== "panes") {
    const wasOpen = stackAt("a").find((w) => w.workId === workId);
    await openWork(workId, "A", true, entry);
    if (wasOpen) setStatus(`${wasOpen.title} — already open`);
    return;
  }
  // The reading stream: search results stack in the focused column,
  // pushing existing works down. The trail grows where you are.
  const target = focusPane;
  if (stackAt(target).length === 0 && target === "a") {
    markArrival(target, workId);
    await openWork(workId, "A", true, entry);
    return;
  }
  const wasOpen = stackAt(target).find((w) => w.workId === workId);
  const p = await fetchPane(client!, workId);
  pushHist(workId, target);
  appendToStack(target, p, entry);
  markArrival(target, workId);
  render();
  peekStack(target);
  deckFocus(target);
  // render() rebuilds the status line empty — any message must land
  // after it. A re-activation changed nothing the eye can see.
  if (wasOpen) setStatus(`${wasOpen.title} — already open in this column`);
  maybeSpreadPrompt();
}

/** Compact age for the spreads list ("4m", "2h", "3d"). */
function ago(at: number): string {
  const m = Math.max(1, Math.round((Date.now() - at) / 60_000));
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
}

/** True while a reader has the glossary out. Ridden by the toggle
 *  listener in renderLibraryPanel: render() rebuilds the whole tree
 *  (library and all) on every state change, and a reader consulting
 *  the words mid-read must not have the panel collapse under them.
 *  Nothing persists — a fresh visit starts closed, by design. */
let glossaryOpen = false;

/** FR-172 §4.3 — the glossary: the room's words in its own voice,
 *  gathered in the shelf (open question 1's answer — one pane, more
 *  room, no header crowding; resolved in operator review after the
 *  phase-1 demo, 2026-12-07). A collapsed <details> section between
 *  spreads and docuverse, so the shelf pays one line until a reader
 *  asks — the lineage's rule, never a front-loaded sheet (§3,
 *  ZigZag's axioms-first failure). Terms sit in the walk's order of
 *  meeting (beam first, end-set last). The copy says what things
 *  ARE — the ↩ tab, the ordinals, "kept in this browser", aged
 *  spreads reporting loss — never what they might someday be
 *  (§8's honest bounds). */
function glossaryHtml(): string {
  const term = (name: string, def: string): string =>
    `<p class="glossary-term" data-term="${esc(name)}"><b>${esc(name)}</b> — ${esc(def)}</p>`;
  return `<details id="glossary" class="glossary"${glossaryOpen ? " open" : ""}>
    <summary>glossary</summary>
    ${term("beam", "the line the room draws from the passage you followed to the passage it landed on.")}
    ${term("arrival mark", "the gold tint a newly arrived work wears. The room's only clock: the tint fades, the caption beneath the title stays.")}
    ${term("spread", "a named arrangement — the works, their order, and each column's reading place — kept in this browser and summoned back by name. Spreads age honestly: if works have retired since saving, the room says so.")}
    ${term("twin passage", "a quotation that is not a copy but a live window onto its original. The ↩ tab beside it opens the source.")}
    ${term("transclusion", "the window itself: text shown where it is not stored, always resolved from the original. Xanadu's word.")}
    ${term("echo", "what a twin passage does: follows its original through its edits, so one text can be seen in many places without being copied anywhere.")}
    ${term("gathering", "adding a passage to an end of a connection that already holds one. One end can hold several passages; every member wears its ordinal.")}
    ${term("end-set", "the passages gathered at one end of a link. The ordinals — which passage, of how many — appear when it holds more than one.")}
  </details>`;
}

function renderLibraryPanel(): void {
  const el = document.getElementById("library");
  if (!el) return;
  if (worksList.length === 0) {
    el.innerHTML = "";
    return;
  }
  // A held connection re-purposes every work click: the docuverse
  // click becomes the far end, not an open. The status line says so,
  // but a quiet grey line at the top of the screen is easy to miss —
  // the panel the reader is about to click carries the sign itself.
  const held = draft !== null && draft.stage === "origin";
  // Spreads: the reader's own arrangements, summoned by name. FR-172
  // moved the section to the TOP of the shelf — the NeXT shelf logic:
  // kept places before the corpus, so "spread" is a word the reader
  // meets at first glance instead of three layers down. The save row
  // is always present — the standing affordance that this arrangement
  // is keepable; the list beneath says what is kept.
  const spreads = loadSpreads();
  const names = Object.keys(spreads).sort((x, y) => spreads[y].at - spreads[x].at);
  el.innerHTML = `<h3>spreads</h3>
    <div class="spread-save-row">
      <input id="spread-name" placeholder="name this arrangement" maxlength="48" autocomplete="off">
      <button id="spread-save" class="revise-btn" title="record the current three-column arrangement under this name">save</button>
    </div>
    ${names.map((n) => `<div class="spread-row">
      <a href="#" data-spread="${esc(n)}" title="restore this arrangement">${esc(n)}</a>
      <span class="quiet small spread-age">${ago(spreads[n].at)}</span>
      <button class="close-pane" data-spread-del="${esc(n)}" title="forget this spread">×</button>
    </div>`).join("") || `<p class="quiet small">none saved yet</p>`}
    ${glossaryHtml()}
    <h3>${held ? `docuverse — click a work to choose the far end` : `docuverse`}</h3>
    ${worksList
      // One id encoding everywhere: decimal, matching the #w1036 URL
      // form — identity.ts owns the rule (and its unit tests).
      .map((w) => `<a href="#" data-work="${decimalWorkId(w.work_id)}">${esc(libraryLabel(w))}</a>`)
      .join("")}`;
  el.querySelectorAll<HTMLAnchorElement>("a[data-work]").forEach((a) => {
    a.onclick = (ev) => {
      ev.preventDefault();
      const wid = Number(a.dataset.work);
      if (draft && draft.stage === "origin") {
        chooseFarWork(wid, a.textContent?.trim() ?? `work ${wid}`);
        return;
      }
      openBeside(wid).catch((e) => setStatus((e as Error).message));
    };
  });
  el.querySelectorAll<HTMLAnchorElement>("a[data-spread]").forEach((a) => {
    a.onclick = (ev) => {
      ev.preventDefault();
      restoreNamedSpread(a.dataset.spread!).catch((e) => setStatus((e as Error).message));
    };
  });
  el.querySelectorAll<HTMLButtonElement>("[data-spread-del]").forEach((b) => {
    b.onclick = () => {
      const map = loadSpreads();
      delete map[b.dataset.spreadDel!];
      storeSpreads(map);
      renderLibraryPanel();
      setStatus(`spread forgotten — ${b.dataset.spreadDel}`);
    };
  });
  const nameInput = el.querySelector<HTMLInputElement>("#spread-name");
  const saveSpread = (): void => {
    const name = nameInput?.value.trim() ?? "";
    if (!name) { setStatus("name the spread first"); return; }
    storeSpreads({ ...loadSpreads(), [name]: { ...currentLayout(), at: Date.now() } });
    renderLibraryPanel();
    setStatus(`spread saved — ${name}`);
  };
  const saveBtn = el.querySelector<HTMLButtonElement>("#spread-save");
  if (saveBtn) saveBtn.onclick = saveSpread;
  nameInput?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); saveSpread(); }
  });
  // The glossary's open state rides the native toggle event, so it
  // survives this panel's frequent re-renders; the listener rides
  // each fresh node. See glossaryOpen's note above.
  const glossaryEl = el.querySelector<HTMLDetailsElement>("#glossary");
  if (glossaryEl) glossaryEl.addEventListener("toggle", () => { glossaryOpen = glossaryEl.open; });
}

/** Connect (and reconnect): the socket can drop under us — a server
 *  restart, a laptop waking. Instead of every request timing out, we
 *  reconnect, restore the session, and re-render; an in-progress edit
 *  is abandoned (its grab died with the socket — the server released
 *  it on disconnect). */
async function connect(): Promise<void> {
  const booting = client === null;
  const gate = document.getElementById("gate-status");
  if (gate) gate.textContent = "connecting…";
  const c = new ClassicClient();
  c.onDrop = () => {
    setStatus("connection dropped — reconnecting…");
    void (async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise((r) => setTimeout(r, 1000 + attempt * 1000));
        try {
          await connect();
          if (paneAt("a")) await openWork(paneAt("a")!.workId, "A", false);
          setStatus("reconnected");
          return;
        } catch {
          /* retry */
        }
      }
      setStatus("connection lost — reload the page");
    })();
  };
  try {
    await c.connect();
  } catch (e) {
    if (gate) gate.textContent = String(e instanceof Error ? e.message : e);
    return;
  }
  client = c;
  // Learn this server's registered link kinds — names and hues for
  // every place a type renders, and the connect panel's second
  // group. An older server answers nothing: the timeout lands in
  // the catch and the six built-ins carry us.
  void c.loadLinkTypes()
    .then(() => { if (client === c) render(); })
    .catch(() => { /* op unknown on this server */ });
  if (editing) {
    editor = null;
    editing = null;
  }
  // A reconnect also dissolves a pending new-work draft — the textarea
  // lives in the DOM that re-renders, and the draft never had a server
  // footprint to recover.
  if (drafting) drafting = false;
  // A reconnect must not eat the reader's half-built connection:
  // the draft is client-side state (the held passage, the far end)
  // and the panes it refers to survive in memory. Editing is
  // different — its grab died with the socket, the server released it.
  if (booting) draft = null;
  // Learn the edit policy before the first render so closed affordances
  // never flash. Anonymous sessions can never write under owner-only.
  try {
    const h = await fetch("/health");
    editPolicy = (await h.json())?.edit_policy ?? null;
  } catch {
    editPolicy = null;
  }
  // A cold boot brings back the reading session: the columns as they
  // stood, works and order. The layout used to live only in memory —
  // every reload cost the whole arrangement.
  // Pane titles join the docuverse listing (title-first), so the
  // listing must land BEFORE the first pane fetch — otherwise restored
  // panes cache first-line titles and keep them until a refetch.
  await ensureWorks();
  if (booting) await restoreSavedLayout().catch(() => false);
  // The session is now standing: stacks restored (or empty by intent).
  // The flag rises BEFORE the first render so the render itself
  // writes the layout down — the restored stacks, deduplicated,
  // replace what the slot held: a corrupted slot heals on this very
  // reload, not at the next interaction. Reconnect renders keep the
  // in-memory stacks and re-persist them as before.
  layoutLive = true;
  render();
  if (!canWrite()) {
    setStatus(canConnect()
      ? "reading room — connecting is open; writing is signed-in (workspace ↗)"
      : "reading room — this server is read-only");
  }
  const wm = /^#w(\d+)$/.exec(location.hash);
  if (booting) {
    // A deep link names a work. When that work already stands in the
    // restored layout (the usual case after a reload — the hash holds
    // the last-opened work), the layout stands and nothing re-opens;
    // otherwise the link's work opens like any other. Either way the
    // browser's own entry is enriched with a layout snapshot, so back
    // from a later open behaves like any other. Reconnects skip this
    // — after a follow the hash names a far-end work opened in B.
    const w = wm ? Number(wm[1]) : stackA[0]?.workId;
    const inLayout = w !== undefined && [stackA, stackB, stackC].some((st) => st.some((p) => p.workId === w));
    if (w !== undefined) {
      const top = stackA[0]?.workId ?? w;
      const st: HistState = { s: ++navSeq, w: top, col: "a", d: [0, 0, 0], l: null };
      history.replaceState(st, "", `#w${top}`);
      if (wm && !inLayout) void openWork(w, "A", false);
    }
    // The gate's walk line (FR-172): the session stands and the
    // works are listed — open First Steps 1 in column A. Rides on
    // top of whatever the session restored; a door without the
    // seeds answers honestly instead of silently doing nothing.
    if (walkIntent) {
      walkIntent = false;
      const wid = walkWorkId();
      if (wid === null) {
        setStatus("the walk is not seeded on this door");
      } else {
        await openWork(wid, "A", true);
        setStatus("the walk — follow the underline in this work");
      }
    }
  }
  lastNavKey = histKey();
}

function wireSearch(): void {
  document.getElementById("search")!.onsubmit = async (ev) => {
    ev.preventDefault();
    const q = (document.getElementById("q") as HTMLInputElement).value.trim();
    // the highlight layer must track the submitted query, not whatever
    // was live at the last render — a search between opens would
    // otherwise leave the page showing the previous term's rectangles
    searchQuery = q;
    drawAllSearchHl();
    if (!q || !client) {
      document.getElementById("results")!.innerHTML = "";
      return;
    }
    try {
      const entries = await client.search(q);
      document.getElementById("results")!.innerHTML =
        entries.length === 0
          ? `<p class="quiet small">nothing found</p>`
          : entries
              .map((e) => {
                const ctx = e.matches?.[0]?.context;
                return `<a href="#" data-work="${e.work_id}">${esc(e.title || `work ${e.work_id}`)}${ctx ? `<span class="quiet small" style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">…${esc(ctx)}…</span>` : ""}</a>`;
              })
              .join("");
      document.querySelectorAll<HTMLAnchorElement>("#results a[data-work]").forEach((a) => {
        a.onclick = (ev2) => {
          ev2.preventDefault();
          const wid = Number(a.dataset.work);
          if (draft && draft.stage === "origin") {
            chooseFarWork(wid, a.textContent?.trim() ?? `work ${wid}`);
            return;
          }
          // the snippet that matched is the fragment that pulled the
          // work in — it becomes the row's caption when the row sinks
          const ctx = entries.find((x) => x.work_id === wid)?.matches?.[0]?.context ?? "";
          openBeside(wid, ctx ? { kind: "search", excerpt: ctx } : undefined).catch((e) => setStatus((e as Error).message));
        };
      });
    } catch (e) {
      document.getElementById("results")!.innerHTML = `<p class="quiet small">${esc(String(e))}</p>`;
    }
  };
}

let trailCache: TrailEntry[] = [];
let trailsLoaded = false;
let openTrailId: number | null = null;

function trailArticle(t: TrailEntry): string {
  const stops = t.stops
    .map((s) => `<li><a href="#" data-work="${s.work_id}">${esc(s.title || `work ${s.work_id}`)}</a>${s.note ? `<span class="quiet"> — ${esc(s.note)}</span>` : ""}</li>`)
    .join("");
  return `<article><h2>${esc(t.name)}</h2>${t.introduction ? `<p class="quiet">${esc(t.introduction)}</p>` : ""}<ol class="stops">${stops}</ol></article>`;
}

function ensureTrails(): void {
  if (trailsLoaded || !client) return;
  trailsLoaded = true;
  client
    .trails()
    .then((ts) => {
      trailCache = ts;
      renderTrailsNav();
      if (stackA.length === 0 && openTrailId !== null) render();
    })
    .catch(() => {});
}

function renderTrailsNav(): void {
  const el = document.getElementById("trails");
  if (!el) return;
  el.innerHTML =
    `<h3>trails</h3>` +
    trailCache
      .map((t) => {
        const open = openTrailId === t.trail_id;
        return (
          `<a href="#" data-trail="${t.trail_id}"${open ? ` class="open"` : ""}>${open ? "&#9662; " : "&#9656; "}${esc(t.name)}</a>` +
          (open
            ? `<div class="trail-stops">` +
              t.stops
                .map((s) => `<a href="#" data-work="${s.work_id}" title="${esc(s.note ?? "")}">${esc(s.title || `work ${s.work_id}`)}</a>`)
                .join("") +
              `</div>`
            : "")
        );
      })
      .join("");
}

/** Trails clicks are delegated at the document level: re-renders swap
 *  the sidebar's innerHTML wholesale, and per-anchor handlers bound in
 *  that window could vanish mid-click (a silently swallowed click). */
document.addEventListener("click", (ev) => {
  const a = (ev.target as HTMLElement).closest?.("a");
  if (!a) return;
  const trail = a.dataset.trail;
  const work = a.dataset.work;
  if (trail !== undefined) {
    ev.preventDefault();
    const tid = Number(trail);
    const opening = openTrailId !== tid;
    openTrailId = opening ? tid : null;
    if (opening && stackA.length === 0) {
      const st: HistState = { s: ++navSeq, t: tid };
      history.pushState(st, "", `#t${tid}`);
      lastNavKey = `s${st.s}`;
    }
    if (stackA.length > 0) renderTrailsNav();
    else render();
    return;
  }
  if (work !== undefined && a.closest("#trails")) {
    ev.preventDefault();
    const wid = Number(work);
    if (draft && draft.stage === "origin") {
      chooseFarWork(wid, a.textContent?.trim() ?? `work ${wid}`);
      return;
    }
    openBeside(wid).catch((e) => setStatus((e as Error).message));
  }
});

/** The docent's second door (FR-172): the home article's walk link,
 *  live only in the connected empty state. The gate's line goes
 *  through walkIntent instead — see connect(). */
function wireWalkLinks(): void {
  document.getElementById("home-walk")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    const wid = walkWorkId();
    if (wid === null) {
      setStatus("the walk is not seeded on this door");
      return;
    }
    void openWork(wid, "A", true).catch((e) => setStatus((e as Error).message));
  });
}

function wireMainWorkLinks(): void {
  document.querySelectorAll<HTMLAnchorElement>("main a[data-work]").forEach((a) => {
    a.onclick = (ev) => {
      ev.preventDefault();
      const wid = Number(a.dataset.work);
      if (draft && draft.stage === "origin") {
        chooseFarWork(wid, a.textContent?.trim() ?? `work ${wid}`);
        return;
      }
      openBeside(wid).catch((e) => setStatus((e as Error).message));
    };
  });
}

/** Which column an element lives in. Marks in pane C used to be
 *  misread as column A, silently killing every third-column click. */
function colOf(el: Element | null): Col {
  const host = el?.closest("#pane-a, #pane-b, #pane-c");
  return (host ? host.id.replace("pane-", "") : "a") as Col;
}

/** The pane whose text an element lives in. Marks render inside every
 *  expanded work of a column's stack, not only the top one — the
 *  reading stream buries the origin work two hops in. A click (or a
 *  hover) must resolve the work that owns the mark, or the link gets
 *  looked up in the wrong work's list and reported as missing. */
function paneOf(el: Element | null): Pane | null {
  const stack = stackAt(colOf(el));
  const host = el?.closest<HTMLElement>(".stack-work");
  const owner = host ? Number(host.dataset.workId) : NaN;
  return (Number.isFinite(owner) ? stack.find((p) => p.workId === owner) : undefined) ?? stack[0] ?? null;
}

/** Every link visible anywhere on the stage — all works in all column
 *  stacks, top or buried. Beams and note-chips are stage-level
 *  objects; they must not miss links living below a column's top. */
function allStackedLinks(): LinkEntryClassic[] {
  return (["a", "b", "c"] as Col[]).flatMap((c) => stackAt(c).flatMap((p) => p.links));
}

function wireMarks(): void {
  document.querySelectorAll<HTMLElement>("mark[data-link]").forEach((m) => {
    m.onclick = () => {
      const src = paneOf(m);
      void follow(Number(m.dataset.link), colOf(m), src ? src.workId : undefined);
    };
  });
}

function wireConns(): void {
  document.querySelectorAll<HTMLAnchorElement>("a.conn").forEach((a) => {
    a.onclick = (ev) => {
      ev.preventDefault();
      void follow(Number(a.dataset.link), colOf(a));
    };
  });
}

/** Pre-click predictability: resting the pointer on a live
 *  passage says, in action language, what the click will do —
 *  where it lands, whether it is already open, and, for a
 *  gathered end, the whole set. The preview appears only while
 *  the pointer rests on a live thing; the resting page stays
 *  clean, so an expert's screen is unchanged. */
let hoverPreviewEl: HTMLElement | null = null;

function hideHoverPreview(): void {
  document.getElementById("hover-preview")?.remove();
  hoverPreviewEl = null;
}

function gatheredExcerptsOf(l: LinkEntryClassic, pane: Pane): string[] {
  const localEnd = l.origin === pane.workId ? "LeftEnd" : "RightEnd";
  const members = (l.end_sets ?? []).find(([name, refs]) => name === localEnd && refs.length > 1)?.[1];
  return (members ?? [])
    .filter((m) => m.work_context === pane.workId)
    .map((m) => {
      // The excerpt field often holds a seed label, not the
      // passage; the span positions carry the real content.
      if (m.start_position !== undefined && m.end_position !== undefined) {
        return pane.text.slice(m.start_position, Math.min(m.end_position, pane.text.length));
      }
      return m.excerpt ?? "";
    })
    .filter((s) => s.trim().length > 0);
}

function showHoverPreview(el: HTMLElement): void {
  const linkId = Number(el.dataset.link);
  const col = colOf(el);
  const pane = paneOf(el);
  if (!pane) return;
  const l = pane.links.find((x) => x.link_id === linkId);
  if (!l) return;
  const t = typeOf(l);
  const far = farId(l, pane.workId);
  const farName = farTitle(l, pane.workId);
  const target: Col = col === "a" ? "b" : col === "b" ? "c" : "a";
  const already = far !== null && stackAt(target).some((w) => w.workId === far);
  let html = `<span class="hp-type" style="color:${t.color}">● ${esc(t.name)}</span> opens “${esc(farName)}” in column ${target.toUpperCase()}${already ? " — already open there" : ""}`;
  const set = gatheredExcerptsOf(l, pane);
  if (set.length > 1) {
    const mo = (el.dataset.ordinal ?? "").match(/^(\d+)\/(\d+)$/);
    html += `<div class="hp-set">${mo ? `gathered passage ${mo[1]} of ${mo[2]} — the set:` : "one gathered end:"}`;
    html += set.map((s) => `<div class="hp-member">“${esc(s.slice(0, 80))}${s.length > 80 ? "…" : ""}”</div>`).join("");
    html += `</div>`;
  }
  hideHoverPreview();
  const box = document.createElement("div");
  box.id = "hover-preview";
  box.innerHTML = html;
  document.body.appendChild(box);
  const r = el.getBoundingClientRect();
  const bw = box.offsetWidth;
  const bh = box.offsetHeight;
  let x = Math.min(Math.max(8, r.left), window.innerWidth - bw - 8);
  let y = r.bottom + 8;
  if (y + bh > window.innerHeight - 8) y = r.top - bh - 8;
  if (y < 8) y = 8;
  box.style.left = `${Math.round(x)}px`;
  box.style.top = `${Math.round(y)}px`;
  hoverPreviewEl = el;
}

async function follow(linkId: number, from: Col = "a", owner?: number): Promise<void> {
  if (!client) return;
  // The link belongs to the work the mark sits in (owner), which may
  // be any stacked work of the column — not necessarily its top.
  const stack = stackAt(from);
  const src = (owner !== undefined ? stack.find((p) => p.workId === owner) : undefined) ?? stack[0] ?? null;
  if (!src) { setStatus("no work in this column"); return; }
  const l = src.links.find((x) => x.link_id === linkId);
  if (!l) { setStatus("connection not found in this work"); return; }
  const far = farId(l, src.workId);
  if (far === null) { setStatus("this connection has no far end"); return; }
  activeLink = l;
  showFollowChip(`${typeOf(l).name} → ${farTitle(l, src.workId)}`);
  // The reading stream: following a connection appends to the next
  // column's stack — nothing is replaced, the trail grows.
  const target: Col = from === "a" ? "b" : from === "b" ? "c" : "a";
  setStatus("opening…");
  let p: Pane;
  try {
    p = await fetchPane(client, far);
  } catch (e) {
    setStatus("could not open the far end: " + String(e));
    return;
  }
  const already = stackAt(target).some((w) => w.workId === far);
  // The caption a collapsed row will carry later: the twin passage —
  // the very text the beam lands on — so the stack remembers WHY the
  // work arrived, not just its title.
  const farRef = l.origin === far ? l.origin_ref : l.destination_ref;
  const cap = farRef ? captionExcerpt(p.text, farRef.start_position, farRef.end_position) : "";
  const entry: StackEntry | undefined = cap ? { kind: "link", excerpt: cap, color: typeOf(l).color } : undefined;
  // A follow is a history entry like any other open: back closes the
  // far column and returns the spread, forward reopens it.
  if (stackAt(target)[0]?.workId !== far) pushHist(far, target, l.link_id);
  appendToStack(target, p, entry);
  markArrival(target, far);
  render();
  revealTwin(target, far, l.link_id);
  deckFocus(target);
  // An idempotent follow answers visibly: "already open" must
  // never read as "nothing happened", so the destination pulses.
  if (already) {
    const dest = document.getElementById(`pane-${target}`);
    if (dest) {
      dest.classList.remove("flash-dest");
      void dest.offsetWidth;
      dest.classList.add("flash-dest");
    }
  }
  setStatus(firstLine(p.text, far) + (already
    ? " — already open in column " + target.toUpperCase()
    : " — column " + target.toUpperCase()));
  maybeSpreadPrompt();
}

let chipTimer: number | null = null;

/** Deck mode has no beams (a line between off-screen panes would
 *  lie), so a followed connection names itself: a chip at the thumb
 *  line — "type → far end" — while the deck swipes to the target. */
function showFollowChip(text: string): void {
  if (!deckMode()) return;
  let chip = document.getElementById("follow-chip");
  if (!chip) {
    chip = document.createElement("div");
    chip.id = "follow-chip";
    document.body.appendChild(chip);
  }
  chip.textContent = text;
  chip.classList.add("on");
  if (chipTimer !== null) window.clearTimeout(chipTimer);
  chipTimer = window.setTimeout(() => { chip?.classList.remove("on"); }, 2600);
}

function deckFocus(tag: Col): void {
  if (!deckMode()) return;
  const panes = document.getElementById("panes");
  const pane = document.getElementById(`pane-${tag}`);
  if (!panes || !pane) return;
  // scrollIntoView with inline options is unreliable on iOS WebKit (the
  // pane is already "in view" vertically, so the horizontal scroll never
  // runs). Compute the centering scroll on the deck itself. Even a
  // direct smooth scrollTo can be dropped — WebKit cancels programmatic
  // smooth scrolls inside snap containers when the DOM was just
  // re-rendered — so defer one frame past the render, then watch: if
  // the deck never started moving, complete the slide directly. A deck
  // already in motion (the reader's own swipe) is never fought.
  const centerLeft = () => {
    const pr = pane.getBoundingClientRect();
    const cr = panes.getBoundingClientRect();
    return panes.scrollLeft + (pr.left - cr.left) - (cr.width - pr.width) / 2;
  };
  requestAnimationFrame(() => {
    const target = centerLeft();
    const start = panes.scrollLeft;
    panes.scrollTo({ left: target, behavior: "smooth" });
    window.setTimeout(() => {
      const now = panes.scrollLeft;
      if (Math.abs(now - start) < 3 && Math.abs(now - target) > 3) {
        panes.scrollTo({ left: target });
      }
    }, 350);
  });
}

function wireBeams(): void {
  const svg = document.getElementById("beams");
  svg?.addEventListener("click", (ev) => {
    const hit = (ev.target as SVGElement).closest?.("path[data-link]") as SVGPathElement | null;
    if (!hit) return;
    const id = Number(hit.dataset.link);
    const l = allStackedLinks().find((x) => x.link_id === id) ?? null;
    inspectLink = l ? id : null;
    activeLink = l;
    render();
  });
  document.getElementById("beam-close")?.addEventListener("click", () => {
    inspectLink = null;
    render();
  });
  document.querySelectorAll<HTMLButtonElement>(".bp-end[data-note-link]").forEach((b) => {
    b.addEventListener("click", () => {
      const noteId = Number(b.dataset.noteLink);
      const note = allStackedLinks().find((l) => l.link_id === noteId);
      inspectLink = null;
      if (note) {
        openWork(note.origin, "B").catch((e) => setStatus((e as Error).message));
      }
    });
  });
  document.querySelectorAll<HTMLButtonElement>(".bp-end[data-end-work]").forEach((b) => {
    b.addEventListener("click", () => {
      const workId = Number(b.dataset.endWork);
      inspectLink = null;
      void (async () => {
        const target: Col = stackAt("b").length === 0 ? "b" : stackAt("c").length === 0 ? "c" : "b";
        const p = await fetchPane(client!, workId);
        pushHist(workId, target, activeLink?.link_id ?? null);
        appendToStack(target, p);
        render();
        deckFocus(target);
      })().catch((e) => setStatus((e as Error).message));
    });
  });
}

document.addEventListener("mouseup", () => {
  const sel = window.getSelection();
  capturedSelection = sel && !sel.isCollapsed ? sel.toString() : capturedSelection;
});

function wireSimilar(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-similar-pane]").forEach((b) => {
    b.addEventListener("click", () => {
      void findSimilarFromSelection((b.dataset.similarPane ?? "a") as Col, Number(b.dataset.similarIdx ?? 0)).then(
        (started) => {
          // a dead-feeling click is the worst outcome: when nothing
          // was searched (no passage selected), say so in the status
          // line AND flash the button the reader clicked
          if (!started) {
            b.classList.add("flash");
            setTimeout(() => b.classList.remove("flash"), 900);
          }
        },
      );
    });
  });
  document.querySelectorAll<HTMLButtonElement>(".similar-card").forEach((b) => {
    b.addEventListener("click", () => {
      const workId = Number(b.dataset.similarWork);
      // the card's snippet is the fragment that pulled the work in —
      // it becomes the row's caption when the row sinks
      const r = similarResults?.[Number(b.dataset.similarIdx ?? 0)];
      similarResults = null;
      openBeside(workId, r?.snippet ? { kind: "similar", excerpt: r.snippet } : undefined).catch((e) => setStatus((e as Error).message));
    });
  });
  document.getElementById("similar-close")?.addEventListener("click", () => {
    similarResults = null;
    render();
  });
}

function wireReorder(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-reorder-pane]").forEach((b) => {
    b.addEventListener("click", () => {
      const tag = (b.dataset.reorderPane ?? "a") as Col;
      const idx = Number(b.dataset.reorderIdx);
      const dir = b.dataset.reorderDir === "up" ? -1 : 1;
      const stack = stackAt(tag);
      const newIdx = idx + dir;
      if (newIdx < 0 || newIdx >= stack.length) return;
      const work = stack.splice(idx, 1)[0];
      stack.splice(newIdx, 0, work);
      render();
      // feedback: scroll to the moved work and flash it
      const el = document.getElementById(`work-${tag}-${newIdx}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("flash");
        setTimeout(() => el.classList.remove("flash"), 900);
      }
    });
  });
}

function wireClose(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-close-pane]").forEach((b) => {
    b.addEventListener("click", () => {
      const tag = (b.dataset.closePane ?? "b") as Col;
      const idx = Number(b.dataset.closeIdx ?? "0");
      const stack = stackAt(tag);
      if (idx >= 0 && idx < stack.length) {
        stack.splice(idx, 1);
      }
      activeLink = null;
      render();
    });
  });
}

function wireStackList(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-stack-list]").forEach((b) => {
    b.onclick = (ev) => {
      ev.stopPropagation();
      const tag = (b.dataset.stackList ?? "a") as Col;
      openStackList = openStackList === tag ? null : tag;
      render();
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-stack-jump]").forEach((b) => {
    b.onclick = (ev) => {
      ev.stopPropagation();
      const tag = (b.dataset.stackJump ?? "a") as Col;
      const idx = Number(b.dataset.jumpIdx ?? "0");
      const stack = stackAt(tag);
      if (idx < 0 || idx >= stack.length) return;
      const p = stack.splice(idx, 1)[0];
      stack.unshift(p);
      expandedStack.delete(`${tag}:${p.workId}`);
      openStackList = null;
      render();
      // feedback: same grammar as the reorder arrows
      const el = document.getElementById(`work-${tag}-0`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("flash");
        setTimeout(() => el.classList.remove("flash"), 900);
      }
    };
  });
}

function onHashNav(): void {
  if (!client) return;
  // popstate and hashchange both fire for one navigation — process
  // each history entry exactly once.
  const key = histKey();
  if (key === lastNavKey) return;
  lastNavKey = key;
  const st = history.state as HistState | null;
  if (st !== null && typeof st.s === "number") {
    if (st.w !== undefined && st.col !== undefined && st.d !== undefined) {
      void restoreLayout(st);
      return;
    }
    if (st.t !== undefined) {
      leaveReading(st.t);
      return;
    }
  }
  // Legacy hash entries (no snapshot — e.g. a link pasted mid-session):
  // open as before, then enrich the entry so back and forward restore.
  const wm = /^#w(\d+)$/.exec(location.hash);
  const tm = /^#t(\d+)$/.exec(location.hash);
  if (wm) {
    const w = Number(wm[1]);
    const d: [number, number, number] = [stackA.length, stackB.length, stackC.length];
    void openWork(w, "A", false).then(() => {
      if (histKey() !== key) return;
      const enriched: HistState = { s: ++navSeq, w, col: "a", d };
      history.replaceState(enriched, "", `#w${w}`);
      lastNavKey = `s${enriched.s}`;
    });
  } else {
    leaveReading(tm ? Number(tm[1]) : null);
  }
}

/** Leave the reading surface — a trail view or home. Back must close
 *  the panes, not just re-render the sidebar. An active edit is
 *  canceled (with release) exactly as any other navigation does. */
function leaveReading(tid: number | null): void {
  if (editing) {
    void editor?.cancel(editing.workId).finally(() => render());
    editor = null;
    editing = null;
  }
  openTrailId = tid;
  stackA = [];
  stackB = [];
  stackC = [];
  activeLink = null;
  render();
}

/** Restore the layout a history entry describes: every column
 *  truncated to its pre-open depth, then the entry's work back on
 *  top of its column. Back from a follow closes the far column;
 *  forward reopens it — the whole spread, not just the hash. */
async function restoreLayout(st: HistState): Promise<void> {
  if (!client || st.w === undefined || st.col === undefined || st.d === undefined) return;
  const my = ++navToken;
  if (editing) {
    await editor?.cancel(editing.workId);
    editor = null;
    editing = null;
    if (navToken !== my) return;
  }
  const ci = COLS.indexOf(st.col);
  if (ci === -1) return;
  const stacks: Pane[][] = [stackA, stackB, stackC];
  const depth = [st.d[0], st.d[1], st.d[2]];
  depth[ci] += 1;
  for (let i = 0; i < stacks.length; i++) {
    if (stacks[i].length > depth[i]) stacks[i].length = depth[i];
  }
  const colStack = stacks[ci];
  if (colStack[0]?.workId === st.w) {
    // The common back: the layout already matches, only the far
    // columns needed truncating — no refetch, no flicker.
    activeLink = findLink(st.l ?? null);
    render();
    deckFocus(st.col);
    return;
  }
  // Forward (or a column that lost the work): reopen it.
  if (colStack.length > st.d[ci]) colStack.length = st.d[ci];
  let p: Pane;
  try {
    p = await fetchPane(client, st.w);
  } catch (e) {
    setStatus("could not reopen: " + String(e));
    return;
  }
  if (navToken !== my) return;
  appendToStack(st.col, p);
  activeLink = findLink(st.l ?? null);
  render();
  deckFocus(st.col);
}

/** A followed connection returns with its layout: find the link
 *  entry by id among everything currently open. */
function findLink(linkId: number | null): LinkEntryClassic | null {
  if (linkId === null) return null;
  for (const tag of COLS) {
    for (const p of stackAt(tag)) {
      const hit = p.links.find((l) => l.link_id === linkId);
      if (hit) return hit;
    }
  }
  return null;
}

window.onpopstate = onHashNav;
window.addEventListener("hashchange", onHashNav);

/** Every link shared between two columns — the Pyxi view: all
 *  connections drawn at once, passage to passage, across every
 *  pair of open pages. */
function sharedLinksBetween(x: Col, y: Col): LinkEntryClassic[] {
  const px = paneAt(x);
  const py = paneAt(y);
  if (!px || !py) return [];
  const inY = new Set(py.links.map((l) => l.link_id));
  return px.links.filter((l) => inY.has(l.link_id));
}

const COLUMN_PAIRS: Array<[Col, Col]> = [
  ["a", "b"],
  ["a", "c"],
  ["b", "c"],
];

function drawBeams(): void {
  const svg = document.getElementById("beams") as SVGSVGElement | null;
  const panes = document.getElementById("panes");
  if (!svg || !panes) return;
  if (deckMode()) { svg.innerHTML = ""; return; }
  const svgR = panes.getBoundingClientRect();
  svg.setAttribute("width", String(svgR.width));
  svg.setAttribute("height", String(svgR.height));

  const paper = document.body.classList.contains("paper");
  const ink = "#1d1a15";
  const lastLine = (el: HTMLElement): DOMRect => {
    const lines = el.getClientRects();
    return lines.length > 0 ? lines[lines.length - 1] : el.getBoundingClientRect();
  };
  const firstLine = (el: HTMLElement): DOMRect => {
    const lines = el.getClientRects();
    return lines.length > 0 ? lines[0] : el.getBoundingClientRect();
  };
  // A document-level end (the whole work is the far end — no passage,
  // no mark) still deserves a beam that visibly connects to the far
  // work. Land it at the top of that work's text — its first line —
  // rather than the pane's title bar: a line that arcs up and out of
  // the column to the chrome above the text reads as broken, not as
  // a connection.
  const textTop = (col: Col): DOMRect | null => {
    const pre = document.querySelector<HTMLElement>(`#scroll-${col} .stack-work-body pre`);
    if (!pre) return null;
    const r = pre.getBoundingClientRect();
    return { left: r.left, right: r.right, bottom: Math.min(r.top + 24, r.bottom) } as DOMRect;
  };

  let paths = "";
  // Every pair of open pages: connections drawn across all of them —
  // the 1972 figure's criss-crossing lines between parallel pages.
  for (const [x, y] of COLUMN_PAIRS) {
    for (const l of sharedLinksBetween(x, y)) {
      const markX = document.querySelector<HTMLElement>(`#scroll-${x} mark[data-link~="${l.link_id}"]`);
      const markY = document.querySelector<HTMLElement>(`#scroll-${y} mark[data-link~="${l.link_id}"]`);
      if (!markX && !markY) continue;
      const headX = document.querySelector<HTMLElement>(`#pane-${x} .stack-work-head`);
      const headY = document.querySelector<HTMLElement>(`#pane-${y} .stack-work-head`);
      if (!headX || !headY) continue;
      const rx = markX ? lastLine(markX) : (textTop(x) ?? headX.getBoundingClientRect());
      const ry = markY ? firstLine(markY) : (textTop(y) ?? headY.getBoundingClientRect());
      const x1 = rx.right - svgR.left;
      const y1 = rx.bottom - 1 - svgR.top;
      const x2 = ry.left - svgR.left;
      const y2 = ry.bottom - 1 - svgR.top;
      const active = activeLink?.link_id === l.link_id;
      const t = typeOf(l);
      const d = paper
        ? `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`
        : `M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}`;
      const stroke = paper ? ink : t.color;
      const width = active ? (paper ? 1.2 : 1.6) : paper ? 0.8 : 1.1;
      const opacity = active ? (paper ? 0.95 : 0.85) : paper ? 0.6 : 0.4;
      paths += `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}"${paper ? "" : ' stroke-dasharray="5 4"'} opacity="${opacity}">${!paper && active ? '<animate attributeName="stroke-dashoffset" from="18" to="0" dur="1.2s" repeatCount="indefinite"/>' : ""}</path>`;
      // Beam-as-object: an invisible wide twin makes the line itself
      // clickable (pointer-events: stroke on the hit path only).
      paths += `<path class="beam-hit" d="${d}" fill="none" stroke="#000" stroke-opacity="0" stroke-width="12" data-link="${l.link_id}"/>`;

      // The bead: annotations mark the line itself
      const notes = annotationsOf(l.link_id);
      if (notes.length > 0) {
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        paths += `<circle class="beam-bead" cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="5" fill="${stroke}" stroke="var(--paper)" stroke-width="2" data-link="${l.link_id}" title="${notes.length} annotation${notes.length > 1 ? "s" : ""} — click the line to read"/>`;
      }
    }
  }
  svg.innerHTML = paths;
}

let beamObserver: ResizeObserver | null = null;

/** Text nodes of a pane body, excluding in-flow UI chrome — the window
 *  tabs and the gathered-passage chips: their labels are interface, not
 *  work text — counting them would skew every offset that comes after
 *  either. */
function textNodesOf(pre: HTMLElement): Text[] {
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.parentElement?.closest(".tbox-tab, .ord")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

/** Transclusion identity boxes — the Nelson mark: a passage that is
 *  the same content as a passage elsewhere gets a box (not an
 *  underline: underlines are links; boxes are identity). Drawn as an
 *  overlay so text segmentation never changes. */
function drawTBoxes(tag: Col): void {
  const pane = paneAt(tag);
  const layer = document.getElementById(`tboxes-${tag}`);
  const scroll = document.getElementById(`scroll-${tag}`);
  const pre = document.querySelector<HTMLElement>(`#scroll-${tag} pre`);
  if (!layer || !scroll || !pre || !pane?.inline || pane.inline.spanRanges.length === 0) {
    if (layer) layer.innerHTML = "";
    return;
  }
  const layerR = layer.getBoundingClientRect();
  const scrollR = scroll.getBoundingClientRect();
  const nodes = textNodesOf(pre);
  let html = "";
  for (const sp of pane.inline.spanRanges) {
    const start = Math.max(0, Math.min(sp.flat_start ?? sp.char_start, pane.text.length));
    const end = Math.max(start, Math.min(sp.flat_end ?? sp.char_end, pane.text.length));
    if (end === start) continue;
    const range = document.createRange();
    let pos = 0;
    let anchored = false;
    for (const node of nodes) {
      if (!anchored && pos + node.length > start) {
        range.setStart(node, start - pos);
        anchored = true;
      }
      if (anchored && pos + node.length >= end) {
        range.setEnd(node, end - pos);
        break;
      }
      pos += node.length;
    }
    if (!range.collapsed) {
      const title = pane.inline.sourceTitles[String(sp.source_work_id)] ?? `work ${sp.source_work_id.toString(16)}`;
      for (const rect of range.getClientRects()) {
        const x = rect.left - layerR.left;
        const y = rect.top - layerR.top;
        html += `<div class="tbox" style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;width:${rect.width.toFixed(1)}px;height:${rect.height.toFixed(1)}px" title="same content — live window onto: ${esc(title)}"></div>`;
      }
    }
  }
  void scrollR;
  layer.innerHTML = html;
}

function drawAllTBoxes(): void {
  drawTBoxes("a");
  drawTBoxes("b");
  drawTBoxes("c");
}

/** The lens: hover a passage and the margin answers "who wrote
 *  this?" — author name and cryptographic validity, fading in as
 *  marginalia. The resting page stays clean; disclosure on demand
 *  is the idiom. */
async function stepStack(tag: Col): Promise<void> {
  const pane = paneAt(tag);
  if (!client || !pane || !pane.revisionCount || pane.revisionCount < 2) return;

  const current = stackRev[tag] ?? null;
  if (current === null) {
    // step back to the previous revision
    const rev = Math.max(0, pane.revisionCount - 2); // previous revision
    const text = await stackText(pane.workId, rev);
    stackRev[tag] = rev;
    setPane(tag, { ...pane, _stackOldText: text });
    render();
  } else {
    // return to present
    stackRev[tag] = null;
    const fresh = await fetchPane(client, pane.workId);
    setPane(tag, fresh);
    render();
  }
}

/** Annotations of a link: other links whose ends carry
 *  kind="link_attachment" pointing at this link's id. */
function annotationsOf(targetLinkId: number): LinkEntryClassic[] {
  const all = [paneAt('a'), paneAt('b'), paneAt('c')].flatMap((p) => (p ? p.links : []));
  return all.filter((l) => {
    const refs = [...(l.end_sets ?? []).flatMap(([, rs]) => rs)];
    return refs.some((r) => r.kind === "link_attachment" && r.link_attachment === targetLinkId);
  });
}

function wireStacks(): void {
  // collapsed depth: clicking the one-line row expands that work
  document.querySelectorAll<HTMLElement>(".stack-work[data-stack-expand]").forEach((w) => {
    w.addEventListener("click", (ev) => {
      if ((ev.target as HTMLElement).closest(".win-tools")) return;
      expandedStack.add(w.dataset.stackExpand!);
      render();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-stack-collapse]").forEach((b) => {
    b.addEventListener("click", () => {
      expandedStack.delete(b.dataset.stackCollapse!);
      render();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-stack-pane]").forEach((b) => {
    const action = b.dataset.stackPane;
    if (b.classList.contains("stack-handle")) {
      b.addEventListener("click", () => void stepStack((action ?? "a") as Col));
    } else if (b.classList.contains("stack-now")) {
      b.addEventListener("click", () => void stepStack((action ?? "a") as Col));
    }
  });
}

function wireLens(tag: Col): void {
  const scroll = document.getElementById(`scroll-${tag}`);
  const pane = paneAt(tag);
  if (!scroll || !pane?.attribution || pane.attribution.length === 0) return;
  // The lens exists to tell authors APART. When no span carries a
  // name — a single anonymous author over the whole work, the usual
  // case for seeded and self-made docs — every hover would say the
  // same thing and mean nothing. Better no lens than a nag.
  const anyNamed = pane.attribution.some((sp) => (sp.author_display_name ?? "").trim() !== "");
  if (!anyNamed) return;
  // The lens is a hover tool. On a touch screen a tap synthesizes
  // mousemove, which would spawn the note under the finger — and its
  // box then eats the very next swipe (the "first scroll is dead"
  // freeze). Coarse pointers get no lens at all.
  if (!window.matchMedia("(pointer: fine)").matches) return;

  let note: HTMLDivElement | null = null;
  let hideTimer: number | null = null;

  const removeNote = () => {
    if (note) {
      note.remove();
      note = null;
    }
  };

  scroll.addEventListener("mousemove", (ev: MouseEvent) => {
    if (hideTimer !== null) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(removeNote, 1200);

    // caret position from mouse — the char offset under the cursor
    const caret = (document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    });
    let offset = -1;
    if (caret.caretRangeFromPoint) {
      const r = caret.caretRangeFromPoint(ev.clientX, ev.clientY);
      if (r && r.startContainer.nodeType === Node.TEXT_NODE) {
        const pre = scroll.querySelector("pre");
        if (pre) {
          const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
          let pos = 0;
          while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            if (node === r.startContainer) {
              offset = pos + r.startOffset;
              break;
            }
            pos += node.length;
          }
        }
      }
    }
    if (offset < 0) return;

    // the most specific span containing this offset (smallest)
    let best: AttributionSpan | null = null;
    for (const sp of pane.attribution ?? []) {
      if (offset >= sp.start && offset < sp.end) {
        if (!best || sp.end - sp.start < best.end - best.start) best = sp;
      }
    }
    if (!best) {
      removeNote();
      return;
    }

    const author = (best.author_display_name ?? "").trim() || "unnamed author";
    const state = best.verification_state ?? (best.signature_valid ? "verified" : "unsigned");
    const mark = state === "verified" ? "✓" : state === "author_maintained" ? "◐" : "?";

    if (!note) {
      note = document.createElement("div");
      note.className = "lens-note";
      scroll.appendChild(note);
    }
    note.textContent = `${mark} ${author}`;
    note.title = `author: ${author}\nstate: ${state}`;
    const scrollR = scroll.getBoundingClientRect();
    note.style.left = `${scrollR.width - note.offsetWidth - 12}px`;
    note.style.top = `${ev.clientY - scrollR.top + scroll.scrollTop - 24}px`;
  });

  scroll.addEventListener("mouseleave", removeNote);
}

function wireAllLenses(): void {
  wireLens("a");
  wireLens("b");
  wireLens("c");
}

/** Find-the-term: translucent marker over every occurrence of the
 *  live search query in each open page. Drawn as an overlay (like
 *  the identity boxes) so text segmentation never changes. */
function drawSearchHl(tag: Col): void {
  const pane = paneAt(tag);
  const layer = document.getElementById(`searchhl-${tag}`);
  const pre = document.querySelector<HTMLElement>(`#scroll-${tag} pre`);
  if (!layer || !pre || !pane || !searchQuery) {
    if (layer) layer.innerHTML = "";
    return;
  }
  const layerR = layer.getBoundingClientRect();
  const hay = pane.text.toLowerCase();
  const needle = searchQuery.toLowerCase();
  const hits: number[] = [];
  let at = hay.indexOf(needle);
  while (at !== -1 && hits.length < 50) {
    hits.push(at);
    at = hay.indexOf(needle, at + needle.length);
  }
  if (hits.length === 0) {
    layer.innerHTML = "";
    return;
  }
  const nodes = textNodesOf(pre);
  let html = "";
  for (const h of hits) {
    const range = document.createRange();
    let pos = 0;
    let anchored = false;
    for (const node of nodes) {
      if (!anchored && pos + node.length > h) {
        range.setStart(node, h - pos);
        anchored = true;
      }
      if (anchored && pos + node.length >= h + needle.length) {
        range.setEnd(node, h + needle.length - pos);
        break;
      }
      pos += node.length;
    }
    if (!range.collapsed) {
      for (const rect of range.getClientRects()) {
        html += `<div class="searchhl" style="left:${(rect.left - layerR.left).toFixed(1)}px;top:${(rect.top - layerR.top).toFixed(1)}px;width:${rect.width.toFixed(1)}px;height:${rect.height.toFixed(1)}px"></div>`;
      }
    }
  }
  layer.innerHTML = html;
}

function drawAllSearchHl(): void {
  drawSearchHl("a");
  drawSearchHl("b");
  drawSearchHl("c");
}

/** The held passage stays visibly held. The browser allows one
 *  selection, but the reader is joining TWO passages — so while
 *  a connection is in progress, a dashed box marks the origin
 *  (and the far end, once chosen) independently of selections. */
function drawHeldHl(tag: Col): void {
  const pane = paneAt(tag);
  const layer = document.getElementById(`heldhl-${tag}`);
  if (!layer) return;
  let held: { start: number; end: number; label: string; excerpt: string } | null = null;
  if (draft && pane) {
    if (draft.stage === "origin" && draft.from === tag) {
      held = { start: draft.start, end: draft.end, label: "held", excerpt: draft.excerpt };
    } else if (draft.stage === "far") {
      if (draft.from === tag) held = { start: draft.start, end: draft.end, label: "held", excerpt: draft.excerpt };
      else if (pane.workId === draft.farWork && draft.farRef && draft.farRef.end > draft.farRef.start) {
        held = { start: draft.farRef.start, end: draft.farRef.end, label: "far end", excerpt: draft.farRef.excerpt };
      }
    }
  }
  const pre = document.querySelector<HTMLElement>(`#scroll-${tag} pre`);
  if (!held || !pane || !pre || held.end <= held.start || pane.text.slice(held.start, held.end) !== held.excerpt) {
    layer.innerHTML = "";
    return;
  }
  const layerR = layer.getBoundingClientRect();
  const nodes = textNodesOf(pre);
  const range = document.createRange();
  let pos = 0;
  let anchored = false;
  for (const node of nodes) {
    if (!anchored && pos + node.length > held.start) {
      range.setStart(node, held.start - pos);
      anchored = true;
    }
    if (anchored && pos + node.length >= held.end) {
      range.setEnd(node, held.end - pos);
      break;
    }
    pos += node.length;
  }
  if (range.collapsed) {
    layer.innerHTML = "";
    return;
  }
  const rects = range.getClientRects();
  let html = "";
  let first = true;
  for (const rect of rects) {
    const left = (rect.left - layerR.left).toFixed(1);
    const top = (rect.top - layerR.top).toFixed(1);
    html += `<div class="heldhl" style="left:${left}px;top:${top}px;width:${rect.width.toFixed(1)}px;height:${rect.height.toFixed(1)}px"></div>`;
    if (first) {
      html += `<div class="heldhl-label" style="left:${left}px;top:${Math.max(0, rect.top - layerR.top - 14).toFixed(1)}px">${held.label}</div>`;
      first = false;
    }
  }
  layer.innerHTML = html;
}

function drawAllHeldHl(): void {
  drawHeldHl("a");
  drawHeldHl("b");
  drawHeldHl("c");
}

function observeBeams(): void {
  beamObserver?.disconnect();
  const sa = document.getElementById("scroll-a");
  const sb = document.getElementById("scroll-b");
  const sc = document.getElementById("scroll-c");
  if (!sa || !sb) return;
  const redraw = () => {
    drawBeams();
    drawAllTBoxes();
    drawAllSearchHl();
    drawAllHeldHl();
  };
  // Identity boxes and search highlights ride inside the scroller —
  // they move with the text, so only the beams (drawn between columns
  // in viewport coordinates) need to chase a scroll.
  const onScroll = () => { drawBeams(); };
  sa.addEventListener("scroll", onScroll, { passive: true });
  sb.addEventListener("scroll", onScroll, { passive: true });
  sc?.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", redraw);
  beamObserver = new ResizeObserver(redraw);
  beamObserver.observe(sa);
  beamObserver.observe(sb);
}

window.addEventListener("keydown", (e) => {
  const inField = (document.activeElement as HTMLElement | null)?.closest?.("input, textarea");
  // ⌘Z/ctrl+Z takes back the last committed connection or gather.
  // While writing, the editor's own text undo keeps the key.
  if ((e.metaKey || e.ctrlKey) && (e.key === "z" || e.key === "Z")) {
    if (inField || editing) return;
    e.preventDefault();
    void undoLast();
    return;
  }
  if (e.key === "Escape" && draft && !editing) {
    cancelDraft();
    return;
  }
  if (inField || editing || draft || !client || stackA.length === 0 || mode !== "panes") return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  if (e.key === "ArrowRight") {
    // cycle focus through the open pages: a → b → c → c
    if (focusPane === "a" && stackAt("b").length > 0) focusPane = "b";
    else if (focusPane === "b" && stackAt("c").length > 0) focusPane = "c";
    render();
  } else if (e.key === "ArrowLeft") {
    if (focusPane === "c" && stackAt("b").length > 0) focusPane = "b";
    else focusPane = "a";
    render();
  } else if (e.key === "Enter") {
    e.preventDefault();
    void startEditing(focusPane);
  }
});

// The identity tab is the window's other side: clicking it opens
// the source work beside, so the reader can stand in both places.
document.addEventListener("click", (e) => {
  const tab = (e.target as HTMLElement | null)?.closest?.(".tbox-tab");
  if (!(tab instanceof HTMLElement) || !client) return;
  const src = Number(tab.dataset.src);
  if (Number.isFinite(src)) openBeside(src).catch((e) => setStatus((e as Error).message));
});

// Pre-click preview: delegated at the document so re-renders
// never unwire it. Hovering shows what the click will do; any
// click, scroll, or departure hides it again.
document.addEventListener("mouseover", (ev) => {
  const el = (ev.target as HTMLElement | null)?.closest?.("mark[data-link], a.conn") as HTMLElement | null;
  if (!el || el === hoverPreviewEl || !el.isConnected) return;
  showHoverPreview(el);
});
document.addEventListener("mouseout", (ev) => {
  if (!hoverPreviewEl) return;
  const to = ev.relatedTarget as Node | null;
  if (to && hoverPreviewEl.contains(to)) return;
  hideHoverPreview();
});
// Approaching a freshly landed row retires its arrival mark — seen
// is seen. Delegated at the document so re-renders never unwire it.
document.addEventListener("pointerover", (ev) => {
  const row = (ev.target as HTMLElement | null)?.closest?.(".stack-work[data-arrival]") as HTMLElement | null;
  if (!row || !row.dataset.arrival) return;
  freshArrivals.delete(row.dataset.arrival);
  row.classList.remove("arrived");
  delete row.dataset.arrival;
});
document.addEventListener("click", hideHoverPreview, true);
window.addEventListener("scroll", () => { hideHoverPreview(); hideSelConnect(); }, true);
document.addEventListener("mousedown", (ev) => {
  if ((ev.target as HTMLElement | null)?.closest?.("#sel-connect, #sel-connect-pair")) return;
  hideSelConnect();
}, true);

// The column-contents list closes on any click outside it.
document.addEventListener("click", (ev) => {
  if (openStackList === null) return;
  const t = ev.target as HTMLElement | null;
  if (t?.closest?.(".stack-list, [data-stack-list]")) return;
  openStackList = null;
  render();
});

render();
// Learn the edit policy at boot too, so the gate states the server's
// real posture before the visitor connects (connect() refetches).
fetch("/health")
  .then((h) => h.json())
  .then((j) => {
    editPolicy = j?.edit_policy ?? null;
    if (!client) render();
  })
  .catch(() => {});
