import { describe, expect, it } from "vitest";
import {
  type SavedLayout,
  columnIds,
  keptExpandedKeys,
  parseSavedLayout,
} from "./layout";

// The saved-layout slot, as contracts. The slot is the client's only
// persistent state, and it is read at every boot — so the reader is
// tolerant (bad localStorage can never crash the boot) and the stacks
// are sets (a work listed twice is kept once, and the healed
// arrangement is written back). The duplicate-entry regression that
// motivated all this is pinned here at the unit level; the e2e spec
// in e2e/spreads.spec.ts pins the same heal through the browser.

const WELL_FORMED: SavedLayout = {
  cols: { a: [1038, 1011], b: [1029], c: [] },
  expanded: ["a:1011"],
};

describe("parseSavedLayout — the tolerant reader", () => {
  it("passes a well-formed slot through", () => {
    expect(parseSavedLayout(WELL_FORMED)).toEqual(WELL_FORMED);
  });

  it("returns null for null, garbage, and non-objects", () => {
    expect(parseSavedLayout(null)).toBeNull();
    expect(parseSavedLayout(undefined)).toBeNull();
    expect(parseSavedLayout(42)).toBeNull();
    expect(parseSavedLayout("xudanu")).toBeNull();
    expect(parseSavedLayout([])).toBeNull();
  });

  it("returns null when cols is missing or not an object", () => {
    expect(parseSavedLayout({})).toBeNull();
    expect(parseSavedLayout({ expanded: [] })).toBeNull();
    expect(parseSavedLayout({ cols: 7 })).toBeNull();
  });

  it("degrades a non-array column to empty, keeps the others", () => {
    const parsed = parseSavedLayout({ cols: { a: [1011], b: "nope", c: null }, expanded: [] });
    expect(parsed).toEqual({ cols: { a: [1011], b: [], c: [] }, expanded: [] });
  });

  it("filters non-numeric ids out of a column", () => {
    const parsed = parseSavedLayout({ cols: { a: [1011, "1029", true, null, 1038] } });
    expect(parsed?.cols.a).toEqual([1011, 1038]);
  });

  it("degrades a non-array expanded to empty, filters non-strings", () => {
    expect(parseSavedLayout({ cols: { a: [1011] }, expanded: "a:1011" })?.expanded).toEqual([]);
    expect(parseSavedLayout({ cols: { a: [1011] }, expanded: ["a:1011", 7, null] })?.expanded).toEqual(["a:1011"]);
  });

  it("round-trips what JSON.parse produces from a saved slot", () => {
    const raw = JSON.parse(JSON.stringify(WELL_FORMED)) as unknown;
    expect(parseSavedLayout(raw)).toEqual(WELL_FORMED);
  });
});

describe("columnIds — a stack is a set", () => {
  it("keeps a work listed twice once (the duplicate-entry regression)", () => {
    // The slot d3508896 heals: the same work twice in one column.
    // No released writer can produce it, but the reader heals anyway.
    const saved: SavedLayout = { cols: { a: [1011, 1011], b: [], c: [] }, expanded: [] };
    expect(columnIds(saved, "a")).toEqual([1011]);
  });

  it("dedupes anywhere in the column, preserving first-seen order", () => {
    const saved: SavedLayout = { cols: { a: [1038, 1011, 1038, 1029, 1011], b: [], c: [] }, expanded: [] };
    expect(columnIds(saved, "a")).toEqual([1038, 1011, 1029]);
  });

  it("leaves an honest column alone", () => {
    expect(columnIds(WELL_FORMED, "a")).toEqual([1038, 1011]);
    expect(columnIds(WELL_FORMED, "b")).toEqual([1029]);
    expect(columnIds(WELL_FORMED, "c")).toEqual([]);
  });
});

describe("keptExpandedKeys — expanded only for what came back", () => {
  it("keeps the key of an expanded work that returned", () => {
    expect(keptExpandedKeys(WELL_FORMED, "a", [1038, 1011])).toEqual(["a:1011"]);
  });

  it("drops the key of a work gone from the server", () => {
    expect(keptExpandedKeys(WELL_FORMED, "a", [1038])).toEqual([]);
  });

  it("does not resurrect expansion for a key from another column", () => {
    expect(keptExpandedKeys(WELL_FORMED, "b", [1011])).toEqual([]);
  });

  it("returns nothing when the slot held no expansions", () => {
    const bare: SavedLayout = { cols: { a: [1011], b: [], c: [] }, expanded: [] };
    expect(keptExpandedKeys(bare, "a", [1011])).toEqual([]);
  });
});

describe("seats — the staging, not just the cast (FR-172 §5)", () => {
  it("parses per-column seats; junk, negative, and zero entries heal away", () => {
    const parsed = parseSavedLayout({ cols: { a: [1011], b: [1029] }, expanded: [], seats: { a: 640, b: "top", c: -12 } });
    // 0 and negative and non-numeric are all "top" — and top is the
    // absence of a seat, not a seat worth recording.
    expect(parsed?.seats).toEqual({ a: 640 });
  });

  it("omits seats entirely when the slot has none — an older slot parses unchanged", () => {
    const parsed = parseSavedLayout({ cols: { a: [1011] }, expanded: [] });
    expect(parsed).toEqual({ cols: { a: [1011], b: [], c: [] }, expanded: [] });
    expect(parsed?.seats).toBeUndefined();
  });

  it("a non-object seats field heals to no seats, columns intact", () => {
    expect(parseSavedLayout({ cols: { a: [1011] }, expanded: [], seats: 42 })?.seats).toBeUndefined();
    expect(parseSavedLayout({ cols: { a: [1011] }, expanded: [], seats: [640] })?.seats).toBeUndefined();
  });

  it("round-trips seats through JSON, as localStorage will write and read them", () => {
    const withSeats: SavedLayout = {
      cols: { a: [1011], b: [1029], c: [] },
      expanded: [],
      seats: { a: 640.7, b: 128 },
    };
    const parsed = parseSavedLayout(JSON.parse(JSON.stringify(withSeats)) as unknown);
    // whole pixels only — a seat is a scroll offset, not a fraction
    expect(parsed).toEqual({
      cols: { a: [1011], b: [1029], c: [] },
      expanded: [],
      seats: { a: 640, b: 128 },
    });
  });
});
