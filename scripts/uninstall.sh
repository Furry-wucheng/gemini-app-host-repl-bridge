#!/usr/bin/env bash
set -euo pipefail

STATE_DIR="${HOST_REPL_DIR:-$HOME/.local/share/host-repl-mcp}"
LABEL="com.local.host-repl-mcp"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

echo "==> Stopping LaunchAgent $LABEL..."
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$PLIST"

echo "==> Removing $STATE_DIR..."
rm -rf "$STATE_DIR"

echo "Done. Remember to remove 'host-repl' from Gemini for Mac -> Customize -> Connectors if you no longer need it."
