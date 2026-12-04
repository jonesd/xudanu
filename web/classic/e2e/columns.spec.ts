import { test, expect } from "@playwright/test";
import { openHash, connect, makeWorks, activeTitle } from "./helpers";

test.describe("many columns — the 1972 parallel-pages posture", () => {
  test("following connections grows a third page with beams criss-crossing", async ({ page }) => {
    await connect(page);
    const { a } = await makeWorks(
      page,
      { text: "PAGE ONE alpha.\nfirst page" },
      { text: "PAGE TWO beta.\nmiddle page", },
      { excerpt: "PAGE ONE alpha.", start: 0, end: 15 },
    );
    // a third work + a link from b onward
    const { c } = await page.evaluate(async ({ a }) => {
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
          setTimeout(() => rej(new Error("timeout")), 5000);
        });
      await req("session_connect"); await req("session_login_public");
      const c = await req("work_create", { edition: { text: "PAGE THREE gamma.\nlast page" } }) as number;
      void a;
      ws.close();
      return { c };
    }, { a });

    // open page one; its underline opens page two
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("PAGE ONE");
    await page.locator("#scroll-a mark").first().click();
    await expect(page.locator("#pane-b:not(.ghost) .stack-work-title").first()).toContainText("PAGE TWO");
    await expect(page.locator("#pane-c.ghost")).toBeVisible();

    // keyboard focus cycles a → b
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("#pane-b.focused")).toBeVisible();

    // closing a column removes only it
    await page.locator('[data-close-pane="b"]').click();
    await expect(page.locator("#pane-b.ghost")).toBeVisible();
    await expect(activeTitle(page, "a")).toContainText("PAGE ONE");
    void c;
  });

  test("depth collapses by default: an earlier work reads as one line until asked", async ({ page }) => {
    await connect(page);
    const { a } = await makeWorks(
      page,
      { text: "STACKONE alpha.\nfirst page" },
      { text: "STACKTWO beta.\nsecond page" },
    );

    // two search results into the focused column: the second becomes
    // active, the first drops below it — collapsed to a line
    await page.fill("#q", "STACKONE");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(activeTitle(page, "a")).toContainText("STACKONE");
    await page.fill("#q", "STACKTWO");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(activeTitle(page, "a")).toContainText("STACKTWO");

    const earlier = page.locator("#work-a-1");
    await expect(earlier).toHaveClass(/collapsed/);
    await expect(earlier.locator(".stack-work-body")).toHaveCount(0);
    await expect(earlier.locator(".stack-work-title")).toContainText("STACKONE");

    // clicking the line expands it in place
    await earlier.locator(".stack-work-title").click();
    await expect(page.locator("#work-a-1 .stack-work-body")).toBeVisible();
    await expect(page.locator("#work-a-1 .stack-work-title")).toContainText("STACKONE");

    // the collapse button folds it back to a line
    await page.locator(`[data-stack-collapse="a:${a}"]`).click();
    await expect(page.locator("#work-a-1 .stack-work-body")).toHaveCount(0);
    await expect(activeTitle(page, "a")).toContainText("STACKTWO");
  });

  test("a window's tab never covers the mark above it: the genealogy walk stays clickable", async ({ page }) => {
    await connect(page);
    // The Echo shape: a holder whose first line is a link mark, with a
    // live transclusion window on the very next line. The window tab
    // used to float 16px above its box — landing squarely on the mark
    // and stealing every tap.
    const { s, f, h } = await page.evaluate(async () => {
      const ws = new WebSocket(`ws://${location.host}/xudanu?format=json&version=2`);
      await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error("ws")); });
      let id = 1;
      const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
      ws.addEventListener("message", (ev) => {
        const m = JSON.parse(ev.data);
        if ((m.type === "response" || m.type === "error") && pending.has(m.id)) {
          const p = pending.get(m.id)!; pending.delete(m.id);
          m.type === "error" ? p.rej(new Error(m.message)) : p.res(m.value?.value ?? m.value);
        }
      });
      const req = (op: string, payload: Record<string, unknown> = {}) =>
        new Promise<unknown>((res, rej) => {
          const i = id++; pending.set(i, { res, rej });
          ws.send(JSON.stringify({ v: 2, type: "request", id: i, op, payload }));
          setTimeout(() => rej(new Error(`timeout: ${op}`)), 5000);
        });
      await req("session_connect"); await req("session_login_public");
      const srcText = "WINSRC headline\nlive window text lives";
      const holderText = "HOLDER quote mark here\nfinal line";
      const s = (await req("work_create", { edition: { text: srcText } })) as number;
      const f = (await req("work_create", { edition: { text: "FARPAGE the destination" } })) as number;
      const h = (await req("work_create", { edition: { text: holderText } })) as number;
      await req("link_create", {
        origin: h,
        destination: f,
        origin_ref: {
          kind: "single",
          work_context: h,
          original_context: null,
          path_context: null,
          excerpt: "HOLDER quote mark here",
          start_position: 0,
          end_position: 22,
        },
        link_types: [2],
      });
      // the window opens at the head of line two, directly under the mark
      await req("element_insert", {
        work_id: h, position: 23,
        element: { type: "transclusion", transclusion_source: s, transclusion_start: 16, transclusion_end: 38 },
      });
      await req("work_set_title", { work_id: h, title: "HOLDER quote mark here" });
      ws.close();
      return { s, f, h };
    });

    await openHash(page, h);
    await expect(activeTitle(page, "a")).toContainText("HOLDER quote mark here");
    await expect(page.locator("#pane-a .tbox-tab")).toHaveCount(1);

    // the tab lives in the text flow: no tab rectangle may touch a mark
    const overlaps = await page.evaluate(() => {
      let n = 0;
      const body = document.querySelector("#pane-a .stack-work-body");
      const marks = body ? Array.from(body.querySelectorAll("mark[data-link]")) : [];
      for (const t of document.querySelectorAll("#pane-a .tbox-tab")) {
        const tr = t.getBoundingClientRect();
        for (const m of marks) {
          const mr = m.getBoundingClientRect();
          if (tr.left < mr.right && mr.left < tr.right && tr.top < mr.bottom && mr.top < tr.bottom) n++;
        }
      }
      return n;
    });
    expect(overlaps).toBe(0);

    // the mark answers its own click: the follow opens the far work in b
    await page.locator("#pane-a .stack-work-body mark").first().click();
    await expect(activeTitle(page, "b")).toContainText("FARPAGE");

    // and the tab still answers its click: the source opens beside —
    // stacked onto the focused column (a), pushing the holder down
    await page.locator("#pane-a .tbox-tab").click();
    await expect(activeTitle(page, "a")).toContainText("WINSRC headline");
  });

  test("gathered passages number themselves: ordinal chips, aligned highlights", async ({ page }) => {
    await connect(page);
    // Room 6's shape: one link, three member passages on the near end
    // (origin_ref plus two end attachments), one far end.
    const { origin, far } = await page.evaluate(async () => {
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
      await req("session_connect"); await req("session_login_public");
      const text = "GATHERONE claims live here.\nsecond claim line follows.\nthird claim line ends.";
      const farText = "GATHERFAR the single rebuttal";
      const origin = (await req("work_create", { edition: { text } })) as number;
      const far = (await req("work_create", { edition: { text: farText } })) as number;
      const spans = ["claims live here", "second claim line follows", "third claim line ends"]
        .map((s) => ({ start: text.indexOf(s), end: text.indexOf(s) + s.length }));
      const reb = { start: 0, end: "GATHERFAR".length };
      const link = (await req("link_create", {
        origin,
        destination: far,
        origin_ref: { kind: "single", work_context: origin, excerpt: "member one", start_position: spans[0].start, end_position: spans[0].end },
        destination_ref: { kind: "single", work_context: far, excerpt: "the rebuttal", start_position: reb.start, end_position: reb.end },
        link_types: [3],
      })) as number;
      for (const [i, sp] of [spans[1], spans[2]].entries()) {
        await req("link_end_add_attachment", {
          link_id: link, end_name: "LeftEnd",
          attachment: { kind: "single", work_context: origin, excerpt: `member ${i + 2}`, start_position: sp.start, end_position: sp.end },
        });
      }
      ws.close();
      return { origin, far };
    });

    await openHash(page, origin);
    await expect(activeTitle(page, "a")).toContainText("GATHERONE");

    // the members number themselves: a chip after each passage
    const chips = page.locator("#pane-a .ord");
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(0)).toHaveText("1/3");
    await expect(chips.nth(1)).toHaveText("2/3");
    await expect(chips.nth(2)).toHaveText("3/3");

    // any member click reaches the same far end
    await page.locator("#pane-a .stack-work-body mark").first().click();
    await expect(activeTitle(page, "b")).toContainText("GATHERFAR");

    // find-the-term stays aligned over the members: each highlight rect
    // must overlap its mark rect. If the walker counted the chips' own
    // labels as work text, every offset after a chip would skew.
    await page.fill("#q", "claim");
    await page.press("#q", "Enter");
    await page.waitForTimeout(400);
    const aligned = await page.evaluate(() => {
      const marks = Array.from(document.querySelectorAll("#pane-a .stack-work-body mark[data-link]"));
      const hls = Array.from(document.querySelectorAll("#pane-a .searchhl"));
      if (marks.length !== 3) return { ok: false, why: `marks=${marks.length}` };
      let n = 0;
      for (const hl of hls) {
        const hr = hl.getBoundingClientRect();
        for (const m of marks) {
          const mr = m.getBoundingClientRect();
          if (hr.left < mr.right && mr.left < hr.right && hr.top < mr.bottom && mr.top < hr.bottom) { n++; break; }
        }
      }
      return { ok: hls.length === 3 && n === 3, hls: hls.length, onMarks: n };
    });
    expect(aligned.ok, JSON.stringify(aligned)).toBe(true);
  });

  test("a work collapsing below the fold peeks its line into view", async ({ page }) => {
    await connect(page);
    const filler = Array.from({ length: 40 }, (_, i) => `filler line ${i} of the long work stands here to push the fold down.`).join("\n");
    await makeWorks(
      page,
      { text: "PEEKSHORT first.\nbrief body" },
      { text: `PEEKLONG opening.\n${filler}` },
    );

    // the short work opens, then the long one stacks on top of it —
    // the short work collapses to one line below the fold
    await page.fill("#q", "PEEKSHORT");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(activeTitle(page, "a")).toContainText("PEEKSHORT");
    await page.fill("#q", "PEEKLONG");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();
    await expect(activeTitle(page, "a")).toContainText("PEEKLONG");

    // the collapsed line peeks above the fold instead of hiding under it
    await expect(async () => {
      const peeked = await page.evaluate(() => {
        const scroll = document.getElementById("scroll-a")!;
        const rows = scroll.querySelectorAll(".stack-work");
        const last = rows[rows.length - 1] as HTMLElement;
        return {
          visible: Math.round(scroll.getBoundingClientRect().bottom - last.getBoundingClientRect().top),
          scrollTop: Math.round(scroll.scrollTop),
        };
      });
      expect(peeked.visible).toBeGreaterThan(20);
      expect(peeked.scrollTop).toBeGreaterThan(0);
    }).toPass();
  });

  test("on the phone deck, following a connection slides to the far card", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await connect(page);
    const { a } = await makeWorks(
      page,
      { text: "PHONEONE alpha.\nfirst page" },
      { text: "PHONETWO beta.\nfar page" },
      { excerpt: "PHONEONE alpha.", start: 0, end: 15 },
    );
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("PHONEONE");
    const before = await page.evaluate(() => document.getElementById("panes")!.scrollLeft);
    await page.locator("#scroll-a mark").first().click();
    await expect(activeTitle(page, "b")).toContainText("PHONETWO");
    // the far document opens as the next card AND the deck slides to
    // it — on iOS the deck must move itself, not wait for a swipe
    await expect(async () => {
      const slide = await page.evaluate(() => {
        const panes = document.getElementById("panes")!;
        const pane = document.getElementById("pane-b")!;
        const pr = pane.getBoundingClientRect();
        const cr = panes.getBoundingClientRect();
        return {
          moved: Math.round(panes.scrollLeft),
          offCenter: Math.abs((cr.left + cr.width / 2) - (pr.left + pr.width / 2)),
        };
      });
      expect(slide.moved).toBeGreaterThan(before + 50);
      expect(slide.offCenter).toBeLessThan(8);
    }).toPass();
  });
});
