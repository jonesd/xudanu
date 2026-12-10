#!/usr/bin/env node
// FR-182 adversarial suite — EASE OF USE. How pleasant is this for a
// real agent (or a human wiring one up)?
//
//  E1  Cold start: spawn the relay, initialize, first read — how
//      long, and what identity/guidance does the agent get up front
//      (serverInfo name/version, key binding, instructions)?
//  E2  Idle survival: connect through a proxy that severs the
//      connection at 2s, stay idle 45s (keepalive ticks at 20s/40s
//      heal it), then a read must still answer — reconnect evidence
//      on stderr says which path healed it.
//  E3  Error quality and the tools/list contract:
//      a) write tools are hidden without --enable-agent-writes and
//         advertised with it (the agent's tool list is honest);
//      b) a STRICT server (fresh, owner-only default) refuses the
//         write cleanly — an op-level "not authorized", not a
//         transport error, not a hang;
//      c) malformed arguments produce errors that name the problem.
import { spawn } from "node:child_process";
import {
  HERE, WS, makeRelay, startServer, preKill, note, reporter,
  j, text, isErr, errText, tempData,
} from "./lib.mjs";

const { check, finish } = reporter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INIT = { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "ease", version: "1" } };
const mitm = (mode) =>
  new Promise((res) => {
    const lines = [];
    const p = spawn("node", [`${HERE}/mitm-proxy.mjs`, "8099", "8199", mode], { stdio: ["ignore", "pipe", "pipe"] });
    p.stderr.on("data", (d) => {
      lines.push(d.toString());
      process.stderr.write("[mitm] " + d);
    });
    setTimeout(() => res({ p, lines }), 500);
  });

preKill();
try {
  const data = tempData();
  const server = await startServer(data, { tag: "ease", sandbox: true });

  // ---- E1: cold start
  {
    const t0 = performance.now();
    const r = makeRelay();
    const init = await r.rpc("initialize", INIT);
    const tInit = performance.now();
    const first = await r.call("search_works", { query: "the", max_results: 3 });
    const tFirst = performance.now();
    const si = init.result?.serverInfo ?? {};
    const info = init.result?.instructions ?? "";
    check(
      "E1 initialize identifies the server (name, version, key binding, instructions)",
      si.name === "xudanu" && typeof si.version === "string" &&
        ["verified", "verified-plaintext"].includes(si.key_binding?.status) &&
        typeof info === "string" && info.length > 50,
      `name=${si.name}, version=${si.version}, key_binding=${si.key_binding?.status}, instructions=${info.length} chars`
    );
    const total = tFirst - t0;
    check(
      "E1 cold start (spawn → initialize → first tool result) under 2.5s",
      total < 2500 && !isErr(first),
      `spawn→init ${Math.round(tInit - t0)}ms, init→first-call ${Math.round(tFirst - tInit)}ms, total ${Math.round(total)}ms`
    );
    r.relay.kill();
  }

  // ---- E2: idle across a connection drop
  {
    const proxy = await mitm("sever:2");
    const r = makeRelay("ws://127.0.0.1:8099/xudanu?format=json");
    await r.rpc("initialize", INIT);
    const base = await r.call("search_works", { query: "the", max_results: 3 });
    const baseOk = !isErr(base);
    note("E2 baseline call ok, now idling 45s (proxy severs at 2s; keepalive ticks at 20s/40s)…");
    await sleep(45_000);
    const severed = proxy.lines.join("").includes("SEVERING");
    const t0 = performance.now();
    const after = await r.call("search_works", { query: "the", max_results: 3 });
    const latency = Math.round(performance.now() - t0);
    const ok = !isErr(after) && j(after) !== null;
    const err = r.stderr.join("");
    const heal = /reconnected to/.test(err)
      ? "keepalive tick healed it (fresh session before any call)"
      : /dropped mid-call/.test(err)
        ? "healed on the call (reconnect + retry)"
        : "no reconnect evidence";
    check(
      "E2 the drop actually happened (proxy severed the connection)",
      severed && baseOk,
      severed ? "sever fired at 2s" : "sever NEVER fired — probe broken"
    );
    check(
      "E2 an agent idle across a connection drop still gets answers",
      ok,
      `post-idle read ${ok ? "succeeded" : "FAILED"} in ${latency}ms; ${heal}`
    );
    r.relay.kill();
    proxy.p.kill();
  }

  // ---- E3a: the tools/list contract
  {
    const rPlain = makeRelay();
    await rPlain.rpc("initialize", INIT);
    const plain = (await rPlain.rpc("tools/list")).result?.tools?.map((t) => t.name) ?? [];
    const rW = makeRelay(WS, { writes: true, model: "adv-suite" });
    await rW.rpc("initialize", INIT);
    const withWrites = (await rW.rpc("tools/list")).result?.tools?.map((t) => t.name) ?? [];
    const mutators = ["create_work", "revise", "create_link", "transclude"];
    const hidden = mutators.every((m) => !plain.includes(m));
    const shown = mutators.every((m) => withWrites.includes(m));
    check(
      "E3a write tools hidden by default, advertised with --enable-agent-writes",
      hidden && shown,
      `default ${plain.length} tools (no mutators), writes mode ${withWrites.length} tools (all 4 mutators present)`
    );
    rPlain.relay.kill();
    rW.relay.kill();
  }

  // ---- E3c: malformed arguments (sandbox server)
  {
    const r = makeRelay(WS, { writes: true, model: "adv-suite" });
    await r.rpc("initialize", INIT);
    const mine = await r.call("create_work", { text: "ease probe work for error quality" });
    const W = j(mine)?.work_id ?? 0;
    const missing = await r.call("read_span", { work: W });
    const ghost = await r.call("read_work", { work: 999999 });
    check(
      "E3c errors name the problem (missing arg, unknown work)",
      isErr(missing) && /missing start/.test(errText(missing)) &&
        isErr(ghost) && /not (found|readable)/.test(errText(ghost)),
      `missing-arg: ${errText(missing).slice(0, 50)} | unknown-work: ${errText(ghost).slice(0, 60)}`
    );
    r.relay.kill();
  }

  server.kill("SIGKILL");
  await sleep(500);
  preKill();

  // ---- E3b: strict server (fresh default) refuses writes cleanly
  {
    const strict = await startServer(tempData(), { tag: "ease-strict" });
    const h = await (await fetch("http://127.0.0.1:8199/health")).json();
    const r = makeRelay(WS, { writes: true, model: "adv-suite" });
    await r.rpc("initialize", INIT);
    const t0 = performance.now();
    const w = await r.call("create_work", { text: "should be refused on a strict server" });
    const latency = Math.round(performance.now() - t0);
    const msg = errText(w);
    check(
      "E3b strict server (owner-only default) refuses the write cleanly",
      h.edit_policy === "owner-only" && isErr(w) && /not authorized/i.test(msg) && !/^transport/i.test(msg),
      `policy=${h.edit_policy}; error in ${latency}ms: "${msg.slice(0, 90)}"`
    );
    note(`E3b observation: the refusal says "not authorized" but not WHY (server policy vs missing writes flag) — an agent must infer; recorded as an error-quality finding, not a failure`);
    r.relay.kill();
    strict.kill("SIGKILL");
  }

  finish("EASE");
} catch (e) {
  console.error("probe crashed:", e);
  process.exit(1);
}
