#!/usr/bin/env node
// seed-first-steps.mjs — THE FIRST STEPS SERIES (FR-172, phase 1)
//
// Six short training works plus five companions, seeded as real
// works with real links and one live transclusion window. Each work
// is a scenario performed in the real tool — the underlines ARE the
// exercise:
//
//   1 · Follow your first underline   click → far work in the NEXT
//                                      column, beam, arrival tint
//   2 · Where the latest landed       two hops; the arrival mark,
//                                      the caption that stays
//   3 · Why each thing is there       search, ⌕ captions, the
//                                      spread named at recognition
//   4 · Keep the shape you made       build, scroll, name, save,
//                                      disturb, restore — seats
//                                      included (staging, not cast)
//   5 · The twin passage              a live window onto The
//                                      Original, the ↩ tab, boxes
//   6 · Make a connection             authoring pair: connect,
//                                      then gather, the ordinal
//
// Usage: node scripts/seed-first-steps.mjs [ws-url]
//   default: ws://127.0.0.1:8099/xudanu?format=json — the throwaway
//   e2e port, deliberately NOT 8080: never write-test production.
//   SEED_ORIGIN sets the websocket Origin header (must be an
//   allowed origin of the target server).
//   XUDANU_ADMIN_PASSPHRASE: admin login if work_create is refused
//   (public-sandbox doors usually let anonymous sessions write).
//
// Idempotent: works are keyed by exact title; re-runs skip existing
// works and reuse their ids; wiring (links, the transclusion) is
// created ONLY for newly created works, so re-runs never duplicate.
//
// Wire-contract pattern: scripts/seed-gallery-unusual.mjs (the
// gallery seeder) — same pacing, same tolerant id handling.

import WebSocket from "ws";

const url = process.argv[2] ?? "ws://127.0.0.1:8099/xudanu?format=json";
const ws = new WebSocket(url, { headers: { origin: process.env.SEED_ORIGIN ?? "http://127.0.0.1:8099" } });

let nextId = 1;
const pending = new Map();
// The server's audit layer rate-limits a session at ~100 requests/sec
// and closes the connection beyond it. Pace sends just under the limit.
const PACE_MS = 15;
let lastSend = 0;
function request(op, payload) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const t = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${op}`)); }, 60000);
    pending.set(id, { resolve, reject, timeout: t, op });
    const wait = Math.max(0, lastSend + PACE_MS - Date.now());
    lastSend = Date.now() + wait;
    setTimeout(() => ws.send(JSON.stringify({ v: 2, type: "request", id, op, payload: payload ?? {} })), wait);
  });
}
ws.on("message", (data) => {
  const frame = JSON.parse(data.toString());
  if (frame.type === "response" || frame.type === "error") {
    const p = pending.get(frame.id);
    if (p) {
      pending.delete(frame.id);
      clearTimeout(p.timeout);
      frame.type === "error"
        ? p.reject(new Error(`${p.op}: ${frame.message}`))
        : p.resolve(frame.value);
    }
  }
});
const valueOf = (v) => (v && typeof v === "object" && "value" in v ? v.value : v);

// ---- helpers ------------------------------------------------------
// registry: title -> { id, text, isNew } — seeded text is
// authoritative for span computation; ids survive re-runs.
const reg = new Map();
async function stepWork(title, text) {
  const res = valueOf(await request("work_list", {}));
  const entries = res?.entries ?? (Array.isArray(res) ? res : []);
  const found = entries.find((w) => w.title === title);
  if (found) {
    reg.set(title, { id: found.work_id, text, isNew: false });
    console.log(`  [skip] ${title}`);
    return found.work_id;
  }
  const w = valueOf(await request("work_create", { edition: { text } }));
  const wid = typeof w === "number" ? w : w?.work_id;
  await request("work_set_title", { work_id: wid, title });
  await request("work_publish", { work_id: wid });
  reg.set(title, { id: wid, text, isNew: true });
  console.log(`  [ok] ${title} = 0x${typeof wid === "number" ? wid.toString(16) : wid}`);
  return wid;
}
const isNew = (wid) => {
  for (const v of reg.values()) if (v.id === wid) return v.isNew;
  return false;
};
const T = (wid) => {
  for (const { id, text } of reg.values()) if (id === wid) return text;
  throw new Error(`no text for work ${wid}`);
};
const span = (text, marker) => {
  const i = text.indexOf(marker);
  if (i < 0) throw new Error(`marker not found: ${marker.slice(0, 48)}`);
  return { start: i, end: i + marker.length };
};
async function typedLink(o, type) {
  const l = valueOf(await request("link_create", o));
  const lid = typeof l === "number" ? l : l?.link_id;
  await request("link_set_types", { link_id: lid, link_types: [type] });
  return lid;
}

// ═══════════════════════════════════════════════════════════════════
async function main() {
  await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
  await request("session_connect");
  await request("session_login_public");
  const pass = process.env.XUDANU_ADMIN_PASSPHRASE;
  if (pass) {
    const adminId = valueOf(await request("club_id_by_name", { name: "admin" }));
    await request("session_login", { club_id: adminId });
    await request("session_authenticate", {
      credential: { password: Array.from(pass).map((c) => c.charCodeAt(0)) },
    });
    console.log("connected — authenticated as admin");
  } else {
    console.log("connected — public session (set XUDANU_ADMIN_PASSPHRASE if work_create is refused)");
  }
  console.log("seeding the First Steps series\n");

  // ── Companions (the far ends) ───────────────────────────────────
  console.log("Companions:");
  const farEnd = await stepWork("First Steps — The Far End",
    `The Far End — you arrived by a connection

You arrived here by a connection, not by chance. Look back: the work you came from still stands in its column, and the beam between you names the passage that led here.

This is what following means in the reading room: the far work opens beside the one you were reading — never instead of it. Columns collect; they never replace.

There is a way back, too: the ‹ arrow at the top of the screen walks your history in reverse, one opened work at a time.`);
  const landingOne = await stepWork("First Steps — Landing One",
    `Landing One — the first arrival

You landed here by following a connection. The tint on this work's row is the room marking the arrival; in a few seconds it fades, but the caption beneath the title stays — and it names exactly the passage that led here.

One more step: this work carries a connection of its own. Follow its underline — and notice which column the next landing takes.`);
  const landingTwo = await stepWork("First Steps — Landing Two",
    `Landing Two — the walk continues

Second landing. Starting from the first column, this walk has gone first column, second column, third column — the room rotates as you follow, and nothing is replaced along the way.

Look back across the columns now: every work that arrived still carries its tint (if you were quick) and its caption (always). The freshest arrivals sit on top; the oldest retire quietly off the bottom.

That tint is called the arrival mark — the room's only clock. The captions are its memory.`);
  await stepWork("First Steps — The Fresnel Room",
    `The Fresnel Room — how the light is thrown

A fresnel lens is how a lighthouse throws its light far without losing the flame: concentric rings, each bending a little of the beam toward the one distance that matters.

The reading room works the same way. Nothing here is a copy standing in for the thing — every work is the thing itself, bent once, by a connection or by the word you searched, toward the reader who needs it. You found this room by a word; the word was the lens.

Search again from anywhere. Every hit arrives labeled with the exact line that matched — the fresnel principle, small and repeatable: light bent toward you, never copied.`);

  const theOriginal = await stepWork("First Steps — The Original",
    `The Original — the passage behind the window

This work exists to be looked at from somewhere else.

A lighthouse keeps no copy of its light: the lens only bends what the lamp already throws. The passage you are reading now is the one quoted elsewhere in this room — not pasted there, but windowed: a live opening onto these very words, owned here, seen there.

Edit these lines and the window follows. The window cannot drift, because it is not a copy — it is this text, seen from elsewhere. That is the difference between a quotation and a twin passage.

The rest of this work is ordinary prose, exactly like any other work. The window frames only what it frames.`);

  // ── The series ──────────────────────────────────────────────────
  console.log("\nThe series:");
  const w1 = await stepWork("First Steps — 1 · Follow your first underline",
    `First Steps · 1 — Follow your first underline

Welcome to the reading room. This is a work — a document living in the docuverse — and in this room, works connect to each other by underlines.

The connection under these words is live — click it, then come back.

What happened: the far work opened in the next column, a beam joined the passage you clicked to the passage it landed on, and the new arrival is tinted gold while it is fresh. Nothing was replaced — the room only grows.

Columns rotate: follow from the first column and you land in the second, from the second into the third, from the third back home to the first. The ‹ arrow at the top of the screen walks your history back a step.

That is the whole engine. Click, land, look around, click again.

Next: First Steps · 2 — Where the latest landed. Find it in the shelf, the panel that lists every work.`);
  const w2 = await stepWork("First Steps — 2 · Where the latest landed",
    `First Steps · 2 — Where the latest landed

The room keeps a light on for whatever just arrived.

Every work that opens is marked while it is fresh — a faint tint over its row — and it keeps a caption: the small line beneath the title that says why it is there. The tint fades after a few seconds. The caption stays.

Try it now: follow this underline, then follow the underline inside the work that arrives. Two hops, two landings.

Then stop and look around the room. Everything that arrived on this walk still carries its tint, and every caption still says why it came — the followed passage, the matched line, the twin it echoes.

That is the room's memory. Not folders, not a history list: the columns themselves, newest on top, each arrival labeled by the act that brought it. When a column fills, the oldest row retires quietly off the bottom — the room stays a working set, not an archive.

Next: First Steps · 3 — Why each thing is there. Find it in the shelf.`);
  await stepWork("First Steps — 3 · Why each thing is there",
    `First Steps · 3 — Why each thing is there

Nothing in this room is filed. Works arrive — by a connection, by a search, by your own hand — and the arrival itself is the label.

Search is the second way in. Type the word fresnel into the search box at the top of the shelf, press enter, and click a hit. The hit arrives in the column you are focused in, carrying a ⌕ caption — the exact line that matched. Your focus moves with the arrow keys: press → and the next column becomes the focused one — its border brightens — then search again, and the stream grows where you are looking.

The column is not a category. It is a walk — works that arrived for reasons, newest on top, each reason kept under its title.

And when a walk gels into an arrangement you want back: open the shelf's spreads section — it stands at the top of the shelf now — name the arrangement, save it. A spread is the room remembering a shape; restore it by name whenever you want it back.

That is the walk. The series goes on — First Steps · 4 keeps the shape you made, · 5 shows a live window, · 6 hands you the pen — all in the shelf. Or strike out on your own: follow any underline you meet.`);

  const w4 = await stepWork("First Steps — 4 · Keep the shape you made",
    `First Steps · 4 — Keep the shape you made

Reading here is arranging: works arrive, you evict the noise with ×, reorder with ↑ ↓, and the three columns slowly become a document of your own. At some point the arrangement gels — and the room lets you keep it.

Build one now, small:
· open a second work — click any title in the shelf's docuverse list. It lands in the column you are focused in; the → and ← keys move that focus among the columns that hold works. (An empty column takes its first work only by following an underline — the room rotates: first, second, third, home.)
· scroll each column to where you are actually reading
Then, in the shelf's spreads section — it stands at the TOP of the shelf — type a name in the name-this-arrangement field and press save.

That is a spread: the room remembering a shape. Summon it back any time by clicking its name — the works return to their columns, and your reading places return with them: each column comes back scrolled to where you were, not to its top.

Prove it: close one of the works (the × on its row), then click your spread's name in the shelf. The arrangement — works, order, and places — comes back.

Two honest notes. The room itself will nudge you once, quietly: the first time a second column fills, the status line asks — keeping this shape? name it a spread. And spreads age: if a work in one has been retired from the docuverse by the time you restore, the room says so — "(N works gone since saving)" — instead of pretending nothing was lost.

Next: First Steps · 5 — The twin passage. In the shelf.`);

  const w5head = `First Steps · 5 — The twin passage

A quotation, in most of the world, is a copy: words frozen at the moment they were taken. In this room, a quotation is a window.

The passage below is not pasted into this work — it is included by reference, a live window onto another work:

`;
  const w5tail = `
The words above are The Original's, and The Original still owns them. Should The Original be edited, the window follows — the same words, still live, still one thing in two places. A copy can drift from its source; a window cannot, because it is not a copy at all.

Notice the ↩ tab sitting just above the passage: it names the window's source. Click it and The Original opens in the column you are focused in — press → first if you want it in the next column over, so both sides of the glass stand side by side.

And the boxes drawn over the passage are the room's mark for identity: this is the same content, not merely equal content. Underlines are connections; boxes are identity. Two marks, two meanings.

Next: First Steps · 6 — Make a connection. In the shelf.`;
  const w5 = await stepWork("First Steps — 5 · The twin passage", w5head + w5tail);

  await stepWork("First Steps — 6 · Make a connection",
    `First Steps · 6 — Make a connection

Everything so far you have read. This one you do.

If the + button stands in the top bar, this door lets you write, and you can practice right here:
· press + and write two short works — a line or two each
· select a passage in one of them — drag across the words
· press the ⧉ button beside the work's title: the passage is held ("origin held")
· choose the far end: search a word, or click a title in the shelf's docuverse list
· pick the kind of connection — reference, disagreement, quotation — and the underline appears, live in both works

Then the deeper move, gathering. Select a SECOND passage in the same work and press ⧉ again; before choosing any far end, read the panel that appears — "or gather this passage into an existing end". One end of a connection can hold several passages; gathering adds yours to the end it names, and every member wears its ordinal — which passage, of how many.

If there is no + button, this door is not yours to write in. The small label beside the bar names the posture: "reading room" means reading and connecting are open (you can still make the connection above — try it); "read-only" means watching only. For the full practice, the sandbox is always open: demo.xudanu.com — same room, writing free.

That is the whole craft: connect, gather, keep the shape. The docuverse grows by exactly these moves.`);

  // ── Wiring — links only for newly created works ─────────────────
  console.log("\nWiring:");
  if (isNew(w1)) {
    const o = span(T(w1), "The connection under these words is live");
    const d = span(T(farEnd), "You arrived here by a connection, not by chance");
    await typedLink({
      origin: w1, destination: farEnd,
      origin_ref: { kind: "single", work_context: w1, excerpt: "the taught follow", start_position: o.start, end_position: o.end },
      destination_ref: { kind: "single", work_context: farEnd, excerpt: "the landing, anchored", start_position: d.start, end_position: d.end },
    }, 2);
    console.log("  [ok] 1 · the taught follow → The Far End");
  }
  if (isNew(w2)) {
    const o = span(T(w2), "follow this underline");
    const d = span(T(landingOne), "You landed here by following a connection");
    await typedLink({
      origin: w2, destination: landingOne,
      origin_ref: { kind: "single", work_context: w2, excerpt: "the first arrival, taught", start_position: o.start, end_position: o.end },
      destination_ref: { kind: "single", work_context: landingOne, excerpt: "the first landing, anchored", start_position: d.start, end_position: d.end },
    }, 2);
    console.log("  [ok] 2 · the first arrival → Landing One");
  }
  if (isNew(landingOne)) {
    const o = span(T(landingOne), "Follow its underline");
    const d = span(T(landingTwo), "the room rotates as you follow");
    await typedLink({
      origin: landingOne, destination: landingTwo,
      origin_ref: { kind: "single", work_context: landingOne, excerpt: "the second hop, taught", start_position: o.start, end_position: o.end },
      destination_ref: { kind: "single", work_context: landingTwo, excerpt: "the rotation, anchored", start_position: d.start, end_position: d.end },
    }, 2);
    console.log("  [ok] 2b · the second hop → Landing Two (teaches the rotation)");
  }
  // Work 5's live window: the Original's middle passage, included by
  // reference — not a pasted copy. The element is inserted at the
  // head/tail seam, so the resolved text reads head + window + tail.
  // Wire-contract: the gallery seeder's element_insert pattern.
  if (isNew(w5)) {
    const p = span(T(theOriginal), "A lighthouse keeps no copy of its light");
    const q = span(T(theOriginal), "owned here, seen there.");
    await request("element_insert", {
      work_id: w5, position: w5head.length,
      element: { type: "transclusion", transclusion_source: theOriginal, transclusion_start: p.start, transclusion_end: q.end },
    });
    console.log("  [ok] 5 · the live window → The Original's passage");
  }

  ws.close();
  console.log("\nFirst Steps seeded — 6 works, 5 companions, 3 connections, 1 live window");
}
main().catch((e) => { console.error(e); process.exit(1); });
