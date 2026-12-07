#!/system/bin/sh
MODDIR="${0%/*}"
DATA_DIR="/data/adb/host-repl-agent"
CONF_FILE="$DATA_DIR/config.env"
SUP_PID_FILE="$DATA_DIR/supervisor.pid"
PID_FILE="$DATA_DIR/agent.pid"
LOG_FILE="$DATA_DIR/agent.log"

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
  SUP_PID="$(cat "$SUP_PID_FILE" 2>/dev/null)"
  PID="$(cat "$PID_FILE" 2>/dev/null)"
  rm -f "$SUP_PID_FILE" "$PID_FILE"
  echo "Stopping Host Repl Agent (PID $PID)..."
  [ -n "$SUP_PID" ] && kill "$SUP_PID" 2>/dev/null || true
  [ -n "$PID" ] && kill "$PID" 2>/dev/null || true
  sleep 1
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill -9 "$PID" 2>/dev/null || true
  fi
  echo "Agent STOPPED (disable module in manager to stop auto-start on boot)."
  echo "--- Recent log ---"
  tail -n 10 "$LOG_FILE" 2>/dev/null
else
  if [ ! -f "$CONF_FILE" ]; then
    echo "ERROR: Missing $CONF_FILE"
    exit 1
  fi
  sh "$MODDIR/service.sh" --no-delay >/dev/null 2>&1 &
  sleep 2
  if is_running; then
    echo "Agent STARTED (PID $(cat "$PID_FILE"))."
    tail -n 8 "$LOG_FILE" 2>/dev/null
  else
    echo "Agent starting in background (wait ~5s if boot delay applies). Recent log:"
    tail -n 15 "$LOG_FILE" 2>/dev/null
  fi
fi
