#!/bin/bash
# Brings the bridge up: Chrome (on the exit proxy) -> bridge server.
# Safe to re-run; steps are skipped when already in the wanted state.
#
# The proxy is whatever you point UPSTREAM_PROXY at — any http/https/socks5
# endpoint with optional credentials. Docker and VPN clients are not managed here.
set -uo pipefail
cd "$(dirname "$0")"

# shellcheck disable=SC1091
[ -f .env ] && . ./.env

PORT="${PORT:-8801}"
CHROME_DEBUG="${CHROME_DEBUG:-9222}"
PROFILE="${PROFILE:-$PWD/chrome-profile}"
CHROME="${CHROME:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo /opt/google/chrome/chrome)}"
# Last-resort convenience for an existing local tunnel; still just a proxy.
PROBE="${PROBE:-http://127.0.0.1:8895}"

say() { printf '\033[1;36m[bridge]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[bridge]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[bridge]\033[0m %s\n' "$*" >&2; exit 1; }

PROXY="${UPSTREAM_PROXY:-}"
if [ -z "$PROXY" ]; then
  if curl -s -m 5 -x "$PROBE" https://ipinfo.io/country >/dev/null 2>&1; then
    PROXY="$PROBE"
    warn "UPSTREAM_PROXY kosong — pakai proxy lokal yang kebetulan hidup: $PROBE"
  else
    warn "UPSTREAM_PROXY kosong dan tidak ada proxy di $PROBE"
    warn "host ini harus sudah keluar dari Jerman, kalau tidak Logicc membalas 403"
  fi
fi
[ "$PROXY" = "none" ] && PROXY=""

# 1) Verify the exit --------------------------------------------------------
if [ -n "$PROXY" ]; then
  say "cek exit lewat ${PROXY%%@*}${PROXY#*@}"
  country=$(curl -s -m 15 -x "$PROXY" https://ipinfo.io/country 2>/dev/null | tr -d '\n')
  [ -n "$country" ] || die "proxy tidak menjawab: $PROXY"
  if [ "$country" = "DE" ]; then
    say "exit terverifikasi Jerman"
  else
    warn "exit bukan Jerman (${country:-unknown}) — permintaan akan ditolak 403"
  fi
else
  say "mode langsung, tanpa proxy"
fi

# 2) Chrome -----------------------------------------------------------------
if curl -s -m 3 "http://127.0.0.1:$CHROME_DEBUG/json/version" >/dev/null 2>&1; then
  say "Chrome debug sudah jalan di :$CHROME_DEBUG"
else
  [ -x "$CHROME" ] || die "Chrome tidak ketemu — set CHROME=/path/ke/chrome"
  say "membuka Chrome..."
  mkdir -p "$PROFILE"
  PROXY_ARG=()
  [ -n "$PROXY" ] && PROXY_ARG=("--proxy-server=$PROXY")
  DISPLAY="${DISPLAY:-:1}" setsid nohup "$CHROME" \
    --ozone-platform=x11 --no-sandbox --password-store=basic \
    --user-data-dir="$PROFILE" \
    "${PROXY_ARG[@]}" \
    --remote-debugging-port="$CHROME_DEBUG" --remote-allow-origins='*' \
    --no-first-run --no-default-browser-check --window-size=1280,720 \
    "https://app.logicc.com/" >chrome.log 2>&1 < /dev/null &
  for _ in $(seq 1 20); do
    sleep 1
    curl -s -m 2 "http://127.0.0.1:$CHROME_DEBUG/json/version" >/dev/null 2>&1 && break
  done
  curl -s -m 2 "http://127.0.0.1:$CHROME_DEBUG/json/version" >/dev/null 2>&1 \
    || die "Chrome tidak mau terbuka (lihat chrome.log)"
  say "Chrome siap"
fi

# 2b) extension -------------------------------------------------------------
if [ -f extension/manifest.json ]; then
  say "memuat extension..."
  EXT_DIR="$PWD/extension" CHROME_DEBUG_URL="http://127.0.0.1:$CHROME_DEBUG" \
    node tools/load-ext.mjs 2>/dev/null \
    || warn "gagal muat extension — muat manual lewat chrome://extensions"
fi

# 3) Bridge server ----------------------------------------------------------
if curl -s -m 5 "http://127.0.0.1:$PORT/health" 2>/dev/null | grep -q '"ok":true'; then
  say "bridge sudah jalan di :$PORT"
else
  command -v pm2 >/dev/null || die "pm2 tidak ada"
  say "menjalankan bridge di :$PORT"
  ( cd server && PORT="$PORT" UPSTREAM_PROXY="$PROXY" pm2 start index.mjs --name logicc-bridge >/dev/null 2>&1 \
      || PORT="$PORT" UPSTREAM_PROXY="$PROXY" pm2 restart logicc-bridge --update-env >/dev/null 2>&1 )
  for _ in $(seq 1 15); do
    sleep 1
    curl -s -m 5 "http://127.0.0.1:$PORT/health" 2>/dev/null | grep -q '"ok":true' && break
  done
fi

health=$(curl -s -m 20 "http://127.0.0.1:$PORT/health" 2>/dev/null)
if echo "$health" | grep -q '"token":true'; then
  say "siap: http://127.0.0.1:$PORT/v1"
else
  say "server hidup, sesi Logicc belum login."
  say "login di jendela Chrome, lalu cek: curl http://127.0.0.1:$PORT/health"
fi
