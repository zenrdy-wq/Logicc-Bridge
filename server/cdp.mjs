// Minimal CDP client: grabs Clerk bearer token straight from a live Chrome tab.
// No extension, no login automation — the user just stays logged in.

const CDP_BASE = process.env.CDP_BASE || "http://127.0.0.1:9222";
const APP_ORIGIN = process.env.LOGICC_ORIGIN || "https://app.logicc.com";

let ws = null;
let nextId = 1;
const pending = new Map();
const sessions = new Map();

function connect() {
  return new Promise((resolve, reject) => {
    const url = CDP_BASE.replace("http", "ws") + "/devtools/browser";
    // resolve browser ws endpoint via /json/version
    fetch(CDP_BASE + "/json/version")
      .then((r) => r.json())
      .then((v) => {
        const w = new WebSocket(v.webSocketDebuggerUrl);
        w.onopen = () => resolve(w);
        w.onerror = (e) => reject(new Error("CDP connect failed"));
      })
      .catch(reject);
  });
}

async function ensure() {
  if (!ws || ws.readyState !== 1) {
    ws = await connect();
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    };
    ws.onclose = () => {
      ws = null;
    };
  }
  return ws;
}

export async function send(method, params = {}, sessionId) {
  const w = await ensure();
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.send(JSON.stringify(payload));
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }
    }, 30000);
  });
}

// Find the Logicc tab (or open one)
export async function findTab() {
  const r = await fetch(CDP_BASE + "/json");
  const tabs = await r.json();
  const tab = tabs.find((t) => t.type === "page" && t.url.startsWith(APP_ORIGIN));
  if (tab) return tab;
  const nt = await fetch(CDP_BASE + "/json/new?" + encodeURIComponent(APP_ORIGIN + "/"), {
    method: "PUT",
  });
  const created = await nt.json();
  await new Promise((r) => setTimeout(r, 2500));
  return created;
}

// Attach to a page target and get its session (browser-level ws needs this)
async function attach(tabId) {
  if (sessions.has(tabId)) return sessions.get(tabId);
  const { sessionId } = await send("Target.attachToTarget", { targetId: tabId, flatten: true });
  sessions.set(tabId, sessionId);
  return sessionId;
}

// Run an expression in the Logicc tab
export async function evaluate(expression) {
  const tab = await findTab();
  const sessionId = await attach(tab.id);
  const res = await send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId
  );
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || "eval failed");
  }
  return res.result?.value;
}

// Clerk keeps a global on the page; __clerk_ssr_state / window.Clerk also hold it.
// We try several paths + the network-based fallback.
export async function getToken() {
  const expr = `(async () => {
    try {
      if (window.Clerk?.session?.getToken) return await window.Clerk.session.getToken();
    } catch (e) {}
    const g = window.__clerk_global?.session || null;
    return null;
  })()`;
  let token = null;
  try {
    token = await evaluate(expr);
  } catch {
    /* ignore */
  }
  if (token) return token;

  // Fallback: pull it from the Clerk session endpoint using page cookies.
  const raw = await evaluate(
    `fetch("https://clerk.logicc.com/v1/client?_clerk_js_version=5",{credentials:"include"})
       .then(r=>r.json()).then(c=>{
         const s=(c.response?.sessions||[])[0];
         const cl=(c.response?.clients||[])[0];
         const sid=s?.id||cl?.sessions?.[0]?.id;
         return sid?fetch("https://clerk.logicc.com/v1/client/sessions/"+sid+"/tokens?_clerk_js_version=5",{method:"POST",credentials:"include"}).then(r=>r.json()).then(t=>t.jwt||null):null;
       }).catch(()=>null)`
  );
  return raw || null;
}

export async function getCookies() {
  const tab = await findTab();
  const res = await send("Network.getCookies", { urls: [APP_ORIGIN] });
  return res.cookies || [];
}

export async function pageUrl() {
  return evaluate("location.href");
}
