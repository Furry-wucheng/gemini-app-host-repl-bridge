#!/usr/bin/env node
import os from "node:os";
import { fileURLToPath } from "node:url";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { AuditLogger } from "../infra/audit.js";
import { loadConfig } from "../infra/config.js";
import { createLocalToolExecutor } from "../mcp/server.js";
import { UpstreamMcpManager } from "../mcp/upstream/manager.js";
import { JsReplRuntime } from "../runtime/js-repl.js";
import { ShellRuntime } from "../runtime/shell.js";
import { hydrateProcessEnvFromUserShell, type ShellEnvStatus } from "../runtime/shell-env.js";

function parseSseBlock(block: string): { event: string; data: string } | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}

export function toWebSocketUrl(baseUrl: string): string {
  if (/^wss?:\/\//i.test(baseUrl)) {
    return baseUrl.endsWith("/agent/ws") ? baseUrl : `${baseUrl}/agent/ws`;
  }
  const wsBase = baseUrl.replace(/^http:\/\//i, "ws://").replace(/^https:\/\//i, "wss://");
  return `${wsBase}/agent/ws`;
}

export function toHttpBaseUrl(baseUrl: string): string {
  return baseUrl
    .replace(/^ws:\/\//i, "http://")
    .replace(/^wss:\/\//i, "https://")
    .replace(/\/agent\/ws$/, "");
}

export type AgentTransportMode = "auto" | "ws" | "sse";

export interface AgentClientOptions {
  hubUrl: string;
  nodeToken: string;
  nodeId?: string;
  callTool: (tool: string, args: Record<string, unknown>) => Promise<CallToolResult>;
  defaultShell?: string;
  readTimeoutMs?: number;
  wsPingMs?: number;
  transport?: AgentTransportMode | string;
  signal?: AbortSignal;
  onReady?: (nodeId: string) => void;
}

interface NodeWebSocket extends WebSocket {
  close(code?: number, reason?: string): void;
}

interface NodeWebSocketCtor {
  readonly OPEN: number;
  new (url: string, options?: { headers?: Record<string, string> }): NodeWebSocket;
}

interface WsOutcome {
  opened: boolean;
  code?: number;
  reason?: string;
  error?: unknown;
}

export async function runAgentClient(opts: AgentClientOptions): Promise<void> {
  if (!opts.hubUrl) {
    throw new Error("Hub URL is required (--connect <url> or HOST_REPL_HUB_URL).");
  }
  if (!opts.nodeToken) {
    throw new Error("Node token is required (HOST_REPL_NODE_TOKEN).");
  }

  const normalizedUrl = opts.hubUrl.replace(/\/+$/, "").replace(/\/mcp$/, "");
  const explicitWsUrl = /^wss?:\/\//i.test(normalizedUrl);
  const mode = explicitWsUrl
    ? "ws"
    : String(opts.transport || process.env.HOST_REPL_AGENT_TRANSPORT || "auto").toLowerCase();
  const wsUrl = toWebSocketUrl(normalizedUrl);
  const httpBaseUrl = toHttpBaseUrl(normalizedUrl);

  const readTimeoutMs = Math.max(
    15_000,
    opts.readTimeoutMs ?? Number(process.env.HOST_REPL_READ_TIMEOUT_MS || 65_000),
  );
  const wsPingMs = Math.max(
    5_000,
    opts.wsPingMs ?? Number(process.env.HOST_REPL_WS_PING_MS || 30_000),
  );
  let stopped = Boolean(opts.signal?.aborted);
  let activeAbort: AbortController | null = null;
  let activeWs: NodeWebSocket | null = null;
  let backoffMs = 1000;
  let preferSseFallback = false;

  opts.signal?.addEventListener("abort", () => {
    stopped = true;
    activeAbort?.abort();
    if (activeWs) {
      try {
        activeWs.close(1000, "Agent shutting down");
      } catch {
        // ignore
      }
    }
  });

  const buildHeaders = (extra: Record<string, string> = {}): Record<string, string> => {
    const info = {
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      user: os.userInfo().username,
      home: os.homedir(),
      node_version: process.version,
      default_shell: opts.defaultShell || null,
      capabilities: ["shell_exec", "shell_bg", "js_eval", "read_image", "host_status"],
    };
    const headers: Record<string, string> = {
      Authorization: `Bearer ${opts.nodeToken}`,
      "X-Node-Info": Buffer.from(JSON.stringify(info), "utf8").toString("base64"),
      ...extra,
    };
    if (opts.nodeId) {
      headers["X-Node-Id"] = opts.nodeId;
    }
    return headers;
  };

  const executeToolCall = async (callMsg: {
    req_id: string;
    tool: string;
    args?: Record<string, unknown>;
  }): Promise<{ req_id: string; ok: boolean; mcpResult?: CallToolResult; error?: string }> => {
    try {
      const mcpResult = await opts.callTool(callMsg.tool, callMsg.args || {});
      return { req_id: callMsg.req_id, ok: true, mcpResult };
    } catch (err) {
      return {
        req_id: callMsg.req_id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const handleSseCall = async (callMsg: {
    req_id: string;
    tool: string;
    args?: Record<string, unknown>;
  }) => {
    const body = await executeToolCall(callMsg);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${opts.nodeToken}`,
      "Content-Type": "application/json",
    };
    if (opts.nodeId) headers["X-Node-Id"] = opts.nodeId;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(`${httpBaseUrl}/agent/result`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        if (res.ok || res.status === 404 || res.status === 401) break;
        throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        if (attempt === 3) {
          console.error(
            `[host-repl-agent] failed to post result for ${callMsg.req_id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        } else {
          await new Promise((r) => setTimeout(r, attempt * 300));
        }
      }
    }
  };

  const connectWebSocketOnce = (): Promise<WsOutcome> =>
    new Promise((resolve) => {
      const WsCtor = (globalThis as unknown as { WebSocket?: NodeWebSocketCtor }).WebSocket;
      if (typeof WsCtor !== "function") {
        resolve({
          opened: false,
          error: new Error("Global WebSocket is not available in this Node.js runtime"),
        });
        return;
      }

      let opened = false;
      let settled = false;
      let lastError: unknown = null;
      let pingTimer: NodeJS.Timeout | null = null;
      let idleTimer: NodeJS.Timeout | null = null;

      let ws: NodeWebSocket;
      try {
        ws = new WsCtor(wsUrl, {
          headers: buildHeaders(),
        });
      } catch (err) {
        resolve({ opened: false, error: err });
        return;
      }
      activeWs = ws;

      const clearTimers = () => {
        if (pingTimer) clearInterval(pingTimer);
        if (idleTimer) clearTimeout(idleTimer);
        pingTimer = null;
        idleTimer = null;
      };

      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          try {
            ws.close(4001, "Idle timeout");
          } catch {
            // ignore
          }
        }, readTimeoutMs);
        idleTimer.unref?.();
      };

      const finish = (result: WsOutcome) => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (activeWs === ws) activeWs = null;
        resolve(result);
      };

      ws.addEventListener("open", () => {
        opened = true;
        backoffMs = 1000;
        resetIdleTimer();
        pingTimer = setInterval(() => {
          if (ws.readyState !== WsCtor.OPEN) return;
          try {
            ws.send("ping");
          } catch {
            // ignore
          }
        }, wsPingMs);
        pingTimer.unref?.();
      });

      ws.addEventListener("message", async (evt) => {
        resetIdleTimer();
        const data = typeof evt.data === "string" ? evt.data : String(evt.data);
        if (data === "pong") return;

        let msg: {
          type?: string;
          node_id?: string;
          req_id?: string;
          tool?: string;
          args?: Record<string, unknown>;
        };
        try {
          msg = JSON.parse(data) as typeof msg;
        } catch {
          return;
        }

        if (msg.type === "ready" && msg.node_id) {
          opts.onReady?.(msg.node_id);
          console.log(`[host-repl-agent] connected via WebSocket as node '${msg.node_id}'`);
        } else if (msg.type === "call" && msg.req_id && msg.tool) {
          const result = await executeToolCall({
            req_id: msg.req_id,
            tool: msg.tool,
            args: msg.args,
          });
          if (ws.readyState === WsCtor.OPEN) {
            try {
              ws.send(JSON.stringify({ type: "result", ...result }));
            } catch (err) {
              console.error(
                `[host-repl-agent] failed to send WS result for ${msg.req_id}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }
      });

      ws.addEventListener("error", (evt) => {
        const errEvt = evt as { error?: unknown; message?: string };
        lastError = errEvt.error || new Error(errEvt.message || "WebSocket connection failed");
        if (!opened) {
          finish({ opened: false, error: lastError });
        }
      });

      ws.addEventListener("close", (evt) => {
        finish({
          opened,
          code: evt.code,
          reason: evt.reason,
          error: lastError,
        });
      });
    });

  const connectSseOnce = async (): Promise<void> => {
    activeAbort = new AbortController();
    const res = await fetch(`${httpBaseUrl}/agent/stream`, {
      method: "GET",
      headers: buildHeaders({ Accept: "text/event-stream" }),
      signal: activeAbort.signal,
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${txt.trim() || res.statusText}`);
    }
    if (!res.body) {
      throw new Error("Empty response stream from hub");
    }

    backoffMs = 1000;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    let idleTimer: NodeJS.Timeout | null = null;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        activeAbort?.abort();
      }, readTimeoutMs);
      idleTimer.unref?.();
    };
    resetIdleTimer();

    try {
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        resetIdleTimer();
        buffer += decoder.decode(value, { stream: true });

        for (
          let sepIdx = buffer.search(/\r?\n\r?\n/);
          sepIdx !== -1;
          sepIdx = buffer.search(/\r?\n\r?\n/)
        ) {
          const block = buffer.slice(0, sepIdx);
          const sepMatch = buffer.slice(sepIdx).match(/^\r?\n\r?\n/);
          buffer = buffer.slice(sepIdx + (sepMatch ? sepMatch[0].length : 2));

          const parsed = parseSseBlock(block);
          if (!parsed) continue;
          if (parsed.event === "ready") {
            const info = JSON.parse(parsed.data) as { node_id: string };
            opts.onReady?.(info.node_id);
            console.log(`[host-repl-agent] connected as node '${info.node_id}'`);
          } else if (parsed.event === "call") {
            const callMsg = JSON.parse(parsed.data) as {
              req_id: string;
              tool: string;
              args?: Record<string, unknown>;
            };
            void handleSseCall(callMsg);
          }
        }
      }
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
    }
  };

  while (!stopped) {
    try {
      const tryWs = mode === "ws" || (mode === "auto" && !preferSseFallback);
      if (tryWs) {
        const wsOutcome = await connectWebSocketOnce();
        if (stopped) break;
        if (!wsOutcome.opened && mode === "auto") {
          try {
            preferSseFallback = true;
            await connectSseOnce();
          } catch (sseErr) {
            const msg = sseErr instanceof Error ? sseErr.message : String(sseErr);
            if (/HTTP 404\b/.test(msg)) {
              preferSseFallback = false;
            }
            throw sseErr;
          }
        } else if (!wsOutcome.opened && wsOutcome.error) {
          throw wsOutcome.error;
        }
      } else {
        await connectSseOnce();
      }
    } catch (err) {
      if (stopped) break;
      console.error(
        `[host-repl-agent] connection error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (stopped) break;
    await new Promise((r) => setTimeout(r, backoffMs));
    backoffMs = Math.min(15_000, backoffMs * 2);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let hubUrl = process.env.HOST_REPL_HUB_URL || "";
  let nodeId = process.env.HOST_REPL_NODE_ID || undefined;
  let transport = process.env.HOST_REPL_AGENT_TRANSPORT || "auto";
  for (let i = 0; i < args.length; i++) {
    const next = args[i + 1];
    if (args[i] === "--connect" && next) {
      hubUrl = next;
      i++;
    } else if (args[i] === "--node-id" && next) {
      nodeId = next;
      i++;
    } else if (args[i] === "--transport" && next) {
      transport = next;
      i++;
    }
  }
  const nodeToken = process.env.HOST_REPL_NODE_TOKEN || "";

  const config = loadConfig();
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
  }).then((s) => {
    shellEnvStatus = s;
    return s;
  });

  const shellRuntime = new ShellRuntime({ isShellEnvLoaded: () => shellEnvStatus.loaded });
  const upstreamMcp = new UpstreamMcpManager({
    stateDir: config.stateDir,
    configPath: config.mcpConfigPath,
    callbackBaseUrl: `http://${config.host}:${config.port}`,
  });
  const jsRepl = new JsReplRuntime({
    extraGlobals: { mcp: upstreamMcp.createReplNamespace() },
  });
  const auditLogger = new AuditLogger(config.stateDir, config.auditEnabled);

  const callTool = createLocalToolExecutor({
    shellRuntime,
    jsRepl,
    auditLogger,
    startedAt,
    port: null,
    shellEnvReady,
    getShellEnvStatus: () => ({ ...shellEnvStatus }),
    getUpstreamMcpStatus: () => upstreamMcp.status(),
  });

  const controller = new AbortController();
  const shutdown = (sig: string) => {
    console.log(`[host-repl-agent] shutting down (${sig})...`);
    controller.abort();
    shellRuntime.cleanupAll();
    upstreamMcp.closeAll().finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  await runAgentClient({
    hubUrl,
    nodeToken,
    nodeId,
    transport,
    callTool,
    defaultShell: shellRuntime.getStats().default_shell,
    signal: controller.signal,
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`[host-repl-agent] fatal: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
