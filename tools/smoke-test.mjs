#!/usr/bin/env node
// Smoke test: checks every model advertised by /v1/models with a one-word prompt.
// Usage: node tools/smoke-test.mjs [base-url] [api-key]

const base = (process.argv[2] || process.env.BRIDGE_URL || "http://127.0.0.1:8801").replace(/\/$/, "");
const key = process.argv[3] || process.env.BRIDGE_API_KEY || "logicc-local";
const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };

async function call(path, body) {
  const res = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = {};
  }
  if (!res.ok) throw new Error(`${res.status} ${json.error?.message || text.slice(0, 120)}`);
  return json;
}

const list = await call("/v1/models");
const models = (list.data || []).map((m) => m.id);
if (!models.length) {
  console.error("no models returned");
  process.exit(1);
}

console.log(`testing ${models.length} models against ${base}\n`);
let failed = 0;

for (const model of models) {
  const started = Date.now();
  try {
    const out = await call("/v1/chat/completions", {
      model,
      messages: [{ role: "user", content: "Reply with exactly: OK" }],
    });
    const choice = out.choices?.[0];
    const text = (choice?.message?.content || "").trim();
    const bad = !text || choice?.finish_reason === "error";
    if (bad) failed++;
    const label = bad ? "FAIL" : "pass";
    console.log(`${label}  ${model.padEnd(22)} ${Date.now() - started}ms  ${JSON.stringify(text)}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${model.padEnd(22)} ${e.message}`);
  }
}

console.log(`\n${models.length - failed}/${models.length} passed`);
process.exit(failed ? 1 : 0);
