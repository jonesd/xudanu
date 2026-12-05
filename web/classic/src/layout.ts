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
  return {
    cols: { a: column("a"), b: column("b"), c: column("c") },
    expanded: Array.isArray(r.expanded)
      ? r.expanded.filter((e): e is string => typeof e === "string")
      : [],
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
