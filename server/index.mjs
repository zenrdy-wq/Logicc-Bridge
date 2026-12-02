// OpenAI-compatible bridge for app.logicc.com
// Talks to Logicc's own JSON/SSE API using a Clerk bearer token sourced from a
// browser (extension first, CDP as fallback).
//
// Logicc's Cloudflare blocks non-German IPs, so outbound API calls generally
// need a German exit. Any HTTP/HTTPS/SOCKS proxy works; the bundled gluetun
// stack is only one convenient way to get one.

import http from "node:http";
import { randomUUID } from "node:crypto";
import { ProxyAgent, fetch as uFetch } from "undici";
import { WebSocketServer } from "ws";
import { getToken, pageUrl, extension } from "./token.mjs";

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Load .env from the repo root so `node server/index.mjs` works on its own.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = join(root, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m || m[1] in process.env) continue;
    process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

const PORT = Number(process.env.PORT || 8790);
const HOST = process.env.HOST || "127.0.0.1";
const ORIGIN = process.env.LOGICC_ORIGIN || "https://app.logicc.com";
const API = ORIGIN + "/api";
const API_KEY = process.env.BRIDGE_API_KEY || "logicc-local";

// Accepts http://, https://, socks5:// — with or without user:pass@.
// Empty means direct. `none` or `-` also mean direct.
export const UPSTREAM_PROXY = normaliseProxy(process.env.UPSTREAM_PROXY);

// "http://user:pass@host:port" -> "http://user:***@host:port"
const proxyLabel = (u) => (u ? u.replace(/\/\/([^:/@]+):[^@]*@/, "//$1:***@") : "direct");

function normaliseProxy(raw) {
  const value = (raw || "").trim();
  if (!value || value.toLowerCase() === "none" || value === "-") return "";
  const withScheme = /^[a-z0-9+.-]+:\/\//i.test(value) ? value : "http://" + value;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`UPSTREAM_PROXY tidak valid: ${raw}`);
  }
  if (!["http:", "https:", "socks:", "socks5:", "socks5h:"].includes(url.protocol)) {
    throw new Error(`skema proxy tidak didukung: ${url.protocol}`);
  }
  return url.toString();
}

const dispatcher = UPSTREAM_PROXY ? new ProxyAgent(UPSTREAM_PROXY) : undefined;

const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";

let tokenCache = { value: null, at: 0 };
const TOKEN_TTL = 25_000;

// Browser gone / CDP unreachable: cached token may still be valid for a while,
// but callers need to know the browser is down.
async function bearer(force = false) {
  if (!force && tokenCache.value && Date.now() - tokenCache.at < TOKEN_TTL) {
    try {
      await pageUrl();
      return tokenCache.value;
    } catch {
      throw new Error("browser_down");
    }
  }
  const t = await getToken().catch((e) => {
    throw new Error(/fetch|connect|ECONNREFUSED/i.test(e.message) ? "browser_down" : e.message);
  });
  if (!t) throw new Error("no_token");
  tokenCache = { value: t, at: Date.now() };
  return t;
}

function headers(token, extra = {}) {
  return {
    authorization: `Bearer ${token}`,
    origin: ORIGIN,
    referer: ORIGIN + "/",
    "user-agent": UA,
    "accept-language": "en-US,en;q=0.9",
    ...extra,
  };
}

async function api(path, { method = "GET", token, body, accept, signal } = {}) {
  const attempt = async (tk) =>
    uFetch(API + path, {
      method,
      headers: headers(tk, {
        accept: accept || "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
      }),
      body: body ? JSON.stringify(body) : undefined,
      dispatcher,
      signal,
    });

  let r = await attempt(token || (await bearer()));
  // Clerk tokens are short-lived (~60s); on 401 force a fresh one and retry once.
  if (r.status === 401 && !signal?.aborted) {
    try {
      await r.body?.cancel();
    } catch {
      /* ignore */
    }
    r = await attempt(await bearer(true));
  }
  return r;
}

// ---------- helpers ----------
let modelsCache = { value: [], at: 0 };

async function modelList() {
  if (modelsCache.value.length && Date.now() - modelsCache.at < 60_000) return modelsCache.value;
  const r = await api("/models");
  const j = await r.json().catch(() => ({}));
  const list = Array.isArray(j) ? j : j.models || j.data || [];
  if (list.length) modelsCache = { value: list, at: Date.now() };
  return list;
}

function sendJson(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, {
    "content-type": "application/json",
    "content-length": buf.length,
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "*",
  });
  res.end(buf);
}

function oaiError(res, code, message, type = "invalid_request_error") {
  sendJson(res, code, { error: { message, type, code } });
}

// Cloudflare error pages are whole HTML documents; collapse them for the client.
function readable(body) {
  const text = (body || "").trim();
  if (!text.startsWith("<")) return text.slice(0, 300);
  const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1]?.trim();
  const headline = /<h1[^>]*>([^<]*)<\/h1>/i.exec(text)?.[1]?.trim();
  const verdict = /error code:?\s*(\d+)/i.exec(text)?.[1];
  const parts = [title, headline, verdict && `cf ${verdict}`].filter(Boolean);
  return parts.length ? `Cloudflare: ${parts.join(" / ")}` : "Cloudflare blocked the request";
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = "";
    req.on("data", (c) => {
      d += c;
      if (d.length > 64 * 1024 * 1024) reject(new Error("body too large"));
    });
    req.on("end", () => {
      try {
        resolve(d ? JSON.parse(d) : {});
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function flattenContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => {
        if (typeof p === "string") return p;
        if (p?.type === "text") return p.text || "";
        if (p?.type === "image_url") return `[image: ${p.image_url?.url || ""}]`;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

// Swagger-style apps only take one prompt string, so the whole conversation is
// rendered into it: system block first, then the turns, then the live question.
function buildPrompt(messages = []) {
  const sys = messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => flattenContent(m.content))
    .filter(Boolean)
    .join("\n\n");

  const turns = messages.filter((m) => m.role === "user" || m.role === "assistant");
  const last = turns[turns.length - 1];
  const history = turns.slice(0, -1);
  const current = flattenContent(last?.content);

  const parts = [];
  if (sys) parts.push(`# Instructions\n${sys}`);
  if (history.length) {
    const rendered = history
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${flattenContent(m.content)}`)
      .filter((l) => l.length > 12)
      .join("\n");
    if (rendered) parts.push(`# Conversation so far\n${rendered}`);
  }
  if (history.length) parts.push(`# Now answer the latest user message\nUser: ${current}`);
  else parts.push(current);

  const prompt = parts.filter(Boolean).join("\n\n");
  return prompt.trim();
}

// ---------- SSE translation ----------
// Logicc speaks the AI SDK data-stream protocol. Each event is a block of
// `event: <type>` + optional `data: <json|string>` lines, terminated by a blank
// line — events like `model-not-found` carry no data at all, so flushing on the
// block boundary matters.
function handleSseLine(line, state) {
  if (line === "") {
    flushEvent(state);
    return;
  }
  if (line.startsWith("event:")) {
    flushEvent(state);
    state.event = line.slice(6).trim();
    return;
  }
  if (!line.startsWith("data:")) return;
  const raw = line.slice(5).trim();
  if (raw) state.data = raw;
}

function flushEvent(state) {
  const type = state.event;
  const raw = state.data;
  state.event = "";
  state.data = "";
  if (!type) return;
  if (!raw) return settle(state, type, undefined);
  if (raw === "[DONE]") return settle(state, "done", undefined);
  try {
    settle(state, type, JSON.parse(raw));
  } catch {
    // non-JSON payloads are just text
    settle(state, type, raw);
  }
}

function settle(state, type, data) {
  if (type === "text-delta") {
    const t = typeof data === "string" ? data : data?.delta ?? data?.textDelta ?? "";
    if (t) state.onText(t);
  } else if (type === "reasoning-delta" || type === "reasoning") {
    const t = typeof data === "string" ? data : data?.delta ?? data?.textDelta ?? "";
    if (t) state.onReasoning(t);
  } else if (type === "model-selected" || type === "data-model-selected") {
    if (typeof data === "string") state.model = data;
  } else if (type === "model-not-found" || type === "model-fallback-failed") {
    const d = typeof data === "string" ? data : data?.message || "";
    state.modelError = d || "model tidak dikenal upstream";
  } else if (type === "error") {
    const d = typeof data === "string" ? data : data?.errorText || data?.message || "";
    state.error = d || "upstream error";
  }
}

export { bearer, api, headers };

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "*",
    });
    return res.end();
  }

  if (API_KEY && url.pathname !== "/health") {
    const got =
      (req.headers.authorization || "").replace(/^Bearer\s+/i, "") || req.headers["x-api-key"] || "";
    if (got !== API_KEY) return oaiError(res, 401, "invalid bridge api key", "auth_error");
  }

  try {
    if (url.pathname === "/health") {
      let ok = false;
      let page = "";
      let reason = "";
      try {
        ok = Boolean(await bearer());
        page = await pageUrl();
      } catch (e) {
        reason = e.message;
      }
      return sendJson(res, ok ? 200 : 503, { ok, token: ok, page, ...(reason ? { reason } : {}) });
    }

    if (url.pathname === "/v1/models" && req.method === "GET") {
      const list = await modelList();
      return sendJson(res, 200, {
        object: "list",
        data: list.map((m) => ({
          id: m.id,
          object: "model",
          owned_by: m.provider || "logicc",
          created: 0,
        })),
      });
    }

    if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
      const body = await readBody(req);
      const messages = body.messages || [];
      const prompt = buildPrompt(messages);
      if (!prompt) return oaiError(res, 400, "empty prompt");

      const known = await modelList().catch(() => []);
      let model = body.model || known[0]?.id || "gpt-6-luna";
      if (known.length && model !== "auto" && !known.some((m) => m.id === model)) {
        const fallback = known.find((m) => m.id === model.replace(/^logicc\//, ""));
        if (!fallback) {
          return oaiError(
            res,
            404,
            `model '${model}' tidak ada. Yang tersedia: ${known.map((m) => m.id).join(", ")}`,
            "model_not_found"
          );
        }
        model = fallback.id;
      }

      const created = Math.floor(Date.now() / 1000);
      const id = "chatcmpl-" + randomUUID().replace(/-/g, "").slice(0, 24);

      const payload = {
        modelId: model,
        prompt,
        isVoicePrompt: false,
        ...(body.reasoning_effort ? { reasoningEffort: body.reasoning_effort } : {}),
      };

      // create chat
      const cr = await api("/chats", { method: "POST", body: {} });
      if (!cr.ok) {
        const txt = await cr.text();
        const hint =
          cr.status === 403
            ? " — Cloudflare menolak exit IP ini; pakai proxy Jerman (UPSTREAM_PROXY)"
            : "";
        return oaiError(
          res,
          502,
          `create chat gagal ${cr.status}${hint}: ${readable(txt)}`,
          "upstream_error"
        );
      }
      const chat = await cr.json().catch(() => ({}));
      const chatId = typeof chat === "string" ? chat.replace(/"/g, "") : chat.id || chat.chat?.id;
      if (!chatId) return oaiError(res, 502, "no chat id returned", "upstream_error");

      const ac = new AbortController();
      res.on("close", () => ac.abort());

      const up = await api(`/chats/${chatId}`, {
        method: "POST",
        body: payload,
        accept: "text/event-stream",
        signal: ac.signal,
      }).catch((e) => e);

      if (!up || !up.ok || !up.body) {
        const txt = up ? await up.text().catch(() => "") : String(up?.message);
        return oaiError(res, 502, `chat failed: ${txt.slice(0, 300)}`, "upstream_error");
      }

      const stream = Boolean(body.stream);
      let closed = false;
      let buf = "";
      let acc = "";
      let reasoning = "";

      const state = {
        model,
        error: null,
        event: "",
        data: "",
        modelError: "",
        onText(t) {
          acc += t;
          if (stream && !closed) writeDelta({ content: t });
        },
        onReasoning(t) {
          reasoning += t;
          if (stream && !closed) writeDelta({ reasoning_content: t });
        },
      };

      let seq = 0;
      function writeDelta(delta) {
        const chunk = {
          id,
          object: "chat.completion.chunk",
          created,
          model: state.model,
          choices: [{ index: 0, delta, finish_reason: null }],
        };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        seq++;
      }

      if (stream) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
          "access-control-allow-origin": "*",
        });
        writeDelta({ role: "assistant", content: "" });
      }

      const reader = up.body.getReader();
      const dec = new TextDecoder();
      let finished = false;

      // Upstream leaves the socket hanging after finish/[DONE], so stop on the
      // protocol terminator, with a generous idle watchdog as backstop.
      async function pump() {
        for (;;) {
          const { done: d, value } = await reader.read();
          if (d || finished) return;
          buf += dec.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).replace(/\r$/, "");
            buf = buf.slice(nl + 1);
            handleSseLine(line, state);
            const t = line.trim();
            if (t === "event: finish" || t === "event: finish-step" || t === "data: [DONE]") {
              finished = true;
              return;
            }
          }
          lastData = Date.now();
        }
      }

      let lastData = Date.now();
      try {
        await Promise.race([
          pump(),
          new Promise((resolve) => {
            const iv = setInterval(() => {
              if (Date.now() - lastData > 30000) {
                clearInterval(iv);
                resolve();
              }
            }, 250);
          }),
        ]);
      } catch (e) {
        if (e.name !== "AbortError") state.error = e.message;
      } finally {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
      }
      for (const l of buf.split("\n")) if (l) handleSseLine(l.replace(/\r$/, ""), state);

      flushEvent(state);
      if (state.modelError && !acc) state.error = state.modelError;
      const finish = state.error ? "error" : "stop";

      if (stream) {
        if (closed) return;
        if (state.error) {
          res.write(
            `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: state.model, choices: [{ index: 0, delta: {}, finish_reason: "error" }], error: { message: state.error } })}\n\n`
          );
          res.write("data: [DONE]\n\n");
          closed = true;
          return res.end();
        }
        res.write(
          `data: ${JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created,
            model: state.model,
            choices: [{ index: 0, delta: {}, finish_reason: finish }],
          })}\n\n`
        );
        res.write("data: [DONE]\n\n");
        closed = true;
        res.end();
      } else {
        sendJson(res, 200, {
          id,
          object: "chat.completion",
          created,
          model: state.model,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: acc,
                ...(reasoning ? { reasoning_content: reasoning } : {}),
                ...(state.error ? { error: state.error } : {}),
              },
              finish_reason: finish,
            },
          ],
          usage: {
            prompt_tokens: Math.ceil(prompt.length / 4),
            completion_tokens: Math.ceil(acc.length / 4),
            total_tokens: Math.ceil((prompt.length + acc.length) / 4),
          },
        });
      }
      return;
    }

    return oaiError(res, 404, "not found", "not_found");
  } catch (e) {
    if (e.message === "no_token") {
      return oaiError(res, 503, "browser belum login Logicc — login di jendela Chrome", "auth_error");
    }
    if (e.message === "browser_down") {
      return oaiError(res, 503, "Chrome bridge mati — jalanin ./start.sh", "browser_down");
    }
    if (/^(fetch failed|other side closed|terminated|socket)/i.test(e.message)) {
      return oaiError(
        res,
        502,
        `tidak bisa mencapai Logicc lewat proxy (${proxyLabel(UPSTREAM_PROXY)}) — cek UPSTREAM_PROXY dan kredensialnya`,
        "proxy_error"
      );
    }
    return oaiError(res, 500, e.message, "server_error");
  }
});

// Extension transport shares the HTTP port: the content script opens a WS here
// and pushes tokens, so no debug port is needed on the browser side.
const wss = new WebSocketServer({ server, path: "/ext" });

wss.on("connection", (ws) => {
  extension.add(ws);
  console.log(`[ext] tab tersambung (${extension.size} aktif)`);

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    // Tokens arrive unsolicited; a fresh one invalidates the cache.
    if (msg.type === "TOKEN" && typeof msg.token === "string" && msg.token) {
      tokenCache = { value: msg.token, at: Date.now() };
    }
  });

  ws.on("close", () => {
    extension.remove(ws);
    console.log(`[ext] tab lepas (${extension.size} aktif)`);
  });
});

server.listen(PORT, HOST, () => {
  console.log(
    `logicc-bridge on http://${HOST}:${PORT}  upstream=${ORIGIN}  proxy=${proxyLabel(UPSTREAM_PROXY)}`
  );
  console.log(`extension websocket: ws://${HOST}:${PORT}/ext`);
});
