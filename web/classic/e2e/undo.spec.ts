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
 *  server. Undo must agree with this, not just with the client's
 *  rendering. */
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

test.describe("undo — the way back after the click", () => {
  test("⌘Z takes back a fresh connection: underline, beam and server record all leave", async ({ page }) => {
    await connect(page);
    const { a, b } = await makeWorks(
      page,
      { text: "UNDO LINK ONE.\nthe origin passage stands here" },
      { text: "UNDO LINK FAR.\nthe far end" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("UNDO LINK ONE");

    // connect A → B through the UI: select, hold, pick the far work
    const TEXT = "UNDO LINK ONE.\nthe origin passage stands here";
    const s = TEXT.indexOf("origin passage");
    await selectSpan(page, "#scroll-a-0", s, s + "origin passage".length);
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    await expect(page.locator("#head-status")).toContainText("origin held");
    await page.fill("#q", "UNDO LINK FAR");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(page.locator("#type-panel")).toBeVisible();
    await page.locator('button.type-pick[data-type="2"]').click();
    await expect(page.locator("#head-status")).toContainText("connection made — ⌘Z takes it back");

    // both surfaces show it, and so does the wire
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);
    await expect(page.locator("#beams path:not(.beam-hit)")).toHaveCount(1);
    expect(await serverLinks(page, a)).toHaveLength(1);
    expect(await serverLinks(page, b)).toHaveLength(1);

    // the way back
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("connection taken back");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(0);
    await expect(page.locator("#beams path:not(.beam-hit)")).toHaveCount(0);
    expect(await serverLinks(page, a)).toHaveLength(0);
    expect(await serverLinks(page, b)).toHaveLength(0);
  });

  test("⌘Z takes back a gather: the ordinal leaves, the link returns to its created shape", async ({ page }) => {
    await connect(page);
    const TEXT = "UNDO GATHER WORK.\nfirst passage lives here\nsecond passage also here";
    const s1 = TEXT.indexOf("first passage");
    const s2 = TEXT.indexOf("second passage");
    const { a } = await makeWorks(
      page,
      { text: TEXT },
      { text: "far end for the undo gather demo" },
      { excerpt: "first passage", start: s1, end: s1 + 13 },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("UNDO GATHER");

    // gather the second passage into the existing end
    await selectSpan(page, "#scroll-a-0", s2, s2 + 16);
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    const pick = page.locator(".gather-pick").first();
    await expect(pick).toBeVisible();
    await pick.click();
    await expect(page.locator("#head-status")).toContainText("gathered — the passage joined the end (⌘Z takes it back)");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(2);
    await expect(page.locator("#scroll-a-0 .ord")).toHaveCount(2);

    // the wire holds both members
    const mid = await serverLinks(page, a);
    expect(mid).toHaveLength(1);
    expect(endMembers(mid[0])).toHaveLength(2);

    // the way back: the passage leaves with its ordinal, and the link
    // returns to its created shape — the origin passage rides in
    // origin_ref, and the end the gather built dissolves with its
    // last attachment
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("gather taken back");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);
    await expect(page.locator("#scroll-a-0 .ord")).toHaveCount(0);
    const after = await serverLinks(page, a);
    expect(after).toHaveLength(1);
    expect(endMembers(after[0])).toHaveLength(0);
    expect(JSON.stringify(after[0])).toContain("first passage");
    expect(JSON.stringify(after[0])).not.toContain("second passage");
  });

  test("undo walks back several moves, newest first, until it has nothing left", async ({ page }) => {
    await connect(page);
    const TEXT = "UNDO WALK WORK.\nfirst passage to connect\nsecond passage to gather";
    const s1 = TEXT.indexOf("first passage");
    const s2 = TEXT.indexOf("second passage");
    const { a } = await makeWorks(
      page,
      { text: TEXT },
      { text: "far end for the walk-back demo" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("UNDO WALK");

    // move one: a connection on the first passage
    await selectSpan(page, "#scroll-a-0", s1, s1 + 21);
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    await expect(page.locator("#head-status")).toContainText("origin held");
    await page.fill("#q", "far end for the walk-back");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(page.locator("#type-panel")).toBeVisible();
    await page.locator('button.type-pick[data-type="2"]').click();
    await expect(page.locator("#head-status")).toContainText("connection made");

    // move two: a gather of the second passage into that connection
    await selectSpan(page, "#scroll-a-0", s2, s2 + 16);
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    const pick = page.locator(".gather-pick").first();
    await expect(pick).toBeVisible();
    await pick.click();
    await expect(page.locator("#head-status")).toContainText("gathered");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(2);

    // newest first: the gather leaves, the connection stays — the
    // end the gather built dissolves with its attachment, the origin
    // passage rides in origin_ref
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("gather taken back");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);
    const mid = await serverLinks(page, a);
    expect(mid).toHaveLength(1);
    expect(endMembers(mid[0])).toHaveLength(0);

    // then the connection itself
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("connection taken back");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(0);
    expect(await serverLinks(page, a)).toHaveLength(0);

    // and then nothing more — said plainly, nothing touched
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("nothing to undo");
  });

  test("a connection made from a work stacked lower in a column undoes there, stack intact", async ({ page }) => {
    await connect(page);
    const { a: low } = await makeWorks(
      page,
      { text: "UNDO LOW WORK.\nthe lower work's passage stands here" },
      { text: "UNDO TOP WORK.\nthe top work" },
    );
    const { a: far } = await makeWorks(
      page,
      { text: "UNDO STACK FAR.\nthe far end for the stacked demo" },
      { text: "UNDO SPARE.\nnever opened" },
    );

    // open the low work, then stack another on top of it
    await openHash(page, low);
    await expect(activeTitle(page, "a")).toContainText("UNDO LOW");
    await page.fill("#q", "UNDO TOP WORK");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(activeTitle(page, "a")).toContainText("UNDO TOP");

    // the low work collapsed below — expand it back in place
    await page.locator("#work-a-1 .stack-work-title").click();
    await expect(page.locator("#scroll-a-1")).toBeVisible();

    // select a passage in the LOWER work and connect from there
    const TEXT = "UNDO LOW WORK.\nthe lower work's passage stands here";
    const s = TEXT.indexOf("lower work's passage");
    await selectSpan(page, "#scroll-a-1", s, s + "lower work's passage".length);
    await page.locator('[data-link-pane="a"][data-work-idx="1"]').click();
    await expect(page.locator("#head-status")).toContainText("origin held");

    await page.fill("#q", "UNDO STACK FAR");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(page.locator("#type-panel")).toBeVisible();
    await page.locator('button.type-pick[data-type="2"]').click();
    await expect(page.locator("#head-status")).toContainText("connection made");

    // the underline sits in the lower work's own body
    await expect(page.locator("#scroll-a-1 mark[data-link]")).toHaveCount(1);
    expect(await serverLinks(page, low)).toHaveLength(1);

    // the way back — the stack does not reshuffle around it
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("connection taken back");
    await expect(page.locator("#scroll-a-1 mark[data-link]")).toHaveCount(0);
    await expect(page.locator("#scroll-a-1")).toBeVisible();
    await expect(activeTitle(page, "a")).toContainText("UNDO TOP");
    expect(await serverLinks(page, low)).toHaveLength(0);
    expect(await serverLinks(page, far)).toHaveLength(0);
  });

  test("a connection made passage-to-passage (⤳) undoes on both sides, in place", async ({ page }) => {
    await connect(page);
    const { a: near } = await makeWorks(
      page,
      { text: "UNDO PP NEAR.\nthe near passage stands here" },
      { text: "UNDO PP FARW.\nthe far passage stands here" },
    );
    // both works end up in one column: the far work stacks on top
    await openHash(page, near);
    await expect(activeTitle(page, "a")).toContainText("UNDO PP NEAR");
    await page.fill("#q", "UNDO PP FARW");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(activeTitle(page, "a")).toContainText("UNDO PP FARW");
    await page.locator("#work-a-1 .stack-work-title").click();
    await expect(page.locator("#scroll-a-1")).toBeVisible();

    // hold the near passage (in the work stacked lower)...
    const NEAR = "UNDO PP NEAR.\nthe near passage stands here";
    const ns = NEAR.indexOf("near passage");
    await selectSpan(page, "#scroll-a-1", ns, ns + "near passage".length);
    await page.locator('[data-link-pane="a"][data-work-idx="1"]').click();
    await expect(page.locator("#head-status")).toContainText("origin held");

    // ...then select the far passage in the top work and take the ⤳
    const FAR = "UNDO PP FARW.\nthe far passage stands here";
    const fs = FAR.indexOf("far passage");
    await selectSpan(page, "#scroll-a-0", fs, fs + "far passage".length);
    await expect(page.locator("#sel-connect")).toContainText("make this the far end");
    await page.locator("#sel-connect").click();
    await expect(page.locator("#type-panel")).toBeVisible();
    await page.locator('button.type-pick[data-type="2"]').click();
    await expect(page.locator("#head-status")).toContainText("connection made");

    // both works carry their half of the connection
    await expect(page.locator("#scroll-a-1 mark[data-link]")).toHaveCount(1);
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);
    const made = await serverLinks(page, near);
    expect(made).toHaveLength(1);
    expect(JSON.stringify(made[0])).toContain("near passage");
    expect(JSON.stringify(made[0])).toContain("far passage");

    // the way back: both halves leave, neither work moves
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("connection taken back");
    await expect(page.locator("#scroll-a-1 mark[data-link]")).toHaveCount(0);
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(0);
    await expect(page.locator("#scroll-a-1")).toBeVisible();
    expect(await serverLinks(page, near)).toHaveLength(0);
  });

  test("while a field holds the keyboard, ⌘Z stays the field's — the ledger keeps its move", async ({ page }) => {
    await connect(page);
    const { a } = await makeWorks(
      page,
      { text: "UNDO FIELD ONE.\nthe origin passage stands here" },
      { text: "UNDO FIELD FAR.\nthe far end" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("UNDO FIELD");

    const TEXT = "UNDO FIELD ONE.\nthe origin passage stands here";
    const s = TEXT.indexOf("origin passage");
    await selectSpan(page, "#scroll-a-0", s, s + "origin passage".length);
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    await expect(page.locator("#head-status")).toContainText("origin held");
    await page.fill("#q", "UNDO FIELD FAR");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await page.locator('button.type-pick[data-type="2"]').click();
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);

    // the search box has focus: ⌘Z is its own undo, not ours
    await page.fill("#q", "typing here");
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);
    expect(await serverLinks(page, a)).toHaveLength(1);

    // blur the field and the same key takes the link back
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("connection taken back");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(0);
    expect(await serverLinks(page, a)).toHaveLength(0);
  });

  test("the ledger is per-session: after a reload the link stands, ⌘Z declines politely", async ({ page }) => {
    await connect(page);
    const { a } = await makeWorks(
      page,
      { text: "UNDO RELOAD ONE.\nthe origin passage stands here" },
      { text: "UNDO RELOAD FAR.\nthe far end" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("UNDO RELOAD");

    const TEXT = "UNDO RELOAD ONE.\nthe origin passage stands here";
    const s = TEXT.indexOf("origin passage");
    await selectSpan(page, "#scroll-a-0", s, s + "origin passage".length);
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    await expect(page.locator("#head-status")).toContainText("origin held");
    await page.fill("#q", "UNDO RELOAD FAR");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await page.locator('button.type-pick[data-type="2"]').click();
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);

    // a reload is a new session: no ledger, but the link persists
    await page.reload();
    await connect(page);
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("UNDO RELOAD");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);
    expect(await serverLinks(page, a)).toHaveLength(1);

    // ⌘Z says what is true: nothing of THIS session to undo
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("nothing to undo");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);
    expect(await serverLinks(page, a)).toHaveLength(1);
  });

  test("undo during a held draft takes back the last commit and leaves the draft alive", async ({ page }) => {
    await connect(page);
    const TEXT = "UNDO DRAFT ONE.\nfirst passage here\nsecond passage here";
    const s1 = TEXT.indexOf("first passage");
    const s2 = TEXT.indexOf("second passage");
    const { a } = await makeWorks(
      page,
      { text: TEXT },
      { text: "UNDO DRAFT FAR.\nthe far end" },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("UNDO DRAFT");

    // commit one connection...
    await selectSpan(page, "#scroll-a-0", s1, s1 + 13);
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    await expect(page.locator("#head-status")).toContainText("origin held");
    await page.fill("#q", "UNDO DRAFT FAR");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await page.locator('button.type-pick[data-type="2"]').click();
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);

    // ...then hold a second draft before undoing the first
    await selectSpan(page, "#scroll-a-0", s2, s2 + 16);
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    await expect(page.locator("#head-status")).toContainText("origin held");

    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("connection taken back");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(0);

    // the draft survived: completing it still lands a connection
    await page.fill("#q", "UNDO DRAFT FAR");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(page.locator("#type-panel")).toBeVisible();
    await page.locator('button.type-pick[data-type="2"]').click();
    await expect(page.locator("#head-status")).toContainText("connection made");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toContainText("second passage");
  });
});
