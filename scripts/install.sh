#!/usr/bin/env bash
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Error: This bridge only supports macOS." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
STATE_DIR="${HOST_REPL_DIR:-$HOME/.local/share/host-repl-mcp}"
APP_DIR="$STATE_DIR/app"
PORT="${HOST_REPL_PORT:-18766}"
LABEL="com.local.host-repl-mcp"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

find_node() {
  if [ -n "${HOST_REPL_NODE_BIN:-}" ] && [ -x "$HOST_REPL_NODE_BIN" ]; then
    echo "$HOST_REPL_NODE_BIN"
    return
  fi
  if command -v node >/dev/null 2>&1; then
    command -v node
    return
  fi
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/*/bin/node; do
    if [ -x "$candidate" ]; then
      echo "$candidate"
      return
    fi
  done
}

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "Error: node (>= 22) not found. Install Node.js 22+ or set HOST_REPL_NODE_BIN." >&2
  exit 1
fi

NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Error: Node.js >= 22 is required (found $("$NODE_BIN" -v) at $NODE_BIN)." >&2
  exit 1
fi

NODE_DIR="$(dirname "$NODE_BIN")"
NPM_BIN="$NODE_DIR/npm"
USER_SHELL="${HOST_REPL_SHELL:-${SHELL:-/bin/zsh}}"

echo "==> Using Node: $NODE_BIN ($("$NODE_BIN" -v))"
echo "==> Building TypeScript project..."
(cd "$REPO_DIR" && "$NPM_BIN" install && "$NPM_BIN" run build)

mkdir -p "$APP_DIR" "$HOME/Library/LaunchAgents"
chmod 700 "$STATE_DIR"

# Generate per-machine loopback Bearer token (mode 600)
if [ ! -f "$STATE_DIR/token" ]; then
  openssl rand -hex 32 > "$STATE_DIR/token"
  chmod 600 "$STATE_DIR/token"
fi

# Install built dist/ and production dependencies into $APP_DIR
rm -rf "$APP_DIR/dist"
cp -R "$REPO_DIR/dist" "$APP_DIR/dist"
cp "$REPO_DIR/package.json" "$APP_DIR/package.json"
if [ -f "$REPO_DIR/package-lock.json" ]; then
  cp "$REPO_DIR/package-lock.json" "$APP_DIR/package-lock.json"
  (cd "$APP_DIR" && "$NPM_BIN" ci --omit=dev)
else
  (cd "$APP_DIR" && "$NPM_BIN" install --omit=dev)
fi

cat > "$STATE_DIR/bridge.sh" <<EOF
#!/bin/sh
export HOST_REPL_DIR="$STATE_DIR"
export HOST_REPL_PORT="$PORT"
exec "$NODE_BIN" "$APP_DIR/dist/cli/bridge.js"
EOF
chmod +x "$STATE_DIR/bridge.sh"

# Install and load LaunchAgent (runs outside Gemini's App Sandbox)
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$APP_DIR/dist/cli/server.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>$HOME</string>
    <key>PATH</key>
    <string>$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOST_REPL_DIR</key>
    <string>$STATE_DIR</string>
    <key>HOST_REPL_PORT</key>
    <string>$PORT</string>
    <key>HOST_REPL_SHELL</key>
    <string>$USER_SHELL</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$STATE_DIR/server.log</string>
  <key>StandardErrorPath</key>
  <string>$STATE_DIR/server.err.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
for _ in 1 2 3 4 5; do
  launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || break
  sleep 0.5
done
launchctl bootstrap "gui/$(id -u)" "$PLIST"
sleep 1.5

echo "==> Checking health endpoint..."
curl -fsS "http://127.0.0.1:$PORT/health"
echo ""

echo "==> Running end-to-end MCP bridge self-test..."
"$NODE_BIN" -e '
const { spawn } = require("node:child_process");
const readline = require("node:readline");

const p = spawn(process.argv[1], [], { stdio: ["pipe", "pipe", "inherit"] });
const rl = readline.createInterface({ input: p.stdout });

rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.error) {
    console.error("RPC ERROR:", msg);
    p.kill();
    process.exit(1);
  }
  if (msg.id === 1) console.log("INIT OK:", msg.result.serverInfo);
  if (msg.id === 2) console.log("TOOLS:", msg.result.tools.map((t) => t.name));
  if (msg.id === 3) {
    if (msg.result.isError) {
      console.error("SHELL ERROR:", msg.result.content[0].text);
      p.kill();
      process.exit(1);
    }
    console.log("SHELL OK:", JSON.parse(msg.result.content[0].text).stdout.trim());
  }
  if (msg.id === 4) {
    if (msg.result.isError) {
      console.error("JS REPL ERROR:", msg.result.content[0].text);
      p.kill();
      process.exit(1);
    }
    console.log("JS REPL OK:", JSON.parse(msg.result.content[0].text).result);
    p.kill();
    process.exit(0);
  }
});

const send = (obj) => p.stdin.write(JSON.stringify(obj) + "\n");
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "install-test", version: "1.0" } } });
send({ jsonrpc: "2.0", method: "notifications/initialized" });
send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "shell_exec", arguments: { command: "echo hello-from-unsandboxed-host && whoami" } } });
send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "js_eval", arguments: { session_id: "install-selftest", code: "await Promise.resolve(6 * 7)" } } });

setTimeout(() => {
  console.error("Self-test timed out");
  p.kill();
  process.exit(1);
}, 15000);
' "$STATE_DIR/bridge.sh"

echo ""
echo "============================================================"
echo "Installation complete!"
echo "In Gemini for Mac -> More -> Customize -> Connectors -> Custom:"
echo "  Setup method : Local MCP"
echo "  Server Name  : host-repl"
echo "  Description  : Unsandboxed macOS shell and persistent JS REPL via loopback HTTP bridge"
echo "  Command      : $STATE_DIR/bridge.sh"
echo "  Sandbox      : Default (keeps ~/.local, ~/.nvm & outbound loopback HTTP)"
echo "============================================================"
