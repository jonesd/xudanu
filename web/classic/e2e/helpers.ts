import { expect, type Page } from "@playwright/test";

/** Wire-level helper: create scratch works and typed links through
 *  the same session the page uses. Returns created ids. The link's
 *  far end is document-level by default; pass `far` to make it
 *  passage-to-passage (a mark on both ends — a twin). */
export async function makeWorks(
  page: Page,
  a: { text: string },
  b: { text: string },
  link?: {
    excerpt: string;
    start: number;
    end: number;
    far?: { excerpt: string; start: number; end: number };
  },
): Promise<{ a: number; b: number; linkId?: number }> {
  return page.evaluate(async ({ a, b, link }) => {
    const ws = new WebSocket(`ws://${location.host}/xudanu?format=json&version=2`);
    await new Promise<void>((res, rej) => {
      ws.onopen = () => res();
      ws.onerror = () => rej(new Error("ws connect failed"));
    });
    let id = 1;
    const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
    ws.addEventListener("message", (ev) => {
      const f = JSON.parse(ev.data);
      if ((f.type === "response" || f.type === "error") && pending.has(f.id)) {
        const p = pending.get(f.id)!;
        pending.delete(f.id);
        if (f.type === "error") p.rej(new Error(`${f.op}: ${f.message}`));
        else p.res(f.value?.value ?? f.value);
      }
    });
    const req = (op: string, payload: Record<string, unknown> = {}) =>
      new Promise<unknown>((res, rej) => {
        const i = id++;
        pending.set(i, { res, rej });
        ws.send(JSON.stringify({ v: 2, type: "request", id: i, op, payload }));
        setTimeout(() => rej(new Error(`timeout: ${op}`)), 5000);
      });
    await req("session_connect");
    await req("session_login_public");
    const wa = (await req("work_create", { edition: { text: a.text } })) as number;
    const wb = (await req("work_create", { edition: { text: b.text } })) as number;
    let linkId: number | undefined;
    if (link) {
      const mkRef = (work: number, r: { excerpt: string; start: number; end: number }) => ({
        kind: "single",
        work_context: work,
        original_context: null,
        path_context: null,
        excerpt: r.excerpt,
        start_position: r.start,
        end_position: r.end,
      });
      linkId = (await req("link_create", {
        origin: wa,
        destination: wb,
        origin_ref: mkRef(wa, link),
        ...(link.far ? { destination_ref: mkRef(wb, link.far) } : {}),
        link_types: [2],
      })) as number;
    }
    ws.close();
    return { a: wa, b: wb, linkId };
  }, { a, b, link });
}

/** A [start, end) span of a known substring — the plain text offsets
 *  the works store, computed against the source text. */
export function span(text: string, needle: string): [number, number] {
  const s = text.indexOf(needle);
  return [s, s + needle.length];
}

/** Wire setup: several works and several disagreement connections
 *  between them, passage-to-passage (marks on BOTH ends). Links name
 *  works by index into `works`. This is the shape of a quarrel:
 *  repeated connections between few documents. Returns created ids. */
export async function makeNet(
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

/** Select a character range inside a work's body by walking its text
 *  nodes — plain text offsets, as the works store them. Shared by
 *  the specs that drive selection-driven features. */
export async function selectSpan(page: import("@playwright/test").Page, bodySel: string, start: number, end: number): Promise<void> {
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

/** The classic client's connect gate. */
export async function connect(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "connect" }).click();
  await expect(page.locator("header .mark")).toContainText("Xudanu", { timeout: 15_000 });
}

/** Retire works from the docuverse the sanctioned way, from a fresh
 *  public session (server-side only; the page's own session and
 *  stacks are untouched): move the read club, then the edit club, to
 *  the system "empty" club — a club no session can read or edit
 *  through. BOTH clubs must move: edit implies read (the server's
 *  read check falls through to the edit check), so a read-only
 *  retirement stays fetchable by id and saved layouts keep
 *  restoring the panes. Data-preserving; irreversible from a plain
 *  session once done. */
export async function retireWorks(page: Page, workIds: number[]): Promise<void> {
  await page.evaluate(async (ids) => {
    const ws = new WebSocket(`ws://${location.host}/xudanu?format=json&version=2`);
    await new Promise<void>((res, rej) => {
      ws.onopen = () => res();
      ws.onerror = () => rej(new Error("ws connect failed"));
    });
    let id = 1;
    const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
    ws.addEventListener("message", (ev) => {
      const f = JSON.parse(ev.data);
      if ((f.type === "response" || f.type === "error") && pending.has(f.id)) {
        const p = pending.get(f.id)!;
        pending.delete(f.id);
        if (f.type === "error") p.rej(new Error(`${f.op}: ${f.message}`));
        else p.res(f.value?.value ?? f.value);
      }
    });
    const req = (op: string, payload: Record<string, unknown> = {}) =>
      new Promise<unknown>((res, rej) => {
        const i = id++;
        pending.set(i, { res, rej });
        ws.send(JSON.stringify({ v: 2, type: "request", id: i, op, payload }));
        setTimeout(() => rej(new Error(`timeout: ${op}`)), 5000);
      });
    await req("session_connect");
    await req("session_login_public");
    const empty = (await req("club_id_by_name", { name: "empty" })) as number;
    for (const wid of ids) {
      await req("work_set_read_club", { work_id: wid, club_id: empty });
      await req("work_set_edit_club", { work_id: wid, club_id: empty });
    }
    ws.close();
  }, workIds);
}

/** Navigate to a work AFTER connecting, in-page: setting the hash
 *  fires the app's hashchange handler (a fragment-only page.goto can
 *  skip event dispatch under automation). */
export async function openHash(page: import("@playwright/test").Page, workId: number): Promise<void> {
  await page.evaluate((id) => {
    location.hash = `#w${id}`;
  }, workId);
}

/** Title of the active (top-of-stack) work in a column. Panes hold a
 *  stack of works; index 0 is the active one. Always resolve through
 *  this — pane titles are h3.stack-work-title since the stack-works
 *  redesign, and scoping to .first() keeps strict mode happy when the
 *  stack holds dimmed earlier works below the active one. */
export function activeTitle(page: import("@playwright/test").Page, tag: "a" | "b" | "c") {
  return page.locator(`#pane-${tag} .stack-work-title`).first();
}
