#!/usr/bin/env node
// FR-182 adversarial suite — XUDANU-INFLUENCED UNIQUE FEATURES. The
// things a plain CRUD document store cannot give an agent:
//
//  X1  Two-way links: a comment links to an essay; the essay's
//      backlinks show the comment WITHOUT either document being
//      edited to know about the other (extrinsic, Gold-lineage).
//  X2  Transclusion: quotation by reference — the quote IS a window
//      onto its source: content-tracked (moves with the content),
//      drift-detected (a rewritten source is reported), and the
//      reuse graph answers "where else does this appear?"
//  X3  Provenance: every work exports W3C PROV-JSON with
//      human/LLM attribution (machine authorship stamped, not
//      laundered).
//  X4  Versioning: revisions compare with provenance-labeled hunks
//      (who inserted/deleted what, keyed by author pk).
//  X5  Watch + cross-agent visibility: agent A watches a work;
//      agent B (an independent anonymous relay) links to it; A's
//      detector fires and the ack consumes it — Gold's
//      WidgetPerfect loop, multi-agent.
//  X6  Offline verification with the SHIPPED v1.23.4 release
//      artifacts: attest a span, kill the server, verify the
//      receipt with the release xudanu-verify + pinned key; tamper
//      → fail. Zero network, zero server.
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WS, makeRelay, startServer, preKill, note, reporter,
  j, text, isErr, errText, tempData,
} from "./lib.mjs";

const { check, skip, finish } = reporter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INIT = { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "uniq", version: "1" } };
// X6 runs the SHIPPED release artifacts (full dogfood). Point
// XUDANU_RELEASE_DIR at an extracted release tarball; without one
// the X6 checks are skipped, not failed.
const RELEASE = process.env.XUDANU_RELEASE_DIR ?? "/tmp/x1234";
const releasePresent = existsSync(`${RELEASE}/xudanu-verify`);

preKill();
try {
  const data = tempData();
  const server = await startServer(data, { tag: "uniq", sandbox: true });
  const r1 = makeRelay(WS, { writes: true, model: "adv-unique" });
  const init = await r1.rpc("initialize", INIT);
  note(`suite relay up (server reports v${init.result?.serverInfo?.version})`);

  // ---- X1: two-way links
  const dest = await r1.call("create_work", { text: "X1 destination essay: the target other works comment on. Stable text." });
  const src = await r1.call("create_work", { text: "X1 source: a sharp comment on the destination essay." });
  const D = j(dest)?.work_id ?? 0;
  const S = j(src)?.work_id ?? 0;
  const link = await r1.call("create_link", { origin: S, destination: D, link_type: "comment" });
  const back = await r1.call("find_backlinks", { work: D });
  const hit = (j(back)?.backlinks ?? []).find((e) => e.source_work_id === S) ?? null;
  check(
    "X1 comment links to the essay; the ESSAY's backlinks show it (no edit to the essay)",
    D > 0 && S > 0 && !isErr(link) && hit !== null,
    hit
      ? `backlink from work ${hit.source_work_id}, title ${JSON.stringify(hit.title)}; wire link_type=${JSON.stringify(hit.link_type)} — the SEMANTIC type ("comment") is not surfaced in backlinks (recorded finding)`
      : `backlinks: ${JSON.stringify(j(back) ?? text(back)).slice(0, 120)}`
  );

  // ---- X2: transclusion — window, content-tracking, drift, reuse
  const QUOTE = "QUOTEME-CONTENT-HERE";
  const SRC2 = `Head. ${QUOTE} Tail.`;
  const s2 = await r1.call("create_work", { text: SRC2 });
  const SW = j(s2)?.work_id ?? 0;
  const [qs, qe] = [SRC2.indexOf(QUOTE), SRC2.indexOf(QUOTE) + QUOTE.length];
  const tr = await r1.call("transclude", { source_work: SW, start: qs, end: qe });
  const TW = j(tr)?.work_id ?? 0;
  const tRead = await r1.call("read_work", { work: TW });
  const tv = j(tRead);
  check(
    "X2 transclusion creates a work whose read IS the source span (quotation by reference)",
    TW > 0 && tv?.text === QUOTE,
    `new work ${TW}; read.text ${JSON.stringify(tv?.text)}; span ${qs}..${qe}`
  );
  const who = await r1.call("who_transcluded", { work: SW });
  const reuseHit = (j(who)?.reusers ?? []).find((e) => e.id === TW) ?? null;
  check(
    "X2 reuse graph: who_transcluded(SOURCE) shows the quoting work",
    reuseHit !== null,
    reuseHit ? JSON.stringify(reuseHit) : `response: ${JSON.stringify(j(who) ?? text(who)).slice(0, 110)}`
  );

  // content-tracking: move the quote within the source (prefix grows)
  const moved = `Head. MORE-TEXT ${QUOTE} Tail.`; // quote shifted by +10
  await r1.call("revise", { work: SW, text: moved });
  const tMoved = await r1.call("read_work", { work: TW });
  const mv = j(tMoved);
  const movedRange = (mv?.span_ranges ?? [])[0] ?? {};
  check(
    "X2 the quote MOVES WITH ITS CONTENT (not pinned to byte offsets): source prefix grows, the transclusion still resolves the same content",
    mv?.text === QUOTE && movedRange.resolved_content === QUOTE && movedRange.source_changed === false,
    `span now [${movedRange.char_start},${movedRange.char_end}) (was [${qs},${qe})); resolved_content=${JSON.stringify(movedRange.resolved_content)}; source_changed=${movedRange.source_changed}`
  );

  // drift: rewrite the quoted content itself
  const rewritten = `Head. MORE-TEXT ${QUOTE.replace("CONTENT", "XXXXXXXX")} Tail.`;
  await r1.call("revise", { work: SW, text: rewritten });
  const tDrift = await r1.call("read_work", { work: TW });
  const dv = j(tDrift);
  const vw = await r1.call("verify_work", { work: TW });
  check(
    "X2 the pin HOLDS: after the quoted content is rewritten in the source, the transclusion still serves exactly what was quoted (a quotation that silently mutates would be worse)",
    dv?.text === QUOTE,
    `read.text ${JSON.stringify(dv?.text)} — stable pin. DRIFT SIGNAL: verify_work ${isErr(vw) ? "is NOT reachable through the relay (local-mode-only tool, no wire op) — a relay-based agent cannot detect that the source moved on (recorded finding; candidate: forward verify_work or surface drift in span_ranges)" : `reports ${JSON.stringify(j(vw)?.transclusions)}`}`
  );

  // ---- X3: provenance
  const prov = await r1.call("get_prov", { work: SW });
  const pv = j(prov);
  const provStr = JSON.stringify(pv?.prov ?? "");
  const hasProv = pv?.prov && typeof pv.prov === "object" &&
    pv.prov.entity && pv.prov.agent;
  const llmStamped = /llm|adv-unique/i.test(provStr);
  check(
    "X3 provenance exports as PROV-JSON (prefix/entity/agent) with the LLM authorship stamped",
    !!hasProv && llmStamped,
    `prov keys: ${hasProv ? Object.keys(pv.prov).join(", ") : "missing"}; llm stamp: ${llmStamped}; ${provStr.length} chars`
  );

  // ---- X4: versioning
  const vinfo = await r1.call("get_version_info", { work: SW });
  const cmp = await r1.call("compare_versions", { work: SW, from_rev: 0, to_rev: 2 });
  const cv = j(cmp) ?? {};
  const inserted = Array.isArray(cv.inserted) ? cv.inserted : [];
  const deleted = Array.isArray(cv.deleted) ? cv.deleted : [];
  const labeled = inserted.concat(deleted).every((h) => h.author_pk_hex && h.timestamp !== undefined);
  check(
    "X4 revision count is real and revisions compare with provenance-labeled hunks",
    (j(vinfo)?.revision_count ?? -1) >= 2 && inserted.length > 0 && deleted.length > 0 && labeled,
    `revision_count=${j(vinfo)?.revision_count}; compare 0→2: +${inserted.length}/-${deleted.length} hunks, every hunk carries author_pk_hex + timestamp; unchanged_ratio=${cv.unchanged_ratio?.toFixed?.(3) ?? cv.unchanged_ratio}`
  );

  // ---- X5: watch + cross-agent visibility
  const w = await r1.call("watch_work", { work: D, kind: "links" });
  const watchId = j(w)?.detector_id ?? null;
  const r2 = makeRelay(WS, { writes: true, model: "adv-unique-b" });
  await r2.rpc("initialize", INIT);
  const src2 = await r1.call("create_work", { text: "X5 second agent's comment on the watched essay." });
  const S2 = j(src2)?.work_id ?? 0;
  const link2 = await r2.call("create_link", { origin: S2, destination: D, link_type: "disagreement" });
  const ev = await r1.call("detector_events", {});
  const myWatch = (j(ev)?.detectors ?? []).find((e) => e.detector_id === watchId) ?? null;
  check(
    "X5 agent A's watch fires when agent B (independent relay) links to the watched work",
    !isErr(link2) && watchId !== null && (myWatch?.unread ?? 0) > 0,
    `detector ${watchId} on work ${D}: unread=${myWatch?.unread}, hits=${JSON.stringify((myWatch?.hits ?? []).map((h) => `link ${h.link_id} by club ${h.by_club}`))}`
  );
  const ack = await r1.call("detector_ack", { detector_id: watchId });
  const ev2 = await r1.call("detector_events", {});
  const afterWatch = (j(ev2)?.detectors ?? []).find((e) => e.detector_id === watchId) ?? null;
  check(
    "X5 the ack reports the consumed count and clears the unread hits",
    (j(ack)?.acked ?? 0) >= 1 && (afterWatch?.unread ?? 1) === 0,
    `ack: ${JSON.stringify(j(ack))}; after: unread=${afterWatch?.unread}, hits=${(afterWatch?.hits ?? []).length}`
  );
  r2.relay.kill();

  r1.relay.kill();
  server.kill("SIGKILL");
  await sleep(500);
  preKill();

  // ---- X6: offline verification with the SHIPPED release artifacts
  {
    if (!releasePresent) {
      skip("X6 SHIPPED xudanu-verify proves the receipt offline (server killed first)", `no release dir — extract a release tarball and set XUDANU_RELEASE_DIR (default /tmp/x1234)`);
      skip("X6 tampered quote → the offline verifier FAILS it", "same");
      skip("X6 tampered signature → the offline verifier FAILS it", "same");
    } else {
    const data2 = tempData();
    // Receipts (honest + both tampered variants) go to a private
    // mkdtemp scratch dir, never predictable paths under the
    // shared /tmp — a local pre-planting attacker can neither
    // read nor steer these writes (CodeQL js/insecure-temporary-file).
    const SCRATCH = mkdtempSync(join(tmpdir(), "xudanu-adv-uniq-"));
    const server2 = await startServer(data2, { tag: "uniq-rel", sandbox: true, bin: `${RELEASE}/xudanu-server` });
    const rr = makeRelay(WS, { bin: `${RELEASE}/xudanu-mcp` });
    const init2 = await rr.rpc("initialize", INIT);
    const key = init2.result?.serverInfo?.verifying_key;
    const ver = init2.result?.serverInfo?.version;
    const works = await rr.call("search_works", { query: "the", max_results: 3 });
    const W = (j(works)?.results ?? [])[0]?.work_id;
    const att = await rr.call("attest_span", { work: W, start: 0, end: 40 });
    const receiptPath = join(SCRATCH, "adv-receipt.json");
    writeFileSync(receiptPath, text(att));
    // OFFLINE from here: the relay and the server are both dead —
    // only the pinned key and the saved receipt remain.
    rr.relay.kill();
    server2.kill("SIGKILL");
    await sleep(300);
    const run = (args) => {
      try {
        const out = execFileSync(`${RELEASE}/xudanu-verify`, args, { encoding: "utf8", timeout: 20_000 });
        return { code: 0, out };
      } catch (e) {
        return { code: e.status ?? 1, out: (e.stdout ?? "") + (e.stderr ?? "") };
      }
    };
    const honest = run(["--receipt", receiptPath, "--key", key]);
    const honestOk = honest.code === 0 && /true/i.test(honest.out);
    check(
      "X6 SHIPPED xudanu-verify proves the receipt offline (server killed first)",
      W > 0 && honestOk,
      `release stack: server+relay+verifier v${ver}; verify exit=${honest.code}; report: ${honest.out.replace(/\s+/g, " ").slice(0, 90)}`
    );
    // tamper the receipt's text
    const body = JSON.parse(text(att));
    const tampered = { ...body, text: body.text.slice(0, 10) + "TAMPERED" + body.text.slice(18) };
    const tp = join(SCRATCH, "adv-receipt-tampered.json");
    writeFileSync(tp, JSON.stringify(tampered));
    const badText = run(["--receipt", tp, "--key", key]);
    check(
      "X6 tampered quote → the offline verifier FAILS it",
      badText.code !== 0 || /false/i.test(badText.out),
      `exit=${badText.code}; report: ${badText.out.replace(/\s+/g, " ").slice(0, 90)}`
    );
    // tamper the signature
    const badSig = JSON.parse(JSON.stringify(body));
    if (badSig.attestation?.signature) {
      badSig.attestation.signature = badSig.attestation.signature.slice(0, -2) +
        (badSig.attestation.signature.endsWith("00") ? "11" : "00");
    }
    const sp = join(SCRATCH, "adv-receipt-badsig.json");
    writeFileSync(sp, JSON.stringify(badSig));
    const badSignature = run(["--receipt", sp, "--key", key]);
    check(
      "X6 tampered signature → the offline verifier FAILS it",
      badSignature.code !== 0 || /false/i.test(badSignature.out),
      `exit=${badSignature.code}; report: ${badSignature.out.replace(/\s+/g, " ").slice(0, 90)}`
    );
    } // X6 — else: release dir present
  }

  finish("UNIQUE FEATURES");
} catch (e) {
  console.error("probe crashed:", e);
  process.exit(1);
}
