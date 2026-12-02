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
- Interactive shell env inheritance: enabled by default at server startup (captures exported env and `PATH` from your interactive login shell once, e.g. `~/.zshrc`, for both `shell_exec` and `js_eval`; disable with `HOST_REPL_INHERIT_SHELL_ENV=0`, tune timeout with `HOST_REPL_SHELL_ENV_TIMEOUT_MS`)
- Audit log: `~/.local/share/host-repl-mcp/audit.jsonl` (disable with `HOST_REPL_AUDIT=0`)
- Direct stdio mode: `node src/server.mjs --stdio`
- Uninstall: `bash scripts/uninstall.sh`

## Remote MCP (OAuth 2.1)

To expose this bridge as a remote Streamable HTTP MCP server (for example, as a Gemini Custom Connector on Windows behind a reverse proxy or tunnel), enable built-in OAuth 2.1 (RFC 9728 / RFC 8414 / RFC 7591 / PKCE S256):

```bash
HOST_REPL_OAUTH_ENABLED=1 \
HOST_REPL_OAUTH_PASSWORD="your-strong-password" \
HOST_REPL_PUBLIC_URL="https://your-tunnel-domain.example.com" \
node src/server.mjs
```

Endpoints exposed when `HOST_REPL_OAUTH_ENABLED=1`:
- `GET /.well-known/oauth-protected-resource` (RFC 9728)
- `GET /.well-known/oauth-authorization-server` (RFC 8414)
- `POST /oauth/register` (RFC 7591 dynamic client registration)
- `GET / POST /oauth/authorize` (PKCE S256 + password-protected consent page)
- `POST /oauth/token` (`authorization_code` + `refresh_token` with rotation)
- `POST /oauth/revoke` (RFC 7009 token revocation)

Additional OAuth environment variables:
- `HOST_REPL_HOST`: Bind address (default `127.0.0.1`)
- `HOST_REPL_OAUTH_PASSWORD`: Approval password required on the consent page (if omitted, a random password is generated at `~/.local/share/host-repl-mcp/oauth_password` with `0600` permissions)
- `HOST_REPL_OAUTH_CLIENT_ID` / `HOST_REPL_OAUTH_CLIENT_SECRET` / `HOST_REPL_OAUTH_REDIRECT_URIS`: Optional pre-configured static OAuth client
- `HOST_REPL_OAUTH_TOKEN_TTL` / `HOST_REPL_OAUTH_REFRESH_TTL`: Access/refresh token lifetimes in seconds

> **Security note**: Never expose this server without HTTPS and a strong `HOST_REPL_OAUTH_PASSWORD`. Approving an OAuth client grants unsandboxed host shell and Node.js REPL access.

## Multi-Node Hub Mode

Run one central Hub with OAuth 2.1 and connect multiple machines (macOS, Windows, Linux servers, routers) behind a single MCP connector.

1. Create a `nodes.json` (see `nodes.example.json`) defining `local_node` and remote `nodes` of type:
   - `agent`: Reverse-tunnel SSE+POST agent (no public IP or open inbound port required)
   - `http`: Direct Streamable HTTP upstream `host-repl` instance
   - `ssh`: Zero-install SSH node (supports `shell_exec`, `shell_session_reset`, `host_status`)
2. Start the Hub:
   ```bash
   HOST_REPL_NODES_CONFIG=/path/to/nodes.json \
   HOST_REPL_OAUTH_ENABLED=1 \
   HOST_REPL_OAUTH_PASSWORD="your-strong-password" \
   node src/server.mjs
   ```
3. Connect any reverse-tunnel agent node (MacBook, Win11 desktop, etc.):
   ```bash
   HOST_REPL_NODE_ID=mac \
   HOST_REPL_NODE_TOKEN="replace-with-random-token-for-mac" \
   node src/server.mjs --connect https://your-hub.example.com
   ```

In Hub mode, MCP exposes `list_nodes` and adds an optional `node` parameter to all tools (`shell_exec`, `js_eval`, `shell_bg_*`, `host_status`).
