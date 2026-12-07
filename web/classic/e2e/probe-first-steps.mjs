// probe-first-steps.mjs — FR-172's first slice, asserted live:
//   1. the gate's "take the ninety-second walk" line,
//   2. the walk opening First Steps 1 in column A,
//   3. the taught follow — far work in the NEXT column, beam drawn,
//   4. the one-time save prompt: fires when column B fills, not twice,
//   5. the home article's walk link (connected empty state),
//   6. the shelf: spreads section leads the docuverse list,
//   7. the ☰ button carries its visible "shelf" label,
//   8. the series is whole: works 4, 5, 6 and The Original seeded,
//   9. the twin window: work 5 renders The Original's passage live,
//      with its ↩ identity tab, and the tab opens the source,
//  10. seats: junk seat entries heal — the spread still restores.
//  11. the glossary: the room's words in the shelf — collapsed,
//      complete, honest, still open after a re-render.
//
// Corpus-agnostic: every work is found by title, never by id — the
// probe runs against any seeded door (VPS ids differ from local).
// The door must carry the First Steps seeds:
//   node scripts/seed-first-steps.mjs ws://127.0.0.1:8099/xudanu?format=json
// Run:
//   PROBE_BASE=http://127.0.0.1:8099/ node e2e/probe-first-steps.mjs
let chromium;
try { ({ chromium } = await import("playwright")); } catch {}
if (!chromium) ({ chromium } = await import("playwright-core"));

const BASE = process.env.PROBE_BASE ?? "http://127.0.0.1:8099/";
const WALK1 = /First Steps — 1/;
const FAR_END = /First Steps — The Far End/;
const FRESENEL = /First Steps — The Fresnel Room/;
const WORK4 = /First Steps — 4/;
const WORK5 = /First Steps — 5/;
const WORK6 = /First Steps — 6/;
const ORIGINAL = /First Steps — The Original/;
const PROMPT = /name it a spread/;

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "  [ok]" : "  [FAIL]"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

const browser = await chromium.launch();

// ── Context 1: the gate's front door → the walk → follow → search →
// the shelf. One reader, first visit, nothing in localStorage.
{
  const page = await (await browser.newContext()).newPage();
  await page.goto(BASE);

  const walk = page.locator("#gate-walk");
  const walkText = (await walk.count()) === 1 ? (await walk.textContent())?.trim() : "";
  check("gate: the walk line", await walk.count() === 1, walkText);
  check("gate: walk names the ninety seconds", /ninety-second walk/.test(walkText));

  await walk.click();
  await page.waitForSelector("#scroll-a-0", { timeout: 15_000 });
  const rowTitle = async (tag, idx = 0) =>
    ((await page.locator(`#work-${tag}-${idx} .stack-work-title`).first().textContent()) ?? "").trim();
  const a0 = await rowTitle("a");
  check("walk: First Steps 1 in column A", WALK1.test(a0), a0.slice(0, 52));

  // the taught follow: the work's own underline, clicked
  await page.locator("#scroll-a-0 mark[data-link]").first().click();
  await page.waitForTimeout(800);
  const b0 = await rowTitle("b");
  check("follow: far work in the NEXT column", FAR_END.test(b0), b0.slice(0, 52));
  const beams = await page.locator("#beams > *").count();
  check("follow: the beam is drawn", beams > 0, `${beams} beam element(s)`);
  const status = (await page.locator("#head-status").textContent()) ?? "";
  check("follow: status names the far end", /column B/.test(status), status.trim().slice(0, 60));

  // the one-time save prompt: column B just filled while A stands
  // and nothing is saved — the room asks once, ~1.5s later
  await page.waitForTimeout(1800);
  const prompted = (await page.locator("#head-status").textContent()) ?? "";
  check("prompt: fires when a second column fills", PROMPT.test(prompted), prompted.trim().slice(0, 60));

  // the search scenario: steering is the ARROW KEYS (the focused
  // pane wears the accent border), then the hit lands where focus
  // stands — the room's real mechanism, exercised as taught
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(400);
  const focusedB = await page.locator("#pane-b.focused").count();
  check("steer: → moves focus to column B", focusedB === 1);
  await page.fill("#q", "fresnel");
  await page.press("#q", "Enter");
  await page.waitForSelector("#results a[data-work]", { timeout: 10_000 });
  const hits = page.locator("#results a[data-work]");
  let clicked = false;
  for (let i = 0; i < await hits.count(); i++) {
    const t = (await hits.nth(i).textContent()) ?? "";
    if (FRESENEL.test(t)) {
      await hits.nth(i).click();
      clicked = true;
      break;
    }
  }
  check("search: the Fresnel Room hit is offered", clicked);
  await page.waitForTimeout(700);
  const bTop = await rowTitle("b");
  check("search: hit stacks into the focused column", FRESENEL.test(bTop), bTop.slice(0, 52));

  // the prompt never fires twice: a third arrival sets a status of
  // its own ("already open"), and 1.8s later that status still
  // stands — a re-fired prompt would have clobbered it at +1.5s
  await page.locator("#library a[data-work]", { hasText: "First Steps — The Fresnel Room" }).first().click();
  await page.waitForTimeout(1800);
  const again = (await page.locator("#head-status").textContent()) ?? "";
  check("prompt: a later arrival does not re-fire it", !PROMPT.test(again) && /already open/.test(again), again.trim().slice(0, 60));

  // the shelf: spreads lead, ☰ carries its label
  const hs = (await page.locator("#library h3").allTextContents()).map((t) => t.trim());
  check("shelf: spreads section leads the docuverse", hs[0] === "spreads" && /docuverse/.test(hs[1] ?? ""), hs.join(" | "));
  const navLabel = ((await page.locator("#nav-toggle").textContent()) ?? "").trim();
  check("shelf: ☰ carries the shelf label", /shelf/.test(navLabel), navLabel);

  // the glossary: the room's words, one tap away inside the shelf —
  // collapsed by default (no front-loaded sheet), between spreads
  // and the docuverse list
  const gl = page.locator("#glossary");
  check("glossary: present and collapsed", (await gl.count()) === 1 && (await gl.getAttribute("open")) === null);
  const seq = await page.evaluate(() => {
    const kids = Array.from(document.getElementById("library").children);
    const h3s = kids.filter((k) => k.tagName === "H3");
    return [kids.indexOf(h3s[0]), kids.indexOf(document.getElementById("glossary")), kids.indexOf(h3s[1])];
  });
  check("glossary: sits between spreads and docuverse", seq[0] < seq[1] && seq[1] < seq[2], `h3@${seq[0]} gl@${seq[1]} h3@${seq[2]}`);
  await gl.locator("summary").click();
  await page.waitForTimeout(250);
  const terms = await page.locator("#glossary .glossary-term").allTextContents();
  check("glossary: eight terms in the walk's order", terms.length === 8, terms.map((t) => t.split(" — ")[0]).join(" · "));
  check("glossary: twin passage names the ↩ tab", terms.some((t) => t.startsWith("twin passage") && t.includes("↩")));
  check("glossary: end-set names the ordinals", terms.some((t) => t.startsWith("end-set") && t.includes("ordinal")));

  // the series is whole: works 4, 5, 6 and The Original are offered
  const shelfTitles = await page.locator("#library a[data-work]").allTextContents();
  for (const [name, re] of [["4", WORK4], ["5", WORK5], ["6", WORK6], ["The Original", ORIGINAL]]) {
    check(`series: work ${name} is in the docuverse`, shelfTitles.some((t) => re.test(t)));
  }

  // the twin window: work 5 carries The Original's passage by
  // reference — the tab names the source, the content resolves live
  await page.locator("#library a[data-work]", { hasText: "First Steps — 5" }).first().click();
  await page.waitForSelector("#scroll-b-0 .tbox-tab", { timeout: 10_000 });
  check("twin: the ↩ identity tab renders", true);
  // the work-5 click re-rendered the whole tree — the glossary the
  // reader opened above must still be open (the toggle listener
  // carries it across renders)
  check("glossary: stays open across a re-render", (await page.locator("#glossary").getAttribute("open")) !== null);
  const tabTitle = (await page.locator("#scroll-b-0 .tbox-tab").first().getAttribute("title")) ?? "";
  check("twin: the tab names The Original", /The Original/.test(tabTitle), tabTitle.slice(0, 60));
  const w5body = (await page.locator("#scroll-b-0").textContent()) ?? "";
  check("twin: the window's content resolves live", /A lighthouse keeps no copy of its light/.test(w5body));
  await page.locator("#scroll-b-0 .tbox-tab").first().click();
  await page.waitForTimeout(800);
  const bNow = await rowTitle("b");
  check("twin: the tab opens The Original", ORIGINAL.test(bNow), bNow.slice(0, 52));

  // seats: junk seat entries heal — a corrupt spread still restores
  const walkId = await page.locator("#library a[data-work]", { hasText: "First Steps — 1" }).first().getAttribute("data-work");
  await page.evaluate((id) => {
    const map = JSON.parse(localStorage.getItem("xudanu_classic_spreads") ?? "{}");
    map.junky = {
      cols: { a: [Number(id)], b: [], c: [] },
      expanded: [],
      seats: { a: "garbage", b: -5, c: [1, 2, 3] },
      at: Date.now(),
    };
    localStorage.setItem("xudanu_classic_spreads", JSON.stringify(map));
  }, walkId);
  // a render (any open) brings the new spread row into the shelf
  await page.locator("#library a[data-work]", { hasText: "First Steps — 2" }).first().click();
  await page.waitForTimeout(500);
  await page.locator('a[data-spread="junky"]').click();
  await page.waitForTimeout(800);
  const junkStatus = (await page.locator("#head-status").textContent()) ?? "";
  check("seats: junk entries heal — the spread restores", /spread restored — junky/.test(junkStatus), junkStatus.trim().slice(0, 60));
  const junkTop = await page.evaluate(() => document.getElementById("scroll-a")?.scrollTop ?? -1);
  check("seats: junk heals to the top of the column", junkTop === 0, `scrollTop ${junkTop}`);
}

// ── Context 2: the home article's walk link — a reader who connects
// without the gate line (empty state, no saved session).
{
  const page = await (await browser.newContext()).newPage();
  await page.goto(BASE);
  await page.click("#connect");
  await page.waitForSelector("#home-walk", { timeout: 15_000 });
  check("home article: the walk link is present", true, "connected empty state");
  await page.click("#home-walk");
  await page.waitForSelector("#scroll-a-0", { timeout: 10_000 });
  const t = ((await page.locator("#work-a-0 .stack-work-title").first().textContent()) ?? "").trim();
  check("home walk: opens First Steps 1", WALK1.test(t), t.slice(0, 52));
}

await browser.close();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed — the docent's first slice is alive");
