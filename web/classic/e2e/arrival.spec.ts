import { test, expect } from "@playwright/test";
import { openHash, connect, makeWorks, activeTitle, makeNet, span } from "./helpers";

/** A click lands a work in a column the eye wasn't watching — the
 *  pulse that answered it used to die in ~1.1s, before the reader had
 *  decided where to look. The arrival mark holds for a real reading
 *  window, survives re-renders, retires when the row is approached,
 *  and never lies about being new. Navigation never marks: the reader
 *  went there themselves. */
test.describe("arrival marks — enough time to see where a click landed", () => {
  test("a followed work keeps its mark for seconds, and approaching the row retires it", async ({ page }) => {
    await connect(page);
    const ORIGIN = "ARRIVE ORIGIN.\nthe first arriveword passage stands here\nand the second arriveword passage stands too";
    const FAR = "ARRIVE FAR.\nthe arriveword twin passage lives in far";
    const { ids, linkIds } = await makeNet(
      page,
      [{ text: ORIGIN }, { text: FAR }],
      [{ from: 0, to: 1, near: span(ORIGIN, "first arriveword passage"), far: span(FAR, "arriveword twin passage") }],
    );
    await openHash(page, ids[0]);
    await expect(activeTitle(page, "a")).toContainText("ARRIVE ORIGIN");

    await page.locator(`#pane-a mark[data-link="${linkIds[0]}"]`).click();
    await expect(activeTitle(page, "b")).toContainText("ARRIVE FAR");
    const row = page.locator("#work-b-0");
    await expect(row).toHaveClass(/arrived/);

    // the contract itself: the mark outlives the glance. Nothing has
    // been hovered, and seconds later it still says "it landed HERE"
    await page.waitForTimeout(3000);
    await expect(row).toHaveClass(/arrived/);

    // seen is seen: approaching the row retires the mark
    await row.hover();
    await expect(row).not.toHaveClass(/arrived/);
  });

  test("a search hit lands marked too", async ({ page }) => {
    await connect(page);
    const { a } = await makeWorks(
      page,
      { text: "ARRIVE SEARCH.\nthe arrisearch word stands in this work" },
      { text: "ARRIVE PAIR.\nnothing distinctive here" },
    );
    await page.fill("#q", "arrisearch");
    await page.press("#q", "Enter");
    await page.locator(`#results a[data-work="${a}"]`).click();
    await expect(activeTitle(page, "a")).toContainText("ARRIVE SEARCH");
    await expect(page.locator("#work-a-0")).toHaveClass(/arrived/);
  });

  test("navigation opens nothing marked — only click-consequences are", async ({ page }) => {
    await connect(page);
    const { a } = await makeWorks(
      page,
      { text: "ARRIVE HASH.\nthe arrivehash passage stands here" },
      { text: "ARRIVE PAIR TWO.\nnothing distinctive either" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("ARRIVE HASH");
    await expect(page.locator("#work-a-0")).not.toHaveClass(/arrived/);
  });

  test("the mark retires on its own — an old arrival never lies about being new", async ({ page }) => {
    await connect(page);
    const ORIGIN = "ARRIVE FADE ORIGIN.\nthe arrivefade passage stands here";
    const FAR = "ARRIVE FADE FAR.\nthe arrivefade twin passage lives in far";
    const { ids, linkIds } = await makeNet(
      page,
      [{ text: ORIGIN }, { text: FAR }],
      [{ from: 0, to: 1, near: span(ORIGIN, "arrivefade passage"), far: span(FAR, "arrivefade twin passage") }],
    );
    await openHash(page, ids[0]);
    await page.locator(`#pane-a mark[data-link="${linkIds[0]}"]`).click();
    const row = page.locator("#work-b-0");
    await expect(row).toHaveClass(/arrived/);
    // untouched, the mark fades and the sweep strips it (~7s window)
    await expect(row).not.toHaveClass(/arrived/, { timeout: 10000 });
  });
});
