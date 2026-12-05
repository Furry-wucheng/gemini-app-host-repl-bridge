#!/system/bin/sh
MODDIR="${0%/*}"
DATA_DIR="/data/adb/host-repl-agent"
CONF_FILE="$DATA_DIR/config.env"
SUP_PID_FILE="$DATA_DIR/supervisor.pid"
PID_FILE="$DATA_DIR/agent.pid"
LOG_FILE="$DATA_DIR/agent.log"
BIN="$MODDIR/bin/host-repl-agent"

mkdir -p "$DATA_DIR"

# Wait for Android boot completion unless invoked manually with --no-delay
if [ "$1" != "--no-delay" ]; then
  while [ "$(getprop sys.boot_completed)" != "1" ]; do
    sleep 2
  done
  sleep 5
fi

if [ ! -f "$CONF_FILE" ]; then
  echo "[$(date)] missing $CONF_FILE; skipping start" >> "$LOG_FILE"
  exit 0
fi

# Stop any stale supervisor or agent
if [ -f "$SUP_PID_FILE" ]; then
  OLD_SUP="$(cat "$SUP_PID_FILE" 2>/dev/null)"
  rm -f "$SUP_PID_FILE"
  [ -n "$OLD_SUP" ] && kill "$OLD_SUP" 2>/dev/null || true
fi
if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null)"
  rm -f "$PID_FILE"
  [ -n "$OLD_PID" ] && kill "$OLD_PID" 2>/dev/null || true
fi

# Truncate log if > 1MB
if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)" -gt 1048576 ]; then
  tail -n 200 "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
fi

export PATH="/system/bin:/system/xbin:/vendor/bin:/data/adb/magisk:/data/adb/ksu/bin:$PATH"

nohup sh -c '
  DATA_DIR="'"$DATA_DIR"'"
  CONF_FILE="'"$CONF_FILE"'"
  SUP_PID_FILE="'"$SUP_PID_FILE"'"
  PID_FILE="'"$PID_FILE"'"
  LOG_FILE="'"$LOG_FILE"'"
  BIN="'"$BIN"'"

  echo "$$" > "$SUP_PID_FILE"
  trap "[ "$(cat "$SUP_PID_FILE" 2>/dev/null)" = "$$" ] && rm -f "$SUP_PID_FILE"; exit 0" TERM INT HUP

  while [ "$(cat "$SUP_PID_FILE" 2>/dev/null)" = "$$" ]; do
    "$BIN" --config "$CONF_FILE" </dev/null >> "$LOG_FILE" 2>&1 &
    CHILD="$!"
    echo "$CHILD" > "$PID_FILE"
    if [ -w "/proc/$CHILD/oom_score_adj" ]; then
      echo -500 > "/proc/$CHILD/oom_score_adj" 2>/dev/null || true
    fi
    wait "$CHILD"
    [ "$(cat "$SUP_PID_FILE" 2>/dev/null)" = "$$" ] || break
    sleep 2
  done
' </dev/null >> "$LOG_FILE" 2>&1 &
