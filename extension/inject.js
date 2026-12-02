// MAIN-world probe: content scripts live in an isolated world and cannot see
// page globals like window.Clerk, so this runs in the page itself and hands the
// token back over window.postMessage.

(() => {
  const TAG = "__logicc_bridge__";
  let lastToken = "";
  let lastSent = 0;

  function reply(token) {
    window.postMessage({ tag: TAG, token: token || "" }, window.location.origin);
  }

  async function currentToken(force) {
    try {
      if (window.Clerk?.session?.getToken) {
        return await window.Clerk.session.getToken(force ? { skipCache: true } : undefined);
      }
    } catch {
      /* ignore */
    }
    // No SDK handle (e.g. app in a weird state): use the Clerk HTTP API with
    // the page's own cookies.
    try {
      const c = await fetch("https://clerk.logicc.com/v1/client?_clerk_js_version=5", {
        credentials: "include",
      }).then((r) => r.json());
      const client = c?.response?.clients?.[0] || c?.response;
      const sid = client?.sessions?.[0]?.id;
      if (!sid) return null;
      const t = await fetch(
        `https://clerk.logicc.com/v1/client/sessions/${sid}/tokens?_clerk_js_version=5`,
        { method: "POST", credentials: "include" }
      ).then((r) => r.json());
      return t?.jwt || null;
    } catch {
      return null;
    }
  }

  window.addEventListener("message", async (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.tag !== TAG || d.cmd !== "token") return;
    const token = await currentToken(true);
    lastToken = token || "";
    lastSent = Date.now();
    reply(token);
  });

  // Warm path: keep the last token fresh so the content script rarely has to ask.
  setInterval(async () => {
    if (Date.now() - lastSent < 20000) return;
    const token = await currentToken(false);
    if (!token) return;
    if (token === lastToken && Date.now() - lastSent < 45000) return;
    lastToken = token;
    lastSent = Date.now();
    reply(token);
  }, 20000);

  // Announce readiness so the content script can ask immediately.
  window.postMessage({ tag: TAG, ready: true }, window.location.origin);
})();
