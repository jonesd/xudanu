import { test, expect } from "@playwright/test";
import { connect, makeWorks, openHash, activeTitle } from "./helpers";

/** Identity, visible wherever a thing is shown; labels are decoration.
 *
 *  The regression these tests pin: a pair of untitled works once read
 *  as "duplicates" in a column, and the only way to tell them apart
 *  was a devtools expedition. Now every column entry carries its id
 *  (the chip), one encoding rules everywhere (decimal, the #wNNNN URL
 *  form), titles lead (the sidebar and the column agree on names),
 *  and a new work exists only once it has content — an abandoned +
 *  draft leaves nothing behind. */
test.describe("identity — every entry says which work it is", () => {
  test("two works with the same first line stay tellable apart in one column", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    // Deliberate twins: identical first lines, distinct works. The
    // server titles both from that first line, so every label the
    // client can compute collides — only the ids distinguish them.
    const w = await makeWorks(
      page,
      { text: "TWIN LABEL.\nthe first twin's body" },
      { text: "TWIN LABEL.\nthe second twin's body" },
    );
    await openHash(page, w.a);
    await openHash(page, w.b);

    // Newest on top: index 0 is b, index 1 is a.
    await expect(page.locator("#work-a-0 .work-id")).toHaveText(`#${w.b}`);
    await expect(page.locator("#work-a-1 .work-id")).toHaveText(`#${w.a}`);
    // Both headers carry the colliding label — and differ anyway,
    // because the chip rides the title.
    await expect(page.locator("#work-a-0 .stack-work-title")).toContainText("TWIN LABEL.");
    await expect(page.locator("#work-a-1 .stack-work-title")).toContainText("TWIN LABEL.");
    const headers = await page.locator("#pane-a .stack-work-title").allTextContents();
    expect(new Set(headers).size).toBe(headers.length);

    // The column directory (the stack list) carries the ids too.
    await page.click("#stack-count-a");
    const entries = page.locator("#stack-list-a .stack-entry");
    await expect(entries.first()).toBeVisible();
    await expect(entries.nth(0).locator(".work-id")).toHaveText(`#${w.b}`);
    await expect(entries.nth(1).locator(".work-id")).toHaveText(`#${w.a}`);
  });

  test("two empty untitled works get distinct fallback labels, not near-twins", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    // The production scare, reproduced: two works born empty. The
    // fallback label carries the id, so the pair never reads as one
    // duplicated entry.
    const w = await makeWorks(page, { text: "" }, { text: "" });
    await openHash(page, w.a);
    await openHash(page, w.b);

    await expect(page.locator("#work-a-0 .stack-work-title")).toContainText(`work ${w.b}`);
    await expect(page.locator("#work-a-1 .stack-work-title")).toContainText(`work ${w.a}`);
    await expect(page.locator("#work-a-0 .work-id")).toHaveText(`#${w.b}`);
    await expect(page.locator("#work-a-1 .work-id")).toHaveText(`#${w.a}`);
    const headers = await page.locator("#pane-a .stack-work-title").allTextContents();
    expect(new Set(headers).size).toBe(headers.length);
  });

  test("a column entry leads with the work's title, not its first line", async ({ page }) => {
    await connect(page);
    // Seeded Room 1 (work 1029): curated title, prose first line. The
    // pane header shows the title; the first line is the body's
    // business. The sidebar and the column say the same name.
    await openHash(page, 1029);
    await expect(activeTitle(page, "a")).toContainText("Spectrum Sentence");
    await expect(activeTitle(page, "a")).not.toContainText("Six kinds of connection");
  });

  test("an abandoned new-work draft leaves nothing in the docuverse", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    const before = await page.locator("#library a[data-work]").count();

    // The + button opens a draft entry, not a server call.
    await page.locator("#new-work").click();
    await expect(page.locator("#work-a-draft")).toBeVisible();
    await expect(page.locator("#revise-text")).toBeVisible();
    // The draft is not a work: it carries no id, so nothing about it
    // can collide with or masquerade as an entry.
    await expect(page.locator("#work-a-draft [data-work-id]")).toHaveCount(0);

    // Walk away: esc dissolves the draft — no work was created.
    await page.press("#revise-text", "Escape");
    await expect(page.locator("#work-a-draft")).toHaveCount(0);
    await expect(page.locator("#revise-text")).toHaveCount(0);
    expect(await page.locator("#library a[data-work]").count()).toBe(before);
  });

  test("a draft saved with content creates the work — once, titled, and open", async ({ page }) => {
    await connect(page);
    await page.waitForSelector("#library a[data-work]");
    const before = await page.locator("#library a[data-work]").count();

    await page.locator("#new-work").click();
    await expect(page.locator("#revise-text")).toBeVisible();
    await page.locator("#revise-text").fill("BORN WITH CONTENT.\nthe body of the new work");
    // Control works everywhere (the handler accepts meta OR ctrl);
    // "MetaOrControl" is not a known key in this Playwright version.
    await page.press("#revise-text", "Control+Enter");

    // The work exists now: born with its content, titled by its first
    // line, standing in column A with its id showing.
    await expect(page.locator("#head-status")).toContainText("saved — a new work in the docuverse");
    await expect(page.locator("#work-a-draft")).toHaveCount(0);
    await expect(activeTitle(page, "a")).toContainText("BORN WITH CONTENT.");
    await expect(page.locator("#work-a-0 .work-id")).toHaveText(/^#\d+$/);
    await expect(page.locator("#scroll-a")).toContainText("the body of the new work");
    expect(await page.locator("#library a[data-work]").count()).toBe(before + 1);
    await expect(page.locator("#library a[data-work]", { hasText: "BORN WITH CONTENT" })).toBeVisible();
  });
});
