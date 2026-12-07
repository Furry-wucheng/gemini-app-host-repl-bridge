# gemini-mac-host-repl-bridge

Node.js 22+ (TypeScript / ESM) loopback HTTP-to-stdio MCP bridge providing host shell execution and a persistent Node.js REPL for Gemini for Mac.

## Quick Start

```bash
git clone https://github.com/SlopCommunistCooperative/gemini-app-host-repl-bridge.git
cd gemini-app-host-repl-bridge
bash scripts/install.sh
```

## Development

```bash
npm install
npm run build
npm test          # Vitest unit + end-to-end HTTP/bridge suite
npm run typecheck # TypeScript strict check
npm run lint      # Biome lint & format check
```

## Project Structure

- `src/cli/server.ts`: Host daemon (Hono + MCP SDK Streamable HTTP, or `--stdio` mode)
- `src/cli/bridge.ts`: Sandbox-side stdio-to-loopback-HTTP bridge
- `src/mcp/server.ts`: MCP tool registration powered by `@modelcontextprotocol/sdk` & `zod`
- `src/mcp/upstream/`: Upstream MCP config, tool catalog cache, OAuth 2.1 client, and lazy connection manager
- `src/runtime/shell.ts`: Stateful shell sessions and background job manager
- `src/runtime/js-repl.ts`: Persistent `vm.Context` JS REPL with serialized `cwd` isolation
- `src/runtime/shell-env.ts`: Startup interactive login shell environment inheritance
- `src/infra/`: Zod-validated config, Bearer token auth (`timingSafeEqual`), JSONL audit logger

## Tools

- `shell_exec`: Run shell commands on the host with optional `cwd`, `env`, `timeout_ms`, and `session_id` (persists `cwd` across calls).
- `shell_session_reset`: Reset a shell session (`*` clears all).
- `shell_bg_start` / `shell_bg_status` / `shell_bg_kill`: Manage background shell processes.
- `js_eval`: Persistent Node.js `vm.Context` REPL supporting `require`, dynamic `import()`, `fetch`, console capture, and top-level `await` (last result in `$_`).
- `js_reset`: Reset a JS REPL session (`*` clears all).
- `host_status`: Inspect runtime status, active sessions, and background jobs.

## Upstream MCP Tools in `js_eval`

Configure upstream MCP servers in `~/.local/share/host-repl-mcp/mcp-servers.json` (override with `HOST_REPL_MCP_CONFIG`):

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_TOKEN}" },
      "idleTimeoutMs": 300000
    },
    "linear": {
      "url": "https://mcp.linear.app/mcp",
      "auth": "oauth"
    }
  }
}
```

Inside `js_eval`, use the global `mcp` object (lazy-connected, cached in `cache/tools.json`, auto-reconnecting on disconnect):

- `await mcp.search(query?)`: Search cached/discovered tools across upstream servers.
- `await mcp.describe(server, tool?)`: View compact TypeScript signatures for a server or tool.
- `await mcp.<server>.<tool>(args)` / `await mcp.call(server, rawTool, args)`: Call upstream tools with automatic JSON/`structuredContent` unwrapping (throws on `isError: true`).
- `mcp.status()` / `await mcp.reload()` / `await mcp.auth(server)`: Inspect status, reload config, or trigger browser OAuth 2.1 login (callback at `http://127.0.0.1:18766/oauth/callback`).

## Operations

- Default port: `18766` (override with `HOST_REPL_PORT`)
- State dir: `~/.local/share/host-repl-mcp` (override with `HOST_REPL_DIR`)
- Interactive shell env inheritance: enabled by default at server startup (captures exported env and `PATH` from your interactive login shell once, e.g. `~/.zshrc`, for both `shell_exec` and `js_eval`; disable with `HOST_REPL_INHERIT_SHELL_ENV=0`, tune timeout with `HOST_REPL_SHELL_ENV_TIMEOUT_MS`)
- Audit log: `~/.local/share/host-repl-mcp/audit.jsonl` (disable with `HOST_REPL_AUDIT=0`)
- Direct stdio mode: `npm run stdio` (or `node dist/cli/server.js --stdio`)
- Uninstall: `bash scripts/uninstall.sh`
