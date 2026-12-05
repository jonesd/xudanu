import { test, expect } from "@playwright/test";
import { connect, makeWorks, openHash, activeTitle } from "./helpers";

/** Named spreads: the three-column arrangement is reading state
 *  worth keeping — save it under a name, summon it back after the
 *  columns have moved on. The displaced arrangement is stashed, not
 *  destroyed; a reload still returns to whatever is current (the
 *  anonymous session slot). */
test.describe("named spreads", () => {
  test("an arrangement saves under a name and comes back after the columns change", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    const w = await makeWorks(
      page,
      { text: "SPREAD ONE.\nthe first work of the arrangement" },
      { text: "SPREAD TWO.\nthe second work of the arrangement" },
    );
    // The arrangement under test: two works in column A, newest on top.
    await openHash(page, w.a);
    await openHash(page, w.b);
    await expect(activeTitle(page, "a")).toContainText("SPREAD TWO");
    expect(await page.locator("#pane-a .stack-work").count()).toBe(2);

    // Save it.
    await page.fill("#spread-name", "evening read");
    await page.click("#spread-save");
    await expect(page.locator("#head-status")).toContainText("spread saved — evening read");
    await expect(page.locator('a[data-spread="evening read"]')).toBeVisible();

    // Disturb: close the top work — the arrangement decays to one.
    // (Closing the LAST work of column A leaves the panes entirely —
    // the home view takes over; the column-regime disturbance is the
    // honest one here.)
    await page.click('[data-close-pane="a"][data-close-idx="0"]');
    await expect(activeTitle(page, "a")).toContainText("SPREAD ONE");
    expect(await page.locator("#pane-a .stack-work").count()).toBe(1);

    // Summon it back.
    await page.click('a[data-spread="evening read"]');
    await expect(page.locator("#head-status")).toContainText("spread restored — evening read");
    expect(await page.locator("#pane-a .stack-work").count()).toBe(2);
    await expect(activeTitle(page, "a")).toContainText("SPREAD TWO");
    // Order is preserved: the buried line is the first-opened work.
    await expect(page.locator("#work-a-1 .stack-work-title")).toContainText("SPREAD ONE");

    // The displaced (empty) arrangement was kept — restoring is
    // reversible, never a silent destruction.
    await expect(page.locator("#library")).toContainText("(before restore)");
  });

  test("a corrupted saved layout (a work listed twice) restores deduplicated", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    const w = await makeWorks(
      page,
      { text: "DUP HEAL ONE.\nthe first work" },
      { text: "DUP HEAL TWO.\nthe second work" },
    );
    // Corrupt the anonymous session slot the way an older build might
    // have left it: the same work listed twice in one column.
    await page.evaluate((id) => {
      localStorage.setItem("xudanu_classic_layout", JSON.stringify({
        cols: { a: [id, id], b: [], c: [] },
        expanded: [],
      }));
    }, w.b);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "connect" }).click();
    await page.waitForSelector("#library a[data-work]", { timeout: 15_000 });

    // A stack is a set: the work stands once, not twice.
    await expect(page.locator(`#pane-a .stack-work[data-work-id="${w.b}"]`)).toHaveCount(1);
    expect(await page.locator("#pane-a .stack-work").count()).toBe(1);
    // And the healed arrangement is what gets written back — the
    // corruption does not survive the next render.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const saved = JSON.parse(localStorage.getItem("xudanu_classic_layout") ?? "null");
          return saved?.cols?.a?.length ?? -1;
        }),
      )
      .toBe(1);
  });
});
