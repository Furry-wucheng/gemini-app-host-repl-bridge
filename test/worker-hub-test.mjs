import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { HubCore } from "../worker/src/hub-do.mjs";
import { sha256Base64Url } from "../worker/src/utils.mjs";

// Minimal Cloudflare Durable Object SQLite + WebSocket Hibernation harness for Node.js tests
function createSqlAdapter() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(sql, ...params) {
      if (params.length === 0 && sql.includes(";")) {
        const stmts = sql
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean);
        if (stmts.length > 1) {
          for (const stmt of stmts) db.exec(stmt);
          return { toArray: () => [] };
        }
      }
      const trimmed = sql.trim();
      const stmt = db.prepare(trimmed);
      if (/^SELECT/i.test(trimmed)) {
        const rows = stmt.all(...params);
        return { toArray: () => rows };
      }
      stmt.run(...params);
      return { toArray: () => [] };
    },
  };
}

class MockSocket {
  constructor() {
    this.peer = null;
    this.attachment = null;
    this.closed = false;
    this.messages = [];
    this.onMessage = null;
    this.onClose = null;
  }
  send(data) {
    if (this.closed) throw new Error("Socket closed");
    if (this.peer) {
      this.peer.messages.push(data);
      if (this.peer.onMessage) this.peer.onMessage(data);
    }
  }
  close(code = 1000, reason = "") {
    if (this.closed) return;
    this.closed = true;
    if (this.onClose) this.onClose(code, reason);
    if (this.peer && !this.peer.closed) {
      this.peer.closed = true;
      if (this.peer.onClose) this.peer.onClose(code, reason);
    }
  }
  serializeAttachment(obj) {
    this.attachment = JSON.parse(JSON.stringify(obj));
  }
  deserializeAttachment() {
    return this.attachment;
  }
}

class MockWebSocketPair {
  constructor() {
    const client = new MockSocket();
    const server = new MockSocket();
    client.peer = server;
    server.peer = client;
    this[0] = client;
    this[1] = server;
  }
}

// Patch globals for HubCore test execution
const origResponse = globalThis.Response;
globalThis.WebSocketPair = MockWebSocketPair;
globalThis.WebSocketRequestResponsePair = class {
  constructor(req, res) {
    this.request = req;
    this.response = res;
  }
};
globalThis.Response = class MockResponse extends origResponse {
  constructor(body, init = {}) {
    if (init && init.status === 101 && init.webSocket) {
      super(null, { status: 200 });
      this._status = 101;
      this.webSocket = init.webSocket;
    } else {
      super(body, init);
      this._status = null;
    }
  }
  get status() {
    return this._status ?? super.status;
  }
};

function createMockCtx() {
  const socketsByTag = new Map();
  let hubRef = null;
  return {
    storage: { sql: createSqlAdapter() },
    setHub(h) {
      hubRef = h;
    },
    setWebSocketAutoResponse() {},
    acceptWebSocket(ws, tags = []) {
      for (const tag of tags) {
        if (!socketsByTag.has(tag)) socketsByTag.set(tag, new Set());
        socketsByTag.get(tag).add(ws);
      }
      ws.onMessage = (data) => hubRef.webSocketMessage(ws, data);
      ws.onClose = () => {
        for (const tag of tags) socketsByTag.get(tag)?.delete(ws);
        hubRef.webSocketClose(ws);
      };
    },
    getWebSockets(tag) {
      return Array.from(socketsByTag.get(tag) || []).filter((s) => !s.closed);
    },
  };
}

async function runTests() {
  const ctx = createMockCtx();
  const env = {
    OAUTH_ENABLED: "1",
    OAUTH_PASSWORD: "super-secret-password",
    HOST_REPL_TOKEN: "static-admin-token",
    NODES_CONFIG: JSON.stringify({
      default_node: "mac",
      local_node: { id: "ignored-local" },
      nodes: [
        { id: "mac", type: "agent", token: "mac-agent-secret", description: "MacBook", tags: ["macos"] },
        { id: "ssh-box", type: "ssh", target: "user@example.com" },
      ],
    }),
  };

  const hub = new HubCore(ctx, env);
  ctx.setHub(hub);

  const req = (path, init = {}) => new Request(`https://hub.example.workers.dev${path}`, init);

  // 1. Health & config warnings
  const healthRes = await hub.fetch(req("/health"));
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.runtime, "cloudflare-workers-do");
  assert.equal(health.hub.total_nodes, 1);
  assert.equal(health.hub.default_node, "mac");
  assert.equal(health.hub.warnings.length, 2); // local_node + ssh skipped

  // 2. Unauthorized /mcp returns 401 + WWW-Authenticate
  const unauthRes = await hub.fetch(req("/mcp", { method: "POST", body: "{}" }));
  assert.equal(unauthRes.status, 401);
  assert.match(unauthRes.headers.get("www-authenticate") || "", /oauth-protected-resource/);

  // 3. Full OAuth 2.1 flow (Discovery -> DCR -> Authorize -> Token -> Refresh -> Revoke)
  const metaRes = await hub.fetch(req("/.well-known/oauth-authorization-server"));
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.equal(meta.token_endpoint, "https://hub.example.workers.dev/oauth/token");

  const regRes = await hub.fetch(
    req("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Gemini Test Client",
        redirect_uris: ["https://client.example.com/cb"],
        token_endpoint_auth_method: "none",
      }),
    })
  );
  assert.equal(regRes.status, 201);
  const client = await regRes.json();
  assert.ok(client.client_id.startsWith("mcp_"));

  const codeVerifier = "test_pkce_verifier_string_1234567890_abcdef";
  const codeChallenge = await sha256Base64Url(codeVerifier);

  const authGetRes = await hub.fetch(
    req(
      `/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent(
        "https://client.example.com/cb"
      )}&response_type=code&code_challenge=${encodeURIComponent(codeChallenge)}&code_challenge_method=S256&state=xyz`
    )
  );
  assert.equal(authGetRes.status, 200);
  const html = await authGetRes.text();
  const csrfMatch = html.match(/name="csrf_token"\s+value="([^"]+)"/);
  assert.ok(csrfMatch, "csrf_token should be present in consent page");
  const csrfToken = csrfMatch[1];

  const authPostRes = await hub.fetch(
    req("/oauth/authorize", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        csrf_token: csrfToken,
        client_id: client.client_id,
        redirect_uri: "https://client.example.com/cb",
        response_type: "code",
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        state: "xyz",
        scope: "mcp:tools",
        password: "super-secret-password",
        decision: "approve",
      }),
    })
  );
  assert.equal(authPostRes.status, 302);
  const redirectUrl = new URL(authPostRes.headers.get("location"));
  const authCode = redirectUrl.searchParams.get("code");
  assert.ok(authCode);
  assert.equal(redirectUrl.searchParams.get("state"), "xyz");

  const tokenRes = await hub.fetch(
    req("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        redirect_uri: "https://client.example.com/cb",
        client_id: client.client_id,
        code_verifier: codeVerifier,
      }),
    })
  );
  assert.equal(tokenRes.status, 200);
  const tokens = await tokenRes.json();
  assert.ok(tokens.access_token);
  assert.ok(tokens.refresh_token);

  // 4. WebSocket agent upgrade + ping/pong + ready frame
  const badWs = await hub.fetch(
    req("/agent/ws", { headers: { Upgrade: "websocket", Authorization: "Bearer wrong" } })
  );
  assert.equal(badWs.status, 401);

  const nodeInfoB64 = Buffer.from(
    JSON.stringify({ platform: "darwin", arch: "arm64", hostname: "test-mac", default_shell: "/bin/zsh" }),
    "utf8"
  ).toString("base64");

  const wsRes = await hub.fetch(
    req("/agent/ws", {
      headers: {
        Upgrade: "websocket",
        Authorization: "Bearer mac-agent-secret",
        "X-Node-Id": "mac",
        "X-Node-Info": nodeInfoB64,
      },
    })
  );
  assert.equal(wsRes.status, 101);
  const agentClientWs = wsRes.webSocket;
  const readyMsg = JSON.parse(agentClientWs.messages.shift());
  assert.equal(readyMsg.type, "ready");
  assert.equal(readyMsg.node_id, "mac");

  // Ping -> Pong
  agentClientWs.send("ping");
  assert.equal(agentClientWs.messages.shift(), "pong");

  // Wire mock agent handler for incoming tool calls
  agentClientWs.onMessage = (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === "call") {
      agentClientWs.send(
        JSON.stringify({
          type: "result",
          req_id: msg.req_id,
          ok: true,
          mcpResult: {
            isError: false,
            content: [{ type: "text", text: JSON.stringify({ ok: true, stdout: `ran:${msg.args.command}` }) }],
          },
        })
      );
    }
  };

  // 5. MCP initialize, list_nodes, and shell_exec dispatch via OAuth access_token
  const mcpCall = async (body, extraHeaders = {}) => {
    const res = await hub.fetch(
      req("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
          "Content-Type": "application/json",
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      })
    );
    return { res, json: res.status === 202 ? null : await res.json() };
  };

  const init = await mcpCall({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(init.res.status, 200);
  const sessionId = init.res.headers.get("mcp-session-id");
  assert.ok(sessionId);

  const list = await mcpCall(
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_nodes", arguments: {} } },
    { "Mcp-Session-Id": sessionId }
  );
  const listPayload = JSON.parse(list.json.result.content[0].text);
  assert.equal(listPayload.online_nodes, 1);
  assert.equal(listPayload.nodes[0].hostname, "test-mac");

  const exec = await mcpCall(
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "shell_exec", arguments: { node: "mac", command: "whoami" } },
    },
    { "Mcp-Session-Id": sessionId }
  );
  assert.equal(exec.json.result.isError, false);
  const execOut = JSON.parse(exec.json.result.content[0].text);
  assert.equal(execOut.stdout, "ran:whoami");

  // 6. Disconnect agent -> offline error & cached node info preserved
  agentClientWs.close();
  const offlineExec = await mcpCall(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "shell_exec", arguments: { command: "whoami" } },
    },
    { "Mcp-Session-Id": sessionId }
  );
  assert.equal(offlineExec.json.result.isError, true);
  assert.match(offlineExec.json.result.content[0].text, /currently offline/);

  const listAfter = await mcpCall({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "list_nodes", arguments: {} },
  });
  const listAfterPayload = JSON.parse(listAfter.json.result.content[0].text);
  assert.equal(listAfterPayload.online_nodes, 0);
  assert.equal(listAfterPayload.nodes[0].hostname, "test-mac"); // persisted in SQLite!

  // 7. Dashboard /api/fleet with static Bearer token
  const fleetRes = await hub.fetch(req("/api/fleet", { headers: { Authorization: "Bearer static-admin-token" } }));
  assert.equal(fleetRes.status, 200);
  const fleet = await fleetRes.json();
  assert.equal(fleet.nodes.length, 1);
  assert.ok(fleet.audit.length >= 3);

  // 8. Refresh token rotation & revoke
  const refreshRes = await hub.fetch(
    req("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }),
    })
  );
  assert.equal(refreshRes.status, 200);
  const refreshed = await refreshRes.json();
  assert.notEqual(refreshed.refresh_token, tokens.refresh_token);

  const revokeRes = await hub.fetch(
    req("/oauth/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshed.access_token }),
    })
  );
  assert.equal(revokeRes.status, 200);

  const revokedCheck = await hub.fetch(
    req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${refreshed.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" }),
    })
  );
  assert.equal(revokedCheck.status, 401);

  console.log("ALL CLOUDFLARE WORKER HUB TESTS PASSED!");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
