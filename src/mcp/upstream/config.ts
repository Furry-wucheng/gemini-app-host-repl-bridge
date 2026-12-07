import fs from "node:fs";
import { z } from "zod";

const StdioServerConfigSchema = z.object({
  type: z.literal("stdio").optional(),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string()).optional(),
  cwd: z.string().optional(),
  disabled: z.boolean().optional(),
  idleTimeoutMs: z.number().int().nonnegative().optional(),
});

const HttpServerConfigSchema = z.object({
  type: z.enum(["http", "streamable-http"]).optional(),
  url: z.string().url(),
  headers: z.record(z.string()).optional(),
  auth: z.enum(["none", "oauth"]).optional(),
  oauth: z
    .object({
      scope: z.string().optional(),
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
    })
    .optional(),
  disabled: z.boolean().optional(),
  idleTimeoutMs: z.number().int().nonnegative().optional(),
});

const UpstreamServerEntrySchema = z.union([StdioServerConfigSchema, HttpServerConfigSchema]);

const UpstreamConfigFileSchema = z.object({
  mcpServers: z.record(UpstreamServerEntrySchema).default({}),
});

export type StdioUpstreamConfig = z.infer<typeof StdioServerConfigSchema> & {
  transport: "stdio";
};

export type HttpUpstreamConfig = z.infer<typeof HttpServerConfigSchema> & {
  transport: "http";
};

export type UpstreamServerConfig = StdioUpstreamConfig | HttpUpstreamConfig;

function interpolateEnv(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, key: string) => {
    const resolved = env[key];
    return resolved !== undefined ? resolved : match;
  });
}

function interpolateRecord(
  record: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv,
): Record<string, string> | undefined {
  if (!record) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = interpolateEnv(v, env);
  }
  return out;
}

export function loadUpstreamServersConfig(
  configPath: string,
  env: NodeJS.ProcessEnv = process.env,
): Map<string, UpstreamServerConfig> {
  const result = new Map<string, UpstreamServerConfig>();
  if (!configPath || !fs.existsSync(configPath)) {
    return result;
  }

  const raw = fs.readFileSync(configPath, "utf8").trim();
  if (!raw) {
    return result;
  }

  const parsed = UpstreamConfigFileSchema.parse(JSON.parse(raw));
  for (const [name, entry] of Object.entries(parsed.mcpServers)) {
    if (entry.disabled) continue;
    if ("command" in entry) {
      result.set(name, {
        ...entry,
        transport: "stdio",
        env: interpolateRecord(entry.env, env),
      });
    } else {
      result.set(name, {
        ...entry,
        transport: "http",
        headers: interpolateRecord(entry.headers, env),
      });
    }
  }
  return result;
}
