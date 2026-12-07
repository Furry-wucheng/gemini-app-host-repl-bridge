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

export interface AgentClientOptions {
  hubUrl: string;
  nodeToken: string;
  nodeId?: string;
  callTool: (tool: string, args: Record<string, unknown>) => Promise<CallToolResult>;
  defaultShell?: string;
  readTimeoutMs?: number;
  signal?: AbortSignal;
  onReady?: (nodeId: string) => void;
}

export async function runAgentClient(opts: AgentClientOptions): Promise<void> {
  if (!opts.hubUrl) {
    throw new Error("Hub URL is required (--connect <url> or HOST_REPL_HUB_URL).");
  }
  if (!opts.nodeToken) {
    throw new Error("Node token is required (HOST_REPL_NODE_TOKEN).");
  }

  const httpBaseUrl = opts.hubUrl.replace(/\/+$/, "").replace(/\/mcp$/, "");
  const readTimeoutMs = Math.max(15_000, opts.readTimeoutMs ?? 65_000);
  let stopped = Boolean(opts.signal?.aborted);
  let activeAbort: AbortController | null = null;
  let backoffMs = 1000;

  opts.signal?.addEventListener("abort", () => {
    stopped = true;
    activeAbort?.abort();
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
      capabilities: ["shell_exec", "shell_bg", "js_eval", "host_status"],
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

  const handleCall = async (callMsg: {
    req_id: string;
    tool: string;
    args?: Record<string, unknown>;
  }) => {
    let body: { req_id: string; ok: boolean; mcpResult?: CallToolResult; error?: string };
    try {
      const mcpResult = await opts.callTool(callMsg.tool, callMsg.args || {});
      body = { req_id: callMsg.req_id, ok: true, mcpResult };
    } catch (err) {
      body = {
        req_id: callMsg.req_id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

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

  while (!stopped) {
    try {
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
              void handleCall(callMsg);
            }
          }
        }
      } finally {
        if (idleTimer) clearTimeout(idleTimer);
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
  for (let i = 0; i < args.length; i++) {
    const next = args[i + 1];
    if (args[i] === "--connect" && next) {
      hubUrl = next;
      i++;
    } else if (args[i] === "--node-id" && next) {
      nodeId = next;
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
