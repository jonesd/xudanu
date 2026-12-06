import { test, expect, type Page } from "@playwright/test";
import { openHash, connect, makeWorks, activeTitle } from "./helpers";

/** Select a character range inside a work's body by walking its text
 *  nodes — plain text offsets, as the works store them. */
async function selectSpan(page: Page, bodySel: string, start: number, end: number): Promise<void> {
  await page.evaluate(([sel, start, end]) => {
    const pre = document.querySelector(`${sel} pre`)!;
    const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    let pos = 0;
    let started = false;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!started && pos + node.length > start) {
        r.setStart(node, start - pos);
        started = true;
      }
      if (started && pos + node.length >= end) {
        r.setEnd(node, end - pos);
        break;
      }
      pos += node.length;
    }
    const s = window.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
  }, [bodySel, start, end]);
}

/** Wire truth: the links a work currently carries, straight from the
 *  server. The windows posture must agree with this, not just with
 *  the center window's rendering. */
async function serverLinks(page: Page, workId: number): Promise<unknown[]> {
  return page.evaluate(async (wid) => {
    const ws = new WebSocket(`ws://${location.host}/xudanu?format=json&version=2`);
    await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error("ws")); });
    let id = 1;
    const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
    ws.addEventListener("message", (ev) => {
      const f = JSON.parse(ev.data);
      if ((f.type === "response" || f.type === "error") && pending.has(f.id)) {
        const p = pending.get(f.id)!; pending.delete(f.id);
        f.type === "error" ? p.rej(new Error(f.message)) : p.res(f.value?.value ?? f.value);
      }
    });
    const req = (op: string, payload: Record<string, unknown> = {}) =>
      new Promise<unknown>((res, rej) => {
        const i = id++; pending.set(i, { res, rej });
        ws.send(JSON.stringify({ v: 2, type: "request", id: i, op, payload }));
        setTimeout(() => rej(new Error(`timeout: ${op}`)), 5000);
      });
    await req("session_connect");
    await req("session_login_public");
    const r = await req("link_list_for_work", { work_id: wid });
    ws.close();
    return Array.isArray(r) ? r : (r?.entries ?? []);
  }, workId);
}

/** The members of a link's end-sets, flattened: [name, refs] pairs
 *  where each ref is one gathered passage. */
function endMembers(link: unknown): unknown[] {
  const sets = (link as { end_sets?: [string, unknown][] }).end_sets ?? [];
  return sets.flatMap(([, members]) => (Array.isArray(members) ? members : [members]));
}

/** A [start, end) span of a known substring — the plain text offsets
 *  the works store, computed against the source text. */
function span(text: string, needle: string): [number, number] {
  const s = text.indexOf(needle);
  return [s, s + needle.length];
}

/** Wire setup: several works and several disagreement connections
 *  between them, passage-to-passage (marks on BOTH ends). Links name
 *  works by index into `works`. This is the shape of a quarrel:
 *  repeated connections between few documents. Returns created ids. */
async function makeNet(
  page: Page,
  works: { text: string }[],
  links: { from: number; to: number; near: [number, number]; far: [number, number] }[],
): Promise<{ ids: number[]; linkIds: number[] }> {
  return page.evaluate(async ({ works, links }) => {
    const ws = new WebSocket(`ws://${location.host}/xudanu?format=json&version=2`);
    await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error("ws")); });
    let id = 1;
    const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
    ws.addEventListener("message", (ev) => {
      const f = JSON.parse(ev.data);
      if ((f.type === "response" || f.type === "error") && pending.has(f.id)) {
        const p = pending.get(f.id)!; pending.delete(f.id);
        f.type === "error" ? p.rej(new Error(f.message)) : p.res(f.value?.value ?? f.value);
      }
    });
    const req = (op: string, payload: Record<string, unknown> = {}) =>
      new Promise<unknown>((res, rej) => {
        const i = id++; pending.set(i, { res, rej });
        ws.send(JSON.stringify({ v: 2, type: "request", id: i, op, payload }));
        setTimeout(() => rej(new Error(`timeout: ${op}`)), 5000);
      });
    await req("session_connect");
    await req("session_login_public");
    const ids: number[] = [];
    for (const w of works) ids.push((await req("work_create", { edition: { text: w.text } })) as number);
    const mkRef = (work: number, r: [number, number], text: string) => ({
      kind: "single",
      work_context: work,
      original_context: null,
      path_context: null,
      excerpt: text.slice(r[0], r[1]),
      start_position: r[0],
      end_position: r[1],
    });
    const linkIds: number[] = [];
    for (const l of links) {
      linkIds.push((await req("link_create", {
        origin: ids[l.from],
        destination: ids[l.to],
        origin_ref: mkRef(ids[l.from], l.near, works[l.from].text),
        destination_ref: mkRef(ids[l.to], l.far, works[l.to].text),
        link_types: [2],
      })) as number);
    }
    ws.close();
    return { ids, linkIds };
  }, { works, links });
}

test.describe("windows posture — connecting from the center window", () => {
  test("the kinds of connection appear over the stage: hold from the center, pick the far work, all six kinds offered", async ({ page }) => {
    await connect(page);
    const { a, b } = await makeWorks(
      page,
      { text: "WIN LINK ONE.\nthe near passage stands here" },
      { text: "WIN LINK FAR.\nthe far end" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("WIN LINK ONE");

    // into the windows posture — the work becomes the center window
    await page.locator("#mode-toggle").click();
    await expect(page.locator("#stage")).toBeVisible();
    await expect(page.locator("#win-center h2")).toContainText("WIN LINK ONE");

    // select a passage in the CENTER body: the floating ⧉ must ride it
    const TEXT = "WIN LINK ONE.\nthe near passage stands here";
    const s = TEXT.indexOf("near passage");
    await selectSpan(page, "#body-center", s, s + "near passage".length);
    await expect(page.locator("#sel-connect")).toContainText("connect this selection");
    await page.locator("#sel-connect").click();
    await expect(page.locator("#head-status")).toContainText("origin held");

    // pick the far work from search — the panel with the kinds of
    // connection appears over the stage (it used to never render:
    // only the panes grid carried it, and windows had no grid)
    await page.fill("#q", "WIN LINK FAR");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(page.locator("#type-panel")).toBeVisible();
    await expect(page.locator("#type-panel h3")).toContainText("WIN LINK FAR");
    // the six universal kinds are offered; this server's registered
    // kinds ride in their own group below them
    for (const t of [1, 2, 3, 4, 5, 6]) {
      await expect(page.locator(`#type-panel button.type-pick[data-type="${t}"]`)).toBeVisible();
    }

    // commit: the underline lands in the center, a chip joins the
    // footer, and the wire agrees
    await page.locator('button.type-pick[data-type="2"]').click();
    await expect(page.locator("#head-status")).toContainText("connection made");
    await expect(page.locator("#body-center mark[data-link]")).toHaveCount(1);
    await expect(page.locator("#body-center mark[data-link]")).toContainText("near passage");
    await expect(page.locator("#win-center .chip[data-chip-link]")).toHaveCount(1);
    const made = await serverLinks(page, a);
    expect(made).toHaveLength(1);
    expect(JSON.stringify(made[0])).toContain("near passage");
    expect(await serverLinks(page, b)).toHaveLength(1);
  });

  test("⌘Z takes it back from the windows posture: underline, chip and server record all leave, the center stays", async ({ page }) => {
    await connect(page);
    const { a, b } = await makeWorks(
      page,
      { text: "WIN UNDO ONE.\nthe near passage stands here" },
      { text: "WIN UNDO FAR.\nthe far end" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("WIN UNDO ONE");
    await page.locator("#mode-toggle").click();
    await expect(page.locator("#win-center h2")).toContainText("WIN UNDO ONE");

    // make the connection entirely within the windows posture
    const TEXT = "WIN UNDO ONE.\nthe near passage stands here";
    const s = TEXT.indexOf("near passage");
    await selectSpan(page, "#body-center", s, s + "near passage".length);
    await page.locator("#sel-connect").click();
    await expect(page.locator("#head-status")).toContainText("origin held");
    await page.fill("#q", "WIN UNDO FAR");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await page.locator('button.type-pick[data-type="2"]').click();
    await expect(page.locator("#body-center mark[data-link]")).toHaveCount(1);

    // the way back — the center work itself does not move
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("connection taken back");
    await expect(page.locator("#body-center mark[data-link]")).toHaveCount(0);
    await expect(page.locator("#win-center .chip[data-chip-link]")).toHaveCount(0);
    await expect(page.locator("#win-center h2")).toContainText("WIN UNDO ONE");
    expect(await serverLinks(page, a)).toHaveLength(0);
    expect(await serverLinks(page, b)).toHaveLength(0);
  });

  test("a gather made in the windows posture joins the end, and ⌘Z dissolves it back to the created shape", async ({ page }) => {
    await connect(page);
    const TEXT = "WIN GATHER WORK.\nfirst passage lives here\nsecond passage also here";
    const s1 = TEXT.indexOf("first passage");
    const s2 = TEXT.indexOf("second passage");
    const { a } = await makeWorks(
      page,
      { text: TEXT },
      { text: "far end for the windows gather demo" },
      { excerpt: "first passage", start: s1, end: s1 + 13 },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("WIN GATHER");
    await page.locator("#mode-toggle").click();
    await expect(page.locator("#win-center h2")).toContainText("WIN GATHER");

    // hold the second passage from the center: the gather panel —
    // another pane-grid child that never rendered here before — must
    // appear over the stage with the end it can join
    await selectSpan(page, "#body-center", s2, s2 + 16);
    await page.locator("#sel-connect").click();
    const pick = page.locator(".gather-pick").first();
    await expect(pick).toBeVisible();
    await pick.click();
    await expect(page.locator("#head-status")).toContainText("gathered");

    // the wire holds both members of the end
    const mid = await serverLinks(page, a);
    expect(mid).toHaveLength(1);
    expect(endMembers(mid[0])).toHaveLength(2);

    // the way back: the end dissolves with its attachment and the
    // link returns to its created shape
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("gather taken back");
    const after = await serverLinks(page, a);
    expect(after).toHaveLength(1);
    expect(endMembers(after[0])).toHaveLength(0);
    expect(JSON.stringify(after[0])).toContain("first passage");
    expect(JSON.stringify(after[0])).not.toContain("second passage");
    await expect(page.locator("#win-center h2")).toContainText("WIN GATHER");
  });
});

test.describe("windows posture — one window per work, however many connections reach it", () => {
  test("a quarrel of three connections aimed at one document opens it ONCE: one satellite, all three passages, three beams", async ({ page }) => {
    await connect(page);
    const A = "WIN QUARREL ONE.\nthe first claim stands here\nthe second claim stands here\nthe third claim stands here";
    const B = "WIN QUARREL FAR.\nthe first answer lives here\nthe second answer lives here\nthe third answer lives here";
    const { ids } = await makeNet(
      page,
      [{ text: A }, { text: B }],
      [
        { from: 0, to: 1, near: span(A, "first claim"), far: span(B, "first answer") },
        { from: 0, to: 1, near: span(A, "second claim"), far: span(B, "second answer") },
        { from: 0, to: 1, near: span(A, "third claim"), far: span(B, "third answer") },
      ],
    );
    const [a, b] = ids;
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("WIN QUARREL ONE");

    await page.locator("#mode-toggle").click();
    await expect(page.locator("#stage")).toBeVisible();

    // the whole quarrel aims at ONE document — it opens ONCE, not
    // once per connection (the satellite used to duplicate the far
    // work for every disagreement aimed at it)
    await expect(page.locator(".win.sat")).toHaveCount(1);
    await expect(page.locator(".win.sat h3")).toContainText("WIN QUARREL FAR");
    await expect(page.locator(".win.sat h3 .work-id")).toHaveText(`#${b}`);
    // all three disputed passages are marked inside that one window
    await expect(page.locator(".win.sat mark[data-link]")).toHaveCount(3);
    // one beam per connection, all landing on the same window
    await expect(page.locator("#beamfield path")).toHaveCount(3);
    // nothing left to unfold — every far work is already on stage
    await expect(page.locator("#unfold-all")).toHaveCount(0);
    // the three chips in the footer read as open
    await expect(page.locator("#win-center .chip[data-chip-link].open")).toHaveCount(3);

    // the beams sit still by default — motion is a response, not
    // ambience
    await expect(page.locator("#beamfield animate")).toHaveCount(0);
    await expect(page.locator("#beamfield path.lit")).toHaveCount(0);

    // a center mark whose far document is open joins and flashes
    // that window — and its beam flows toward it while the rest dim
    await page.locator("#body-center mark[data-link]").first().click();
    await expect(page.locator(`#win-W${b}`)).toHaveClass(/flash/);
    await expect(page.locator("#beamfield")).toHaveClass(/focused/);
    await expect(page.locator("#beamfield path.lit:not(.rev)")).toHaveCount(1);
    await expect(page.locator(".win.sat")).toHaveCount(1);

    // a satellite mark whose far end is the CENTER flashes the
    // center itself — the beam flows BACK toward it, in reverse
    await page.locator(".win.sat mark[data-link]").first().click();
    await expect(page.locator("#win-center")).toHaveClass(/flash/);
    await expect(page.locator("#beamfield path.lit.rev")).toHaveCount(1);
    await expect(page.locator(".win.sat")).toHaveCount(1);

    // the emphasis is brief — the stage returns to calm
    await page.waitForTimeout(1900);
    await expect(page.locator("#beamfield")).not.toHaveClass(/focused/);
    await expect(page.locator("#beamfield path.lit")).toHaveCount(0);
  });

  test("a connection followed from a satellite joins the far work's existing window — never a second copy of it", async ({ page }) => {
    await connect(page);
    const A = "WIN CHAIN ONE.\nthe origin passage stands here\nanother origin passage too";
    const B = "WIN CHAIN TWO.\nthe middle passage stands here\nanother middle passage too";
    const C = "WIN CHAIN THREE.\nthe far passage stands here\nanother far passage too";
    const { ids, linkIds } = await makeNet(
      page,
      [{ text: A }, { text: B }, { text: C }],
      [
        { from: 0, to: 1, near: span(A, "origin passage"), far: span(B, "middle passage") },
        { from: 0, to: 2, near: span(A, "another origin passage"), far: span(C, "far passage") },
        { from: 1, to: 2, near: span(B, "another middle passage"), far: span(C, "another far passage") },
      ],
    );
    const [a, b, c] = ids;
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("WIN CHAIN ONE");

    await page.locator("#mode-toggle").click();
    await expect(page.locator("#stage")).toBeVisible();

    // the center's two outbound connections open two windows
    await expect(page.locator(".win.sat")).toHaveCount(2);
    await expect(page.locator(`#win-W${b} h3`)).toContainText("WIN CHAIN TWO");
    await expect(page.locator(`#win-W${c} h3`)).toContainText("WIN CHAIN THREE");
    await expect(page.locator("#beamfield path")).toHaveCount(2);

    // the satellite B carries a connection of its own, aimed at C —
    // already open. Following it must JOIN C's window (a second beam
    // arrives there), not stack a second copy of C
    await page.locator(`#win-W${b} mark[data-link~="${linkIds[2]}"]`).click();
    await expect(page.locator(".win.sat")).toHaveCount(2);
    await expect(page.locator(`#win-W${c}`)).toHaveClass(/flash/);
    await expect(page.locator("#beamfield path")).toHaveCount(3);
    // C's window carries both of its disputed passages now
    await expect(page.locator(`#win-W${c} mark[data-link]`)).toHaveCount(2);
  });
});
