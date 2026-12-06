/** Identity, visible wherever a thing is shown; labels are decoration.
 *
 *  The naming rules of the classic client, as pure functions — no
 *  DOM, no state — so they are unit-testable apart from the rendering
 *  shell that consumes them. The rules exist because labels collide:
 *  two works can share a first line, a title can be empty, and a
 *  near-twin pair of untitled works once read as "duplicates" until
 *  an archaeology expedition recovered the one fact that cannot
 *  collide — the id.
 */

/** A row of the docuverse listing (REST /api/public/works). The wire
 *  sends work ids as hex strings; a title derives from each work's
 *  first line at save time, so it is empty until the work has
 *  content. */
export interface WorkListing {
  work_id: string;
  title: string;
  char_count?: number;
  revision?: number;
}

/** One id encoding everywhere. The wire speaks hex, the URL hash
 *  speaks decimal (#w1036) — the screen speaks what the URL speaks,
 *  or the same work wears two names ("work 411" and "work 1041"
 *  were the same work). */
export function decimalWorkId(hex: string): number {
  return parseInt(hex, 16);
}

/** The label an untitled work falls back to: the first line of its
 *  text, trimmed, capped at 72 chars — or "work N" when there is
 *  nothing to show. Distinct by id, so never a collision. */
export function firstLine(text: string, workId: number): string {
  const l = text.split("\n")[0].slice(0, 72).trim();
  return l || `work ${workId}`;
}

/** The label a work carries in a column: the listing's title when it
 *  has one — seeded works carry curated titles, a saved work's title
 *  derives from its first line — else the first line of its resolved
 *  text. The sidebar shows the same title, so one work has one name
 *  everywhere. */
export function paneTitleFor(listing: WorkListing[], workId: number, text: string): string {
  const listed = listing.find((w) => decimalWorkId(w.work_id) === workId)?.title;
  return (listed && listed.trim()) || firstLine(text, workId);
}

/** The sidebar row's label — the same fallback chain as the column,
 *  in the same decimal encoding. It used to print the raw hex
 *  ("work 411" for work 1041): one work, two names. */
export function libraryLabel(w: WorkListing): string {
  return (w.title && w.title.trim()) || `work ${decimalWorkId(w.work_id)}`;
}

/** The identity chip: the work's id riding the label it guarantees.
 *  Near-twin labels become tellable apart by construction — the chip
 *  is the one thing about a work that cannot collide with another
 *  work's. */
export function workIdChip(workId: number): string {
  return `<span class="work-id" title="work ${workId} — the id is unique; labels are not">#${workId}</span>`;
}

/** The one-line caption a collapsed stack row carries: the fragment
 *  that pulled the work into its column — a followed passage, a
 *  search snippet — flattened to a single line. Positions are plain
 *  text offsets, as the works store them; a span outside the text
 *  carries no caption (honesty over guessing). */
export function captionExcerpt(text: string, start: number | undefined, end: number | undefined): string {
  if (start === undefined || start < 0 || start >= text.length) return "";
  const e = Math.min(end ?? start, text.length);
  if (e <= start) return "";
  return text.slice(start, e).replace(/\s+/g, " ").trim();
}
