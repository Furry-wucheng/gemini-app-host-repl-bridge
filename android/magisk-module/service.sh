#!/system/bin/sh
MODDIR="${0%/*}"
DATA_DIR="/data/adb/host-repl-agent"
CONF_FILE="$DATA_DIR/config.env"
PID_FILE="$DATA_DIR/agent.pid"
LOG_FILE="$DATA_DIR/agent.log"
BIN="$MODDIR/bin/host-repl-agent"

mkdir -p "$DATA_DIR"

# Wait for Android boot completion
while [ "$(getprop sys.boot_completed)" != "1" ]; do
  sleep 2
done
sleep 5

if [ ! -f "$CONF_FILE" ]; then
  echo "[$(date)] missing $CONF_FILE; skipping start" >> "$LOG_FILE"
  exit 0
fi

# Stop any stale instance
if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    kill "$OLD_PID" 2>/dev/null
    sleep 1
  fi
fi

# Truncate log if > 1MB
if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)" -gt 1048576 ]; then
  tail -n 200 "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
fi

export PATH="/system/bin:/system/xbin:/vendor/bin:/data/adb/magisk:/data/adb/ksu/bin:$PATH"
nohup "$BIN" --config "$CONF_FILE" </dev/null >> "$LOG_FILE" 2>&1 &
NEW_PID="$!"
echo "$NEW_PID" > "$PID_FILE"

# Protect daemon from Android LMK (low memory killer)
if [ -w "/proc/$NEW_PID/oom_score_adj" ]; then
  echo -500 > "/proc/$NEW_PID/oom_score_adj" 2>/dev/null || true
fi
