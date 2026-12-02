#!/usr/bin/env node
// Loads the unpacked extension into a running Chrome over CDP.
// Used by start.sh; can also be run on its own.

import http from "node:http";

const CDP = process.env.CHROME_DEBUG_URL || "http://127.0.0.1:9222";
const path = process.env.EXT_DIR || new URL("../extension", import.meta.url).pathname;

function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on("error", reject);
  });
}

let version;
try {
  version = await getJson(CDP + "/json/version");
} catch (e) {
  console.error(`Chrome debug port unreachable at ${CDP}: ${e.message}`);
  process.exit(1);
}

const ws = new WebSocket(version.webSocketDebuggerUrl);
const timeout = setTimeout(() => {
  console.error("timed out talking to Chrome");
  process.exit(1);
}, 20000);

ws.onopen = () => {
  ws.send(JSON.stringify({ id: 1, method: "Extensions.loadUnpacked", params: { path } }));
};

ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id !== 1) return;
  clearTimeout(timeout);
  if (msg.error) {
    console.error(msg.error.message);
    process.exit(1);
  }
  console.log(`extension id: ${msg.result?.id}`);
  ws.close();
  process.exit(0);
};

ws.onerror = () => {
  console.error("websocket to Chrome failed");
  process.exit(1);
};
