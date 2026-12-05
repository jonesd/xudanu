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

/** The classic client's connect gate. */
export async function connect(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "connect" }).click();
  await expect(page.locator("header .mark")).toContainText("Xudanu", { timeout: 15_000 });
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
