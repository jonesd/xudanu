#!/usr/bin/env node
// FR-181 MITM simulator: forwards WebSocket traffic untouched to a
// real upstream xudanu server, but answers /.well-known/xudanu-server.json
// itself. mode "fake" serves a fabricated identity doc (→ the relay
// should report status "mismatch" and SCREAM on stderr); mode "404"
// serves nothing (→ "unreachable"). Everything else passes through,
// so the WebSocket itself stays honest — the lie is only in the
// well-known channel, which is exactly the split a real MITM controls.
// mode "sever:N" — forward everything honestly, then after N seconds
// destroy that connection's sockets (client AND upstream) while the
// listener stays up: the relay sees a mid-session drop and its
// reconnect lands through the proxy again. Everything else passes
// through, so both the WebSocket and the well-known channel stay
// honest — the drop is transport-level, which is exactly what
// FR-182's reconnect must absorb.
// mode "dropop:NAME" — forward the client's request whose wire op is
// NAME, let the server process it, but drop the response and destroy
// both sockets: the write was in flight when the connection died.
// Deterministic "may have applied" scenario for the honest-failure
// probe.
import net from "node:net";

const LISTEN = Number(process.argv[2] ?? 8099);
const UPSTREAM = Number(process.argv[3] ?? 8199);
const MODE = process.argv[4] ?? "fake";
// Module-level one-shot latch for dropop mode.
let dropFired = false;

// Flatten control characters before logging: the strings logged
// here (the client's request line, sniffed op names) come off the
// wire, and a hostile one must not forge extra log lines (CodeQL
// js/log-injection).
const clean = (s) => String(s).replace(/[\r\n\x00-\x1f\x7f]/g, " ");

const FAKE = JSON.stringify({
  server_id: "deadbeef".repeat(8),
  server_version: "0.0.0-mitm",
});

// Minimal RFC6455 frame decoder for SNIFFING (the proxy still
// forwards raw bytes untouched — this only reads). Client→server
// frames are masked, so a raw byte scan cannot see the JSON; the
// frames must be unmasked first. Handles fragmentation and frames
// split across TCP chunks; control frames are skipped.
function wsDecoder(onMessage) {
  let buf = Buffer.alloc(0);
  let frags = [];
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      let mask = null;
      if (masked) {
        if (buf.length < off + 4) return;
        mask = buf.subarray(off, off + 4);
        off += 4;
      }
      if (buf.length < off + len) return;
      let payload = buf.subarray(off, off + len);
      if (mask) {
        const un = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) un[i] = payload[i] ^ mask[i & 3];
        payload = un;
      }
      buf = buf.subarray(off + len);
      if (opcode >= 0x8) continue; // close / ping / pong
      if (opcode <= 0x2) {
        frags.push(payload);
        if (fin) {
          onMessage(Buffer.concat(frags).toString("utf8"));
          frags = [];
        }
      }
    }
  };
}

net.createServer((client) => {
  let upstream = null;
  let buffered = [];
  let head = "";
  let severed = false;
  let severTimer = null;

  // dropop is a ONE-SHOT attack: the first response to the targeted
  // op (on any connection) is dropped and the connection severed;
  // after that the proxy goes honest, so the relay's reconnect and
  // any later calls land untouched.
  const armed = MODE.startsWith("dropop:") && !dropFired;
  const fail = () => {
    client.destroy();
    if (upstream) upstream.destroy();
  };
  client.on("error", fail);
  client.on("data", (chunk) => {
    if (upstream) {
      upstream.write(chunk);
      return;
    }
    buffered.push(chunk);
    head += chunk.toString("latin1");
    if (!head.includes("\r\n\r\n")) return;
    const firstLine = head.slice(0, head.indexOf("\r\n"));
    const path = (firstLine.split(" ")[1] ?? "").split("?")[0];
    if (path === "/.well-known/xudanu-server.json" && (MODE === "fake" || MODE === "404")) {
      const body = MODE === "404" ? "" : FAKE;
      const status = MODE === "404" ? "404 Not Found" : "200 OK";
      console.error(`mitm: served ${MODE} well-known to a client`);
      client.end(
        `HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
      );
      return;
    }
    // sever/dropop: the well-known channel stays honest — the attack
    // is transport-level only, exactly the split FR-182 must absorb.
    console.error(`mitm: forwarding ${clean(firstLine)}`);
    upstream = net.connect(UPSTREAM, "127.0.0.1", () => {
      for (const c of buffered) upstream.write(c);
      if (armed) {
        // Frame-aware relay for this connection: the default client
        // handler (above) still forwards client→upstream raw bytes;
        // this sniffer only DECODES client frames to record the
        // target op's request id (client frames are masked — raw
        // byte matching cannot see them). On the upstream side the
        // response to that id is decoded, dropped, and both sockets
        // destroyed: the write was in flight when the connection
        // died. pipe() is never installed for this connection.
        // One-shot: once the drop fires (module-level latch), later
        // connections — including the relay's reconnect — get the
        // honest pipe.
        const opName = MODE.split(":")[1];
        const targetOp = `"op":"${opName}"`;
        const dropIds = new Set();
        const sniffClient = wsDecoder((msg) => {
          if (msg.includes(targetOp)) {
            const m = msg.match(/"id":(\d+)/);
            if (m && !dropIds.has(m[1])) {
              dropIds.add(m[1]);
              console.error(
                `mitm: DROPPING response to ${opName} id=${m[1]} (request forwarded honestly)`
              );
            }
          }
        });
        client.on("data", sniffClient);
        let dropArmed = false;
        const sniffUpstream = wsDecoder((msg) => {
          if (dropArmed) return;
          const m = msg.match(/"id":(\d+)/);
          if (m && dropIds.has(m[1])) {
            dropArmed = true;
            dropFired = true;
            console.error(`mitm: response to ${opName} arrived — dropping it and severing`);
            setTimeout(fail, 30);
          }
        });
        // The first upstream bytes are the HTTP 101 handshake
        // response, not frames — skip through \r\n\r\n before
        // decoding, or the decoder misaligns and matches nothing.
        let upHandshake = Buffer.alloc(0);
        let upHandshakeDone = false;
        upstream.on("data", (chunk) => {
          let decodePart = chunk;
          if (!upHandshakeDone) {
            upHandshake = Buffer.concat([upHandshake, chunk]);
            const idx = upHandshake.indexOf("\r\n\r\n");
            if (idx === -1) {
              client.write(chunk); // handshake headers pass through
              return;
            }
            upHandshakeDone = true;
            decodePart = upHandshake.subarray(idx + 4);
          }
          sniffUpstream(decodePart);
          if (dropArmed) return; // this chunk never reaches the client
          client.write(chunk);
        });
      } else {
        upstream.pipe(client);
      }
    });
    upstream.on("error", fail);
    if (MODE.startsWith("sever:")) {
      const secs = Number(MODE.split(":")[1]);
      severTimer = setTimeout(() => {
        if (severed) return;
        severed = true;
        console.error(`mitm: SEVERING connection after ${secs}s (listener stays up)`);
        fail();
      }, secs * 1000);
      severTimer.unref?.();
    }
  });
  client.on("close", () => {
    if (severTimer) clearTimeout(severTimer);
    fail();
  });
}).listen(LISTEN, "127.0.0.1", () =>
  console.error(`mitm listening on 127.0.0.1:${LISTEN} → 127.0.0.1:${UPSTREAM} (mode ${MODE})`)
);
