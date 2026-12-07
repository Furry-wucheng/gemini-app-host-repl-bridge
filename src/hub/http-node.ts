import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { HttpNodeConfig } from "./config.js";

interface HttpClientEntry {
  url: string;
  token?: string;
  client: Client;
  transport: StreamableHTTPClientTransport;
}

export class HttpNodeExecutor {
  private readonly clients = new Map<string, HttpClientEntry>();

  private async getClient(cfg: HttpNodeConfig): Promise<Client> {
    const existing = this.clients.get(cfg.id);
    if (existing && existing.url === cfg.url && existing.token === cfg.token) {
      return existing.client;
    }
    if (existing) {
      await this.closeNode(cfg.id);
    }

    const headers: Record<string, string> = {};
    if (cfg.token) {
      headers.Authorization = `Bearer ${cfg.token}`;
    }
    const transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
      requestInit: { headers },
    });
    const client = new Client({ name: "host-repl-hub", version: "1.0.0" }, { capabilities: {} });
    await client.connect(transport);
    this.clients.set(cfg.id, { url: cfg.url, token: cfg.token, client, transport });
    return client;
  }

  async executeTool(
    cfg: HttpNodeConfig,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    try {
      const client = await this.getClient(cfg);
      return (await client.callTool({ name: toolName, arguments: args })) as CallToolResult;
    } catch (firstErr) {
      // Retry once with a fresh MCP session in case the upstream restarted or expired the session
      await this.closeNode(cfg.id);
      try {
        const client = await this.getClient(cfg);
        return (await client.callTool({ name: toolName, arguments: args })) as CallToolResult;
      } catch {
        throw firstErr;
      }
    }
  }

  async closeNode(nodeId: string): Promise<void> {
    const entry = this.clients.get(nodeId);
    if (!entry) return;
    this.clients.delete(nodeId);
    try {
      await entry.client.close();
    } catch {
      // ignore
    }
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled(Array.from(this.clients.keys()).map((id) => this.closeNode(id)));
  }
}
