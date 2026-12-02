# Setup

End-to-end instructions on a fresh machine. For the proxy reasoning, see
[proxy.md](proxy.md).

## 1. Prerequisites

- Linux with X11 (headless servers need `xvfb`)
- Node.js 20+, `git`, `curl`
- Chrome or Chromium reachable via `$CHROME` or `google-chrome` on `PATH`
- A German exit. Either a German host, a proxy subscription, or a VPN converted
  to a local proxy (step 3).
- A Logicc account

## 2. Install

```bash
git clone https://github.com/zenrdy-wq/Logicc-Bridge.git
cd Logicc-Bridge
(cd server && npm install)
```

## 3. Provide a German exit

Only one of these is needed.

### a) Proxy endpoint (recommended)

Set `UPSTREAM_PROXY` to any `http`, `https` or `socks5` URL. Credentials go
inline. Provider dashboards give you exactly this string.

```bash
UPSTREAM_PROXY=http://user:pass@de-proxy.example.com:8080
UPSTREAM_PROXY=socks5://user:pass@1.2.3.4:1080
```

### b) VPN converted to a local proxy

If you only have a VPN, publish it as a local HTTP proxy with
[gluetun](https://github.com/qdm12/gluetun). This stack is not part of the
repository; keep it next to it.

```yaml
# gluetun/compose.yaml
services:
  gluetun:
    image: qmcgaw/gluetun
    container_name: german-exit
    restart: unless-stopped
    cap_add: [NET_ADMIN]
    devices: ["/dev/net/tun:/dev/net/tun"]
    environment:
      VPN_SERVICE_PROVIDER: surfshark
      VPN_TYPE: wireguard
      WIREGUARD_PRIVATE_KEY: "<from provider dashboard>"
      WIREGUARD_ADDRESSES: "10.14.0.3/16"
      SERVER_COUNTRIES: Germany
      HTTPPROXY: "on"
      HTTPPROXY_LISTENING_ADDRESS: ":8890"
      HTTPPROXY_USER: bridge
      HTTPPROXY_PASSWORD: <random>
    ports: ["127.0.0.1:8895:8890/tcp"]
```

```bash
docker compose -f gluetun/compose.yaml up -d
UPSTREAM_PROXY=http://bridge:<random>@127.0.0.1:8895
```

The address `10.14.0.x` collides when several stacks run side by side; give each
its own `/16` (`.2`, `.3`, `.4`, ...).

### c) German host

Set `UPSTREAM_PROXY=none`. Only safe when the machine itself always exits in
Germany; without a kill switch a dropped tunnel silently falls back to the host
IP and gets `403`.

## 4. Install the extension

The bridge never launches a browser. Install the extension in whichever Chrome
you already use:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** and select the `extension/` folder of this repository
4. Open `https://app.logicc.com` and log in — the badge in the lower left turns
   green once it reaches the server

That browser must reach Logicc through a German exit (a VPN is fine). The
extension needs no debug port.

## 5. Configure

Edit `UPSTREAM_PROXY` in `.env`. Restart after changing it.

## 6. Start

```bash
./start.sh
```

It installs dependencies on first run, creates `.env` from `.env.example`, starts
the server, and waits for the extension. Nothing is relaunched or overwritten.

Change `PORT` in `.env` if the port is taken. The extension reads the same value
from extension settings — right-click the extension icon, **Options**.

## 7. Verify

```bash
node tools/smoke-test.mjs
```

Expect `12/12 passed`. Every model on the account gets one request.

## 8. Use it

```bash
curl http://127.0.0.1:8801/v1/chat/completions \
  -H "authorization: Bearer $BRIDGE_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"model":"gpt-6-luna","messages":[{"role":"user","content":"Halo"}]}'
```

## Operating notes

- **Session expiry.** Tokens last about a minute. The extension re-supplies them
  while the tab stays open. After a long idle period, reload the tab and log in
  again. The server does not need a restart.
- **The tab must stay open.** Closing it leaves only the CDP fallback, and
  closing Chrome drops both.
- **Proxy changes.** Re-run `./start.sh` after editing `.env`; it restarts the
  server with the new value.
- **Binding.** The API listens on `127.0.0.1`. Set `HOST=0.0.0.0` to expose it,
  and keep `BRIDGE_API_KEY` set if you do.
- **Proxy authentication is per container.** A gluetun instance started without
  `HTTPPROXY_USER`/`HTTPPROXY_PASSWORD` accepts unauthenticated connections;
  the URL then needs no credentials.
- **Gluetun secret files.** Newer images set `HTTPPROXY_USER_SECRETFILE` and
  `HTTPPROXY_PASSWORD_SECRETFILE` by default. If `/run/secrets/` is not mounted,
  the proxy silently becomes unauthenticated. Either mount the two secrets or
  unset the two variables. A quick check:
  `curl -x http://wrong:wrong@127.0.0.1:8895 https://ipinfo.io/country` must fail
  when auth is on.

## Troubleshooting

| Symptom | Cause |
|---|---|
| 502 `Cloudflare menolak exit IP` | exit is not in Germany |
| 503 `browser_down` | Chrome or the tab is gone — `./start.sh` |
| 503 `browser belum login` | session expired, log in again |
| Badge red `server mati` | server not running or wrong port |
| `EADDRINUSE` | another process holds `PORT` |
| `Extensions.loadUnpacked` errors | load the extension manually via `chrome://extensions` |
| 502 `tidak bisa mencapai Logicc lewat proxy` | wrong proxy credentials or endpoint unreachable |
