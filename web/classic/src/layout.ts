/** The saved reading layout: which works stand in which columns
 *  (index 0 = the top of the stack), and which stacked works are
 *  expanded. The slot is the client's only persistent state, and it
 *  is pointer-state — ids, no content; the server's chunk store
 *  holds the docuverse itself, which is why restore can reconcile
 *  instead of migrate.
 *
 *  Every rule here belongs to a tolerant reader: whatever an older
 *  build, another origin, or a corrupted slot wrote down, the answer
 *  is a well-formed layout or nothing — never a crash, never a
 *  phantom entry. And a stack is a set: a work listed twice is kept
 *  once, and the healed arrangement is what the next render writes
 *  back to the slot.
 */

export type ColTag = "a" | "b" | "c";

export interface SavedLayout {
  cols: { a: number[]; b: number[]; c: number[] };
  expanded: string[];
  /** FR-172 §5: the staging, not just the cast — each column's
   *  scroll offset at save time, so a restored arrangement replays
   *  the reader's place in it, not just its membership. The DOM has
   *  one scroller per column, so seats are per column (never per
   *  work). Optional by design: slots and spreads written by older
   *  builds carry no seats, and junk heals to "top of every
   *  column" — absence and zero mean the same honest thing. */
  seats?: { a?: number; b?: number; c?: number };
}

/** Parse whatever the slot holds into a layout, or null. Wrong
 *  shapes, partial shapes, and non-numeric ids degrade to empty
 *  columns — the boot never throws on bad localStorage. */
export function parseSavedLayout(raw: unknown): SavedLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!r.cols || typeof r.cols !== "object") return null;
  const cols = r.cols as Record<string, unknown>;
  const column = (key: string): number[] =>
    Array.isArray(cols[key])
      ? cols[key].filter((n): n is number => typeof n === "number")
      : [];
  const seatsRaw = r.seats && typeof r.seats === "object" && !Array.isArray(r.seats)
    ? r.seats as Record<string, unknown>
    : null;
  const seat = (key: string): number | undefined => {
    const v = seatsRaw?.[key];
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
  };
  const seats = { a: seat("a"), b: seat("b"), c: seat("c") };
  // Omit seats entirely when nothing valid came back: an older slot
  // parses unchanged (toEqual in the tests pins this), and "no
  // seats" is indistinguishable from "seats: all top".
  const hasSeats = seats.a !== undefined || seats.b !== undefined || seats.c !== undefined;
  return {
    cols: { a: column("a"), b: column("b"), c: column("c") },
    expanded: Array.isArray(r.expanded)
      ? r.expanded.filter((e): e is string => typeof e === "string")
      : [],
    ...(hasSeats ? { seats } : {}),
  };
}

/** A stack is a set: the ids for one column, a work listed twice
 *  (a slot written by an older build, or corrupted) kept once, in
 *  first-seen order. */
export function columnIds(saved: SavedLayout, tag: ColTag): number[] {
  return [...new Set(saved.cols[tag])];
}

/** Expanded keys survive only for works that actually came back —
 *  a key whose work is gone from the server must not linger in the
 *  healed slot. */
export function keptExpandedKeys(saved: SavedLayout, tag: ColTag, workIds: number[]): string[] {
  const keys: string[] = [];
  for (const id of workIds) {
    const key = `${tag}:${id}`;
    if (saved.expanded.includes(key)) keys.push(key);
  }
  return keys;
}
