#!/system/bin/sh
MODDIR="${0%/*}"
DATA_DIR="/data/adb/host-repl-agent"
CONF_FILE="$DATA_DIR/config.env"
PID_FILE="$DATA_DIR/agent.pid"
LOG_FILE="$DATA_DIR/agent.log"
BIN="$MODDIR/bin/host-repl-agent"

is_running() {
  if [ -f "$PID_FILE" ]; then
    PID="$(cat "$PID_FILE" 2>/dev/null)"
    if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

if is_running; then
  PID="$(cat "$PID_FILE")"
  echo "Stopping Host Repl Agent (PID $PID)..."
  kill "$PID" 2>/dev/null
  sleep 1
  if kill -0 "$PID" 2>/dev/null; then
    kill -9 "$PID" 2>/dev/null
  fi
  rm -f "$PID_FILE"
  echo "Agent STOPPED (disable module in manager to stop auto-start on boot)."
  echo "--- Recent log ---"
  tail -n 10 "$LOG_FILE" 2>/dev/null
else
  if [ ! -f "$CONF_FILE" ]; then
    echo "ERROR: Missing $CONF_FILE"
    exit 1
  fi
  export PATH="/system/bin:/system/xbin:/vendor/bin:/data/adb/magisk:/data/adb/ksu/bin:$PATH"
  nohup "$BIN" --config "$CONF_FILE" </dev/null >> "$LOG_FILE" 2>&1 &
  NEW_PID="$!"
  echo "$NEW_PID" > "$PID_FILE"
  if [ -w "/proc/$NEW_PID/oom_score_adj" ]; then
    echo -500 > "/proc/$NEW_PID/oom_score_adj" 2>/dev/null || true
  fi
  sleep 1
  if kill -0 "$NEW_PID" 2>/dev/null; then
    echo "Agent STARTED (PID $NEW_PID)."
    tail -n 8 "$LOG_FILE" 2>/dev/null
  else
    echo "Agent failed to start. Recent log:"
    tail -n 15 "$LOG_FILE" 2>/dev/null
    exit 1
  fi
fi
