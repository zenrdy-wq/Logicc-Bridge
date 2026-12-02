# Logicc Bridge

An OpenAI-compatible API in front of a [Logicc](https://app.logicc.com) account.

The bridge does not automate the UI. A small Chrome extension hands the page's
Clerk token to a local server, which then calls Logicc's own JSON/SSE endpoints
directly. Responses stream token by token instead of being scraped from the DOM.

```
OpenAI client -> :8801/v1 -> server -> exit proxy -> app.logicc.com/api
                                ^
                                +-- extension pushes the Clerk token
```

## Requirements

- Node.js 20+
- Chrome or Chromium
- An exit in Germany (see [docs/proxy.md](docs/proxy.md))
- A logged-in Logicc account in the browser

## Why a German exit is required

`app.logicc.com` is behind Cloudflare with a country rule: requests from outside
Germany receive `403 You have been blocked`. This applies to the server, not to
the browser, because the server issues the API calls. Configure
`UPSTREAM_PROXY` accordingly.

## Setup

Full walkthrough: [SETUP.md](SETUP.md).

```bash
cp .env.example .env     # set UPSTREAM_PROXY
./start.sh
```

`start.sh` verifies the exit country, launches Chrome on that proxy, loads the
extension, and starts the server. It is idempotent.

On first run, log in to Logicc in the Chrome window. Afterwards `./start.sh`
suffices; when the session expires, log in again and the bridge picks up the new
token automatically.

Stop with `./stop.sh` (server only) or `./stop.sh all` (server and browser).

### Using your own browser

The bundled profile is convenient but not required. Install the extension in any
Chrome instance:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** and select `extension/`
4. Open `https://app.logicc.com` — the badge in the lower left turns green when
   the connection is up

That browser must also reach Logicc through a German exit. CDP is used only as a
fallback when no extension tab is connected.

## Usage

```bash
curl http://127.0.0.1:8801/v1/models \
  -H 'authorization: Bearer logicc-local'

curl http://127.0.0.1:8801/v1/chat/completions \
  -H 'authorization: Bearer logicc-local' \
  -H 'content-type: application/json' \
  -d '{"model":"gpt-6-luna","messages":[{"role":"user","content":"Hallo"}]}'
```

Point any OpenAI SDK or client at `http://127.0.0.1:8801/v1` and use the value of
`BRIDGE_API_KEY` as the key.

### Endpoints

| Endpoint | Purpose |
|---|---|
| `GET /v1/models` | models available on the account |
| `POST /v1/chat/completions` | chat completion, `stream: true` supported |
| `GET /health` | token and browser state (no auth) |

An unknown `model` returns `404` with the valid identifiers. Omitting `model`
uses the account's first model.

## Configuration

Settings come from environment variables; `.env` is read by `start.sh`.

| Variable | Default | Description |
|---|---|---|
| `UPSTREAM_PROXY` | – | exit proxy, any `http`/`https`/`socks5` URL with optional credentials |
| `PORT` | `8801` | listen port, bound to localhost |
| `BRIDGE_API_KEY` | `logicc-local` | key clients must present |
| `CHROME` | autodetect | browser binary |
| `CHROME_DEBUG` | `9222` | debug port used for the CDP fallback |
| `CDP_BASE` | `http://127.0.0.1:9222` | CDP endpoint |
| `LOGICC_ORIGIN` | `https://app.logicc.com` | upstream origin |

## Layout

```
server/index.mjs   HTTP API, SSE translation, proxy wiring
server/token.mjs   token sources: extension first, CDP fallback
server/cdp.mjs     CDP client for the fallback path
extension/         MV3 extension (token relay plus status badge)
tools/             helper scripts
docs/proxy.md      exit options and provider notes
```

## Limitations

- **Tool calling is not converted.** A `tools` array is flattened into the
  prompt; the model may answer with JSON, but clients never receive
  `finish_reason: "tool_calls"`.
- **Every request creates a new chat** on the account. History is rendered into
  a single prompt because the upstream API accepts `prompt`, not `messages`.
- **`model: "auto"` is unsupported upstream** and answers with a
  `model-not-found` event.
- Quota follows the account plan; the bridge adds none.

## Disclaimer

Unofficial. Not affiliated with Logicc.

## License

MIT
