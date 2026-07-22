#!/usr/bin/env bash
set -euo pipefail
umask 077

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

NPM_BIN="${NPM_BIN:-$(command -v npm || true)}"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"

if [[ -z "$NODE_BIN" ]]; then
  echo "node was not found. PATH=${PATH}" >&2
  exit 1
fi

BRIDGE_PORT="${BRIDGE_PORT:-$("$NODE_BIN" "$ROOT/scripts/runtime-value.js" bridgePort)}"
BRIDGE_LAUNCH_LABEL="${BRIDGE_LAUNCH_LABEL:-local.codex-debug-bridge}"
LOG_DIR="${BRIDGE_LOG_DIR:-$("$NODE_BIN" "$ROOT/scripts/runtime-value.js" logDir)}"
mkdir -p "$LOG_DIR"
chmod 700 "$LOG_DIR"

"${ROOT}/scripts/open-codex-debug.sh"

if lsof -nP -iTCP:"${BRIDGE_PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Bridge already appears to be listening on http://127.0.0.1:${BRIDGE_PORT}"
else
  if [[ "$(uname -s)" == "Darwin" && -n "$NODE_BIN" ]]; then
    launchctl remove "$BRIDGE_LAUNCH_LABEL" >/dev/null 2>&1 || true
    launchctl submit -l "$BRIDGE_LAUNCH_LABEL" -- /bin/zsh -lc \
      "cd '$ROOT' && echo \$\$ > '$LOG_DIR/bridge.pid' && exec '$NODE_BIN' src/server.js >> '$LOG_DIR/bridge.log' 2>&1"
    echo "Starting bridge server via launchctl on http://127.0.0.1:${BRIDGE_PORT}"
  else
    nohup "$NODE_BIN" src/server.js > "${LOG_DIR}/bridge.log" 2>&1 &
    echo $! > "${LOG_DIR}/bridge.pid"
    echo "Starting bridge server on http://127.0.0.1:${BRIDGE_PORT} (pid $(cat "${LOG_DIR}/bridge.pid"))"
  fi
fi

for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${BRIDGE_PORT}/ready" >/dev/null 2>&1; then
    echo "Bridge is ready: http://127.0.0.1:${BRIDGE_PORT}"
    exit 0
  fi
  sleep 0.5
done

echo "Timed out waiting for bridge. Last log lines:" >&2
tail -50 "${LOG_DIR}/bridge.log" >&2 2>/dev/null || true
exit 1
