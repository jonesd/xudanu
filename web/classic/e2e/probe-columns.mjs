// Classic-client scenario probe (2026-11-30) — drives the LIVE release
// client at 127.0.0.1:8080 through a battery of column/stack scenarios.
// Discovery tool for FR-144 Track 1: reports observed behavior, does not
// gate CI. Run from web/classic:  node e2e/probe-columns.mjs
let chromium;
try { ({ chromium } = await import("playwright")); } catch {}
if (!chromium) { ({ chromium } = await import("playwright-core")); }

const BASE = process.env.PROBE_BASE ?? "http://127.0.0.1:8080/classic/";
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readStatus(page) {
  for (let i = 0; i < 40; i++) {
    const t = await page.$eval("#head-status", (el) => el.textContent).catch(() => "");
    if (t && t !== "opening…") return t;
    await sleep(250);
  }
  return "";
}

const stackLen = (page, c) => page.$$eval(`#pane-${c} .stack-work`, (els) => els.length).catch(() => -1);
const stackTitles = (page, c) =>
  page.$$eval(`#pane-${c} .stack-work .stack-work-title`, (els) => els.map((e) => e.textContent.trim())).catch(() => []);
const beams = (page) => page.$$eval("#beams path:not(.beam-hit)", (els) => els.length).catch(() => -1);

async function openFirstLinkedWork(page) {
  const links = await page.$$("#library a[data-work]");
  for (const a of links) {
    const before = await stackLen(page, "a");
    await a.click();
    await page.waitForTimeout(600);
    const marks = await page.$$(`#pane-a mark[data-link]`).catch(() => []);
    if (marks.length > 0 && (await stackLen(page, "a")) > before) return true;
    if ((await stackLen(page, "a")) > before) return true;
  }
  return false;
}

async function clickMarkIn(page, sel) {
  const m = await page.$(`${sel} mark[data-link]`);
  if (!m) return false;
  await m.click();
  return true;
}

async function run() {
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
  }).catch(() => chromium.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  }));
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 120)); });

  const T = (name, pass, note) => { results.push({ name, pass, note }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${note ? "  — " + note : ""}`); };

  // S1 boot + connect
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.click("#connect");
  await page.waitForSelector("#library a[data-work]", { timeout: 15000 });
  const libCount = await page.$$eval("#library a[data-work]", (els) => els.length);
  T("S1 boot/connect", libCount >= 30, `library lists ${libCount} works`);

  // S2 first open lands in column A
  await openFirstLinkedWork(page);
  const aLen = await stackLen(page, "a");
  T("S2 first open -> column A", aLen === 1, `stack A = ${aLen}`);

  // S3 follow a white underline -> far end in B, beam drawn, animated
  const beamBefore = await beams(page);
  await clickMarkIn(page, "#work-a-0");
  const st3 = await readStatus(page);
  const bLen = await stackLen(page, "b");
  const beamAfter = await beams(page);
  const animated = await page.$eval("#beams path animate", () => true).catch(() => false);
  T("S3 follow: far end -> column B", bLen === 1 && /column B/.test(st3), `status "${st3}" stackB=${bLen}`);
  T("S3b follow: beam drawn + animated", beamAfter > beamBefore && animated, `beams ${beamBefore}->${beamAfter}, animate=${animated}`);

  // S4 idempotent re-open: same work again -> no duplicate
  const link4 = await page.$(`#library a[data-work]:nth-of-type(1)`);
  await link4.click();
  await page.waitForTimeout(500);
  const aLen4 = await stackLen(page, "a");
  T("S4 re-open same work: no duplicate", aLen4 === aLen, `stack A = ${aLen4}`);

  // S5 deep stack: 10 distinct opens into focused column A -> cap 8
  const libTotal = await page.$$eval("#library a[data-work]", (els) => els.length);
  const clickedTitles = new Set();
  let opened = 0;
  for (let idx = 1; idx < libTotal && opened < 10; idx++) {
    // library re-renders after every open — re-query fresh each time
    const link = await page.$(`#library a[data-work]:nth-of-type(${idx + 1})`);
    if (!link) continue;
    const title = await link.evaluate((el) => el.textContent.trim());
    if (clickedTitles.has(title)) continue;
    clickedTitles.add(title);
    await link.click();
    await page.waitForTimeout(350);
    opened++;
  }
  const deep = await stackLen(page, "a");
  const badge = await page.$eval("#stack-count-a", (el) => el.textContent).catch(() => "");
  const has8 = (await page.$("#work-a-7")) !== null;
  const has9 = (await page.$("#work-a-8")) !== null;
  T("S5 deep stack caps at 8", deep === 8 && has8 && !has9, `stack A = ${deep}, badge "${badge}"`);

  // S6 THE BUG: click an underline in a grey (non-active) stacked work
  let greyIdx = -1;
  for (let i = 1; i < deep; i++) {
    const has = await page.$(`#work-a-${i} mark[data-link]`);
    if (has) { greyIdx = i; break; }
  }
  if (greyIdx === -1) {
    T("S6 grey-work underline click", false, "no grey entry carries a mark — scenario not reachable");
  } else {
    const greyTitle = (await stackTitles(page, "a"))[greyIdx];
    await clickMarkIn(page, `#work-a-${greyIdx}`);
    const st6 = await readStatus(page);
    const bLen6 = await stackLen(page, "b");
    T("S6 grey underline follows (INVARIANT)", !/not found/.test(st6) && bLen6 > 1,
      `clicked grey "${greyTitle}" -> status "${st6}" stackB=${bLen6}`);
  }

  // S7 promote the grey work with the real ↑ reorder buttons, then its underline follows
  if (greyIdx === -1) {
    T("S7 grey promotion via ↑", false, "S6 found no grey marked work");
  } else {
    const greyTitle = (await stackTitles(page, "a"))[greyIdx];
    let idx = greyIdx;
    while (idx > 0) {
      const up = await page.$(`#work-a-${idx} button[data-reorder-dir="up"]`);
      if (!up) break;
      await up.click();
      await page.waitForTimeout(250);
      idx--;
    }
    const promoted = (await stackTitles(page, "a"))[0];
    let followOk = null, st7 = "";
    if (await page.$("#work-a-0 mark[data-link]")) {
      const bLen7 = await stackLen(page, "b");
      await clickMarkIn(page, "#work-a-0");
      st7 = await readStatus(page);
      followOk = !/not found/.test(st7) && (await stackLen(page, "b")) >= bLen7;
    }
    T("S7 ↑ promotes grey work; its underline then follows",
      promoted === greyTitle && followOk === true,
      `"${greyTitle}" promoted to top; follow: ${followOk} "${st7}"`);
  }

  // S8 back: undo the last open (content changes even when the cap holds lengths flat)
  const titlesBeforeBack = await stackTitles(page, "a");
  const backBtn = await page.$("#hist-back");
  if (!backBtn) {
    T("S8 history back", false, "no #hist-back button");
  } else {
    await backBtn.click();
    await page.waitForTimeout(800);
    const titlesAfterBack = await stackTitles(page, "a");
    T("S8 back undoes last open", JSON.stringify(titlesBeforeBack) !== JSON.stringify(titlesAfterBack),
      `top "${titlesBeforeBack[0]}" -> "${titlesAfterBack[0]}"`);
  }

  // S9 wrap: build the chain until C's active is marked, then follow from C
  let wrapOk = false, wrapNote = "";
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (await page.$("#work-c-0 mark[data-link]")) break;
      for (const col of ["b", "a"]) {
        if (await page.$(`#work-${col}-0 mark[data-link]`)) {
          await clickMarkIn(page, `#work-${col}-0`);
          await readStatus(page);
          break;
        }
      }
      await page.waitForTimeout(400);
    }
    if (await page.$("#work-c-0 mark[data-link]")) {
      await clickMarkIn(page, "#work-c-0");
      const st9 = await readStatus(page);
      wrapOk = /column A/.test(st9);
      wrapNote = `status "${st9}"`;
    } else {
      wrapNote = "chain hit leaf works — no marked active reachable in C";
    }
  } catch (e) { wrapNote = String(e).slice(0, 80); }
  T("S9 follow from C wraps to A", wrapOk, wrapNote);

  // S10 beams: open Room 7 (five-ended link) by work id, follow, beam + hit-twin + animate.
  // NB: stack headers show firstLine(text), not the work title — match by data-work-id.
  let beamOk = false, beamNote = "";
  try {
    const r7 = page.locator('#library a[data-work]', { hasText: "Room 7" }).first();
    const wid = await r7.evaluate((el) => el.dataset.work);
    await r7.click();
    await page.waitForTimeout(700);
    let room7col = null;
    for (const c of ["a", "b", "c"]) {
      const top = await page.$eval(`#work-${c}-0`, (el) => el.dataset.workId).catch(() => null);
      if (top === wid) { room7col = c; break; }
    }
    if (room7col && (await page.$(`#work-${room7col}-0 mark[data-link]`))) {
      await clickMarkIn(page, `#work-${room7col}-0`);
      await readStatus(page);
      const n = await beams(page);
      const hits = await page.$$eval("#beams path.beam-hit", (els) => els.length).catch(() => -1);
      const animated = await page.$eval("#beams path animate", () => true).catch(() => false);
      beamOk = n >= 1 && hits === n && animated;
      beamNote = `${n} beams, ${hits} hit-twins, animate=${animated} (Room 7 active in column ${room7col.toUpperCase()})`;
    } else {
      beamNote = `Room 7 top of column ${room7col ?? "none"}, marked: ${room7col ? await page.$(`#work-${room7col}-0 mark[data-link]`) !== null : "n/a"}`;
    }
  } catch (e) { beamNote = String(e).slice(0, 80); }
  T("S10 beams + hit-twins + animation", beamOk, beamNote);

  console.log(`\nconsole errors during run: ${consoleErrors.length}`);
  consoleErrors.slice(0, 5).forEach((e) => console.log("  " + e));
  const fails = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - fails}/${results.length} scenarios behaved as designed`);
  await browser.close();
}

run().catch((e) => { console.error("PROBE CRASHED:", e); process.exit(1); });
