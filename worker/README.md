# Cloudflare Workers + Durable Objects Hub

Serverless multi-node Hub for `gemini-app-host-repl-bridge`, running on **Cloudflare Workers + SQLite-backed Durable Objects** (compatible with the **Workers Free** plan).

## Architecture

- **Zero VPS required**: `HubDurableObject` handles OAuth 2.1 (RFC 9728 / 8414 / 7591 / PKCE S256), MCP Streamable HTTP (`/mcp`), Fleet Dashboard (`/`), and reverse-tunnel agent routing (`/agent/ws`).
- **WebSocket Hibernation**: Agents connect over `/agent/ws` and send `"ping"` every 30s. The Durable Object uses `setWebSocketAutoResponse("ping", "pong")`, so Cloudflare's edge answers keepalives **without waking the DO**, keeping idle Duration usage near zero.
- **SQLite Persistence**: OAuth clients, tokens, node metadata cache, UI sessions, and recent audit logs are stored in the Durable Object's embedded SQLite database (`ctx.storage.sql`).
- **Supported node types**:
  - `agent` (WebSocket reverse-tunnel via `node dist/cli/agent.js --connect https://<your-worker>`)
  - `http` (Direct Streamable HTTP upstream)
  - Note: `local_node` and `ssh` are not supported on Cloudflare Workers and are skipped automatically.

## Deploy

```bash
cd worker
npx wrangler login
npx wrangler deploy
```

### Configure Secrets

1. **OAuth & Dashboard password** (required when `OAUTH_ENABLED=1`):
   ```bash
   npx wrangler secret put OAUTH_PASSWORD
   ```

2. **Nodes configuration** — choose either:
   - **Multi-node JSON (`NODES_CONFIG`)**:
     ```bash
     npx wrangler secret put NODES_CONFIG
     ```
     Paste a JSON matching `nodes.example.json` (only `agent` and `http` entries):
     ```json
     {
       "default_node": "mac",
       "nodes": [
         {
           "id": "mac",
           "type": "agent",
           "token": "replace-with-strong-random-token",
           "description": "MacBook Air",
           "tags": ["macos", "laptop"]
         }
       ]
     }
     ```
   - **Single-node shortcut (`NODE_ID` + `NODE_TOKEN`)**:
     ```bash
     npx wrangler secret put NODE_ID
     npx wrangler secret put NODE_TOKEN
     ```

3. *(Optional)* **Static Bearer token** for direct `/mcp` clients without OAuth:
   ```bash
   npx wrangler secret put HOST_REPL_TOKEN
   ```

## Connect an Agent Node

On your Mac / Windows / Linux machine:

```bash
HOST_REPL_NODE_ID=mac \
HOST_REPL_NODE_TOKEN="replace-with-strong-random-token" \
node dist/cli/agent.js --connect https://host-repl-hub.<your-subdomain>.workers.dev
```

`src/cli/agent.ts` defaults to `--transport auto`: it connects via WebSocket (`/agent/ws`) to a Cloudflare Worker Hub and automatically falls back to SSE (`/agent/stream`) for traditional Node.js Hubs. You can also force WebSocket explicitly with `--transport ws` (or `HOST_REPL_AGENT_TRANSPORT=ws`).

## Connect Gemini as Remote MCP

In Gemini Custom Connectors:
- **URL**: `https://host-repl-hub.<your-subdomain>.workers.dev/mcp`
- **Auth**: OAuth 2.1 (discovered automatically via `/.well-known/oauth-protected-resource`), approve with your `OAUTH_PASSWORD`.
