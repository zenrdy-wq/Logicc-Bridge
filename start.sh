#!/bin/bash
# Runs the bridge. That's it.
#
# It installs dependencies on first run, reads .env, starts the server and waits
# for the extension. It never opens or touches a browser — use whichever Chrome
# you like, as long as the extension is installed and the tab is open.
set -uo pipefail
cd "$(dirname "$0")"

[ -f .env ] || cp .env.example .env

# The server reads .env itself; only export what the wrapper needs to report.
PORT="${PORT:-$(grep -m1 '^PORT=' .env | cut -d= -f2 | tr -d ' ')}"
PORT="${PORT:-8801}"
BRIDGE_API_KEY="${BRIDGE_API_KEY:-$(grep -m1 '^BRIDGE_API_KEY=' .env | cut -d= -f2 | tr -d ' ')}"
BRIDGE_API_KEY="${BRIDGE_API_KEY:-logicc-local}"
PROXY_LABEL="$(grep -m1 '^UPSTREAM_PROXY=' .env | cut -d= -f2-)"
export PORT BRIDGE_API_KEY

say() { printf '\033[1;36m[bridge]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[bridge]\033[0m %s\n' "$*"; }

[ -d server/node_modules ] || {
  say "install dependency (sekali saja)..."
  ( cd server && npm install --silent ) || { warn "npm install gagal"; exit 1; }
}

case "$PROXY_LABEL" in
  ""|none|-)
    warn "UPSTREAM_PROXY kosong — host ini harus sudah keluar dari Jerman" ;;
  *@*)
    say "exit proxy: ${PROXY_LABEL%%:*}:***@${PROXY_LABEL##*@}" ;;
  *)
    say "exit proxy: $PROXY_LABEL" ;;
esac

say "menjalankan server di http://127.0.0.1:$PORT"
say "menunggu tab app.logicc.com dengan extension terpasang..."
say ""

node server/index.mjs &
PID=$!
echo "$PID" > .pid
trap 'kill $PID 2>/dev/null; rm -f .pid' INT TERM

# Report readiness for the user without ever touching the browser.
for _ in $(seq 1 300); do
  sleep 1
  if curl -s -m 2 "http://127.0.0.1:$PORT/health" 2>/dev/null | grep -q '"token":true'; then
    say "tersambung. API siap di http://127.0.0.1:$PORT/v1"
    say "kunci: $BRIDGE_API_KEY"
    break
  fi
done

wait $PID
