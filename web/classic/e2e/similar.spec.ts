import { test, expect } from "@playwright/test";
import { openHash, connect, makeWorks, activeTitle, selectSpan } from "./helpers";

/** The ≈ tool — "more like this". It is a similarity search over a
 *  SELECTED passage, and its whole usability hangs on that
 *  precondition being visible: a click with nothing selected must
 *  explain itself where it was clicked, and a click with a passage
 *  selected must bring the hits back as cards that open their works. */
test.describe("the ≈ tool — find more like this", () => {
  test("a click with no passage selected explains itself: the button flashes and the status says what to do", async ({ page }) => {
    await connect(page);
    const { a } = await makeWorks(
      page,
      { text: "SIMILAR ORIGIN.\nthe harborlamp passage stands here" },
      { text: "SIMILAR FAR.\nanother harborlamp passage lives here" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("SIMILAR ORIGIN");

    // nothing selected — the recipe rides the tooltip, the miss is
    // not silent
    const approx = page.locator('[data-similar-pane="a"]');
    await expect(approx).toHaveAttribute("title", /select a passage first/);
    await approx.click();
    await expect(page.locator("#head-status")).toContainText("select a passage first");
    await expect(approx).toHaveClass(/flash/);
    await expect(page.locator("#similar-panel")).toHaveCount(0);
  });

  test("a selected passage brings back similar works, and a card joins the reading stream", async ({ page }) => {
    await connect(page);
    // a word unique to THIS test: works accumulate across tests in a
    // run, and the search is only as exclusive as the word is rare
    const ORIGIN = "SIMILAR PICKED.\nthe lanternmoor passage stands here for the search";
    const { a } = await makeWorks(
      page,
      { text: ORIGIN },
      { text: "SIMILAR FAR.\nanother lanternmoor passage lives here in the far work" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("SIMILAR PICKED");

    // select the passage (mouse-up captures it — the button click
    // itself clears the live selection), then ≈
    const s = ORIGIN.indexOf("lanternmoor");
    await selectSpan(page, "#scroll-a-0", s, s + "lanternmoor passage".length);
    await page.locator('[data-similar-pane="a"]').click();

    await expect(page.locator("#similar-panel")).toBeVisible();
    await expect(page.locator("#similar-panel h3")).toContainText("similar passages");
    const cards = page.locator(".similar-card");
    await expect(cards.first()).toContainText("SIMILAR FAR");
    await expect(cards).toHaveCount(1);

    // a card opens its source work into the reading stream — the
    // focused column's stack, exactly like a search result; the
    // origin work is pushed down beneath it, not covered
    await cards.first().click();
    await expect(activeTitle(page, "a")).toContainText("SIMILAR FAR");
    await expect(page.locator("#pane-a .stack-work")).toHaveCount(2);
    await expect(page.locator("#similar-panel")).toHaveCount(0);
  });
});
