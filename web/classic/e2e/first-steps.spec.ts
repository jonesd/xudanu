import { test, expect } from "@playwright/test";
import { connect, makeWorks, openHash, activeTitle, selectSpan } from "./helpers";

/** FR-172 phase 1 — the surfaced affordances, pinned as behavior.
 * These run against the demo corpus WITHOUT the First Steps seeds
 * (the seeds have their own corpus-agnostic probe); each test grows
 * its own scratch works, so nothing here depends on ids or titles
 * the seeder owns. */

test.describe("FR-172 — spread seats (§5: the staging, not just the cast)", () => {
  test("a spread saves and restores each column's reading place", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    // Tall works, so the columns genuinely scroll: 60 numbered lines.
    // A passage-to-passage connection between them, because the
    // follow is the one honest way column B gets its first work —
    // focus cannot steer to an empty column, by design.
    const LINE = "line 1 of the tall work grown for seat staging";
    const tall = (name: string) =>
      `${name}.\n` + Array.from({ length: 60 }, (_, i) => `line ${i + 1} of the tall work grown for seat staging`).join("\n");
    const tallA = tall("SEAT WORK A");
    const tallB = tall("SEAT WORK B");
    const sA = [tallA.indexOf(LINE), tallA.indexOf(LINE) + LINE.length];
    const sB = [tallB.indexOf(LINE), tallB.indexOf(LINE) + LINE.length];
    const w = await makeWorks(
      page,
      { text: tallA },
      { text: tallB },
      { excerpt: LINE, start: sA[0], end: sA[1], far: { excerpt: LINE, start: sB[0], end: sB[1] } },
    );

    await openHash(page, w.a);
    await expect(activeTitle(page, "a")).toContainText("SEAT WORK A");
    await page.locator("#scroll-a mark[data-link]").first().click();
    await expect(activeTitle(page, "b")).toContainText("SEAT WORK B");

    // Distinct reading places, clamped by the browser to what the
    // columns can actually hold — the saved seat is whatever the
    // reader truly sat at, which is what restore must replay.
    const scrolled = await page.evaluate(() => {
      const a = document.getElementById("scroll-a")!;
      const b = document.getElementById("scroll-b")!;
      a.scrollTo({ top: 100000 });
      b.scrollTo({ top: 100000 });
      return { a: Math.round(a.scrollTop), b: Math.round(b.scrollTop) };
    });
    expect(scrolled.a).toBeGreaterThan(100);
    expect(scrolled.b).toBeGreaterThan(100);

    // Keep it.
    await page.locator("#spread-name").fill("seats");
    await page.locator("#spread-save").click();
    await expect(page.locator("#head-status")).toContainText("spread saved — seats");

    // Disturb: close column B's only work, scroll column A away.
    await page.click('[data-close-pane="b"][data-close-idx="0"]');
    await expect(page.locator("#pane-b .stack-work")).toHaveCount(0);
    await page.evaluate(() => {
      document.getElementById("scroll-a")!.scrollTo({ top: 0 });
    });
    expect(await page.evaluate(() => document.getElementById("scroll-a")!.scrollTop)).toBe(0);

    // Summon it back: membership, order, AND the reading places.
    await page.locator('a[data-spread="seats"]').click();
    await expect(page.locator("#head-status")).toContainText("spread restored — seats");
    await expect(activeTitle(page, "a")).toContainText("SEAT WORK A");
    await expect(activeTitle(page, "b")).toContainText("SEAT WORK B");
    await expect
      .poll(() => page.evaluate(() => Math.round(document.getElementById("scroll-a")!.scrollTop)))
      .toBe(scrolled.a);
    await expect
      .poll(() => page.evaluate(() => Math.round(document.getElementById("scroll-b")!.scrollTop)))
      .toBe(scrolled.b);
  });

  test("a spread with junk seat entries still restores — healed to top", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    const w = await makeWorks(
      page,
      { text: "JUNK SEAT ONE.\nthe first work" },
      { text: "JUNK SEAT TWO.\nthe second work" },
    );
    await openHash(page, w.a);
    await expect(activeTitle(page, "a")).toContainText("JUNK SEAT ONE");

    await page.locator("#spread-name").fill("junky");
    await page.locator("#spread-save").click();
    await expect(page.locator("#head-status")).toContainText("spread saved — junky");

    // Corrupt the seats the way no honest build ever would: strings,
    // negatives, an array. The tolerant reader turns all of it into
    // "top of every column" — never a crash, never a phantom offset.
    await page.evaluate(() => {
      const map = JSON.parse(localStorage.getItem("xudanu_classic_spreads") ?? "{}");
      map.junky.seats = { a: "garbage", b: -5, c: [1, 2, 3] };
      localStorage.setItem("xudanu_classic_spreads", JSON.stringify(map));
    });

    // Disturb until the arrangement is gone, then restore.
    await page.click('[data-close-pane="a"][data-close-idx="0"]');
    await page.locator('a[data-spread="junky"]').click();
    await expect(page.locator("#head-status")).toContainText("spread restored — junky");
    await expect(activeTitle(page, "a")).toContainText("JUNK SEAT ONE");
    expect(await page.evaluate(() => document.getElementById("scroll-a")!.scrollTop)).toBe(0);
  });
});

test.describe("FR-172 — the one-time save prompt (§4.3)", () => {
  test("fires when a second column fills, and never twice", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    const A_TEXT = "PROMPT WORK A.\nthe first work stands in the first column";
    const B_TEXT = "PROMPT WORK B.\nthe second work fills the second column";
    const sA = [A_TEXT.indexOf("first work stands"), A_TEXT.indexOf("first work stands") + 13];
    const sB = [B_TEXT.indexOf("second work fills"), B_TEXT.indexOf("second work fills") + 17];
    const w = await makeWorks(
      page,
      { text: A_TEXT },
      { text: B_TEXT },
      { excerpt: "first work stands", start: sA[0], end: sA[1], far: { excerpt: "second work fills", start: sB[0], end: sB[1] } },
    );
    await openHash(page, w.a);
    await expect(activeTitle(page, "a")).toContainText("PROMPT WORK A");

    // Column B fills while column A stands — the gel moment. (The
    // follow is the one path that gives an empty column its first
    // work; focus cannot steer there.)
    await page.locator("#scroll-a mark[data-link]").first().click();
    await expect(activeTitle(page, "b")).toContainText("PROMPT WORK B");

    // Quiet and delayed (~1.5s), but it lands.
    await expect
      .poll(() => page.locator("#head-status").textContent(), { timeout: 5000 })
      .toContain("name it a spread");

    // A later arrival does not re-fire it: the idempotent follow
    // answers with "already open", and 1.8s on that status still
    // stands — a re-fired prompt would have clobbered it at +1.5s.
    await page.locator("#scroll-a mark[data-link]").first().click();
    await page.waitForTimeout(1800);
    const again = (await page.locator("#head-status").textContent()) ?? "";
    expect(again).not.toContain("name it a spread");
    expect(again).toContain("already open");
  });

  test("never fires once any spread is saved — the dismissal is the act", async ({ page }) => {
    // A door this reader has already kept a shape on: the prompt has
    // nothing left to say.
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.setItem("xudanu_classic_spreads", JSON.stringify({
        already: { cols: { a: [], b: [], c: [] }, expanded: [], at: 1 },
      }));
    });
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    const A_TEXT = "SAVED ALREADY A.\nfirst passage stands here";
    const B_TEXT = "SAVED ALREADY B.\nsecond passage stands here";
    const sA = [A_TEXT.indexOf("first passage stands"), A_TEXT.indexOf("first passage stands") + 21];
    const sB = [B_TEXT.indexOf("second passage stands"), B_TEXT.indexOf("second passage stands") + 22];
    const w = await makeWorks(
      page,
      { text: A_TEXT },
      { text: B_TEXT },
      { excerpt: "first passage stands", start: sA[0], end: sA[1], far: { excerpt: "second passage stands", start: sB[0], end: sB[1] } },
    );
    await openHash(page, w.a);
    await expect(activeTitle(page, "a")).toContainText("SAVED ALREADY A");
    await page.locator("#scroll-a mark[data-link]").first().click();
    await expect(activeTitle(page, "b")).toContainText("SAVED ALREADY B");
    await page.waitForTimeout(2200);
    expect(await page.locator("#head-status").textContent()).not.toContain("name it a spread");
  });
});

test.describe("FR-172 — the gather context line (§4.3: taught until practiced)", () => {
  test("rides the gather panel's first appearances, retires at the first gather", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    const TEXT = "GATHER CONTEXT WORK.\nfirst passage lives here\nsecond passage also here\nthird line";
    const s1 = TEXT.indexOf("first passage");
    const s2 = TEXT.indexOf("second passage");
    const w = await makeWorks(
      page,
      { text: TEXT },
      { text: "far end for the gather context demo" },
      { excerpt: "first passage", start: s1, end: s1 + 13 },
    );
    await openHash(page, w.a);
    await expect(activeTitle(page, "a")).toContainText("GATHER CONTEXT");

    // Hold the second passage: the gather panel appears WITH its one
    // line of context.
    await selectSpan(page, "#scroll-a-0", s2, s2 + 16);
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    await expect(page.locator(".gather-pick").first()).toBeVisible();
    await expect(page.locator("#gather-panel .gather-context")).toBeVisible();
    await expect(page.locator("#gather-panel .gather-context")).toContainText("several passages");

    // Practice: gather. The context line retires with the success.
    await page.locator(".gather-pick").first().click();
    await expect(page.locator("#head-status")).toContainText("gathered");

    // Hold a third passage (the last text node — its offsets shifted
    // with the ordinals the gather just added): the panel still
    // offers gather, but the line is gone.
    await page.evaluate(() => {
      const pre = document.querySelector("#scroll-a pre")!;
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
      let last: Text | null = null;
      while (walker.nextNode()) last = walker.currentNode as Text;
      const r = document.createRange();
      r.setStart(last!, 0);
      r.setEnd(last!, Math.min(10, last!.length));
      const s = window.getSelection();
      s?.removeAllRanges();
      s?.addRange(r);
    });
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    await expect(page.locator(".gather-pick").first()).toBeVisible();
    await expect(page.locator("#gather-panel .gather-context")).toHaveCount(0);
  });
});

test.describe("FR-172 — the glossary (§4.3: the room's words, in the shelf)", () => {
  test("collapsed between spreads and docuverse, opens to honest terms, survives re-renders", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");

    // Present, and collapsed by default — no front-loaded sheet.
    const glossary = page.locator("#glossary");
    await expect(glossary).toHaveCount(1);
    const isOpen = () => glossary.evaluate((el) => (el as HTMLDetailsElement).open);
    expect(await isOpen()).toBe(false);

    // One line above the docuverse list: after the spreads, before
    // the works — never buried below them.
    const at = await page.evaluate(() => {
      const kids = Array.from(document.getElementById("library")!.children);
      const h3s = kids.filter((k) => k.tagName === "H3");
      return {
        spreads: kids.indexOf(h3s[0]),
        glossary: kids.indexOf(document.getElementById("glossary")!),
        docuverse: kids.indexOf(h3s[1]),
      };
    });
    expect(at.spreads).toBeLessThan(at.glossary);
    expect(at.glossary).toBeLessThan(at.docuverse);

    // Opens to the terms, in the walk's order of meeting.
    await glossary.locator("summary").click();
    expect(await isOpen()).toBe(true);
    const terms = page.locator("#glossary .glossary-term");
    await expect(terms).toHaveCount(8);
    await expect(terms.first()).toContainText("beam");
    await expect(terms.last()).toContainText("end-set");

    // Honest bounds, pinned: the definitions say what things ARE.
    await expect(page.locator('#glossary [data-term="twin passage"]')).toContainText("↩");
    await expect(page.locator('#glossary [data-term="end-set"]')).toContainText("ordinal");
    await expect(page.locator('#glossary [data-term="spread"]')).toContainText("this browser");

    // A render (any work open rebuilds the whole tree) must not
    // collapse it under a reader consulting the words mid-read…
    await page.locator("#library a[data-work]").first().click();
    await page.waitForTimeout(700);
    expect(await isOpen()).toBe(true);
    // …and closing is remembered the same way.
    await page.locator("#glossary summary").click();
    expect(await isOpen()).toBe(false);
    await page.locator("#library a[data-work]").first().click();
    await page.waitForTimeout(700);
    expect(await isOpen()).toBe(false);
  });
});
