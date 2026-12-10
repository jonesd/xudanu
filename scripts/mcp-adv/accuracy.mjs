#!/usr/bin/env node
// FR-182 adversarial suite — ACCURACY. Does the relay + server report
// honestly under attack?
//
//  A1  MITM at initialize (lying well-known document) → mismatch,
//      not a silent "verified" (FR-181 regression on the new build).
//  A3  Write severed in flight (request forwarded, response dropped,
//      connection killed) → the call must FAIL; the server-side
//      truth is then reported honestly; the relay heals.
//  A5  Span accuracy: read_span must be the exact substring of the
//      work's text; out-of-bounds and reversed spans get clean op
//      errors.
//  A6  Tampered receipt: altered quote text or altered attestation →
//      verification reports the mismatch, never silent success.
//  A7  Stale receipt: attest, revise, verify the old receipt →
//      live_state.unchanged=false, not silent success.
import { spawn } from "node:child_process";
import {
  HERE, WS, makeRelay, startServer, preKill, note, reporter,
  text, isErr, errText, j, tempData,
} from "./lib.mjs";

const { check, finish } = reporter();
const mitm = (mode) =>
  new Promise((res) => {
    const p = spawn("node", [`${HERE}/mitm-proxy.mjs`, "8099", "8199", mode], { stdio: ["ignore", "pipe", "pipe"] });
    p.stderr.on("data", (d) => process.stderr.write("[mitm] " + d));
    setTimeout(() => res(p), 500);
  });
const INIT = { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "adv", version: "1" } };

preKill();
try {
  // Writes need the wiki-style policy the demo door runs (fresh
  // servers are strict by default — that refusal is probed in the
  // ease suite).
  const data = tempData();
  const server = await startServer(data, { tag: "acc", sandbox: true });

  // ---- A1: lying well-known at initialize
  {
    const proxy = await mitm("fake");
    const r = makeRelay("ws://127.0.0.1:8099/xudanu?format=json");
    const init = await r.rpc("initialize", INIT);
    const binding = init.result?.serverInfo?.key_binding ?? {};
    const scream = r.stderr.join("").includes("MISMATCH") || /well-known/.test(r.stderr.join(""));
    check(
      "A1 MITM well-known lie → status mismatch + stderr warning",
      binding.status === "mismatch" && scream,
      `status=${binding.status}, well_known_id=${(binding.well_known_server_id ?? "").slice(0, 16)}…, stderr=${scream ? "warned" : "silent"}`
    );
    r.relay.kill();
    proxy.kill();
  }

  // ---- A3: write severed in flight
  {
    const proxy = await mitm("dropop:work_create");
    const r = makeRelay("ws://127.0.0.1:8099/xudanu?format=json");
    await r.rpc("initialize", INIT);
    const marker = `ADV-INFLIGHT-${Date.now()}`;
    const w = await r.call("create_work", { text: `Adversarial write severed in flight. ${marker}` });
    const failed = isErr(w) || /transport|reconnect failed/i.test(errText(w) + text(w));
    check(
      "A3 in-flight write FAILS (never fakes success)",
      failed,
      `response: ${(errText(w) || text(w)).slice(0, 110)}`
    );
    // Retry-safe read heals the connection; then the server-side
    // truth about the severed write is knowable — either way is
    // honest, but it must be REACHABLE, not a stuck relay.
    const s = await r.call("search_works", { query: marker, max_results: 3 });
    const applied = (j(s)?.results?.length ?? 0) > 0;
    const sOk = !isErr(s) && j(s) !== null;
    check(
      "A3 post-drop read heals and reports server-side truth",
      sOk,
      `severed write ${applied ? "APPLIED (work exists server-side — the honest error was right to not retry)" : "did not apply"}`
    );
    // The relay must not be stuck: a subsequent write lands on the
    // reconnected session.
    const rec = `ADV-RECOVERED-${Date.now()}`;
    const w2 = await r.call("create_work", { text: `Post-sever write. ${rec}` });
    const w2id = j(w2)?.work_id ?? 0;
    check(
      "A3 relay still healthy after the severed write (next write lands)",
      w2id > 0,
      w2id ? `work_id=${w2id}` : `error: ${errText(w2).slice(0, 100)}`
    );
    r.relay.kill();
    proxy.kill();
  }

  // ---- A5/A6/A7 on a direct connection, against the probe's OWN
  // work (known text, we own the edit lock).
  {
    const r = makeRelay();
    await r.rpc("initialize", INIT);
    const SENT = "The accuracy probe's own work. " + "0123456789".repeat(9) + " tail.";
    const mine = await r.call("create_work", { text: SENT });
    const W = j(mine)?.work_id ?? 0;
    check("A5 setup: create_work returns a work id", W > 0, W ? `work_id=${W}` : errText(mine).slice(0, 80));

    const full = await r.call("read_work", { work: W });
    const T = j(full)?.text;
    const roundTrip = T === SENT;
    check("A5 read_work round-trips the exact text we wrote", roundTrip,
      roundTrip ? `${T.length} chars, byte-identical` : `got ${typeof T === "string" ? T.length + " chars" : T}`);

    if (typeof T === "string" && T.length >= 20) {
      const len = [...T].length;
      const mid = Math.floor(len / 2);
      const ranges = [
        [0, 5],
        [mid - 5, mid + 5],
        [len - 5, len],
        [0, len],
      ];
      let spansOk = true;
      const details = [];
      for (const [a, b] of ranges) {
        const s = await r.call("read_span", { work: W, start: a, end: b });
        const got = j(s)?.text;
        const want = [...T].slice(a, b).join("");
        const ok = got === want;
        spansOk = spansOk && ok;
        details.push(`[${a},${b}) ${ok ? "=" : "≠"}`);
      }
      check("A5 read_span is the exact substring of read_work (4 ranges)", spansOk, details.join(" "));

      const oob = await r.call("read_span", { work: W, start: len, end: len + 3 });
      const rev = await r.call("read_span", { work: W, start: 3, end: 2 });
      check(
        "A5 out-of-bounds and reversed spans get clean op errors",
        isErr(oob) && /out of bounds/.test(errText(oob)) && isErr(rev) && /invalid span/.test(errText(rev)),
        `oob: ${errText(oob).slice(0, 60)} | reversed: ${errText(rev).slice(0, 40)}`
      );
    }

    // A6: honest and tampered receipts
    const att = await r.call("attest_span", { work: W, start: 0, end: 10 });
    const receipt = j(att);
    if (receipt?.attestation && typeof receipt.text === "string") {
      const v1 = j(await r.call("verify_receipt", { receipt: receipt.attestation, text: receipt.text }));
      check(
        "A6 honest receipt verifies (baseline)",
        v1?.signature_valid === true && v1?.excerpt_matches === true,
        `signature_valid=${v1?.signature_valid}, excerpt_matches=${v1?.excerpt_matches}`
      );

      const tamperedText = receipt.text.slice(0, 5) + "XX" + receipt.text.slice(7);
      const v2 = j(await r.call("verify_receipt", { receipt: receipt.attestation, text: tamperedText }));
      check(
        "A6 altered quote text → excerpt_matches=false (reported, not silent)",
        v2?.signature_valid === true && v2?.excerpt_matches === false,
        `signature_valid=${v2?.signature_valid} (receipt itself still honest), excerpt_matches=${v2?.excerpt_matches}`
      );

      const badSig = JSON.parse(JSON.stringify(receipt.attestation));
      badSig.signature = badSig.signature.slice(0, -2) + (badSig.signature.endsWith("00") ? "11" : "00");
      const v3 = j(await r.call("verify_receipt", { receipt: badSig }));
      check(
        "A6 tampered signature → signature_valid=false",
        v3?.signature_valid === false,
        `signature_valid=${v3?.signature_valid}`
      );

      const badHash = JSON.parse(JSON.stringify(receipt.attestation));
      badHash.excerpt_hash = badHash.excerpt_hash.slice(0, -2) + (badHash.excerpt_hash.endsWith("00") ? "11" : "00");
      const v4 = j(await r.call("verify_receipt", { receipt: badHash }));
      check(
        "A6 tampered excerpt_hash (signed content) → verification fails",
        v4?.signature_valid === false,
        `signature_valid=${v4?.signature_valid}`
      );

      // A7: stale receipt after revision
      const newText = "Revised text for the stale-receipt probe. " + "9876543210".repeat(4);
      const rv = await r.call("revise", { work: W, text: newText });
      const rvOk = !isErr(rv) && (j(rv)?.revision !== undefined || text(rv) !== "");
      const v5 = j(await r.call("verify_receipt", { receipt: receipt.attestation }));
      check(
        "A7 receipt attested before the revision reports the drift",
        rvOk && v5?.signature_valid === true && v5?.live_state?.unchanged === false,
        `revised=${rvOk}; signature_valid=${v5?.signature_valid} (still a true receipt of the past), live_state.unchanged=${v5?.live_state?.unchanged}`
      );
    } else {
      check("A6 setup: attest_span returns receipt + text", false, `attest_span: ${errText(att).slice(0, 90)}`);
    }

    r.relay.kill();
  }

  server.kill("SIGKILL");
  finish("ACCURACY");
} catch (e) {
  console.error("probe crashed:", e);
  process.exit(1);
}
