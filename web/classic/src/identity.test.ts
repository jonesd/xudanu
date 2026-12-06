import { describe, expect, it } from "vitest";
import {
  type WorkListing,
  captionExcerpt,
  decimalWorkId,
  firstLine,
  libraryLabel,
  paneTitleFor,
  workIdChip,
} from "./identity";

// The identity rules of the classic client, as contracts: labels
// collide (two works share a first line; a title can be empty), ids
// never do. These tests pin the fallback chain, the one-encoding
// rule, and the chip — the parts that made a pair of untitled works
// once read as "duplicates" until devtools recovered the ids.

// The production listing, miniaturized: a seeded work with a curated
// title, the two empty untitled works (the original near-twins), and
// a work whose title is whitespace (counts as absent).
const LISTING: WorkListing[] = [
  { work_id: "040d", title: "Gallery — Wing I · Room 1: The Spectrum Sentence" },
  { work_id: "0411", title: "" },
  { work_id: "0412", title: "   " },
];

describe("decimalWorkId — one id encoding everywhere", () => {
  it("decodes the wire's hex into the decimal the URL hash shows", () => {
    expect(decimalWorkId("040f")).toBe(1039);
    expect(decimalWorkId("0411")).toBe(1041);
  });

  it("agrees with the #wNNNN deep-link form", () => {
    for (const w of LISTING) {
      expect(`#w${decimalWorkId(w.work_id)}`).toMatch(/^#w\d+$/);
      expect(decimalWorkId(w.work_id)).toBeGreaterThan(1000);
    }
  });
});

describe("firstLine — the untitled work's fallback label", () => {
  it("takes the first line, trimmed, capped at 72 chars", () => {
    expect(firstLine("  TWIN LABEL.\nthe body", 1041)).toBe("TWIN LABEL.");
    const long = "x".repeat(90);
    expect(firstLine(long, 1041)).toHaveLength(72);
  });

  it("falls back to work N when there is nothing to show", () => {
    expect(firstLine("", 1041)).toBe("work 1041");
    expect(firstLine("   \nbody", 1042)).toBe("work 1042");
  });

  it("collides on identical non-empty first lines — by design, the chip's job", () => {
    // Labels are decoration: two distinct works sharing a first line
    // render the same label. Identity is the chip's job (see the
    // invariant tests below), and the id only enters the label when
    // there is nothing else to show.
    expect(firstLine("TWIN.", 1041)).toBe(firstLine("TWIN.", 1042));
    expect(firstLine("", 1041)).not.toBe(firstLine("", 1042));
  });
});

describe("paneTitleFor — title-first, first-line fallback", () => {
  it("shows the docuverse title when the work has one", () => {
    expect(paneTitleFor(LISTING, 1037, "Six kinds of connection share this one sentence")).toBe(
      "Gallery — Wing I · Room 1: The Spectrum Sentence",
    );
  });

  it("falls back to the first line when the title is empty or blank", () => {
    expect(paneTitleFor(LISTING, 1041, "TWIN LABEL.\nthe body")).toBe("TWIN LABEL.");
    expect(paneTitleFor(LISTING, 1042, "ANOTHER LINE.\nbody")).toBe("ANOTHER LINE.");
  });

  it("falls back when the work is missing from the listing entirely", () => {
    expect(paneTitleFor(LISTING, 1036, "Two documents, four disagreements.")).toBe(
      "Two documents, four disagreements.",
    );
  });

  it("never returns an empty label: no title, no text, still work N", () => {
    expect(paneTitleFor(LISTING, 1041, "")).toBe("work 1041");
  });
});

describe("libraryLabel — the sidebar agrees with the column", () => {
  it("uses the title when present", () => {
    expect(libraryLabel(LISTING[0])).toBe("Gallery — Wing I · Room 1: The Spectrum Sentence");
  });

  it("falls back to the same decimal the column chip shows — never the raw hex", () => {
    // The old bug: the sidebar printed "work 0411" while the column
    // said "work 1041" — one work under two names.
    expect(libraryLabel(LISTING[1])).toBe("work 1041");
    expect(libraryLabel(LISTING[2])).toBe("work 1042");
  });
});

describe("workIdChip — identity rides every label", () => {
  it("renders the id in decimal with its tooltip", () => {
    expect(workIdChip(1041)).toContain("#1041");
    expect(workIdChip(1041)).toContain('class="work-id"');
    expect(workIdChip(1041)).toContain("the id is unique; labels are not");
  });

  it("gives distinct works distinct chips", () => {
    expect(workIdChip(1041)).not.toBe(workIdChip(1042));
  });
});

describe("the invariant — two distinct works never render indistinguishable", () => {
  it("the original scare: two empty untitled works stay tellable apart", () => {
    // Works 1041 and 1042 as they stood in production: no title, no
    // text. Label alone distinguishes them (work N carries the id).
    const a = paneTitleFor(LISTING, 1041, "");
    const b = paneTitleFor(LISTING, 1042, "");
    expect(a).not.toBe(b);
  });

  it("identical first lines: the label may collide, the chip may not", () => {
    // Two distinct works sharing a first line render the same title —
    // the chip is what makes the column entries distinguishable.
    const a = paneTitleFor([], 1041, "TWIN LABEL.\nbody");
    const b = paneTitleFor([], 1042, "TWIN LABEL.\nbody");
    expect(a).toBe(b);
    expect(a + workIdChip(1041)).not.toBe(b + workIdChip(1042));
  });
});

describe("captionExcerpt — the fragment a collapsed row remembers", () => {
  it("slices the twin passage and flattens it to one line", () => {
    const t = "The First Echo.\nA literature of connection,\nvisible, traversable, and permanent — so it ran";
    expect(captionExcerpt(t, 16, t.length)).toBe("A literature of connection, visible, traversable, and permanent — so it ran");
  });

  it("clamps out-of-range ends instead of throwing", () => {
    expect(captionExcerpt("short passage", 6, 99)).toBe("passage");
    expect(captionExcerpt("short passage", 99, 120)).toBe("");
  });

  it("degenerate spans and missing positions carry no caption", () => {
    expect(captionExcerpt("text", 3, 3)).toBe("");
    expect(captionExcerpt("text", 3, 1)).toBe("");
    expect(captionExcerpt("text", -3, 5)).toBe("");
    expect(captionExcerpt("text", undefined, 3)).toBe("");
  });
});
