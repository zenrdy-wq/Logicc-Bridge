#!/bin/bash
# Stops the bridge started by ./start.sh in this directory.
set -uo pipefail
cd "$(dirname "$0")"

if [ -f .pid ] && kill "$(cat .pid)" 2>/dev/null; then
  rm -f .pid
  echo "bridge dihentikan"
  exit 0
fi

# Fallback for a pid file lost to a reboot: match by working directory.
found=0
for pid in $(pgrep -f "index.mjs" 2>/dev/null); do
  cwd=$(readlink -f "/proc/$pid/cwd" 2>/dev/null) || continue
  [ "$cwd" = "$PWD/server" ] && kill "$pid" 2>/dev/null && found=1
done
[ "$found" = 1 ] && echo "bridge dihentikan" || echo "bridge tidak jalan"
