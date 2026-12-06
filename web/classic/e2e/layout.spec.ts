import { test, expect, type Page } from "@playwright/test";
import { openHash, connect, makeWorks, activeTitle, retireWorks } from "./helpers";

test.describe("the reading session survives a reload", () => {
  test("a reload brings back the columns: works, order, the stack below, and the far column", async ({ page }) => {
    await connect(page);
    const TEXT = "LAYOUT LOW WORK.\nthe lower work stands here";
    const s = TEXT.indexOf("lower work");
    const { a: low, b: far } = await makeWorks(
      page,
      { text: TEXT },
      { text: "LAYOUT FAR WORK.\nthe far end" },
      { excerpt: "lower work", start: s, end: s + 10 },
    );
    const { a: top } = await makeWorks(
      page,
      { text: "LAYOUT TOP WORK.\nthe top work" },
      { text: "LAYOUT SPARE.\nnever opened" },
    );

    // build the arrangement: low in column a, its connection followed
    // into column b, then top stacked over low
    await openHash(page, low);
    await expect(activeTitle(page, "a")).toContainText("LAYOUT LOW");
    await page.locator("#scroll-a-0 mark[data-link]").first().click();
    await expect(activeTitle(page, "b")).toContainText("LAYOUT FAR");
    await page.fill("#q", "LAYOUT TOP WORK");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(activeTitle(page, "a")).toContainText("LAYOUT TOP");

    // the low work collapsed below the top — expand it back
    await page.locator("#work-a-1 .stack-work-title").click();
    await expect(page.locator("#scroll-a-1")).toBeVisible();
    await expect(page.locator("#scroll-a-1 mark[data-link]")).toHaveCount(1);

    // the reload: the URL hash names the top work — the layout must
    // come back whole, not re-open the hash work on top of itself
    await page.reload();
    await connect(page);
    await expect(activeTitle(page, "a")).toContainText("LAYOUT TOP");
    await expect(page.locator("#pane-a .stack-work")).toHaveCount(2);
    await expect(page.locator("#scroll-a-1")).toBeVisible();
    await expect(page.locator("#scroll-a-1 mark[data-link]")).toHaveCount(1);
    await expect(activeTitle(page, "b")).toContainText("LAYOUT FAR");
    expect(await page.evaluate(() => localStorage.getItem("xudanu_classic_layout"))).toContain(String(low));
  });

  test("a deep link to a work outside the saved layout opens it on top of the restored columns", async ({ page }) => {
    await connect(page);
    const { a: one } = await makeWorks(
      page,
      { text: "LAYOUT DEEP ONE.\nthe standing work" },
      { text: "LAYOUT DEEP TWO.\nthe deep-linked work" },
    );
    const { a: two } = await makeWorks(
      page,
      { text: "LAYOUT DEEP TWO.\nthe deep-linked work" },
      { text: "LAYOUT DEEP SPARE.\nnever opened" },
    );
    await openHash(page, one);
    await expect(activeTitle(page, "a")).toContainText("LAYOUT DEEP ONE");

    // point the URL at the other work WITHOUT opening it — a link
    // someone shared. replaceState fires no hashchange.
    await page.evaluate((id) => { history.replaceState(null, "", `#w${id}`); }, two);

    // reload: the saved layout comes back, and the deep-linked work
    // opens on top of it rather than replacing it. The hash stays in
    // the URL — connect without a navigation, as a shared-link visit
    // does (connect()'s goto("/") would strip the fragment).
    await page.reload();
    await page.getByRole("button", { name: "connect" }).click();
    await expect(page.locator("header .mark")).toContainText("Xudanu", { timeout: 15_000 });
    await expect(activeTitle(page, "a")).toContainText("LAYOUT DEEP TWO");
    await expect(page.locator("#pane-a .stack-work")).toHaveCount(2);
    // the standing work collapsed below the deep-linked one — expand it
    await page.locator("#work-a-1 .stack-work-title").click();
    await expect(page.locator("#scroll-a-1")).toContainText("the standing work");
  });

  test("a reload re-sorts the docuverse list without touching the reading columns", async ({ page }) => {
    await connect(page);
    // creation order deliberately opposite to title order, so the
    // sidebar sort visibly differs from arrival order
    const { a: zWork } = await makeWorks(
      page,
      { text: "ZZZ SORT LAST.\ncreated first, titled last" },
      { text: "SORT SPARE ONE.\nnever opened" },
    );
    const { a: aWork } = await makeWorks(
      page,
      { text: "AAA SORT FIRST.\ncreated second, titled first" },
      { text: "SORT SPARE TWO.\nnever opened" },
    );

    // the arrangement under test: both works in column A, the
    // created-first work buried under the created-second one
    await openHash(page, zWork);
    await expect(activeTitle(page, "a")).toContainText("ZZZ SORT LAST");
    await openHash(page, aWork);
    await expect(activeTitle(page, "a")).toContainText("AAA SORT FIRST");
    await expect(page.locator("#pane-a .stack-work")).toHaveCount(2);

    // the reload: reconnect refetches the docuverse (the resort
    // fires) while the saved layout restores the columns
    await page.reload();
    await connect(page);
    await expect(activeTitle(page, "a")).toContainText("AAA SORT FIRST");
    await expect(page.locator("#pane-a .stack-work")).toHaveCount(2);
    await page.locator("#work-a-1 .stack-work-title").click();
    await expect(page.locator("#scroll-a-1")).toContainText("created first, titled last");

    // the sidebar came back sorted by title — server-side, plain
    // string order (work id as tiebreak): the whole list is
    // non-decreasing, and the created-first/titled-last work now
    // lists after the created-second/titled-first one. Untitled
    // works (created by other specs) are skipped: the server sorts
    // their empty titles first, but their "work NNNN" fallback
    // labels don't alphabetize — identity markers, not sort keys.
    const titles = (await page.locator("#library a[data-work]").allTextContents())
      .filter((t) => !/^work \d+$/.test(t.trim()));
    expect(titles.length).toBeGreaterThan(2);
    for (let i = 1; i < titles.length; i++) {
      expect(titles[i - 1] <= titles[i]).toBe(true);
    }
    const zIdx = titles.findIndex((t) => t.includes("ZZZ SORT LAST"));
    const aIdx = titles.findIndex((t) => t.includes("AAA SORT FIRST"));
    expect(aIdx).toBeGreaterThanOrEqual(0);
    expect(zIdx).toBeGreaterThan(aIdx);
  });

  test("a work retired from the docuverse heals out of the saved layout", async ({ page }) => {
    await connect(page);
    const { a: retired, b: kept } = await makeWorks(
      page,
      { text: "RETIRE ME.\nborn only to be retired" },
      { text: "KEEP ME.\nthe work that stays" },
    );
    await openHash(page, retired);
    await openHash(page, kept);
    await expect(page.locator("#pane-a .stack-work")).toHaveCount(2);
    await expect(activeTitle(page, "a")).toContainText("KEEP ME");

    // Retire the buried work server-side: read club, then edit club,
    // to the system "empty" club (both clubs — edit implies read, so
    // a read-only retirement stays fetchable by id and the layout
    // would keep restoring the pane). The production docuverse was
    // cleaned exactly this way; this spec pins the contract.
    await retireWorks(page, [retired]);

    // The reload: the saved layout still names the retired work, but
    // fetching it now refuses — the tolerant reader skips it as a
    // work gone since saving, and the healed layout is what the next
    // render writes back.
    await page.reload();
    await connect(page);
    await expect(page.locator("#pane-a .stack-work")).toHaveCount(1);
    await expect(activeTitle(page, "a")).toContainText("KEEP ME");
    await expect(page.locator("#pane-a")).not.toContainText("RETIRE ME");
    await expect(page.locator("#library a[data-work]", { hasText: "RETIRE ME" })).toHaveCount(0);

    // And it stays healed: a second reload restores the written-back
    // layout, which no longer names the retired work at all.
    await page.reload();
    await connect(page);
    await expect(page.locator("#pane-a .stack-work")).toHaveCount(1);
    await expect(activeTitle(page, "a")).toContainText("KEEP ME");
  });

  test("the columns carry their letters — A, B, C — so the app's spoken references resolve", async ({ page }) => {
    await connect(page);
    const { a } = await makeWorks(
      page,
      { text: "LETTERED WORK.\nsome passage to read" },
      { text: "LETTERED FAR.\nthe far end" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("LETTERED WORK");

    // the pairing tooltip and the kind-hover panel both speak of
    // "column A/B/C"; the columns themselves must name themselves
    await expect(page.locator("#pane-a .col-label")).toHaveText("A");
    await expect(page.locator("#pane-b .col-label")).toHaveText("B");
    await expect(page.locator("#pane-c .col-label")).toHaveText("C");
    // the column's own affordances use the same vocabulary
    await expect(page.locator("#stack-count-a")).toHaveAttribute("title", /column A/);
  });
});
