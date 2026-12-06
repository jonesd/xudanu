// probe-essay03-art.mjs — essay 03's art, captured from the LIVE PUBLIC
// DOOR (xudanu.com — the Hetzner VPS). Read-only: follows and searches
// are anonymous reads; stack/marks live in this throwaway browser.
//
// Corpus-agnostic (the VPS corpus has different ids than local 8080):
// the genealogy room is found by TITLE via /api/public/works, and the
// follows click whatever underlines the works carry. Composition:
//   - the genealogy room stands in column A,
//   - one follow lands an echo work in B,
//   - a follow from B lands the third column C,
//   - two search hits for "connection" stack into the focused column —
//     panel clicks hover no rows, so marks accumulate and the buried
//     rows fold with their captions (⌕ snippets; the followed work's
//     twin-passage dot caption beneath them).
let chromium;
try { ({ chromium } = await import("playwright")); } catch {}
if (!chromium) ({ chromium } = await import("playwright-core"));

const BASE = process.env.PROBE_BASE ?? "https://xudanu.com/classic/";
const OUT = process.argv[2] ?? "essay03-timeful-spread.png";
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1680, height: 1050 },
  deviceScaleFactor: 2,
});
await page.goto(BASE);
await page.click("#connect");
await page.waitForSelector("header .mark", { timeout: 15_000 });

// find the genealogy room by title (VPS ids differ from local 8080)
const roomNum = await page.evaluate(async () => {
  const r = await fetch("/api/public/works?limit=200");
  const d = await r.json();
  const w = (d?.works ?? []).find((x) => /Genealogy/i.test(x.title ?? ""));
  const m = /\/(\d+)$/.exec(w?.tumbler ?? "");
  return m ? Number(m[1]) : null;
});
if (roomNum === null) { console.error("no Genealogy room found in corpus"); process.exit(1); }
console.log(`genealogy room: work ${roomNum}`);

await page.evaluate((n) => { location.hash = `#w${n}`; }, roomNum);
await page.waitForSelector("#scroll-a-0 pre", { timeout: 15_000 });

// follow one underline from the room (A→B), then one from the landed
// work (B→C) — generic: first mark in the column's top work
const followFrom = async (tag) => {
  const mark = page.locator(`#scroll-${tag}-0 mark[data-link]`).first();
  await mark.click();
  await page.waitForTimeout(700);
};
await followFrom("a");
await followFrom("b");

// two search arrivals into the focused column, back to back —
// marks accumulate because the clicks happen in the results panel
const search = async () => {
  await page.fill("#q", "connection");
  await page.press("#q", "Enter");
  await page.waitForSelector("#results a[data-work]", { timeout: 10_000 });
};
await search();
let hits = page.locator("#results a[data-work]");
const n = Math.min(await hits.count(), 2);
for (let i = 0; i < n; i++) {
  await hits.nth(i).click();
  await page.waitForTimeout(500);
  if (i + 1 < n) await search();
}
await page.waitForTimeout(700); // marks full, render settled

// dump the state the image should show, then capture
const state = await page.evaluate(() => {
  const col = (tag) => [...document.querySelectorAll(`#scroll-${tag} .stack-work`)].map((w) => ({
    title: (w.querySelector(".stack-work-title")?.textContent ?? "").trim().slice(0, 52),
    arrived: w.classList.contains("arrived"),
    caption: (w.querySelector(".stack-caption")?.textContent ?? "").trim().slice(0, 60) || null,
  }));
  return { a: col("a"), b: col("b"), c: col("c") };
});
for (const [tag, rows] of Object.entries(state)) {
  console.log(`== column ${tag.toUpperCase()} ==`);
  for (const r of rows) console.log(`  ${r.arrived ? "ARRIVED" : "       "} ${r.title}${r.caption ? `\n           cap: ${r.caption}` : ""}`);
}
await page.screenshot({ path: OUT });
console.log(`saved: ${OUT}`);
await browser.close();
