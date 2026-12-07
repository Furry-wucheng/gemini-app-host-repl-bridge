import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  buildCachedTools,
  type CachedToolDef,
  formatToolSignature,
  sanitizeIdentifier,
  ToolCatalogCache,
} from "./cache.js";
import {
  type HttpUpstreamConfig,
  loadUpstreamServersConfig,
  type UpstreamServerConfig,
} from "./config.js";
import {
  decodeServerNameFromState,
  FileOAuthClientProvider,
  OAuthAuthorizationRequiredError,
} from "./oauth.js";

export interface CallToolOptions {
  throwOnError?: boolean;
  raw?: boolean;
}

export interface SearchOptions {
  server?: string;
  connectUncached?: boolean;
  limit?: number;
}

export interface AuthOptions {
  openBrowser?: boolean;
}

export interface UpstreamServerStatus {
  name: string;
  js_name: string;
  transport: "stdio" | "http";
  state: "disconnected" | "connecting" | "connected";
  cached_tools: number;
  oauth: boolean;
  authorized: boolean | null;
  auth_url: string | null;
  last_error: string | null;
}

interface ActiveConnection {
  client: Client;
  transport: Transport;
  idleTimer: NodeJS.Timeout | null;
}

export interface UpstreamMcpManagerOptions {
  stateDir: string;
  configPath: string;
  callbackBaseUrl: string;
}

function extractTextBlocks(content: CallToolResult["content"]): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

function attachRawMetadata(value: unknown, raw: CallToolResult): unknown {
  if (value !== null && typeof value === "object") {
    try {
      Object.defineProperty(value, "$raw", {
        value: raw,
        enumerable: false,
        configurable: true,
        writable: false,
      });
    } catch {
      // Ignore frozen objects
    }
  }
  return value;
}

export interface SavedUpstreamImage {
  path: string;
  mimeType: string;
  bytes: number;
}

function extensionForMimeType(mimeType: string): string {
  switch (mimeType.toLowerCase().split(";")[0]?.trim()) {
    case "image/jpeg":
    case "image/jpg":
      return ".jpg";
    case "image/webp":
      return ".webp";
    case "image/gif":
      return ".gif";
    case "image/bmp":
      return ".bmp";
    case "image/svg+xml":
      return ".svg";
    default:
      return ".png";
  }
}

export function unwrapToolResult(
  result: CallToolResult,
  options: CallToolOptions = {},
  imageDir?: string,
): unknown {
  const { throwOnError = true, raw = false } = options;

  if (result.isError && throwOnError) {
    const text = extractTextBlocks(result.content).trim();
    const message =
      text || JSON.stringify(result.structuredContent ?? result.content ?? "MCP tool error");
    throw new Error(message);
  }

  if (raw) {
    return result;
  }

  if (result.structuredContent !== undefined) {
    return attachRawMetadata(result.structuredContent, result);
  }

  const content = Array.isArray(result.content) ? result.content : [];
  if (content.length === 1 && content[0]?.type === "text") {
    const text = content[0].text;
    const trimmed = text.trim();
    if (trimmed) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return attachRawMetadata(parsed, result);
      } catch {
        return text;
      }
    }
    return text;
  }

  const hasNonText = content.some((b) => b.type !== "text");
  const joinedText = extractTextBlocks(content);
  if (!hasNonText) {
    return joinedText;
  }

  const savedImages: SavedUpstreamImage[] = [];
  const sanitizedContent = content.map((block) => {
    if (
      block.type === "image" &&
      "data" in block &&
      typeof block.data === "string" &&
      "mimeType" in block &&
      typeof block.mimeType === "string" &&
      imageDir
    ) {
      fs.mkdirSync(imageDir, { recursive: true });
      const buf = Buffer.from(block.data, "base64");
      const filename = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${extensionForMimeType(block.mimeType)}`;
      const filePath = path.join(imageDir, filename);
      fs.writeFileSync(filePath, buf);
      const saved: SavedUpstreamImage = {
        path: filePath,
        mimeType: block.mimeType,
        bytes: buf.length,
      };
      savedImages.push(saved);
      return { type: "image", ...saved };
    }
    return block;
  });

  if (savedImages.length > 0) {
    return attachRawMetadata(
      { text: joinedText, images: savedImages, content: sanitizedContent },
      result,
    );
  }

  return attachRawMetadata({ text: joinedText, content }, result);
}

function isReconnectableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if (err instanceof OAuthAuthorizationRequiredError) return false;

  const message = err instanceof Error ? err.message : String(err);
  const code = "code" in err ? (err as { code?: unknown }).code : undefined;

  if (code === -32000 || code === -32001) return true;
  if (code === "EPIPE" || code === "ECONNRESET" || code === "ERR_STREAM_DESTROYED") return true;
  if (
    /not connected|connection closed|transport closed|session not found|404|EPIPE|ECONNRESET|socket hang up/i.test(
      message,
    )
  ) {
    return true;
  }
  return false;
}

export class UpstreamMcpManager {
  private readonly stateDir: string;
  private readonly configPath: string;
  private readonly callbackBaseUrl: string;
  private readonly cache: ToolCatalogCache;

  private configs = new Map<string, UpstreamServerConfig>();
  private jsNameToServer = new Map<string, string>();
  private serverToJsName = new Map<string, string>();
  private connections = new Map<string, ActiveConnection>();
  private connecting = new Map<string, Promise<ActiveConnection>>();
  private oauthProviders = new Map<string, FileOAuthClientProvider>();
  private lastErrors = new Map<string, string>();

  constructor(options: UpstreamMcpManagerOptions) {
    this.stateDir = options.stateDir;
    this.configPath = options.configPath;
    this.callbackBaseUrl = options.callbackBaseUrl.replace(/\/+$/, "");
    this.cache = new ToolCatalogCache(options.stateDir);
    this.loadConfigs();
  }

  private loadConfigs(): void {
    this.configs = loadUpstreamServersConfig(this.configPath);
    this.jsNameToServer.clear();
    this.serverToJsName.clear();

    const usedJsNames = new Set<string>([
      "call",
      "search",
      "describe",
      "status",
      "reload",
      "auth",
      "connect",
      "disconnect",
    ]);

    for (const name of this.configs.keys()) {
      const base = sanitizeIdentifier(name);
      let jsName = base;
      let suffix = 2;
      while (usedJsNames.has(jsName)) {
        jsName = `${base}_${suffix++}`;
      }
      usedJsNames.add(jsName);
      this.jsNameToServer.set(jsName, name);
      this.serverToJsName.set(name, jsName);
    }
  }

  resolveServerName(nameOrJsName: string): string {
    if (this.configs.has(nameOrJsName)) return nameOrJsName;
    const mapped = this.jsNameToServer.get(nameOrJsName);
    if (mapped) return mapped;
    throw new Error(`Unknown upstream MCP server: "${nameOrJsName}"`);
  }

  private getOAuthProvider(serverName: string, cfg: HttpUpstreamConfig): FileOAuthClientProvider {
    let provider = this.oauthProviders.get(serverName);
    if (!provider) {
      provider = new FileOAuthClientProvider({
        serverName,
        stateDir: this.stateDir,
        redirectUrl: `${this.callbackBaseUrl}/oauth/callback`,
        scope: cfg.oauth?.scope,
        staticClientId: cfg.oauth?.clientId,
        staticClientSecret: cfg.oauth?.clientSecret,
      });
      this.oauthProviders.set(serverName, provider);
    }
    return provider;
  }

  private createTransport(serverName: string, cfg: UpstreamServerConfig): Transport {
    if (cfg.transport === "stdio") {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (typeof v === "string") env[k] = v;
      }
      if (cfg.env) {
        Object.assign(env, cfg.env);
      }
      return new StdioClientTransport({
        command: cfg.command,
        args: cfg.args,
        env,
        cwd: cfg.cwd,
        stderr: "pipe",
      });
    }

    const requestInit: RequestInit | undefined = cfg.headers ? { headers: cfg.headers } : undefined;

    const authProvider = cfg.auth === "oauth" ? this.getOAuthProvider(serverName, cfg) : undefined;
    return new StreamableHTTPClientTransport(new URL(cfg.url), {
      requestInit,
      authProvider,
    });
  }

  private dropConnection(serverName: string, expected?: ActiveConnection): void {
    const cur = this.connections.get(serverName);
    if (!cur) return;
    if (expected && cur !== expected) return;
    if (cur.idleTimer) clearTimeout(cur.idleTimer);
    this.connections.delete(serverName);
  }

  private touchIdleTimer(serverName: string, conn: ActiveConnection): void {
    if (conn.idleTimer) {
      clearTimeout(conn.idleTimer);
      conn.idleTimer = null;
    }
    const cfg = this.configs.get(serverName);
    const idleMs = cfg?.idleTimeoutMs;
    if (idleMs && idleMs > 0) {
      conn.idleTimer = setTimeout(() => {
        this.disconnect(serverName).catch(() => {});
      }, idleMs);
      conn.idleTimer.unref();
    }
  }

  async ensureConnected(serverName: string): Promise<ActiveConnection> {
    const resolved = this.resolveServerName(serverName);
    const existing = this.connections.get(resolved);
    if (existing) {
      this.touchIdleTimer(resolved, existing);
      return existing;
    }

    const inflight = this.connecting.get(resolved);
    if (inflight) return inflight;

    const cfg = this.configs.get(resolved);
    if (!cfg) {
      throw new Error(`Unknown upstream MCP server: "${resolved}"`);
    }

    const connectPromise = (async () => {
      const transport = this.createTransport(resolved, cfg);
      const client = new Client(
        { name: "gemini-mac-host-repl-bridge", version: "1.0.0" },
        { capabilities: {} },
      );

      const conn: ActiveConnection = { client, transport, idleTimer: null };

      transport.onclose = () => {
        this.dropConnection(resolved, conn);
      };
      transport.onerror = (err) => {
        this.lastErrors.set(resolved, err instanceof Error ? err.message : String(err));
      };

      try {
        await client.connect(transport);
        const listed = await client.listTools();
        const serverVersion = client.getServerVersion();
        const tools = buildCachedTools(
          listed.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema as Record<string, unknown> | undefined,
          })),
        );
        this.cache.set(resolved, {
          updatedAt: new Date().toISOString(),
          serverInfo: serverVersion
            ? { name: serverVersion.name, version: serverVersion.version }
            : undefined,
          tools,
        });
        this.lastErrors.delete(resolved);
        this.connections.set(resolved, conn);
        this.touchIdleTimer(resolved, conn);
        return conn;
      } catch (err) {
        this.lastErrors.set(resolved, err instanceof Error ? err.message : String(err));
        try {
          await client.close();
        } catch {
          // ignore close errors
        }
        throw err;
      } finally {
        this.connecting.delete(resolved);
      }
    })();

    this.connecting.set(resolved, connectPromise);
    return connectPromise;
  }

  async disconnect(serverName: string): Promise<boolean> {
    const resolved = this.configs.has(serverName)
      ? serverName
      : (this.jsNameToServer.get(serverName) ?? serverName);
    const conn = this.connections.get(resolved);
    if (!conn) return false;
    this.dropConnection(resolved, conn);
    try {
      await conn.client.close();
    } catch {
      // ignore close errors
    }
    return true;
  }

  async closeAll(): Promise<void> {
    const names = Array.from(this.connections.keys());
    await Promise.allSettled(names.map((n) => this.disconnect(n)));
  }

  async reload(): Promise<{ servers: string[]; closed: string[] }> {
    const prevConfigs = new Map(this.configs);
    this.loadConfigs();

    const closed: string[] = [];
    for (const [name, prevCfg] of prevConfigs) {
      const nextCfg = this.configs.get(name);
      if (!nextCfg || JSON.stringify(prevCfg) !== JSON.stringify(nextCfg)) {
        if (await this.disconnect(name)) {
          closed.push(name);
        }
        this.oauthProviders.delete(name);
      }
    }

    return {
      servers: Array.from(this.configs.keys()),
      closed,
    };
  }

  private resolveToolRawName(serverName: string, toolNameOrJsName: string): string {
    const catalog = this.cache.get(serverName);
    if (!catalog) return toolNameOrJsName;
    const exact = catalog.tools.find((t) => t.name === toolNameOrJsName);
    if (exact) return exact.name;
    const byJs = catalog.tools.find((t) => t.jsName === toolNameOrJsName);
    if (byJs) return byJs.name;
    return toolNameOrJsName;
  }

  async callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown> = {},
    options: CallToolOptions = {},
  ): Promise<unknown> {
    const resolvedServer = this.resolveServerName(serverName);

    const invoke = async (): Promise<CallToolResult> => {
      const conn = await this.ensureConnected(resolvedServer);
      const rawToolName = this.resolveToolRawName(resolvedServer, toolName);
      this.touchIdleTimer(resolvedServer, conn);
      const result = await conn.client.callTool({
        name: rawToolName,
        arguments: args,
      });
      return result as CallToolResult;
    };

    try {
      const result = await invoke();
      return unwrapToolResult(result, options, path.join(this.stateDir, "tmp", "images"));
    } catch (err) {
      if (!isReconnectableError(err)) {
        throw err;
      }
      await this.disconnect(resolvedServer);
      const retryResult = await invoke();
      return unwrapToolResult(retryResult, options, path.join(this.stateDir, "tmp", "images"));
    }
  }

  async search(query = "", options: SearchOptions = {}) {
    const { server: filterServer, connectUncached = true, limit = 30 } = options;
    const q = query.trim().toLowerCase();
    const targetServers = filterServer
      ? [this.resolveServerName(filterServer)]
      : Array.from(this.configs.keys());

    const warnings: Array<{ server: string; error: string }> = [];

    if (connectUncached) {
      const uncached = targetServers.filter((name) => {
        if (this.cache.get(name)) return false;
        const cfg = this.configs.get(name);
        if (cfg?.transport === "http" && cfg.auth === "oauth") {
          const provider = this.getOAuthProvider(name, cfg);
          return provider.hasTokens();
        }
        return true;
      });
      await Promise.all(
        uncached.map(async (name) => {
          try {
            await this.ensureConnected(name);
          } catch (err) {
            warnings.push({
              server: name,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }),
      );
    }

    const matches: Array<{
      server: string;
      js_server: string;
      tool: string;
      js_tool: string;
      signature: string;
      description?: string;
    }> = [];

    for (const name of targetServers) {
      const catalog = this.cache.get(name);
      if (!catalog) continue;
      const jsServer = this.serverToJsName.get(name) ?? sanitizeIdentifier(name);
      for (const tool of catalog.tools) {
        if (q) {
          const hay =
            `${name} ${jsServer} ${tool.name} ${tool.jsName} ${tool.description ?? ""}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        matches.push({
          server: name,
          js_server: jsServer,
          tool: tool.name,
          js_tool: tool.jsName,
          signature: formatToolSignature(jsServer, tool),
          ...(tool.description ? { description: tool.description } : {}),
        });
      }
    }

    return {
      total: matches.length,
      matches: matches.slice(0, limit),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  async describe(serverName: string, toolName?: string) {
    const resolved = this.resolveServerName(serverName);
    if (!this.cache.get(resolved)) {
      await this.ensureConnected(resolved);
    }
    const catalog = this.cache.get(resolved);
    if (!catalog) {
      throw new Error(`No tools cached for upstream MCP server "${resolved}"`);
    }
    const jsServer = this.serverToJsName.get(resolved) ?? sanitizeIdentifier(resolved);

    if (toolName) {
      const rawName = this.resolveToolRawName(resolved, toolName);
      const found = catalog.tools.find((t) => t.name === rawName || t.jsName === toolName);
      if (!found) {
        throw new Error(`Tool "${toolName}" not found on server "${resolved}"`);
      }
      return {
        server: resolved,
        js_server: jsServer,
        tool: found.name,
        js_tool: found.jsName,
        signature: formatToolSignature(jsServer, found),
        description: found.description ?? null,
        inputSchema: found.inputSchema ?? null,
      };
    }

    return {
      server: resolved,
      js_server: jsServer,
      updated_at: catalog.updatedAt,
      tool_count: catalog.tools.length,
      signatures: catalog.tools.map((t: CachedToolDef) => formatToolSignature(jsServer, t)),
    };
  }

  status(): UpstreamServerStatus[] {
    return Array.from(this.configs.entries()).map(([name, cfg]) => {
      const state: UpstreamServerStatus["state"] = this.connections.has(name)
        ? "connected"
        : this.connecting.has(name)
          ? "connecting"
          : "disconnected";
      const isOAuth = cfg.transport === "http" && cfg.auth === "oauth";
      const provider = isOAuth ? this.getOAuthProvider(name, cfg) : null;

      return {
        name,
        js_name: this.serverToJsName.get(name) ?? sanitizeIdentifier(name),
        transport: cfg.transport,
        state,
        cached_tools: this.cache.get(name)?.tools.length ?? 0,
        oauth: isOAuth,
        authorized: provider ? provider.hasTokens() : null,
        auth_url: provider ? (provider.getLastAuthUrl() ?? null) : null,
        last_error: this.lastErrors.get(name) ?? null,
      };
    });
  }

  async auth(serverName: string, options: AuthOptions = {}) {
    const resolved = this.resolveServerName(serverName);
    const cfg = this.configs.get(resolved);
    if (cfg?.transport !== "http" || cfg.auth !== "oauth") {
      throw new Error(`Server "${resolved}" is not configured with HTTP OAuth`);
    }

    const provider = this.getOAuthProvider(resolved, cfg);
    provider.setAutoOpenBrowser(options.openBrowser ?? true);
    try {
      await this.ensureConnected(resolved);
      return {
        server: resolved,
        authorized: true,
        authorization_url: null,
        browser_opened: false,
      };
    } catch (err) {
      if (err instanceof OAuthAuthorizationRequiredError) {
        return {
          server: resolved,
          authorized: false,
          authorization_url: err.authorizationUrl,
          browser_opened: err.browserOpened,
        };
      }
      throw err;
    } finally {
      provider.setAutoOpenBrowser(false);
    }
  }

  async handleOAuthCallback(code: string, state: string): Promise<{ serverName: string }> {
    const serverName = decodeServerNameFromState(state);
    if (!serverName) {
      throw new Error("Invalid OAuth state parameter");
    }
    const cfg = this.configs.get(serverName);
    if (cfg?.transport !== "http" || cfg.auth !== "oauth") {
      throw new Error(`Unknown OAuth server in state: "${serverName}"`);
    }
    const provider = this.getOAuthProvider(serverName, cfg);
    if (!provider.verifyAndConsumeState(state)) {
      throw new Error("OAuth state mismatch or expired");
    }

    const transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
      requestInit: cfg.headers ? { headers: cfg.headers } : undefined,
      authProvider: provider,
    });
    await transport.finishAuth(code);
    await transport.close().catch(() => {});
    this.lastErrors.delete(serverName);
    return { serverName };
  }

  createReplNamespace(): Record<string, unknown> {
    const base: Record<string, unknown> = {
      call: (
        server: string,
        tool: string,
        args?: Record<string, unknown>,
        options?: CallToolOptions,
      ) => this.callTool(server, tool, args, options),
      search: (query?: string, options?: SearchOptions) => this.search(query, options),
      describe: (server: string, tool?: string) => this.describe(server, tool),
      status: () => this.status(),
      reload: () => this.reload(),
      auth: (server: string, options?: AuthOptions) => this.auth(server, options),
      connect: async (server: string) => {
        await this.ensureConnected(server);
        return this.describe(server);
      },
      disconnect: (server: string) => this.disconnect(server),
    };

    const makeServerProxy = (serverName: string) =>
      new Proxy(Object.create(null) as Record<string, unknown>, {
        get: (_target, prop) => {
          if (typeof prop !== "string" || prop === "then") return undefined;
          return (args?: Record<string, unknown>, options?: CallToolOptions) =>
            this.callTool(serverName, prop, args, options);
        },
        ownKeys: () => {
          const catalog = this.cache.get(serverName);
          return catalog ? catalog.tools.map((t) => t.jsName) : [];
        },
        getOwnPropertyDescriptor: (_target, prop) => {
          if (typeof prop !== "string") return undefined;
          const catalog = this.cache.get(serverName);
          if (catalog?.tools.some((t) => t.jsName === prop || t.name === prop)) {
            return { enumerable: true, configurable: true };
          }
          return undefined;
        },
      });

    return new Proxy(base, {
      get: (target, prop, receiver) => {
        if (typeof prop !== "string") return Reflect.get(target, prop, receiver);
        if (Object.hasOwn(target, prop)) return target[prop];
        if (this.configs.has(prop)) return makeServerProxy(prop);
        const mapped = this.jsNameToServer.get(prop);
        if (mapped) return makeServerProxy(mapped);
        return undefined;
      },
      ownKeys: (target) => [...Object.keys(target), ...Array.from(this.serverToJsName.values())],
      getOwnPropertyDescriptor: (target, prop) => {
        if (typeof prop === "string" && Object.hasOwn(target, prop)) {
          return Object.getOwnPropertyDescriptor(target, prop);
        }
        if (typeof prop === "string" && (this.configs.has(prop) || this.jsNameToServer.has(prop))) {
          return { enumerable: true, configurable: true };
        }
        return undefined;
      },
    });
  }
}
