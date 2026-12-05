#!/system/bin/sh
DATA_DIR="/data/adb/host-repl-agent"
PID_FILE="$DATA_DIR/agent.pid"

if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill "$PID" 2>/dev/null
  fi
  rm -f "$PID_FILE"
fi
