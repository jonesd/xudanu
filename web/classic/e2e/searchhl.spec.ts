import { test, expect } from "@playwright/test";
import { connect, makeWorks, openHash } from "./helpers";

test("find-the-term — the highlight layer tracks the submitted query", async ({ page }) => {
  await connect(page);
  await makeWorks(
    page,
    { text: "HLSRC solar solar beacon.\nfirst page" },
    { text: "filler work with none of the probe words" },
  );

  // open via a search for a word with two occurrences
  await page.fill("#q", "solar");
  await page.press("#q", "Enter");
  await page.locator("#results a[data-work]").first().click();
  await expect(page.locator("#pane-a:not(.ghost) .stack-work-title").first()).toContainText("HLSRC");
  await expect(page.locator("#searchhl-a .searchhl")).toHaveCount(2);

  // refining the query redraws the layer without opening anything:
  // the rectangles must never lag the search box
  await page.fill("#q", "beacon");
  await page.press("#q", "Enter");
  await expect(page.locator("#searchhl-a .searchhl")).toHaveCount(1);

  // an emptied query clears the layer
  await page.fill("#q", "");
  await page.press("#q", "Enter");
  await expect(page.locator("#searchhl-a .searchhl")).toHaveCount(0);
});

test("find-the-term — searching after a work is open highlights it immediately", async ({ page }) => {
  await connect(page);
  const { a } = await makeWorks(
    page,
    { text: "HLSRCB lantern lantern\nfirst page" },
    { text: "filler work with none of the probe words" },
  );
  await openHash(page, a);
  await expect(page.locator("#pane-a:not(.ghost) .stack-work-title").first()).toContainText("HLSRCB");

  // a first search with the work already on screen: the layer must
  // draw without waiting for a re-open or any other render
  await page.fill("#q", "lantern");
  await page.press("#q", "Enter");
  await expect(page.locator("#searchhl-a .searchhl")).toHaveCount(2);
});
