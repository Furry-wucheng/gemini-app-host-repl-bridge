import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { parseAutoApproveFlag, parseMaxDynamicNodes } from "../hub/enroll-core.js";

const positiveInt = (fallback: number) =>
  z.preprocess(
    (v) => (v === undefined || v === "" ? fallback : Number(v)),
    z.number().int().positive().catch(fallback),
  );

const nonNegativeInt = (fallback: number) =>
  z.preprocess(
    (v) => (v === undefined || v === "" ? fallback : Number(v)),
    z.number().int().nonnegative().catch(fallback),
  );

const EnvSchema = z.object({
  HOST_REPL_HOST: z.string().optional(),
  HOST_REPL_PORT: positiveInt(18766),
  HOST_REPL_PUBLIC_URL: z.string().optional(),
  HOST_REPL_OAUTH_ENABLED: z.string().optional(),
  HOST_REPL_OAUTH_PASSWORD: z.string().optional(),
  HOST_REPL_OAUTH_TOKEN_TTL: positiveInt(3600),
  HOST_REPL_OAUTH_REFRESH_TTL: positiveInt(30 * 24 * 3600),
  HOST_REPL_OAUTH_CLIENT_ID: z.string().optional(),
  HOST_REPL_OAUTH_CLIENT_SECRET: z.string().optional(),
  HOST_REPL_OAUTH_REDIRECT_URIS: z.string().optional(),
  HOST_REPL_OAUTH_CLIENT_NAME: z.string().optional(),
  HOST_REPL_IDP_PROVIDER: z.enum(["oidc", "github", "google"]).optional(),
  HOST_REPL_IDP_NAME: z.string().optional(),
  HOST_REPL_IDP_ISSUER: z.string().optional(),
  HOST_REPL_IDP_AUTH_URL: z.string().optional(),
  HOST_REPL_IDP_TOKEN_URL: z.string().optional(),
  HOST_REPL_IDP_USERINFO_URL: z.string().optional(),
  HOST_REPL_IDP_CLIENT_ID: z.string().optional(),
  HOST_REPL_IDP_CLIENT_SECRET: z.string().optional(),
  HOST_REPL_IDP_SCOPES: z.string().optional(),
  HOST_REPL_IDP_ALLOWED_EMAILS: z.string().optional(),
  HOST_REPL_IDP_ALLOWED_USERS: z.string().optional(),
  HOST_REPL_NODES_CONFIG: z.string().optional(),
  HOST_REPL_HUB_MODE: z.string().optional(),
  HOST_REPL_LOCAL_NODE_ID: z.string().optional(),
  HOST_REPL_LOCAL_NODE_DESC: z.string().optional(),
  HOST_REPL_PROBE_INTERVAL_MS: nonNegativeInt(30_000),
  HOST_REPL_PROBE_TIMEOUT_MS: positiveInt(4_000),
  HOST_REPL_ENROLL_TOKEN: z.string().optional(),
  HOST_REPL_ENROLL_AUTO_APPROVE: z.string().optional(),
  HOST_REPL_MAX_DYNAMIC_NODES: z.string().optional(),
  HOST_REPL_DYNAMIC_NODES_FILE: z.string().optional(),
  HOST_REPL_DIR: z.string().optional(),
  HOST_REPL_MCP_CONFIG: z.string().optional(),
  HOST_REPL_URL: z.string().optional(),
  HOST_REPL_SHELL: z.string().optional(),
  SHELL: z.string().optional(),
  HOST_REPL_DEFAULT_CWD: z.string().optional(),
  HOST_REPL_DEFAULT_TIMEOUT_MS: positiveInt(30_000),
  HOST_REPL_JS_TIMEOUT_MS: positiveInt(30_000),
  HOST_REPL_MAX_TIMEOUT_MS: positiveInt(600_000),
  HOST_REPL_MAX_OUTPUT_BYTES: positiveInt(65_536),
  HOST_REPL_BG_BUFFER_BYTES: positiveInt(262_144),
  HOST_REPL_SHELL_ENV_TIMEOUT_MS: positiveInt(10_000),
  HOST_REPL_INHERIT_SHELL_ENV: z.string().optional(),
  HOST_REPL_AUDIT: z.string().optional(),
});

export interface AppConfig {
  host: string;
  port: number;
  stateDir: string;
  tokenPath: string;
  mcpConfigPath: string;
  bridgeUrl: string;
  defaultShell: string;
  defaultCwd: string;
  defaultTimeoutMs: number;
  jsTimeoutMs: number;
  maxTimeoutMs: number;
  maxOutputBytes: number;
  bgBufferMaxBytes: number;
  shellEnvTimeoutMs: number;
  inheritShellEnv: boolean;
  auditEnabled: boolean;
  publicUrl?: string;
  oauthServer: {
    enabled: boolean;
    password?: string;
    accessTokenTtlSec: number;
    refreshTokenTtlSec: number;
    staticClient?: {
      clientId: string;
      clientSecret?: string;
      clientName?: string;
      redirectUris: string[];
    };
  };
  idp: {
    provider?: "oidc" | "github" | "google";
    name?: string;
    issuer?: string;
    authorizationUrl?: string;
    tokenUrl?: string;
    userinfoUrl?: string;
    clientId?: string;
    clientSecret?: string;
    scopes?: string;
    allowedEmails: string[];
    allowedUsers: string[];
  };
  hub: {
    nodesConfigPath?: string;
    hubMode: boolean;
    localNodeId?: string;
    localNodeDesc?: string;
    probeIntervalMs: number;
    probeTimeoutMs: number;
    enrollToken?: string;
    enrollAutoApprove: boolean;
    maxDynamicNodes: number;
    dynamicNodesPath: string;
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.parse(env);
  const home = os.homedir();
  const stateDir = parsed.HOST_REPL_DIR || path.join(home, ".local", "share", "host-repl-mcp");
  const port = parsed.HOST_REPL_PORT;

  return {
    host: parsed.HOST_REPL_HOST || "127.0.0.1",
    port,
    stateDir,
    tokenPath: path.join(stateDir, "token"),
    mcpConfigPath: parsed.HOST_REPL_MCP_CONFIG || path.join(stateDir, "mcp-servers.json"),
    bridgeUrl: parsed.HOST_REPL_URL || `http://127.0.0.1:${port}/mcp`,
    defaultShell:
      parsed.HOST_REPL_SHELL ||
      parsed.SHELL ||
      (process.platform === "win32" ? "powershell.exe" : "/bin/zsh"),
    defaultCwd: parsed.HOST_REPL_DEFAULT_CWD || home,
    defaultTimeoutMs: parsed.HOST_REPL_DEFAULT_TIMEOUT_MS,
    jsTimeoutMs: parsed.HOST_REPL_JS_TIMEOUT_MS,
    maxTimeoutMs: parsed.HOST_REPL_MAX_TIMEOUT_MS,
    maxOutputBytes: parsed.HOST_REPL_MAX_OUTPUT_BYTES,
    bgBufferMaxBytes: parsed.HOST_REPL_BG_BUFFER_BYTES,
    shellEnvTimeoutMs: parsed.HOST_REPL_SHELL_ENV_TIMEOUT_MS,
    inheritShellEnv: parsed.HOST_REPL_INHERIT_SHELL_ENV !== "0",
    auditEnabled: parsed.HOST_REPL_AUDIT !== "0",
    publicUrl: parsed.HOST_REPL_PUBLIC_URL?.trim() || undefined,
    oauthServer: {
      enabled: parsed.HOST_REPL_OAUTH_ENABLED === "1" || parsed.HOST_REPL_OAUTH_ENABLED === "true",
      password: parsed.HOST_REPL_OAUTH_PASSWORD?.trim() || undefined,
      accessTokenTtlSec: parsed.HOST_REPL_OAUTH_TOKEN_TTL,
      refreshTokenTtlSec: parsed.HOST_REPL_OAUTH_REFRESH_TTL,
      staticClient:
        parsed.HOST_REPL_OAUTH_CLIENT_ID?.trim() && parsed.HOST_REPL_OAUTH_REDIRECT_URIS?.trim()
          ? {
              clientId: parsed.HOST_REPL_OAUTH_CLIENT_ID.trim(),
              clientSecret: parsed.HOST_REPL_OAUTH_CLIENT_SECRET?.trim() || undefined,
              clientName: parsed.HOST_REPL_OAUTH_CLIENT_NAME?.trim() || undefined,
              redirectUris: parsed.HOST_REPL_OAUTH_REDIRECT_URIS.split(",")
                .map((u) => u.trim())
                .filter(Boolean),
            }
          : undefined,
    },
    idp: {
      provider: parsed.HOST_REPL_IDP_PROVIDER,
      name: parsed.HOST_REPL_IDP_NAME?.trim() || undefined,
      issuer: parsed.HOST_REPL_IDP_ISSUER?.trim() || undefined,
      authorizationUrl: parsed.HOST_REPL_IDP_AUTH_URL?.trim() || undefined,
      tokenUrl: parsed.HOST_REPL_IDP_TOKEN_URL?.trim() || undefined,
      userinfoUrl: parsed.HOST_REPL_IDP_USERINFO_URL?.trim() || undefined,
      clientId: parsed.HOST_REPL_IDP_CLIENT_ID?.trim() || undefined,
      clientSecret: parsed.HOST_REPL_IDP_CLIENT_SECRET?.trim() || undefined,
      scopes: parsed.HOST_REPL_IDP_SCOPES?.trim() || undefined,
      allowedEmails: (parsed.HOST_REPL_IDP_ALLOWED_EMAILS || "")
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
      allowedUsers: (parsed.HOST_REPL_IDP_ALLOWED_USERS || "")
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
    },
    hub: {
      nodesConfigPath: parsed.HOST_REPL_NODES_CONFIG?.trim() || undefined,
      hubMode: parsed.HOST_REPL_HUB_MODE === "1" || parsed.HOST_REPL_HUB_MODE === "true",
      localNodeId: parsed.HOST_REPL_LOCAL_NODE_ID?.trim() || undefined,
      localNodeDesc: parsed.HOST_REPL_LOCAL_NODE_DESC?.trim() || undefined,
      probeIntervalMs: parsed.HOST_REPL_PROBE_INTERVAL_MS,
      probeTimeoutMs: parsed.HOST_REPL_PROBE_TIMEOUT_MS,
      enrollToken: parsed.HOST_REPL_ENROLL_TOKEN?.trim() || undefined,
      enrollAutoApprove: parseAutoApproveFlag(parsed.HOST_REPL_ENROLL_AUTO_APPROVE),
      maxDynamicNodes: parseMaxDynamicNodes(parsed.HOST_REPL_MAX_DYNAMIC_NODES),
      dynamicNodesPath:
        parsed.HOST_REPL_DYNAMIC_NODES_FILE?.trim() || path.join(stateDir, "dynamic-nodes.json"),
    },
  };
}
