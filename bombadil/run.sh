#!/usr/bin/env bash
# Run the Bombadil spec against a live Rex server, in a session made for it.
#
#   REX_ENDPOINT=https://rex-yourhost.ts.net \
#   PAGE_ORIGIN=https://ghostty-web.yourtailnet.ts.net \
#   PAGE_DIR=$(nix build --print-out-paths .#default) \
#   bombadil/run.sh [TIME_LIMIT]
#
# or `nix run .#bombadil -- [TIME_LIMIT]` with the first two set.
#
# The server only accepts the page from an origin it allows, so the page is
# served locally under PAGE_ORIGIN's name: headless Chromium maps that host to
# a local HTTPS server with a throwaway certificate. Bombadil drives that
# Chromium over its debugging port, as it has no flags for either.
#
# Needs bombadil, chromium, node, openssl and python3 on PATH.
set -euo pipefail

: "${REX_ENDPOINT:?set REX_ENDPOINT to your Rex server, such as https://rex-yourhost.ts.net}"
: "${PAGE_ORIGIN:?set PAGE_ORIGIN to an origin the server allows (services.rex.webSocketOriginPatterns)}"
: "${PAGE_DIR:?set PAGE_DIR to the built page, such as \$(nix build --print-out-paths .#default)}"

TIME_LIMIT="${1:-5m}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PAGE_PORT="${PAGE_PORT:-8443}"
DEBUG_PORT="${DEBUG_PORT:-9222}"
WIDTH=1400
HEIGHT=800
STARTUP_TRIES=30

host="${PAGE_ORIGIN#https://}"
host="${host%%/*}"
work="$(mktemp -d)"
session=""
pids=()

cleanup() {
  if [ -n "$session" ]; then REX_ENDPOINT="$REX_ENDPOINT" node "$HERE/session.mjs" destroy "$session" || true; fi
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  # Chromium writes its profile while it shuts down.
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  rm -rf "$work"
}
trap cleanup EXIT

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$host" \
  -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null

python3 "$HERE/serve.py" "$PAGE_DIR" "$PAGE_PORT" "$work/cert.pem" "$work/key.pem" &
pids+=("$!")

chromium --headless=new --no-first-run --user-data-dir="$work/profile" \
  --remote-debugging-port="$DEBUG_PORT" \
  --host-resolver-rules="MAP $host:443 127.0.0.1:$PAGE_PORT" \
  --ignore-certificate-errors about:blank >"$work/chromium.log" 2>&1 &
pids+=("$!")

for _ in $(seq "$STARTUP_TRIES"); do
  if node -e "fetch('http://127.0.0.1:$DEBUG_PORT/json/version').then(() => process.exit(0), () => process.exit(1))"; then break; fi
  sleep 1
done

session="$(REX_ENDPOINT="$REX_ENDPOINT" node "$HERE/session.mjs" create)"
echo "session $session"

bombadil browser test-external \
  --remote-debugger "http://127.0.0.1:$DEBUG_PORT" --create-target \
  --time-limit "$TIME_LIMIT" --width "$WIDTH" --height "$HEIGHT" \
  ${BOMBADIL_OUTPUT:+--output-path "$BOMBADIL_OUTPUT" --output-path-overwrite} \
  "$PAGE_ORIGIN/?server=$REX_ENDPOINT&session=$session" "$HERE/spec.ts"
