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

/** Register a custom link kind through the wire: create the
 *  definition work (the work IS the type), then link_type_register —
 *  the type's id must equal the definition work's id. */
async function registerType(page: Page, name: string): Promise<number> {
  return page.evaluate(async ({ name }) => {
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
    const w = (await req("work_create", { edition: { text: `link type: ${name}\nthe work IS the type` } })) as number;
    await req("link_type_register", { type_id: w, name, definition_work: w });
    ws.close();
    return w;
  }, { name });
}

/** Wire truth: the links a work currently carries. */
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

test.describe("registered link kinds — this server's own types", () => {
  test("the connect panel offers registered kinds in their own group, apart from the built-ins; a connection commits and undoes", async ({ page }) => {
    await connect(page);
    const { a, b } = await makeWorks(
      page,
      { text: "CUSTOM KIND ONE.\nthe origin passage stands here" },
      { text: "CUSTOM KIND FAR.\nthe far end" },
    );
    // registered AFTER the client booted — the panel refreshes its
    // registry when it opens, so no reconnect is needed
    const type = await registerType(page, "verity");
    await openHash(page, a);
    await expect(activeTitle(page, "a")).toContainText("CUSTOM KIND ONE");

    const TEXT = "CUSTOM KIND ONE.\nthe origin passage stands here";
    const s = TEXT.indexOf("origin passage");
    await selectSpan(page, "#scroll-a-0", s, s + "origin passage".length);
    await page.locator('[data-link-pane="a"][data-work-idx="0"]').click();
    await expect(page.locator("#head-status")).toContainText("origin held");
    await page.fill("#q", "CUSTOM KIND FAR");
    await page.press("#q", "Enter");
    await page.locator("#results a[data-work]").first().click();

    // six universal built-ins, then this server's own kinds in their
    // own labeled group — the gallery seed's "Gathers" and the
    // "verity" registered moments ago, with no reconnect
    await expect(page.locator("#type-panel .type-sep")).toHaveText("registered on this server");
    await expect(page.locator('button.type-pick[data-type="1039"]')).toHaveText("Gathers");
    const verity = page.locator(`button.type-pick[data-type="${type}"]`);
    await expect(verity).toBeVisible();
    await expect(verity).toHaveText("verity");

    // commit as the registered kind
    await verity.click();
    await expect(page.locator("#head-status")).toContainText("connection made");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(1);
    const made = await serverLinks(page, a);
    expect(made).toHaveLength(1);
    expect((made[0] as { link_types?: number[] }).link_types).toContain(type);
    expect(await serverLinks(page, b)).toHaveLength(1);

    // and the way back works for a registered kind too
    await page.keyboard.press("Meta+z");
    await expect(page.locator("#head-status")).toContainText("connection taken back");
    await expect(page.locator("#scroll-a-0 mark[data-link]")).toHaveCount(0);
    expect(await serverLinks(page, a)).toHaveLength(0);
    expect(await serverLinks(page, b)).toHaveLength(0);
  });

  test("a link of a registered kind shows its name and hue in the windows posture chips", async ({ page }) => {
    await connect(page);
    const type = await registerType(page, "verity-w");
    const ids = await page.evaluate(async (t) => {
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
      const a = (await req("work_create", { edition: { text: "CUSTOM WIN ONE.\nthe near passage stands here" } })) as number;
      const b = (await req("work_create", { edition: { text: "CUSTOM WIN FAR.\nthe far end" } })) as number;
      const TEXT = "CUSTOM WIN ONE.\nthe near passage stands here";
      const s = TEXT.indexOf("near passage");
      await req("link_create", {
        origin: a,
        destination: b,
        origin_ref: { kind: "single", work_context: a, original_context: null, path_context: null, excerpt: "near passage", start_position: s, end_position: s + 12 },
        link_types: [t],
      });
      ws.close();
      return { a, b };
    }, type);

    await openHash(page, ids.a);
    await expect(activeTitle(page, "a")).toContainText("CUSTOM WIN ONE");
    await page.locator("#mode-toggle").click();
    await expect(page.locator("#win-center h2")).toContainText("CUSTOM WIN ONE");

    // the chip says the registered kind's name — not "type N"
    const chip = page.locator("#win-center .chip[data-chip-link]").first();
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("verity-w");
  });

  test("a registered kind's mark carries its own tint — never the browser's default mark yellow", async ({ page }) => {
    await connect(page);
    const type = await registerType(page, "tint-kind");
    const ids = await page.evaluate(async (t) => {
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
      const a = (await req("work_create", { edition: { text: "CUSTOM TINT ONE.\nthe tinted passage stands here" } })) as number;
      const b = (await req("work_create", { edition: { text: "CUSTOM TINT FAR.\nthe far end" } })) as number;
      const TEXT = "CUSTOM TINT ONE.\nthe tinted passage stands here";
      const s = TEXT.indexOf("tinted passage");
      await req("link_create", {
        origin: a,
        destination: b,
        origin_ref: { kind: "single", work_context: a, original_context: null, path_context: null, excerpt: "tinted passage", start_position: s, end_position: s + 14 },
        link_types: [t],
      });
      ws.close();
      return { a, b };
    }, type);

    await openHash(page, ids.a);
    await expect(activeTitle(page, "a")).toContainText("CUSTOM TINT ONE");
    const mark = page.locator("#scroll-a mark[data-link]");
    await expect(mark).toContainText("tinted passage");

    // registered kinds carry hsl() hues; appending hex alpha to those
    // produced an invalid background, and the browser's default
    // <mark> yellow showed through — light grey text on vivid yellow
    const bg = await mark.evaluate((m) => getComputedStyle(m).backgroundColor);
    expect(bg).not.toBe("rgb(255, 255, 0)");
    // the tint must actually apply — not silently dropped either
    expect(bg).not.toBe("rgba(0, 0, 0, 0)");
  });
});
