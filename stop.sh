#!/bin/bash
# Stops the bridge server. The browser and the proxy stay up by default;
# `./stop.sh all` also closes the bundled Chrome profile.
set -uo pipefail
cd "$(dirname "$0")"

pm2 delete logicc-bridge >/dev/null 2>&1 && echo "bridge server dimatikan" || echo "bridge server tidak jalan"

if [ "${1:-}" = "all" ]; then
  pkill -f "user-data-dir=$PWD/chrome-profile" 2>/dev/null && echo "Chrome bridge ditutup"
fi
