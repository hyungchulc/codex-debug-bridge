#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [[ -z "$NODE_BIN" ]]; then
  echo "node was not found" >&2
  exit 1
fi
LOG_DIR="${BRIDGE_LOG_DIR:-$("$NODE_BIN" "$ROOT/scripts/runtime-value.js" logDir)}"
PID_FILE="${LOG_DIR}/bridge.pid"
BRIDGE_LAUNCH_LABEL="${BRIDGE_LAUNCH_LABEL:-local.codex-debug-bridge}"
PORT="${BRIDGE_PORT:-$("$NODE_BIN" "$ROOT/scripts/runtime-value.js" bridgePort)}"

if [[ "$(uname -s)" == "Darwin" ]]; then
  launchctl remove "$BRIDGE_LAUNCH_LABEL" >/dev/null 2>&1 || true
fi

if [[ -f "$PID_FILE" ]]; then
  PID="$(cat "$PID_FILE")"
  COMMAND=""
  PROCESS_CWD=""
  if [[ "$PID" =~ ^[0-9]+$ ]] && kill -0 "$PID" >/dev/null 2>&1; then
    COMMAND="$(ps -p "$PID" -o command= 2>/dev/null || true)"
    PROCESS_CWD="$(lsof -a -p "$PID" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)"
  fi
  if [[ "$PROCESS_CWD" == "$ROOT" && "$COMMAND" == *"src/server.js"* ]]; then
    kill "$PID"
    echo "Stopped bridge pid ${PID}"
  elif [[ -n "$COMMAND" ]]; then
    echo "Refusing to kill stale pid ${PID}; it is not this bridge process" >&2
  fi
  rm -f "$PID_FILE"
fi

if lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "A process is still listening on ${PORT}:"
  lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN
fi
