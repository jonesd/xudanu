import { test, expect, type Page } from "@playwright/test";
import { connect, makeWorks, openHash, activeTitle } from "./helpers";

/** The buried-work click. The reading stream stacks works in columns
 *  and every EXPANDED card renders its own live marks — a mark in a
 *  work that is not the top of its column must still follow its link,
 *  which lives in the owning work's list, not the top work's.
 *  Regression: following used paneAt() (the column's top) and
 *  reported "connection not found in this work". */
async function buryALinkedWork(page: Page): Promise<{ a: number; b: number }> {
  await connect(page);
  const linked = await makeWorks(
    page,
    { text: "BURIED ORIGIN.\nalpha beta gamma delta epsilon" },
    { text: "BURIED FAR.\nzeta eta theta iota kappa" },
    { excerpt: "beta gamma", start: 6 + "BURIED ORIGIN.\n".length, end: 16 + "BURIED ORIGIN.\n".length },
  );
  const burying = await makeWorks(
    page,
    { text: "BURIER.\nthe burying work sits on top" },
    { text: "unused far side" },
  );
  // Column A: the linked origin first, then bury it under a later arrival.
  await openHash(page, linked.a);
  await expect(activeTitle(page, "a")).toContainText("BURIED ORIGIN");
  await openHash(page, burying.a);
  await expect(activeTitle(page, "a")).toContainText("BURIER");
  // The origin collapsed to one line; expand it so its marks render.
  await page.click(`[data-stack-expand="a:${linked.a}"]`);
  await expect(page.locator("#scroll-a-1 mark[data-link]")).toHaveText("beta gamma");
  return { a: linked.a, b: linked.b };
}

test.describe("stacked works — marks in buried cards", () => {
  test("a link mark in a work below the column's top opens its far end", async ({ page }) => {
    await buryALinkedWork(page);

    // The click under test: a mark owned by the buried (non-top) work.
    await page.click("#scroll-a-1 mark[data-link]");

    await expect(page.locator("#head-status")).not.toContainText("connection not found");
    await expect(page.locator("#pane-b .stack-work-body")).toContainText("zeta eta", { timeout: 10_000 });
    // The origin stays where it was — buried, intact, still expanded.
    await expect(page.locator("#scroll-a-1 mark[data-link]")).toHaveText("beta gamma");
  });

  test("hovering a buried mark previews the follow instead of staying silent", async ({ page }) => {
    await buryALinkedWork(page);

    await page.hover("#scroll-a-1 mark[data-link]");

    const preview = page.locator("#hover-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("opens");
    await expect(preview).toContainText("BURIED FAR");
  });
});

test.describe("following into a long work", () => {
  test("the far column lands on the twin passage, not the top of the work", async ({ page }) => {
    await connect(page);
    // A long far work: the twin passage sits ~60 lines below the fold,
    // with room after it for centering. Every seeded doc is small —
    // nothing in the corpus exercises this regime; the scroll IS the
    // feature under test.
    const filler = Array.from({ length: 60 }, (_, i) => `filler line ${i} of the long far work`).join("\n");
    const tail = Array.from({ length: 20 }, (_, i) => `tail line ${i} after the twin`).join("\n");
    const twinLine = "TWIN PASSAGE zeta eta theta";
    const farText = `LONG FAR WORK.\n${filler}\n${twinLine}\n${tail}`;
    const nearText = "LONG ORIGIN.\nalpha beta gamma delta";
    const ns = nearText.indexOf("alpha beta");
    const fs = farText.indexOf(twinLine);
    const { a, linkId } = await makeWorks(
      page,
      { text: nearText },
      { text: farText },
      {
        excerpt: "alpha beta",
        start: ns,
        end: ns + "alpha beta".length,
        far: { excerpt: twinLine, start: fs, end: fs + twinLine.length },
      },
    );
    expect(linkId).toBeTruthy();

    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("LONG ORIGIN");

    // The gesture under test: follow the connection.
    await page.click(`#scroll-a-0 mark[data-link="${linkId}"]`);

    await expect(activeTitle(page, "b")).toContainText("LONG FAR WORK");
    // Smooth scroll settles under expect.poll: the column actually
    // scrolled (the twin was below the fold) and the twin mark is
    // framed inside the scroller's viewport.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const s = document.getElementById("scroll-b");
          const m = s?.querySelector<HTMLElement>("mark[data-link]");
          if (!s || !m) return { scrolled: false, framed: false };
          const sr = s.getBoundingClientRect();
          const mr = m.getBoundingClientRect();
          return { scrolled: s.scrollTop > 0, framed: mr.top >= sr.top - 1 && mr.bottom <= sr.bottom + 1 };
        }),
      )
      .toEqual({ scrolled: true, framed: true });
    await expect(page.locator("#head-status")).toContainText("column B");
  });
});
