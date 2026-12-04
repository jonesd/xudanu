import { test, expect } from "@playwright/test";
import { connect, activeTitle } from "./helpers";

/** Open a seeded lesson — single unnamed verified author over the
 *  whole text, the shape every seeded and self-made work has. */
async function openSeededLesson(page: import("@playwright/test").Page): Promise<void> {
  await page.fill("#q", "Simple Link");
  await page.press("#q", "Enter");
  await page.locator("#results a[data-work]").first().click();
  await expect(activeTitle(page, "a")).toContainText("Simple Link");
}

/** Move the mouse across the open page's text — several points, each
 *  landing inside a would-be attribution span. */
async function sweepText(page: import("@playwright/test").Page): Promise<void> {
  const pre = page.locator("#scroll-a pre");
  const box = await pre.boundingBox();
  for (const frac of [0.1, 0.3, 0.5]) {
    await page.mouse.move(box.x + box.width * frac, box.y + Math.min(box.height * frac, 60));
    await page.waitForTimeout(150);
  }
}

test.describe("the lens — per-span provenance on hover", () => {
  test("a work whose author is unnamed shows no lens — it would only say '✓ unknown'", async ({ page }) => {
    await connect(page);
    await openSeededLesson(page);
    await sweepText(page);
    await expect(page.locator(".lens-note")).toHaveCount(0);
  });

  test("a named author appears in the margin on hover", async ({ page }) => {
    // The seeded lessons' author is anonymous. Give the attribution
    // spans a name as they arrive over the wire — the lens's whole
    // job is telling named authors apart, and that path must hold.
    await page.addInitScript(() => {
      const Orig = window.WebSocket;
      window.WebSocket = class extends Orig {
        set onmessage(handler: ((ev: MessageEvent) => void) | null) {
          super.onmessage = (ev: MessageEvent) => {
            try {
              const f = JSON.parse(String(ev.data));
              const v = f?.value?.value ?? f?.value;
              const spans = Array.isArray(v) ? v : v?.spans;
              if (
                f?.type === "response" && Array.isArray(spans) && spans.length > 0 &&
                spans.every((s: { start?: unknown; end?: unknown; signature_valid?: unknown }) =>
                  s && typeof s.start === "number" && typeof s.end === "number" && typeof s.signature_valid === "boolean")
              ) {
                for (const s of spans) if (s.author_display_name == null) s.author_display_name = "Ted Nelson";
                ev = new MessageEvent("message", { data: JSON.stringify(f) });
              }
            } catch { /* not a JSON frame — pass through untouched */ }
            handler?.(ev);
          };
        }
      };
    });
    await connect(page);
    await openSeededLesson(page);
    await sweepText(page);
    const note = page.locator(".lens-note");
    await expect(note).toBeVisible();
    await expect(note).toHaveText(/^✓ Ted Nelson/);
  });
});
