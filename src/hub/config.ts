import fs from "node:fs";
import os from "node:os";
import { z } from "zod";

const LocalNodeSchema = z.object({
  id: z.string().trim().min(1).default("local"),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
});

const BaseRemoteNodeSchema = z.object({
  id: z.string().trim().min(1),
  description: z.string().default(""),
  tags: z.array(z.string()).default([]),
  capabilities: z.array(z.string()).optional(),
});

const AgentNodeSchema = BaseRemoteNodeSchema.extend({
  type: z.literal("agent"),
  token: z.string().min(1),
});

const HttpNodeSchema = BaseRemoteNodeSchema.extend({
  type: z.literal("http"),
  url: z.string().url(),
  token: z.string().optional(),
});

const SshNodeSchema = BaseRemoteNodeSchema.extend({
  type: z.literal("ssh"),
  target: z.string().trim().min(1),
  port: z.number().int().positive().default(22),
  identity_file: z.string().optional(),
  strict_host_key_checking: z.boolean().optional(),
  ssh_options: z.array(z.string()).optional(),
  default_cwd: z.string().optional(),
});

const RemoteNodeSchema = z.discriminatedUnion("type", [
  AgentNodeSchema,
  HttpNodeSchema,
  SshNodeSchema,
]);

const NodesFileSchema = z.object({
  default_node: z.string().trim().min(1).optional(),
  local_node: z.union([z.literal(false), LocalNodeSchema]).optional(),
  nodes: z.array(RemoteNodeSchema).default([]),
});

export interface LocalNodeConfig {
  id: string;
  type: "local";
  description: string;
  tags: string[];
  enabled: boolean;
}

export type AgentNodeConfig = z.infer<typeof AgentNodeSchema>;
export type HttpNodeConfig = z.infer<typeof HttpNodeSchema>;
export type SshNodeConfig = z.infer<typeof SshNodeSchema>;
export type RemoteNodeConfig = AgentNodeConfig | HttpNodeConfig | SshNodeConfig;
export type NodeConfig = LocalNodeConfig | RemoteNodeConfig;

export interface ParsedNodesConfig {
  nodes: Map<string, NodeConfig>;
  localNodeId: string | null;
  defaultNodeId: string | null;
}

export function buildLocalNodeConfig(cfg: Partial<LocalNodeConfig> = {}): LocalNodeConfig {
  const id = String(cfg.id || "local").trim();
  return {
    id,
    type: "local",
    description: cfg.description || `Local host (${os.hostname()})`,
    tags: Array.isArray(cfg.tags) ? cfg.tags : ["local", process.platform],
    enabled: cfg.enabled !== false,
  };
}

export function parseNodesConfigFile(configPath: string): ParsedNodesConfig {
  const raw = fs.readFileSync(configPath, "utf8");
  const parsed = NodesFileSchema.parse(JSON.parse(raw));

  const nodes = new Map<string, NodeConfig>();
  let localNodeId: string | null = null;

  if (parsed.local_node !== false) {
    const localCfg = buildLocalNodeConfig(
      typeof parsed.local_node === "object" ? parsed.local_node : {},
    );
    localNodeId = localCfg.id;
    nodes.set(localCfg.id, localCfg);
  }

  for (const entry of parsed.nodes) {
    nodes.set(entry.id, entry);
  }

  let defaultNodeId: string | null = null;
  if (parsed.default_node) {
    if (!nodes.has(parsed.default_node)) {
      throw new Error(`default_node '${parsed.default_node}' is not defined in ${configPath}`);
    }
    defaultNodeId = parsed.default_node;
  } else if (localNodeId) {
    defaultNodeId = localNodeId;
  } else {
    defaultNodeId = nodes.keys().next().value ?? null;
  }

  return { nodes, localNodeId, defaultNodeId };
}
