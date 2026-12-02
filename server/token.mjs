// Token sources, in priority order.
//
// 1. extension  — a Chrome extension tab on app.logicc.com pushes its Clerk
//    token over the local WebSocket. Works on any machine/browser, no debug port.
// 2. cdp        — fallback: read the token out of a Chrome started with
//    --remote-debugging-port. Kept so an already-running setup keeps working.

import { getToken as cdpToken, pageUrl as cdpPage } from "./cdp.mjs";

const ext = {
  sockets: new Set(),

  add(ws) {
    this.sockets.add(ws);
  },

  remove(ws) {
    this.sockets.delete(ws);
  },

  get size() {
    return this.sockets.size;
  },

  // Ask every connected tab for a fresh token; first answer wins.
  request(timeoutMs = 4000) {
    if (!this.sockets.size) return Promise.resolve(null);
    return new Promise((resolve) => {
      let settled = false;
      const listeners = [];

      const done = (value) => {
        if (settled) return;
        settled = true;
        for (const [ws, fn] of listeners) ws.off("message", fn);
        resolve(value);
      };

      for (const ws of this.sockets) {
        const fn = (raw) => {
          let msg;
          try {
            msg = JSON.parse(raw.toString());
          } catch {
            return;
          }
          if (msg.type === "TOKEN" && typeof msg.token === "string" && msg.token) {
            done(msg.token);
          }
        };
        ws.on("message", fn);
        listeners.push([ws, fn]);
        ws.send(JSON.stringify({ type: "GET_TOKEN" }));
      }

      setTimeout(() => done(null), timeoutMs);
    });
  },
};

export const extension = ext;

export { cdpPage };

export async function getToken() {
  const t = await ext.request();
  if (t) return t;
  return cdpToken();
}

export async function pageUrl() {
  const ws = [...ext.sockets][0];
  if (ws) {
    const info = await new Promise((resolve) => {
      const fn = (raw) => {
        try {
          const m = JSON.parse(raw.toString());
          if (m.type === "STATUS") {
            ws.off("message", fn);
            resolve(m.url || "extension");
          }
        } catch {
          /* ignore */
        }
      };
      ws.on("message", fn);
      ws.send(JSON.stringify({ type: "GET_STATUS" }));
      setTimeout(() => resolve("extension"), 1500);
    });
    if (info) return info;
  }
  return cdpPage();
}
