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
