#!/usr/bin/env node
import crypto from "node:crypto";
import { serve } from "@hono/node-server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { ExternalIdpAuth } from "../auth/external-idp.js";
import { InboundOAuthServer } from "../auth/oauth-server.js";
import { NodeRegistry } from "../hub/registry.js";
import { AuditLogger } from "../infra/audit.js";
import { createBearerVerifier, readTokenOrThrow } from "../infra/auth.js";
import { loadConfig } from "../infra/config.js";
import { createMcpServer } from "../mcp/server.js";
import { UpstreamMcpManager } from "../mcp/upstream/manager.js";
import { JsReplRuntime } from "../runtime/js-repl.js";
import { ShellRuntime } from "../runtime/shell.js";
import { hydrateProcessEnvFromUserShell, type ShellEnvStatus } from "../runtime/shell-env.js";
import { FleetDashboardUI } from "../ui/dashboard.js";
import { prefsOf } from "../ui/request-prefs.js";
import { renderMessagePage } from "../ui/templates.js";

const config = loadConfig();
const stdioMode = process.argv.includes("--stdio");
const startedAt = Date.now();

let shellEnvStatus: ShellEnvStatus = {
  loaded: false,
  skipped: false,
  shell: config.defaultShell,
  duration_ms: 0,
  var_count: 0,
  error: null,
};

const shellEnvReady = hydrateProcessEnvFromUserShell({
  shell: config.defaultShell,
  disabled: !config.inheritShellEnv,
  timeoutMs: config.shellEnvTimeoutMs,
}).then((status) => {
  shellEnvStatus = status;
  if (!status.loaded && !status.skipped && status.error) {
    console.error(
      `[host-repl-mcp] Failed to inherit user shell env (${status.shell}): ${status.error}`,
    );
  }
  return status;
});

const shellRuntime = new ShellRuntime({
  isShellEnvLoaded: () => shellEnvStatus.loaded,
});
const upstreamMcp = new UpstreamMcpManager({
  stateDir: config.stateDir,
  configPath: config.mcpConfigPath,
  callbackBaseUrl: config.publicUrl
    ? config.publicUrl.replace(/\/+$/, "")
    : `http://${config.host}:${config.port}`,
});
const jsRepl = new JsReplRuntime({
  extraGlobals: {
    mcp: upstreamMcp.createReplNamespace(),
  },
});
const auditLogger = new AuditLogger(config.stateDir, config.auditEnabled);
const nodeRegistry = new NodeRegistry({
  configPath: config.hub.nodesConfigPath,
  hubMode: config.hub.hubMode,
  localNodeId: config.hub.localNodeId,
  localNodeDesc: config.hub.localNodeDesc,
  localDefaultShell: shellRuntime.getStats().default_shell,
  probeIntervalMs: config.hub.probeIntervalMs,
  probeTimeoutMs: config.hub.probeTimeoutMs,
  auditLogger,
});

const makeMcpServer = () =>
  createMcpServer({
    shellRuntime,
    jsRepl,
    auditLogger,
    startedAt,
    port: stdioMode ? null : config.port,
    shellEnvReady,
    getShellEnvStatus: () => ({ ...shellEnvStatus }),
    getUpstreamMcpStatus: () => upstreamMcp.status(),
    nodeRegistry: nodeRegistry.enabled ? nodeRegistry : undefined,
  });

if (stdioMode) {
  const server = makeMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stdin.on("close", () => {
    shellRuntime.cleanupAll();
    void nodeRegistry.cleanupAll();
    upstreamMcp.closeAll().finally(() => process.exit(0));
  });
} else {
  let token: string;
  try {
    token = readTokenOrThrow(config.tokenPath);
  } catch (err) {
    console.error(`[host-repl-mcp] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const verifyStaticBearer = createBearerVerifier(token);
  const externalIdp = new ExternalIdpAuth({
    ...config.idp,
    publicUrl: config.publicUrl,
  });
  const allowPasswordLogin = Boolean(config.oauthServer.password || !externalIdp.enabled);

  let fleetUiRef: FleetDashboardUI | null = null;
  const inboundOAuth = new InboundOAuthServer({
    enabled: config.oauthServer.enabled,
    stateDir: config.stateDir,
    publicUrl: config.publicUrl,
    password: config.oauthServer.password,
    allowPassword: allowPasswordLogin,
    externalIdp: externalIdp.enabled ? externalIdp : null,
    getBrowserSession: (c) => fleetUiRef?.getSession(c) ?? { authenticated: false },
    accessTokenTtlSec: config.oauthServer.accessTokenTtlSec,
    refreshTokenTtlSec: config.oauthServer.refreshTokenTtlSec,
    staticClient: config.oauthServer.staticClient,
  });
  const isAuthorized = (authHeader: string | undefined) =>
    verifyStaticBearer(authHeader) || inboundOAuth.verifyAccessToken(authHeader);
  const fleetUi = new FleetDashboardUI({
    oauthProvider: inboundOAuth,
    nodeRegistry,
    auditLogger,
    externalIdp: externalIdp.enabled ? externalIdp : null,
    allowPassword: allowPasswordLogin,
    staticToken: token,
    startedAt,
    isAuthorized,
    getStats: () => ({
      activeSessions: sessions.size,
      shell: shellRuntime.getStats(),
      jsRepl: jsRepl.getStats(),
    }),
  });
  fleetUiRef = fleetUi;
  const sessions = new Map<
    string,
    { transport: WebStandardStreamableHTTPServerTransport; server: McpServer }
  >();

  const app = new Hono();

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "Accept",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "Last-Event-ID",
      ],
      exposeHeaders: ["Mcp-Session-Id"],
    }),
  );

  if (inboundOAuth.enabled) {
    app.route("/", inboundOAuth.createRoutes());
  }

  if (nodeRegistry.enabled) {
    app.route("/", nodeRegistry.createRoutes());
    nodeRegistry.startHealthProbes();
  }

  if (externalIdp.enabled) {
    app.route(
      "/",
      externalIdp.createRoutes({
        onAuthenticated: (c, user) => {
          fleetUi.issueSession(c, user);
        },
        onError: (c, msg, status) =>
          fleetUi.renderLoginError(c, msg, (status as 400 | 401 | 403 | 502) || 403),
      }),
    );
  }

  if (fleetUi.enabled) {
    app.route("/", fleetUi.createRoutes());
  }

  app.get("/health", (c) =>
    c.json({
      ok: true,
      transport: "streamable-http",
      node: process.version,
      uptime_ms: Date.now() - startedAt,
      activeSessions: sessions.size,
      shellEnv: { ...shellEnvStatus },
      shell: shellRuntime.getStats(),
      jsRepl: jsRepl.getStats(),
      oauthServerEnabled: inboundOAuth.enabled,
      hub: nodeRegistry.enabled ? nodeRegistry.getSummary() : { enabled: false },
      upstreamMcp: upstreamMcp.status(),
    }),
  );

  app.get("/oauth/callback", async (c) => {
    const prefs = prefsOf(c);
    const failed = (reason: string) =>
      c.html(renderMessagePage({ ...prefs, kind: "callback_failed", reason }), 400);

    const error = c.req.query("error");
    if (error) {
      return failed(c.req.query("error_description") || error);
    }
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      return failed("Missing OAuth code or state parameter");
    }
    try {
      const { serverName } = await upstreamMcp.handleOAuthCallback(code, state);
      return c.html(renderMessagePage({ ...prefs, kind: "callback_ok", name: serverName }));
    } catch (err) {
      return failed(err instanceof Error ? err.message : String(err));
    }
  });

  app.all("/mcp", async (c) => {
    if (!isAuthorized(c.req.header("authorization"))) {
      if (inboundOAuth.enabled) {
        c.header("WWW-Authenticate", inboundOAuth.getWwwAuthenticateHeader(c));
      }
      return c.text("Unauthorized", 401);
    }

    const sessionId = c.req.header("mcp-session-id");

    if (c.req.method === "POST") {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error: Invalid JSON" },
          },
          400,
        );
      }

      if (sessionId) {
        const existing = sessions.get(sessionId);
        if (!existing) {
          return c.json(
            {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32001, message: "Session not found" },
            },
            404,
          );
        }
        return existing.transport.handleRequest(c.req.raw, { parsedBody: body });
      }

      if (!isInitializeRequest(body)) {
        return c.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32000, message: "Bad Request: No valid session ID provided" },
          },
          400,
        );
      }

      const mcpServer = makeMcpServer();
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => {
          sessions.set(id, { transport, server: mcpServer });
        },
        onsessionclosed: (id) => {
          sessions.delete(id);
        },
      });

      transport.onclose = () => {
        if (transport.sessionId) {
          sessions.delete(transport.sessionId);
        }
      };

      await mcpServer.connect(transport);
      return transport.handleRequest(c.req.raw, { parsedBody: body });
    }

    if (c.req.method === "GET" || c.req.method === "DELETE") {
      if (!sessionId) {
        return c.text("Missing Mcp-Session-Id header", 400);
      }
      const existing = sessions.get(sessionId);
      if (!existing) {
        return c.text("Session not found", 404);
      }
      return existing.transport.handleRequest(c.req.raw);
    }

    return c.text("Method Not Allowed", 405, { Allow: "GET, POST, DELETE, OPTIONS" });
  });

  const httpServer = serve(
    {
      fetch: app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      console.log(
        `[host-repl-mcp] listening on http://${info.address}:${info.port}/mcp (Streamable HTTP)`,
      );
      if (fleetUi.enabled) {
        const origin =
          inboundOAuth.getPublicUrl() ||
          `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${info.port}`;
        console.log(`[host-repl-mcp] Dashboard: ${origin}/`);
      }
    },
  );

  httpServer.on("upgrade", (_req, socket) => {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
  });

  if (nodeRegistry.enabled && nodeRegistry.configPath) {
    process.on("SIGHUP", () => {
      try {
        const res = nodeRegistry.reload();
        console.log(`[host-repl-mcp] SIGHUP nodes reload: ${JSON.stringify(res)}`);
      } catch (err) {
        console.error(
          `[host-repl-mcp] SIGHUP nodes reload failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });
  }

  const shutdown = (sig: string) => {
    console.log(`[host-repl-mcp] shutting down (${sig})...`);
    for (const { transport } of sessions.values()) {
      transport.close().catch(() => {});
    }
    sessions.clear();
    shellRuntime.cleanupAll();
    void nodeRegistry.cleanupAll();
    upstreamMcp.closeAll().catch(() => {});
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
