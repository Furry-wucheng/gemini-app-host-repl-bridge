# Android Root Agent (Magisk / KernelSU / APatch)

Lightweight, zero-dependency static Go reverse-tunnel agent (`agent-go/`) packaged as a Magisk / KernelSU / APatch module so a rooted Android device can join a Host Repl Bridge Hub directly over SSE + HTTPS without Termux or Node.js.

## Supported Tools

- `shell_exec` (with persistent `session_id` cwd/env, process-group timeout kill, output truncation)
- `shell_session_reset`
- `shell_bg_start` / `shell_bg_status` / `shell_bg_kill`
- `read_image` (natively reads image files up to 20 MiB and returns MCP image blocks)
- `host_status` (includes Android `getprop` device model, brand, version, SDK)

`js_eval` / `js_reset` are intentionally omitted on lightweight Go nodes and return a clear error.

## Build the Module Zip

Requires Go 1.22+ and `zip`:

```bash
./android/build-magisk-zip.sh arm64   # or: arm, x86_64
```

Output: `dist/host-repl-agent-magisk-arm64.zip`

## Hub Configuration

Add an `agent` node entry to your Hub's `nodes.json` and reload/restart the Hub:

```json
{
  "id": "phone",
  "type": "agent",
  "token": "<generate-a-strong-random-token>",
  "description": "Rooted Android phone via native Go reverse-tunnel agent",
  "tags": ["android", "arm64", "mobile"]
}
```

## Install on Phone

1. Flash `dist/host-repl-agent-magisk-arm64.zip` in Magisk / KernelSU / APatch Manager.
2. Edit `/data/adb/host-repl-agent/config.env` (created automatically on first install):
   ```env
   HOST_REPL_HUB_URL=https://your-hub.example.com
   HOST_REPL_NODE_TOKEN=<same-token-as-hub>
   HOST_REPL_NODE_ID=phone
   ```
3. Reboot, or tap the module's **Action** button in Magisk / KernelSU Manager to start immediately.

## On-Demand Start / Stop

Tap the module's **Action** button (`action.sh`) in Magisk / KernelSU Manager to toggle the agent on or off:
- Action only toggles the current running process (useful for reloading `config.env`). To disable auto-start on boot, simply disable the module in Magisk / KernelSU Manager.
- Logs are written to `/data/adb/host-repl-agent/agent.log`.
