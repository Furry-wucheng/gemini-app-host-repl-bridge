import { WorkerDashboardUI } from "./dashboard.mjs";
import { WorkerExternalIdp } from "./idp.mjs";
import { handleMcpMessage } from "./mcp-tools.mjs";
import { WorkerOAuthProvider } from "./oauth.mjs";
import {
  corsHeaders,
  decodeBase64Json,
  jsonResponse,
  randomHex,
  textResponse,
  timingSafeEqualStr,
} from "./utils.mjs";

const DEFAULT_DISPATCH_TIMEOUT_MS = 45_000;
const MAX_AUDIT_ROWS = 500;
// Kept for each machine on top of those, so that a busy one does not push out the others.
const MAX_AUDIT_ROWS_PER_NODE = 50;
const AUDIT_SWEEP_EVERY = 50;

export class HubCore {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.startedAt = Date.now();
    this.pendingCalls = new Map();
    this.deletedSessions = new Set();

    if (
      typeof WebSocketRequestResponsePair === "function" &&
      typeof ctx.setWebSocketAutoResponse === "function"
    ) {
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }

    this._initSchema();
    this._loadNodesConfig();

    this.staticToken = env.HOST_REPL_TOKEN ? String(env.HOST_REPL_TOKEN).trim() : "";

    this.idp = new WorkerExternalIdp({
      sql: this.sql,
      env,
      issueSession: (url, user) => this.dashboard.issueSessionCookie(url, user),
      renderError: (req, msg, status) => this.dashboard.renderLoginError(req, msg, status),
    });

    this.oauth = new WorkerOAuthProvider({
      sql: this.sql,
      env,
      writeAudit: (entry) => this.writeAudit(entry),
      externalIdp: this.idp,
      getBrowserSession: (req) => this.dashboard.getSession(req),
    });

    this.dashboard = new WorkerDashboardUI({
      sql: this.sql,
      env,
      externalIdp: this.idp,
      isBearerAuthorized: (req) => this.isAuthorized(req),
      getFleetData: (node) => {
        const listed = this.listNodes();
        const lastUsed = this._getLastUsed();
        return {
          ok: true,
          now: Date.now(),
          runtime: "cloudflare-workers-do",
          hub: {
            enabled: true,
            default_node: listed.default_node,
            total_nodes: listed.total_nodes,
            online_nodes: listed.online_nodes,
            hostname: "cloudflare-workers-do",
            platform: "workers",
            arch: "v8",
            node_version: "CF Workers DO",
            uptime_ms: Date.now() - this.startedAt,
            active_sessions: 0,
            active_sse_streams: 0,
            shell: null,
            js_repl: null,
            oauth: this.oauth.getStats(),
          },
          nodes: listed.nodes.map((n) => ({
            ...n,
            last_used_at: lastUsed.has(n.id) ? new Date(lastUsed.get(n.id)).toISOString() : null,
          })),
          audit: this.getRecentAudit(50, node),
        };
      },
    });
  }

  _initSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS node_info_cache (
        node_id TEXT PRIMARY KEY,
        info_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        payload_json TEXT NOT NULL
      );
    `);
    try {
      this.sql.exec(
        "CREATE INDEX IF NOT EXISTS audit_log_node ON audit_log (json_extract(payload_json, '$.node'), id)"
      );
    } catch {
      // Only makes reading one machine's records cheaper
    }
  }

  _loadNodesConfig() {
    this.nodes = new Map();
    this.defaultNodeId = null;
    this.configWarnings = [];

    const rawConfig = this.env.NODES_CONFIG ? String(this.env.NODES_CONFIG).trim() : "";
    if (rawConfig) {
      let parsed;
      try {
        parsed = JSON.parse(rawConfig);
      } catch (err) {
        this.configWarnings.push(`Invalid NODES_CONFIG JSON: ${err?.message || err}`);
        return;
      }

      if (parsed.local_node) {
        this.configWarnings.push("local_node is ignored on Cloudflare Workers (no host shell).");
      }

      const entries = Array.isArray(parsed.nodes) ? parsed.nodes : [];
      for (const entry of entries) {
        if (!entry || typeof entry !== "object") continue;
        const id = String(entry.id || "").trim();
        if (!id) continue;
        if (entry.type === "ssh") {
          this.configWarnings.push(`SSH node '${id}' is not supported on Cloudflare Workers; skipped.`);
          continue;
        }
        if (entry.type !== "agent" && entry.type !== "http") {
          this.configWarnings.push(`Unsupported node type '${entry.type}' for '${id}'; skipped.`);
          continue;
        }
        if (entry.type === "agent" && !entry.token) {
          this.configWarnings.push(`Agent node '${id}' missing token; skipped.`);
          continue;
        }
        if (entry.type === "http" && !entry.url) {
          this.configWarnings.push(`HTTP node '${id}' missing url; skipped.`);
          continue;
        }
        this.nodes.set(id, {
          ...entry,
          id,
          description: entry.description || "",
          tags: Array.isArray(entry.tags) ? entry.tags : [],
        });
      }

      if (parsed.default_node && this.nodes.has(parsed.default_node)) {
        this.defaultNodeId = parsed.default_node;
      } else {
        this.defaultNodeId = this.nodes.keys().next().value || null;
      }
      return;
    }

    // Single-node shortcut via NODE_ID + NODE_TOKEN
    const nodeToken = this.env.NODE_TOKEN ? String(this.env.NODE_TOKEN).trim() : "";
    if (nodeToken) {
      const nodeId = (this.env.NODE_ID ? String(this.env.NODE_ID).trim() : "") || "default";
      this.nodes.set(nodeId, {
        id: nodeId,
        type: "agent",
        token: nodeToken,
        description: this.env.NODE_DESCRIPTION || "Remote reverse-tunnel agent",
        tags: ["agent"],
      });
      this.defaultNodeId = nodeId;
    }
  }

  writeAudit(entry) {
    try {
      const ts = Date.now();
      this.sql.exec(
        "INSERT INTO audit_log (ts, payload_json) VALUES (?, ?)",
        ts,
        JSON.stringify({ ts: new Date(ts).toISOString(), ...entry })
      );
      if (entry.tool && this.nodes.has(entry.node)) this.lastUsed?.set(entry.node, ts);
      const [{ id }] = this.sql.exec("SELECT MAX(id) AS id FROM audit_log").toArray();
      if (id % AUDIT_SWEEP_EVERY === 0) this._sweepAudit(id);
    } catch {
      // ignore audit write errors
    }
  }

  /** Removes old records. Those of machines no longer configured count as the hub's own. */
  _sweepAudit(newestId) {
    this.sql.exec(
      `DELETE FROM audit_log WHERE id <= ? AND id IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (
            PARTITION BY (
              SELECT value FROM json_each(?) WHERE value = json_extract(payload_json, '$.node')
            )
            ORDER BY id DESC
          ) AS age FROM audit_log
        ) WHERE age > ?
      )`,
      newestId - MAX_AUDIT_ROWS,
      JSON.stringify([...this.nodes.keys()]),
      MAX_AUDIT_ROWS_PER_NODE
    );
  }

  /** Newest first: the last records overall, then older ones of `node` until it has as many of its own. */
  getRecentAudit(limit = 50, node = null) {
    const rows = this.sql
      .exec("SELECT id, payload_json FROM audit_log ORDER BY id DESC LIMIT ?", limit)
      .toArray();
    if (node && rows.length === limit) {
      const oldest = rows[limit - 1].id;
      const own = this.sql
        .exec(
          "SELECT id, payload_json FROM audit_log WHERE json_extract(payload_json, '$.node') = ? ORDER BY id DESC LIMIT ?",
          node,
          limit
        )
        .toArray();
      rows.push(...own.filter((r) => r.id < oldest));
    }
    return rows.map((r) => {
      try {
        return JSON.parse(r.payload_json);
      } catch {
        return {};
      }
    });
  }

  /** When a tool was last called on each machine. Read once, then kept current by writeAudit. */
  _getLastUsed() {
    if (!this.lastUsed) {
      const rows = this.sql
        .exec(
          `SELECT json_extract(payload_json, '$.node') AS node, MAX(ts) AS ts FROM audit_log
           WHERE json_extract(payload_json, '$.tool') IS NOT NULL GROUP BY 1`
        )
        .toArray();
      this.lastUsed = new Map(rows.map((r) => [r.node, Number(r.ts)]));
    }
    return this.lastUsed;
  }

  _getCachedNodeInfo(nodeId) {
    const rows = this.sql
      .exec("SELECT info_json FROM node_info_cache WHERE node_id = ?", nodeId)
      .toArray();
    if (rows.length === 0) return null;
    try {
      return JSON.parse(rows[0].info_json);
    } catch {
      return null;
    }
  }

  _saveCachedNodeInfo(nodeId, info) {
    if (!info || Object.keys(info).length === 0) return;
    this.sql.exec(
      "INSERT OR REPLACE INTO node_info_cache (node_id, info_json, updated_at) VALUES (?, ?, ?)",
      nodeId,
      JSON.stringify(info),
      Date.now()
    );
  }

  _getActiveAgentSockets(nodeId) {
    if (typeof this.ctx.getWebSockets !== "function") return [];
    return this.ctx.getWebSockets(nodeId);
  }

  _authenticateAgent(request) {
    const auth = request.headers.get("authorization") || "";
    if (!auth.startsWith("Bearer ")) return null;
    const token = auth.slice(7).trim();
    if (!token) return null;

    const requestedId = request.headers.get("x-node-id")?.trim() || null;
    if (requestedId) {
      const cfg = this.nodes.get(requestedId);
      if (cfg && cfg.type === "agent" && timingSafeEqualStr(cfg.token, token)) {
        return cfg;
      }
      return null;
    }

    for (const cfg of this.nodes.values()) {
      if (cfg.type === "agent" && timingSafeEqualStr(cfg.token, token)) {
        return cfg;
      }
    }
    return null;
  }

  async isAuthorized(request) {
    if (this.staticToken) {
      const auth = request.headers.get("authorization") || "";
      if (timingSafeEqualStr(auth, `Bearer ${this.staticToken}`)) {
        return true;
      }
    }
    if (await this.oauth.validateAccessToken(request)) {
      return true;
    }
    return false;
  }

  listNodes() {
    const list = [];
    for (const [id, cfg] of this.nodes.entries()) {
      if (cfg.type === "agent") {
        const sockets = this._getActiveAgentSockets(id);
        const activeWs = sockets.length > 0 ? sockets[sockets.length - 1] : null;
        const att = activeWs?.deserializeAttachment?.() || null;
        const info = att?.info || this._getCachedNodeInfo(id) || null;
        const caps =
          Array.isArray(info?.capabilities) && info.capabilities.length > 0
            ? info.capabilities
            : Array.isArray(cfg.capabilities) && cfg.capabilities.length > 0
              ? cfg.capabilities
              : ["shell_exec", "shell_bg", "js_eval", "read_image", "host_status"];
        list.push({
          id,
          type: "agent",
          transport: "websocket",
          online: Boolean(activeWs),
          is_default: id === this.defaultNodeId,
          description: cfg.description,
          tags: cfg.tags,
          platform: info?.platform || null,
          arch: info?.arch || null,
          hostname: info?.hostname || null,
          node_version: info?.node_version || null,
          default_shell: info?.default_shell || null,
          connected_at: att?.connectedAt ? new Date(att.connectedAt).toISOString() : null,
          capabilities: caps,
        });
      } else if (cfg.type === "http") {
        list.push({
          id,
          type: "http",
          online: true,
          is_default: id === this.defaultNodeId,
          description: cfg.description,
          tags: cfg.tags,
          url: cfg.url,
          capabilities: ["shell_exec", "shell_bg", "js_eval", "read_image", "host_status"],
        });
      }
    }
    return {
      ok: true,
      default_node: this.defaultNodeId,
      total_nodes: list.length,
      online_nodes: list.filter((n) => n.online).length,
      nodes: list,
    };
  }

  getHubSummary() {
    const listed = this.listNodes();
    return {
      enabled: true,
      default_node: listed.default_node,
      total_nodes: listed.total_nodes,
      online_nodes: listed.online_nodes,
      connected_agents: listed.nodes.filter((n) => n.type === "agent" && n.online).map((n) => n.id),
      warnings: this.configWarnings,
    };
  }

  resolveNodeId(requestedNode) {
    const target = requestedNode ? String(requestedNode).trim() : this.defaultNodeId;
    if (!target) {
      throw new Error("No target node specified and no default_node configured.");
    }
    if (!this.nodes.has(target)) {
      const available = Array.from(this.nodes.keys()).join(", ");
      throw new Error(`Unknown node '${target}'. Available nodes: ${available || "(none)"}`);
    }
    return target;
  }

  async dispatchToNode(requestedNode, toolName, args = {}) {
    const nodeId = this.resolveNodeId(requestedNode);
    const cfg = this.nodes.get(nodeId);
    if (cfg.type === "agent") {
      const mcpResult = await this._dispatchAgentWs(cfg, toolName, args);
      return { nodeId, mcpResult };
    }
    if (cfg.type === "http") {
      const mcpResult = await this._dispatchHttp(cfg, toolName, args);
      return { nodeId, mcpResult };
    }
    throw new Error(`Unsupported node type: ${cfg.type}`);
  }

  _dispatchAgentWs(cfg, toolName, args) {
    const sockets = this._getActiveAgentSockets(cfg.id);
    if (sockets.length === 0) {
      throw new Error(`Agent node '${cfg.id}' is currently offline.`);
    }
    const ws = sockets[sockets.length - 1];
    const reqId = `req_${randomHex(8)}`;
    const timeoutMs = Math.max(
      DEFAULT_DISPATCH_TIMEOUT_MS,
      (Number(args?.timeout_ms) || 30_000) + 15_000
    );

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(reqId);
        reject(new Error(`Timed out waiting for agent node '${cfg.id}' (${timeoutMs}ms)`));
      }, timeoutMs);

      this.pendingCalls.set(reqId, {
        nodeId: cfg.id,
        timer,
        resolve: (payload) => {
          if (payload.error || payload.ok === false) {
            resolve({
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    { ok: false, node: cfg.id, error: payload.error || "Agent returned error" },
                    null,
                    2
                  ),
                },
              ],
            });
            return;
          }
          resolve(payload.mcpResult);
        },
        reject,
      });

      try {
        ws.send(JSON.stringify({ type: "call", req_id: reqId, tool: toolName, args }));
      } catch (err) {
        clearTimeout(timer);
        this.pendingCalls.delete(reqId);
        reject(new Error(`Failed to send call to agent node '${cfg.id}': ${err?.message || err}`));
      }
    });
  }

  async _dispatchHttp(cfg, toolName, args) {
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (cfg.token) {
      headers.Authorization = `Bearer ${cfg.token}`;
    }
    const res = await fetch(cfg.url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: randomHex(6),
        method: "tools/call",
        params: { name: toolName, arguments: args },
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`HTTP node '${cfg.id}' returned ${res.status}: ${txt.slice(0, 200)}`);
    }
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    let rpcResp;
    if (ct.includes("text/event-stream")) {
      const text = await res.text();
      const dataLine = text
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .pop();
      rpcResp = JSON.parse(dataLine || "{}");
    } else {
      rpcResp = await res.json();
    }
    if (rpcResp?.error) {
      throw new Error(rpcResp.error.message || JSON.stringify(rpcResp.error));
    }
    return rpcResp?.result;
  }

  _handleAgentWsUpgrade(request) {
    const upgradeHeader = (request.headers.get("upgrade") || "").toLowerCase();
    if (upgradeHeader !== "websocket") {
      return textResponse("Expected Upgrade: websocket", 426, { Upgrade: "websocket" });
    }

    const cfg = this._authenticateAgent(request);
    if (!cfg) {
      return textResponse("Unauthorized agent", 401);
    }

    const info = decodeBase64Json(request.headers.get("x-node-info"));
    this._saveCachedNodeInfo(cfg.id, info);

    // Close previous connections for this node ID
    for (const oldWs of this._getActiveAgentSockets(cfg.id)) {
      try {
        oldWs.close(4000, "Replaced by newer connection");
      } catch {
        // ignore
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, [cfg.id]);
    const connectedAt = Date.now();
    server.serializeAttachment?.({ nodeId: cfg.id, info, connectedAt });
    server.send(JSON.stringify({ type: "ready", node_id: cfg.id }));

    this.writeAudit({
      event: "agent_connected",
      node: cfg.id,
      transport: "websocket",
      platform: info.platform || null,
      hostname: info.hostname || null,
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    if (text === "ping") {
      try {
        ws.send("pong");
      } catch {
        // ignore
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }

    const att = ws.deserializeAttachment?.() || {};
    const nodeId = att.nodeId || null;

    if (msg.type === "info" && nodeId && msg.info && typeof msg.info === "object") {
      const merged = { ...(att.info || {}), ...msg.info };
      ws.serializeAttachment?.({ ...att, info: merged });
      this._saveCachedNodeInfo(nodeId, merged);
      return;
    }

    if (msg.type === "result" && msg.req_id) {
      const pending = this.pendingCalls.get(msg.req_id);
      if (!pending || (nodeId && pending.nodeId !== nodeId)) {
        return;
      }
      clearTimeout(pending.timer);
      this.pendingCalls.delete(msg.req_id);
      pending.resolve(msg);
    }
  }

  async webSocketClose(ws) {
    this._cleanupClosedSocket(ws);
  }

  async webSocketError(ws) {
    this._cleanupClosedSocket(ws);
  }

  _cleanupClosedSocket(ws) {
    const att = ws.deserializeAttachment?.() || {};
    const nodeId = att.nodeId;
    if (!nodeId) return;

    // Only reject pending calls if no other live socket exists for this nodeId
    const remaining = this._getActiveAgentSockets(nodeId).filter((s) => s !== ws);
    if (remaining.length > 0) return;

    this.writeAudit({ event: "agent_disconnected", node: nodeId });
    for (const [reqId, pending] of this.pendingCalls.entries()) {
      if (pending.nodeId === nodeId) {
        clearTimeout(pending.timer);
        this.pendingCalls.delete(reqId);
        pending.reject(new Error(`Agent node '${nodeId}' disconnected while executing tool`));
      }
    }
  }

  async _handlePostMcp(request) {
    const incomingSessionId = request.headers.get("mcp-session-id");
    if (incomingSessionId && this.deletedSessions.has(incomingSessionId)) {
      return jsonResponse(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } },
        404
      );
    }

    let parsed;
    try {
      parsed = await request.json();
    } catch {
      return jsonResponse(
        { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: Invalid JSON" } },
        400
      );
    }

    const isBatch = Array.isArray(parsed);
    const messages = isBatch ? parsed : [parsed];
    const hasInitialize = messages.some((m) => m && m.method === "initialize");

    const sessionId = hasInitialize ? crypto.randomUUID() : incomingSessionId || null;

    const responses = [];
    for (const msg of messages) {
      const resp = await handleMcpMessage(msg, {
        listNodes: () => this.listNodes(),
        dispatchToNode: (node, tool, args) => this.dispatchToNode(node, tool, args),
        writeAudit: (entry) => this.writeAudit(entry),
      });
      if (resp !== null) {
        responses.push(resp);
      }
    }

    const extraHeaders = { "Cache-Control": "no-cache" };
    if (sessionId) extraHeaders["Mcp-Session-Id"] = sessionId;

    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: corsHeaders(extraHeaders) });
    }

    const accept = (request.headers.get("accept") || "").toLowerCase();
    const wantsOnlySse = accept.includes("text/event-stream") && !accept.includes("application/json");
    if (wantsOnlySse) {
      const body = responses.map((r) => `event: message\ndata: ${JSON.stringify(r)}\n\n`).join("");
      return new Response(body, {
        status: 200,
        headers: corsHeaders({
          ...extraHeaders,
          "Content-Type": "text/event-stream; charset=utf-8",
        }),
      });
    }

    return jsonResponse(isBatch ? responses : responses[0], 200, extraHeaders);
  }

  _handleGetMcp(request) {
    const accept = (request.headers.get("accept") || "").toLowerCase();
    if (accept && !accept.includes("text/event-stream") && !accept.includes("*/*")) {
      return textResponse("Not Acceptable: text/event-stream required", 406);
    }
    const sessionId = request.headers.get("mcp-session-id");
    if (sessionId && this.deletedSessions.has(sessionId)) {
      return textResponse("Session not found", 404);
    }
    // Lightweight SSE response (avoids pinning DO in memory indefinitely)
    const extra = {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    };
    if (sessionId) extra["Mcp-Session-Id"] = sessionId;
    return new Response(": connected\n\n", { status: 200, headers: corsHeaders(extra) });
  }

  _handleDeleteMcp(request) {
    const sessionId = request.headers.get("mcp-session-id");
    if (sessionId) {
      this.deletedSessions.add(sessionId);
      if (this.deletedSessions.size > 200) {
        const first = this.deletedSessions.values().next().value;
        this.deletedSessions.delete(first);
      }
    }
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/health" && request.method === "GET") {
      return jsonResponse({
        ok: true,
        runtime: "cloudflare-workers-do",
        transport: "streamable-http",
        uptime_ms: Date.now() - this.startedAt,
        oauth: this.oauth.getStats(),
        hub: this.getHubSummary(),
      });
    }

    if (pathname === "/agent/ws" && request.method === "GET") {
      return this._handleAgentWsUpgrade(request);
    }

    const idpResp = await this.idp.handleRequest(request, url);
    if (idpResp) return idpResp;

    const oauthResp = await this.oauth.handleRequest(request, url);
    if (oauthResp) return oauthResp;

    const uiResp = await this.dashboard.handleRequest(request, url);
    if (uiResp) return uiResp;

    if (pathname !== "/mcp") {
      return textResponse("Not Found", 404);
    }

    if (!(await this.isAuthorized(request))) {
      const headers = {};
      if (this.oauth.enabled) {
        headers["WWW-Authenticate"] = this.oauth.getWwwAuthenticateHeader(request);
      }
      return textResponse("Unauthorized", 401, headers);
    }

    if (request.method === "POST") return this._handlePostMcp(request);
    if (request.method === "GET") return this._handleGetMcp(request);
    if (request.method === "DELETE") return this._handleDeleteMcp(request);

    return textResponse("Method Not Allowed", 405, { Allow: "GET, POST, DELETE, OPTIONS" });
  }
}
