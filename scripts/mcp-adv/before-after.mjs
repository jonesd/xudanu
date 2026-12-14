// The essay-05 "before/after" pair: the three tools that lied
// (get_prov, get_version_info, detector_ack) driven through the
// SHIPPED v1.23.4 relay (pre-fix) and the SHIPPED v1.23.5 relay
// (post-fix), against identically-seeded scratch servers.
//
// Reproduce (aarch64-macos; adjust the platform tag for your machine):
//   gh release download v1.23.4 -R jonesd/xudanu \
//     -p 'xudanu-v1.23.4-aarch64-macos.tar.gz' -O /tmp/x1234.tar.gz
//   gh release download v1.23.5 -R jonesd/xudanu \
//     -p 'xudanu-v1.23.5-aarch64-macos.tar.gz' -O /tmp/x1235.tar.gz
//   mkdir -p /tmp/x1234 /tmp/x1235
//   tar -xzf /tmp/x1234.tar.gz -C /tmp/x1234
//   tar -xzf /tmp/x1235.tar.gz -C /tmp/x1235
//   node before-after.mjs > before-after.json
//
// Prints the pair as JSON on stdout; the suite lib's progress notes
// are routed to stderr so stdout stays valid JSON. Scratch only:
// fresh temp data dirs, servers on 127.0.0.1:8199 (never production
// 8080), both processes killed at the end of each stack.
const OLD_DIR = process.env.XUDANU_V1234_DIR ?? "/tmp/x1234";
const NEW_DIR = process.env.XUDANU_V1235_DIR ?? "/tmp/x1235";

// Route the lib's timestamped notes ([12.345] ...) to stderr.
// Control characters are flattened first: note text can carry
// relay/server response fragments, and untrusted strings must not
// forge extra log lines (CodeQL js/log-injection).
const realLog = console.log;
const oneline = (s) => s.replace(/[\r\n\x00-\x1f\x7f]/g, " ");
console.log = (...a) => {
  const s = oneline(a.map(String).join(" "));
  if (/^\[\d+\.\d+\]/.test(s)) console.error(s);
  else realLog(s);
};

const { WS, makeRelay, startServer, preKill, j, text, tempData } =
  await import("./lib.mjs");

const INIT = { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "before-after", version: "1" } };
const STACKS = [
  { name: "v1.23.4", dir: OLD_DIR },
  { name: "v1.23.5", dir: NEW_DIR },
];
const out = {};
for (const st of STACKS) {
  preKill();
  const server = await startServer(tempData(), { tag: `art-${st.name}`, sandbox: true, bin: `${st.dir}/xudanu-server` });
  const r = makeRelay(WS, { bin: `${st.dir}/xudanu-mcp` });
  const init = await r.rpc("initialize", INIT);
  const ver = init.result?.serverInfo?.version;

  // a claim, revised once — two revision states, real provenance
  const mk = await r.call("create_work", { text: "The grip assembly must be forged titanium." });
  const W = j(mk)?.work_id ?? 0;
  await r.call("revise", { work: W, text: "The grip assembly must be forged titanium. Sintered steel is under review." });

  // the three tools
  const prov = await r.call("get_prov", { work: W });
  const vinfo = await r.call("get_version_info", { work: W });

  // a watch that earns a hit, then the ack
  const w = await r.call("watch_work", { work: W, kind: "links" });
  const did = j(w)?.detector_id ?? 0;
  const src = await r.call("create_work", { text: "An objection, linked to the claim." });
  const S = j(src)?.work_id ?? 0;
  await r.call("create_link", { origin: S, destination: W, link_type: "disagreement" });
  const ev = await r.call("detector_events", {});
  const hit = (j(ev)?.detectors ?? []).find((d) => d.detector_id === did) ?? null;
  const ack = await r.call("detector_ack", { detector_id: did });

  out[st.name] = {
    server_reported_version: ver,
    work_id: W,
    setup: "one work, created and revised once (two revision states)",
    get_prov_first_200_chars: text(prov).slice(0, 200),
    get_prov_total_chars: text(prov).length,
    get_version_info: text(vinfo),
    detector_unread_hits_before_ack: hit?.unread ?? null,
    detector_ack: text(ack),
  };
  r.relay.kill();
  server.kill("SIGKILL");
  await new Promise((res) => setTimeout(res, 400));
}
realLog(JSON.stringify(out, null, 2));
