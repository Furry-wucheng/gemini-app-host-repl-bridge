import os from "node:os";
import path from "node:path";
import { z } from "zod";

const positiveInt = (fallback: number) =>
  z.preprocess(
    (v) => (v === undefined || v === "" ? fallback : Number(v)),
    z.number().int().positive().catch(fallback),
  );

const EnvSchema = z.object({
  HOST_REPL_PORT: positiveInt(18766),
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
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.parse(env);
  const home = os.homedir();
  const stateDir = parsed.HOST_REPL_DIR || path.join(home, ".local", "share", "host-repl-mcp");
  const port = parsed.HOST_REPL_PORT;

  return {
    host: "127.0.0.1",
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
  };
}
