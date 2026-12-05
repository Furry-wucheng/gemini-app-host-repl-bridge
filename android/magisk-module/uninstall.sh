#!/system/bin/sh
DATA_DIR="/data/adb/host-repl-agent"
SUP_PID_FILE="$DATA_DIR/supervisor.pid"
PID_FILE="$DATA_DIR/agent.pid"

if [ -f "$SUP_PID_FILE" ]; then
  SUP_PID="$(cat "$SUP_PID_FILE" 2>/dev/null)"
  rm -f "$SUP_PID_FILE"
  [ -n "$SUP_PID" ] && kill "$SUP_PID" 2>/dev/null || true
fi
if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null)"
  rm -f "$PID_FILE"
  [ -n "$PID" ] && kill "$PID" 2>/dev/null || true
fi
