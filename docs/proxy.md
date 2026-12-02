# Choosing an exit

`app.logicc.com` sits behind Cloudflare with a German-only rule: requests from
any other country get `403 You have been blocked`. The bridge therefore needs an
exit in Germany.

## Any proxy works

Set `UPSTREAM_PROXY` to any HTTP, HTTPS or SOCKS5 endpoint. Credentials go inline.
Nothing else is required — no Docker, no VPN client, no driver.

```bash
UPSTREAM_PROXY=http://user:pass@de-proxy.example.com:8080
UPSTREAM_PROXY=socks5://user:pass@1.2.3.4:1080
```

Provider-managed endpoints (Bright Data, IPRoyal, Oxylabs, Smartproxy, ...) work
as-is: copy the endpoint from their dashboard and pin the country to Germany.

`start.sh` verifies the exit country before starting and warns when it is not `DE`.

## Residential vs datacenter

Datacenter IPs work, but residential is less likely to be flagged over time.
Pick a sticky/session-pinned IP so the account does not appear to jump countries
between requests.

## VPN-only providers (Surfshark, Mullvad, ...)

A VPN gives you a tunnel, not an HTTP proxy. If you only have a VPN, convert it
into a local proxy with [gluetun](https://github.com/qdm12/gluetun) and point
`UPSTREAM_PROXY` at it:

```yaml
services:
  gluetun:
    image: qmcgaw/gluetun
    cap_add: [NET_ADMIN]
    devices: ["/dev/net/tun:/dev/net/tun"]
    environment:
      VPN_SERVICE_PROVIDER: surfshark
      VPN_TYPE: wireguard
      WIREGUARD_PRIVATE_KEY: "<your key>"
      WIREGUARD_ADDRESSES: "10.14.0.3/16"
      SERVER_COUNTRIES: Germany
      HTTPPROXY: "on"
      HTTPPROXY_LISTENING_ADDRESS: ":8890"
    ports: ["127.0.0.1:8895:8890/tcp"]
```

Then `UPSTREAM_PROXY=http://127.0.0.1:8895`. The repository does not manage this
stack — it is plain Docker Compose on the side.

## No proxy at all

Only viable when the host itself already exits in Germany (a German VPS, or a
host-wide VPN with a kill switch). Set `UPSTREAM_PROXY=none`.
