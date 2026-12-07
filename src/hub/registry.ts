import crypto from "node:crypto";
import os from "node:os";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { AuditLogger } from "../infra/audit.js";
import {
  type AgentNodeConfig,
  buildLocalNodeConfig,
  type NodeConfig,
  parseNodesConfigFile,
} from "./config.js";
import { HttpNodeExecutor } from "./http-node.js";
import {
  DEFAULT_PROBE_INTERVAL_MS,
  DEFAULT_PROBE_TIMEOUT_MS,
  type NodeProbeStatus,
  probeHttpEndpoint,
  probeSshBanner,
} from "./probes.js";
import { SshNodeExecutor } from "./ssh-node.js";

const AGENT_HEARTBEAT_MS = 20_000;
const DEFAULT_DISPATCH_TIMEOUT_MS = 60_000;

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface AgentMetadata {
  platform?: string;
  arch?: string;
  hostname?: string;
  user?: string;
  home?: string;
  node_version?: string;
  default_shell?: string;
  capabilities?: string[];
}

interface AgentConnection {
  info: AgentMetadata;
  connectedAt: number;
  sendCall: (msg: { req_id: string; tool: string; args: Record<string, unknown> }) => Promise<void>;
  close: () => void;
}

interface PendingAgentCall {
  nodeId: string;
  timer: NodeJS.Timeout;
  resolve: (payload: { ok?: boolean; mcpResult?: CallToolResult; error?: string }) => void;
  reject: (err: Error) => void;
}

export interface NodeRegistryOptions {
  configPath?: string | null;
  hubMode?: boolean;
  localNodeId?: string;
  localNodeDesc?: string;
  localDefaultShell?: string;
  probeIntervalMs?: number;
  probeTimeoutMs?: number;
  auditLogger?: AuditLogger;
}

export class NodeRegistry {
  public readonly enabled: boolean;
  public readonly configPath: string | null;
  public defaultNodeId: string | null = "local";
  public localNodeId: string | null = "local";

  private nodes = new Map<string, NodeConfig>();
  private readonly agentConnections = new Map<string, AgentConnection>();
  private readonly lastAgentInfo = new Map<string, AgentMetadata>();
  private readonly pendingAgentCalls = new Map<string, PendingAgentCall>();
  private readonly probeStatus = new Map<string, NodeProbeStatus>();
  private probeTimer: NodeJS.Timeout | null = null;
  private readonly probeIntervalMs: number;
  private readonly probeTimeoutMs: number;
  private readonly localDefaultShell: string;
  private readonly auditLogger?: AuditLogger;
  private readonly httpExecutor = new HttpNodeExecutor();
  private readonly sshExecutor = new SshNodeExecutor();

  constructor(opts: NodeRegistryOptions = {}) {
    this.auditLogger = opts.auditLogger;
    this.localDefaultShell =
      opts.localDefaultShell ||
      (process.platform === "win32" ? "powershell.exe" : process.env.SHELL || "/bin/sh");
    this.probeIntervalMs =
      typeof opts.probeIntervalMs === "number" && opts.probeIntervalMs >= 0
        ? opts.probeIntervalMs
        : DEFAULT_PROBE_INTERVAL_MS;
    this.probeTimeoutMs =
      typeof opts.probeTimeoutMs === "number" && opts.probeTimeoutMs > 0
        ? opts.probeTimeoutMs
        : DEFAULT_PROBE_TIMEOUT_MS;

    this.configPath = opts.configPath || null;

    if (this.configPath) {
      const parsed = parseNodesConfigFile(this.configPath);
      this.nodes = parsed.nodes;
      this.localNodeId = parsed.localNodeId;
      this.defaultNodeId = parsed.defaultNodeId;
      this.enabled = true;
    } else if (opts.hubMode) {
      const localCfg = buildLocalNodeConfig({
        id: opts.localNodeId || "local",
        description: opts.localNodeDesc,
      });
      this.localNodeId = localCfg.id;
      this.defaultNodeId = localCfg.id;
      this.nodes.set(localCfg.id, localCfg);
      this.enabled = true;
    } else {
      this.enabled = false;
    }
  }

  reload(): {
    ok: boolean;
    error?: string;
    total_nodes?: number;
    default_node?: string | null;
    added?: string[];
    removed?: string[];
    online_agents?: number;
  } {
    if (!this.configPath) {
      return { ok: false, error: "No nodes config file configured for reload." };
    }
    const prevNodes = this.nodes;
    const next = parseNodesConfigFile(this.configPath);

    const added: string[] = [];
    const removed: string[] = [];
    for (const id of next.nodes.keys()) {
      if (!prevNodes.has(id)) added.push(id);
    }
    for (const id of prevNodes.keys()) {
      if (!next.nodes.has(id)) removed.push(id);
    }

    this.nodes = next.nodes;
    this.localNodeId = next.localNodeId;
    this.defaultNodeId = next.defaultNodeId;

    // Disconnect only agents that were removed or had their token rotated
    for (const [id, conn] of this.agentConnections.entries()) {
      const nextCfg = this.nodes.get(id);
      const prevCfg = prevNodes.get(id);
      const tokenChanged =
        nextCfg?.type !== "agent" ||
        prevCfg?.type !== "agent" ||
        !timingSafeEqualStr(prevCfg.token, nextCfg.token);
      if (tokenChanged) {
        conn.close();
        this.agentConnections.delete(id);
        this.lastAgentInfo.delete(id);
      }
    }

    for (const id of removed) {
      this.lastAgentInfo.delete(id);
      this.probeStatus.delete(id);
      void this.httpExecutor.closeNode(id);
    }

    if (this.probeTimer) {
      void this.probeAllRemoteNodes();
    }

    this.auditLogger?.write({
      event: "nodes_reloaded",
      total_nodes: this.nodes.size,
      added,
      removed,
      online_agents: this.agentConnections.size,
    });

    return {
      ok: true,
      total_nodes: this.nodes.size,
      default_node: this.defaultNodeId,
      added,
      removed,
      online_agents: this.agentConnections.size,
    };
  }

  resolveNodeId(requestedNode?: string): string {
    const target = requestedNode ? requestedNode.trim() : this.defaultNodeId;
    if (!target) {
      throw new Error("No target node specified and no default_node configured.");
    }
    if (!this.nodes.has(target)) {
      const available = Array.from(this.nodes.keys()).join(", ");
      throw new Error(`Unknown node '${target}'. Available nodes: ${available || "(none)"}`);
    }
    return target;
  }

  isLocalNode(nodeId: string): boolean {
    return Boolean(this.localNodeId && nodeId === this.localNodeId);
  }

  listNodes() {
    const list: Record<string, unknown>[] = [];
    for (const [id, cfg] of this.nodes.entries()) {
      if (cfg.type === "local") {
        list.push({
          id,
          type: "local",
          online: true,
          is_default: id === this.defaultNodeId,
          description: cfg.description,
          tags: cfg.tags,
          platform: process.platform,
          arch: process.arch,
          hostname: os.hostname(),
          node_version: process.version,
          default_shell: this.localDefaultShell,
          capabilities: ["shell_exec", "shell_bg", "js_eval", "read_image", "host_status"],
        });
      } else if (cfg.type === "agent") {
        const conn = this.agentConnections.get(id);
        const info = conn?.info || this.lastAgentInfo.get(id) || null;
        const caps =
          Array.isArray(info?.capabilities) && info.capabilities.length > 0
            ? info.capabilities
            : Array.isArray(cfg.capabilities) && cfg.capabilities.length > 0
              ? cfg.capabilities
              : ["shell_exec", "shell_bg", "js_eval", "read_image", "host_status"];
        list.push({
          id,
          type: "agent",
          online: Boolean(conn),
          is_default: id === this.defaultNodeId,
          description: cfg.description,
          tags: cfg.tags,
          platform: info?.platform || null,
          arch: info?.arch || null,
          hostname: info?.hostname || null,
          node_version: info?.node_version || null,
          default_shell: info?.default_shell || null,
          connected_at: conn ? new Date(conn.connectedAt).toISOString() : null,
          capabilities: caps,
        });
      } else if (cfg.type === "http") {
        const probe = this.probeStatus.get(id);
        list.push({
          id,
          type: "http",
          online: probe ? probe.online : true,
          is_default: id === this.defaultNodeId,
          description: cfg.description,
          tags: cfg.tags,
          url: cfg.url,
          last_checked_at: probe?.checkedAt || null,
          latency_ms: probe?.online ? probe.latencyMs : null,
          probe_error: probe && !probe.online ? probe.error : null,
          capabilities: ["shell_exec", "shell_bg", "js_eval", "read_image", "host_status"],
        });
      } else if (cfg.type === "ssh") {
        const probe = this.probeStatus.get(id);
        list.push({
          id,
          type: "ssh",
          online: probe ? probe.online : true,
          is_default: id === this.defaultNodeId,
          description: cfg.description,
          tags: cfg.tags,
          target: cfg.target,
          port: cfg.port || 22,
          last_checked_at: probe?.checkedAt || null,
          latency_ms: probe?.online ? probe.latencyMs : null,
          probe_error: probe && !probe.online ? probe.error : null,
          capabilities: ["shell_exec", "shell_session_reset", "read_image", "host_status"],
        });
      }
    }
    return {
      default_node: this.defaultNodeId,
      total: list.length,
      online_count: list.filter((n) => n.online).length,
      nodes: list,
    };
  }

  getSummary() {
    const info = this.listNodes();
    return {
      enabled: this.enabled,
      default_node: info.default_node,
      total_nodes: info.total,
      online_nodes: info.online_count,
      connected_agents: Array.from(this.agentConnections.keys()),
    };
  }

  private authenticateAgent(
    authHeader: string | undefined,
    requestedIdHeader: string | undefined,
  ): AgentNodeConfig | null {
    if (!authHeader?.startsWith("Bearer ")) return null;
    const token = authHeader.slice(7).trim();
    if (!token) return null;

    const requestedId = requestedIdHeader?.trim() || null;
    if (requestedId) {
      const cfg = this.nodes.get(requestedId);
      if (cfg && cfg.type === "agent" && timingSafeEqualStr(token, cfg.token)) {
        return cfg;
      }
      return null;
    }

    for (const cfg of this.nodes.values()) {
      if (cfg.type === "agent" && timingSafeEqualStr(token, cfg.token)) {
        return cfg;
      }
    }
    return null;
  }

  createRoutes(): Hono {
    const app = new Hono();

    app.get("/agent/stream", (c) => {
      const cfg = this.authenticateAgent(c.req.header("authorization"), c.req.header("x-node-id"));
      if (!cfg) {
        return c.text("Unauthorized agent", 401);
      }

      let info: AgentMetadata = {};
      const rawInfo = c.req.header("x-node-info");
      if (rawInfo) {
        try {
          info = JSON.parse(Buffer.from(rawInfo, "base64").toString("utf8")) as AgentMetadata;
        } catch {
          // ignore malformed metadata
        }
      }

      c.header("X-Accel-Buffering", "no");

      return streamSSE(c, async (stream) => {
        const prev = this.agentConnections.get(cfg.id);
        if (prev) {
          prev.close();
        }

        let closed = false;
        let resolveDone: (() => void) | null = null;
        const donePromise = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });

        const close = () => {
          if (closed) return;
          closed = true;
          resolveDone?.();
        };

        const conn: AgentConnection = {
          info,
          connectedAt: Date.now(),
          sendCall: async (msg) => {
            if (closed) {
              throw new Error(`Agent node '${cfg.id}' stream is closed`);
            }
            await stream.writeSSE({
              event: "call",
              data: JSON.stringify(msg),
            });
          },
          close,
        };

        this.agentConnections.set(cfg.id, conn);
        if (Object.keys(info).length > 0) {
          this.lastAgentInfo.set(cfg.id, info);
        }

        this.auditLogger?.write({
          event: "agent_connected",
          node: cfg.id,
          platform: info.platform ?? null,
          hostname: info.hostname ?? null,
        });

        await stream.writeSSE({
          event: "ready",
          data: JSON.stringify({ node_id: cfg.id }),
        });

        const heartbeat = setInterval(() => {
          if (closed) return;
          stream.write(": ping\n\n").catch(() => {
            close();
          });
        }, AGENT_HEARTBEAT_MS);
        heartbeat.unref?.();

        stream.onAbort(() => {
          close();
        });

        try {
          await donePromise;
        } finally {
          clearInterval(heartbeat);
          if (this.agentConnections.get(cfg.id) === conn) {
            this.agentConnections.delete(cfg.id);
            this.auditLogger?.write({ event: "agent_disconnected", node: cfg.id });
            for (const [reqId, pending] of this.pendingAgentCalls.entries()) {
              if (pending.nodeId === cfg.id) {
                clearTimeout(pending.timer);
                this.pendingAgentCalls.delete(reqId);
                pending.reject(
                  new Error(`Agent node '${cfg.id}' disconnected while executing tool`),
                );
              }
            }
          }
        }
      });
    });

    app.post("/agent/result", async (c) => {
      const cfg = this.authenticateAgent(c.req.header("authorization"), c.req.header("x-node-id"));
      if (!cfg) {
        return c.text("Unauthorized agent", 401);
      }

      let payload: { req_id?: string; ok?: boolean; mcpResult?: CallToolResult; error?: string };
      try {
        payload = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "Invalid JSON body" }, 400);
      }

      const reqId = payload.req_id;
      const pending = reqId ? this.pendingAgentCalls.get(reqId) : undefined;
      if (!reqId || !pending || pending.nodeId !== cfg.id) {
        return c.json({ ok: false, error: "Unknown or expired req_id" }, 404);
      }

      clearTimeout(pending.timer);
      this.pendingAgentCalls.delete(reqId);
      pending.resolve(payload);
      return c.json({ ok: true });
    });

    return app;
  }

  async dispatch(
    nodeId: string,
    toolName: string,
    args: Record<string, unknown> = {},
  ): Promise<CallToolResult> {
    const cfg = this.nodes.get(nodeId);
    if (!cfg) {
      throw new Error(`Unknown node: ${nodeId}`);
    }
    if (cfg.type === "agent") {
      return this.dispatchAgent(cfg, toolName, args);
    }
    if (cfg.type === "http") {
      return this.httpExecutor.executeTool(cfg, toolName, args);
    }
    if (cfg.type === "ssh") {
      return this.sshExecutor.executeTool(cfg, toolName, args);
    }
    throw new Error(`Cannot dispatch remotely to node type: ${cfg.type}`);
  }

  private dispatchAgent(
    cfg: AgentNodeConfig,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    const conn = this.agentConnections.get(cfg.id);
    if (!conn) {
      return Promise.reject(new Error(`Agent node '${cfg.id}' is currently offline.`));
    }

    const reqId = `req_${crypto.randomBytes(8).toString("hex")}`;
    const timeoutMs = Math.max(
      DEFAULT_DISPATCH_TIMEOUT_MS,
      (Number(args.timeout_ms) || 30_000) + 15_000,
    );

    return new Promise<CallToolResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAgentCalls.delete(reqId);
        reject(new Error(`Timed out waiting for agent node '${cfg.id}' (${timeoutMs}ms)`));
      }, timeoutMs);

      this.pendingAgentCalls.set(reqId, {
        nodeId: cfg.id,
        timer,
        resolve: (payload) => {
          if (payload.error) {
            resolve({
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ ok: false, node: cfg.id, error: payload.error }, null, 2),
                },
              ],
            });
            return;
          }
          resolve(
            payload.mcpResult ?? {
              isError: false,
              content: [{ type: "text", text: JSON.stringify({ ok: true, node: cfg.id }) }],
            },
          );
        },
        reject,
      });

      conn.sendCall({ req_id: reqId, tool: toolName, args }).catch((err: unknown) => {
        clearTimeout(timer);
        this.pendingAgentCalls.delete(reqId);
        const msg = err instanceof Error ? err.message : String(err);
        reject(new Error(`Failed to send call to agent node '${cfg.id}': ${msg}`));
      });
    });
  }

  async probeNode(id: string): Promise<NodeProbeStatus | null> {
    const cfg = this.nodes.get(id);
    if (!cfg || (cfg.type !== "ssh" && cfg.type !== "http")) return null;
    const res =
      cfg.type === "ssh"
        ? await probeSshBanner(cfg.target, cfg.port || 22, this.probeTimeoutMs)
        : await probeHttpEndpoint(cfg.url, this.probeTimeoutMs);
    if (this.nodes.get(id) === cfg) {
      this.probeStatus.set(id, {
        ...res,
        checkedAt: new Date().toISOString(),
      });
    }
    return this.probeStatus.get(id) || null;
  }

  async probeAllRemoteNodes(): Promise<void> {
    const ids: string[] = [];
    for (const [id, cfg] of this.nodes.entries()) {
      if (cfg.type === "ssh" || cfg.type === "http") {
        ids.push(id);
      }
    }
    if (ids.length === 0) return;
    await Promise.allSettled(ids.map((id) => this.probeNode(id)));
  }

  startHealthProbes(): void {
    if (!this.enabled || this.probeTimer || !(this.probeIntervalMs > 0)) return;
    void this.probeAllRemoteNodes();
    this.probeTimer = setInterval(() => {
      void this.probeAllRemoteNodes();
    }, this.probeIntervalMs);
    this.probeTimer.unref();
  }

  stopHealthProbes(): void {
    if (this.probeTimer) {
      clearInterval(this.probeTimer);
      this.probeTimer = null;
    }
  }

  async cleanupAll(): Promise<void> {
    this.stopHealthProbes();
    for (const conn of this.agentConnections.values()) {
      conn.close();
    }
    this.agentConnections.clear();
    for (const pending of this.pendingAgentCalls.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Hub shutting down"));
    }
    this.pendingAgentCalls.clear();
    await this.httpExecutor.closeAll();
  }
}
