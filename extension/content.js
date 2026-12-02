// Content script: relays tokens from the page (inject.js) to the bridge server
// over WebSocket, and shows a small status badge.

(() => {
  // Port follows the server config via chrome.storage; 8801 is the default.
  const TAG = "__logicc_bridge__";
  const RECONNECT_MS = 3000;

  let port = 8801;
  const wsUrl = () => `ws://127.0.0.1:${port}/ext`;

  let socket = null;
  let lastToken = "";
  let badge, dot, label;

  function setStatus(state, detail) {
    if (!dot) return;
    const colors = { ready: "#10b981", waiting: "#f59e0b", off: "#ef4444" };
    dot.style.backgroundColor = colors[state] || colors.off;
    const text = {
      ready: "Logicc Bridge: terhubung",
      waiting: "Logicc Bridge: nunggu token…",
      off: "Logicc Bridge: server mati",
    };
    label.textContent = detail ? `${text[state]} (${detail})` : text[state];
  }

  function mountBadge() {
    if (badge || !document.body) return;
    badge = document.createElement("div");
    badge.id = "logicc-bridge-badge";
    Object.assign(badge.style, {
      position: "fixed",
      bottom: "16px",
      left: "16px",
      zIndex: "2147483647",
      display: "flex",
      alignItems: "center",
      gap: "8px",
      padding: "7px 12px",
      background: "#0f172a",
      color: "#f8fafc",
      fontFamily: "system-ui, sans-serif",
      fontSize: "12px",
      fontWeight: "600",
      borderRadius: "9999px",
      boxShadow: "0 4px 16px rgba(0,0,0,.35)",
      border: "1px solid rgba(255,255,255,.15)",
      pointerEvents: "none",
      userSelect: "none",
    });
    dot = document.createElement("span");
    Object.assign(dot.style, {
      width: "8px",
      height: "8px",
      borderRadius: "50%",
      background: "#ef4444",
      display: "inline-block",
    });
    label = document.createElement("span");
    label.textContent = "Logicc Bridge: server mati";
    badge.append(dot, label);
    document.body.appendChild(badge);
  }

  function pushToken(token) {
    if (!token || token === lastToken) return;
    lastToken = token;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "TOKEN", token, url: location.href }));
      setStatus("ready");
    }
  }

  // Page -> content script
  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data || ev.data.tag !== TAG) return;
    if (ev.data.ready) {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "STATUS", url: location.href }));
        askToken();
      }
      return;
    }
    if (typeof ev.data.token === "string" && ev.data.token) pushToken(ev.data.token);
  });

  function askToken() {
    window.postMessage({ tag: TAG, cmd: "token" }, window.location.origin);
  }

  function connect() {
    mountBadge();
    try {
      socket = new WebSocket(wsUrl());
    } catch {
      setTimeout(connect, RECONNECT_MS);
      return;
    }

    socket.onopen = () => {
      setStatus("waiting");
      socket.send(JSON.stringify({ type: "HELLO", url: location.href }));
      askToken();
    };

    socket.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === "GET_TOKEN") {
        // Refresh through the page; a fresh token usually arrives momentarily.
        askToken();
        if (lastToken) socket.send(JSON.stringify({ type: "TOKEN", token: lastToken, url: location.href }));
      } else if (msg.type === "GET_STATUS") {
        socket.send(JSON.stringify({ type: "STATUS", url: location.href }));
      }
    };

    socket.onclose = () => {
      setStatus("off");
      socket = null;
      setTimeout(connect, RECONNECT_MS);
    };

    socket.onerror = () => setStatus("off");
  }

  const start = () => {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", connect);
    } else {
      connect();
    }
  };

  try {
    chrome.storage?.local?.get("port", (v) => {
      const p = Number(v?.port);
      if (Number.isInteger(p) && p > 0) port = p;
      start();
    });
  } catch {
    start();
  }
})();
