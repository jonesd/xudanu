// Shared plumbing for the MCP adversarial suite (scripts/mcp-adv/).
// Self-contained hygiene (pre-kill the ports), bounded servers,
// relays with rpc timeouts so nothing ever hangs, and a reporter
// with pass/fail/skip.
//
// Environment:
//   XUDANU_SERVER_BIN  server binary (default: repo debug build)
//   XUDANU_MCP_BIN     relay binary (default: repo debug build)
//   XUDANU_ADV_LOGDIR  where server logs go (default: fresh temp dir)
//
// Ports are fixed on purpose: 8199 (server), 8099 (mitm proxy) —
// the probes pre-kill both. Node ≥22 (global WebSocket).
import { spawn, execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const BIN = process.env.XUDANU_MCP_BIN ?? "/Volumes/netac-1-ssd/rust-target/debug/xudanu-mcp";
export const SRV = process.env.XUDANU_SERVER_BIN ?? "/Volumes/netac-1-ssd/rust-target/debug/xudanu-server";
export const WS = "ws://127.0.0.1:8199/xudanu?format=json";
export const DIR = process.env.XUDANU_ADV_LOGDIR ?? mkdtempSync(join(tmpdir(), "xudanu-adv-"));

export const t = () => new Date().toISOString().slice(17, 23);
export const note = (s) => console.log(`[${t()}] ${s}`);

export function preKill() {
  try {
    execSync('lsof -ti :8199 -ti :8099 | xargs kill -9 2>/dev/null || true', { shell: "/bin/zsh" });
  } catch {}
}

export async function startServer(data, { ttl, sandbox = false, tag = "srv", bin = SRV } = {}) {
  const out = `${DIR}/adv-server-${tag}.log`;
  const fs = await import("node:fs");
  const log = fs.openSync(out, "a");
  const env = { ...process.env };
  if (ttl) env.XUDANU_SESSION_TTL_SECS = String(ttl);
  const args = ["run", "127.0.0.1:8199", data, "--seed-links-demo"];
  // Fresh servers default to strict (owner-only): anonymous sessions
  // cannot create or edit works. The suite's write probes run against
  // the wiki-style policy the public demo door runs.
  if (sandbox) args.push("--edit-policy", "public-sandbox");
  const s = spawn(bin, args, { stdio: ["ignore", log, log], env });
  s.on("exit", (code, sig) => note(`[server ${tag}] exited code=${code} sig=${sig}`));
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch("http://127.0.0.1:8199/health", { signal: AbortSignal.timeout(500) });
      if (r.ok) return s;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server ${tag} did not come up (see ${out})`);
}

export function makeRelay(wsUrl = WS, { writes = false, model, bin = BIN } = {}) {
  const args = ["--server", wsUrl];
  if (writes) args.push("--enable-agent-writes");
  if (model) args.push("--llm-model", model);
  const relay = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const pending = new Map();
  let nextId = 1;
  const stderr = [];
  relay.stdout.on("data", (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.id !== undefined && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
      }
    }
  });
  relay.stderr.on("data", (d) => {
    stderr.push(d.toString());
    process.stderr.write("[relay] " + d);
  });
  const rpc = (method, params) =>
    new Promise((res, rej) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`rpc ${method} timed out after 15s — relay died?`));
      }, 15000);
      pending.set(id, (m) => {
        clearTimeout(timer);
        res(m);
      });
      relay.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }) + "\n");
    });
  const call = (name, args) => rpc("tools/call", { name, arguments: args });
  return { relay, rpc, call, stderr };
}

export const text = (r) => r.result?.content?.[0]?.text ?? "";
export const isErr = (r) => r.result?.isError === true || r.error !== undefined;
export const errText = (r) =>
  r.error?.message ?? (isErr(r) ? text(r) : "(no error text)");

// Parse a tool call's JSON text; null on failure (error responses
// are plain strings — never crash the probe on them).
export const j = (r) => {
  try {
    return JSON.parse(text(r));
  } catch {
    return null;
  }
};

export function reporter() {
  const results = [];
  const check = (label, ok, detail = "") => {
    results.push([label, ok]);
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  — " + detail : ""}`);
  };
  const skip = (label, reason = "") => {
    results.push([label, null]);
    console.log(`SKIP  ${label}${reason ? "  — " + reason : ""}`);
  };
  const finish = (name) => {
    const failed = results.filter(([, ok]) => ok === false).length;
    const skipped = results.filter(([, ok]) => ok === null).length;
    const ran = results.length - skipped;
    console.log(
      `\n${name}: ${failed === 0 ? "ALL PASS" : failed + " FAILURES"} (${ran} checks${skipped ? `, ${skipped} skipped` : ""})`
    );
    process.exitCode = failed === 0 ? 0 : 1;
  };
  return { check, skip, finish, results };
}

export async function findWork(r, query = "the") {
  const s = await r.call("search_works", { query, max_results: 5 });
  const results = j(s)?.results ?? [];
  if (!results.length) throw new Error("no works found to test with");
  return results;
}

export function tempData() {
  return mkdtempSync(join(tmpdir(), "xudanu-adv-"));
}
