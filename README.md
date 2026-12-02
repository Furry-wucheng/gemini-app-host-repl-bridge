# gemini-mac-host-repl-bridge

Zero-dependency Node.js 22+ loopback HTTP-to-stdio MCP bridge providing host shell execution and a persistent Node.js REPL for Gemini for Mac.

## Quick Start

```bash
cd /Volumes/Projects/Private/gemini-mac-host-repl-bridge
bash scripts/install.sh
```

Run `npm test` in a regular terminal to execute the full HTTP + bridge integration test suite.

## Tools

- `shell_exec`: Run shell commands on the host with optional `cwd`, `env`, `timeout_ms`, and `session_id` (persists `cwd` across calls).
- `shell_session_reset`: Reset a shell session (`*` clears all).
- `shell_bg_start` / `shell_bg_status` / `shell_bg_kill`: Manage background shell processes.
- `js_eval`: Persistent Node.js `vm.Context` REPL supporting `require`, dynamic `import()`, `fetch`, console capture, and top-level `await` (last result in `$_`).
- `js_reset`: Reset a JS REPL session (`*` clears all).
- `host_status`: Inspect runtime status, active sessions, and background jobs.

## Operations

- Default port: `18766` (override with `HOST_REPL_PORT`)
- State dir: `~/.local/share/host-repl-mcp` (override with `HOST_REPL_DIR`)
- Audit log: `~/.local/share/host-repl-mcp/audit.jsonl` (disable with `HOST_REPL_AUDIT=0`)
- Direct stdio mode: `node src/server.mjs --stdio`
- Uninstall: `bash scripts/uninstall.sh`
