#!/usr/bin/env node
// FR-182 adversarial suite — PERFORMANCE, measured agent-visible
// (host → relay stdio → WebSocket → server → back). Prefers the
// SHIPPED release binaries (XUDANU_RELEASE_DIR, default /tmp/x1234 —
// an extracted release tarball) and falls back to the repo debug
// build, noting which stack was measured.
//
//  P1  search_works: 100 calls, p50/p95.
//  P2  read_work: 50 calls, p50/p95.
//  P3  mid-call reconnect cost: sever the connection, then the next
//      retry-safe read heals it — measure that call.
//  P4  attest_span vs read_span (same span): the attestation
//      overhead — signing + hashing vs a plain read.
//  P5  tools/list size: what the contract costs to state.
import {
  WS, makeRelay, startServer, preKill, note, reporter, j, tempData, HERE,
} from "./lib.mjs";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

const { check, finish } = reporter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INIT = { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "perf", version: "1" } };
const RELEASE = process.env.XUDANU_RELEASE_DIR ?? "/tmp/x1234";
const releasePresent = existsSync(`${RELEASE}/xudanu-server`);
const SRV_BIN = releasePresent ? `${RELEASE}/xudanu-server` : undefined; // undefined → lib default (repo debug build)
const MCP_BIN = releasePresent ? `${RELEASE}/xudanu-mcp` : undefined;
const STACK = releasePresent ? "release" : "debug-fallback";
const pct = (arr, p) => arr.slice().sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor((arr.length * p) / 100))];
const stats = (arr) => `p50=${pct(arr, 50).toFixed(1)}ms p95=${pct(arr, 95).toFixed(1)}ms min=${arr[0].toFixed(1)}ms max=${arr[arr.length - 1].toFixed(1)}ms`;
const mitm = (mode) =>
  new Promise((res) => {
    const p = spawn("node", [`${HERE}/mitm-proxy.mjs`, "8099", "8199", mode], { stdio: ["ignore", "pipe", "pipe"] });
    p.stderr.on("data", (d) => process.stderr.write("[mitm] " + d));
    setTimeout(() => res(p), 500);
  });

preKill();
try {
  const server = await startServer(tempData(), { tag: "perf", sandbox: true, bin: SRV_BIN });
  const r = makeRelay(WS, { bin: MCP_BIN });
  const init = await r.rpc("initialize", INIT);
  note(`perf relay up (${STACK} stack, v${init.result?.serverInfo?.version})`);

  const works = j(await r.call("search_works", { query: "the", max_results: 5 }))?.results ?? [];
  const W = works[0]?.work_id;
  const workLen = j(await r.call("read_work", { work: W }))?.text?.length ?? 0;
  note(`corpus: seeded demo (${(await (await fetch("http://127.0.0.1:8199/health")).json()).works} works); probe work has ${workLen} chars`);

  // warm lazy paths
  for (let i = 0; i < 5; i++) {
    await r.call("search_works", { query: "the", max_results: 5 });
    await r.call("read_work", { work: W });
  }

  // ---- P1: search
  const t1 = [];
  for (let i = 0; i < 100; i++) {
    const t0 = performance.now();
    const res = await r.call("search_works", { query: i % 2 ? "the" : "history", max_results: 5 });
    t1.push(performance.now() - t0);
    if (res.result?.isError) throw new Error("search failed during P1");
  }
  check("P1 search_works ×100", pct(t1, 95) < 250, `${stats(t1)} (${STACK} binary, agent-visible round-trip)`);

  // ---- P2: read_work
  const t2 = [];
  for (let i = 0; i < 50; i++) {
    const t0 = performance.now();
    const res = await r.call("read_work", { work: W });
    t2.push(performance.now() - t0);
    if (res.result?.isError) throw new Error("read_work failed during P2");
  }
  check("P2 read_work ×50", pct(t2, 95) < 150, `${stats(t2)} (${workLen}-char work)`);

  // ---- P4: attest vs read (same span)
  const t3 = [];
  const t4 = [];
  for (let i = 0; i < 30; i++) {
    let t0 = performance.now();
    const a = await r.call("attest_span", { work: W, start: 0, end: 60 });
    t3.push(performance.now() - t0);
    t0 = performance.now();
    const s = await r.call("read_span", { work: W, start: 0, end: 60 });
    t4.push(performance.now() - t0);
    if (a.result?.isError || s.result?.isError) throw new Error("span op failed during P4");
  }
  const ratio = (pct(t3, 50) / pct(t4, 50)).toFixed(1);
  check(
    "P4 attest_span vs read_span — the signed receipt's overhead stays cheap",
    pct(t3, 95) < 200,
    `attest ${stats(t3)} | read ${stats(t4)} | attestation ≈ ${ratio}× a plain read (Ed25519 sign + hash)`
  );

  // ---- P5: tools/list size
  const list = await r.rpc("tools/list", {});
  const tools = list.result?.tools ?? [];
  const bytes = JSON.stringify(list.result).length;
  check(
    "P5 the tools/list contract is small enough to read (and every tool carries a description)",
    tools.length > 15 && bytes < 40_000 && tools.every((t) => t.description?.length > 20),
    `${tools.length} tools, ${(bytes / 1024).toFixed(1)} KB, all described`
  );

  r.relay.kill();

  // ---- P3: mid-call reconnect cost (through the severing proxy)
  {
    const proxy = await mitm("sever:3");
    const r2 = makeRelay("ws://127.0.0.1:8099/xudanu?format=json", { bin: MCP_BIN });
    await r2.rpc("initialize", INIT);
    await r2.call("search_works", { query: "the", max_results: 3 }); // baseline on the live connection
    note("P3 proxy severs at 3s; measuring the healing call…");
    await sleep(3_500);
    const t0 = performance.now();
    const healed = await r2.call("search_works", { query: "the", max_results: 3 });
    const healMs = performance.now() - t0;
    const ok = healed.result?.isError !== true && j(healed) !== null;
    check(
      "P3 a mid-session drop costs one reconnect+retry, not a restart",
      ok && healMs < 3000,
      ok
        ? `healing call took ${healMs.toFixed(1)}ms (vs ${(pct(t1, 50)).toFixed(1)}ms steady-state p50 — the one-time reconnect cost)`
        : `healing FAILED: ${JSON.stringify(healed).slice(0, 120)}`
    );
    r2.relay.kill();
    proxy.kill();
  }

  server.kill("SIGKILL");
  finish("PERFORMANCE");
} catch (e) {
  console.error("probe crashed:", e);
  process.exit(1);
}
