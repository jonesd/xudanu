import { test, expect } from "@playwright/test";
import { openHash, connect, makeWorks, activeTitle, makeNet, span } from "./helpers";

/** The stack remembers WHY each work arrived: the fragment that
 *  pulled it in — a followed passage, a search snippet — becomes one
 *  caption line on the collapsed row. The column reads as short texts
 *  that build up, each opening into the work behind it. */
test.describe("captions — the fragment that pulled a work into the column", () => {
  test("a buried search result keeps its snippet as its caption, and the caption opens the work", async ({ page }) => {
    await connect(page);
    const { a, b } = await makeWorks(
      page,
      { text: "CAPSNIP ORIGIN.\nthe capsnipword passage stands in this work" },
      { text: "CAPSNIP SECOND.\nanother capsnipword line lives over here" },
    );
    // two search results into the focused column: the second buries
    // the first — whose folded row now carries the snippet that matched
    await page.fill("#q", "capsnipword");
    await page.press("#q", "Enter");
    await page.locator(`#results a[data-work="${a}"]`).click();
    await expect(activeTitle(page, "a")).toContainText("CAPSNIP ORIGIN");
    // re-fill: opening a result clears the search box (columns.spec's
    // pattern) — an empty second press would wipe the results panel
    await page.fill("#q", "capsnipword");
    await page.press("#q", "Enter");
    await page.locator(`#results a[data-work="${b}"]`).click();
    await expect(activeTitle(page, "a")).toContainText("CAPSNIP SECOND");

    const buried = page.locator("#work-a-1");
    await expect(buried).toHaveClass(/collapsed/);
    const cap = buried.locator(".stack-caption");
    await expect(cap).toContainText("capsnipword");
    // the full fragment rides the tooltip — the visible line is ellipsized
    await expect(cap).toHaveAttribute("title", /capsnipword/);
    // the glyph says HOW it arrived: a search hit
    await expect(cap.locator(".cap-glyph")).toHaveText("⌕");

    // the caption is part of the row: clicking it builds the work back up
    await cap.click();
    await expect(page.locator("#work-a-1 .stack-work-body")).toBeVisible();
    await expect(page.locator("#work-a-1 .stack-work-title")).toContainText("CAPSNIP ORIGIN");
  });

  test("a followed connection leaves the twin passage — its dot colored by the kind — as the buried work's caption", async ({ page }) => {
    await connect(page);
    const ORIGIN = "FOLLOW CAP ORIGIN.\nthe first capmoor passage stands here\nand the second capmoor passage stands too";
    const FAR1 = "CAP FAR ONE.\nthe capmoor twin passage lives in far one";
    const FAR2 = "CAP FAR TWO.\nanother capmoor twin passage in far two";
    const { ids, linkIds } = await makeNet(
      page,
      [{ text: ORIGIN }, { text: FAR1 }, { text: FAR2 }],
      [
        { from: 0, to: 1, near: span(ORIGIN, "first capmoor passage"), far: span(FAR1, "capmoor twin passage") },
        { from: 0, to: 2, near: span(ORIGIN, "second capmoor passage"), far: span(FAR2, "another capmoor twin") },
      ],
    );
    await openHash(page, ids[0]);
    await expect(activeTitle(page, "a")).toContainText("FOLLOW CAP ORIGIN");

    // follow both connections from column A: both far works land in
    // column B, the first sinking beneath the second
    await page.locator(`#pane-a mark[data-link="${linkIds[0]}"]`).click();
    await expect(activeTitle(page, "b")).toContainText("CAP FAR ONE");
    await page.locator(`#pane-a mark[data-link="${linkIds[1]}"]`).click();
    await expect(activeTitle(page, "b")).toContainText("CAP FAR TWO");

    const buried = page.locator("#work-b-1");
    await expect(buried).toHaveClass(/collapsed/);
    const cap = buried.locator(".stack-caption");
    // the caption is the TWIN passage — the very text the beam lands on
    await expect(cap).toContainText("capmoor twin passage");
    await expect(cap).toHaveAttribute("title", "capmoor twin passage");
    // its dot carries the connection kind's color
    await expect(cap.locator(".cap-dot")).toHaveCount(1);
  });
});
