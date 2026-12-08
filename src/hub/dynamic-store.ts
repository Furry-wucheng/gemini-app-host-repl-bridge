import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_AGENT_CAPABILITIES,
  type DynamicNodeRecord,
  isValidNodeId,
  type NodeStatus,
} from "./enroll-core.js";
import type { AgentMetadata } from "./registry.js";

export interface DynamicNodeStoreData {
  version: 1;
  default_node: string | null;
  nodes: DynamicNodeRecord[];
  node_info_cache: Record<string, AgentMetadata>;
}

function emptyStoreData(): DynamicNodeStoreData {
  return {
    version: 1,
    default_node: null,
    nodes: [],
    node_info_cache: {},
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function sanitizeRecord(raw: unknown): DynamicNodeRecord | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim().toLowerCase() : "";
  if (!isValidNodeId(id)) return null;
  const tokenHash = typeof raw.token_hash === "string" ? raw.token_hash.trim() : "";
  if (!tokenHash) return null;
  const status: NodeStatus = raw.status === "pending" ? "pending" : "active";
  const description = typeof raw.description === "string" ? raw.description : "";
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : [];
  const rawCaps = Array.isArray(raw.capabilities)
    ? raw.capabilities.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
    : [];
  const capabilities = rawCaps.length > 0 ? rawCaps : [...DEFAULT_AGENT_CAPABILITIES];
  const createdAt =
    typeof raw.created_at === "number" && Number.isFinite(raw.created_at)
      ? raw.created_at
      : Date.now();
  const updatedAt =
    typeof raw.updated_at === "number" && Number.isFinite(raw.updated_at)
      ? raw.updated_at
      : createdAt;

  return {
    id,
    type: "agent",
    status,
    token_hash: tokenHash,
    description,
    tags,
    capabilities,
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

/**
 * Atomic 0600 JSON store for dynamically enrolled nodes, persisted default node,
 * and offline agent metadata cache on the Node.js Hub.
 */
export class DynamicNodeStore {
  public readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  load(): DynamicNodeStoreData {
    if (!fs.existsSync(this.filePath)) {
      return emptyStoreData();
    }
    let parsed: unknown;
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      parsed = JSON.parse(raw);
    } catch {
      return emptyStoreData();
    }
    if (!isPlainObject(parsed)) {
      return emptyStoreData();
    }

    const defaultNode =
      typeof parsed.default_node === "string" && parsed.default_node.trim()
        ? parsed.default_node.trim()
        : null;

    const nodes: DynamicNodeRecord[] = [];
    const seen = new Set<string>();
    if (Array.isArray(parsed.nodes)) {
      for (const item of parsed.nodes) {
        const rec = sanitizeRecord(item);
        if (!rec || seen.has(rec.id)) continue;
        seen.add(rec.id);
        nodes.push(rec);
      }
    }

    const nodeInfoCache: Record<string, AgentMetadata> = {};
    if (isPlainObject(parsed.node_info_cache)) {
      for (const [k, v] of Object.entries(parsed.node_info_cache)) {
        if (isPlainObject(v)) {
          nodeInfoCache[k] = v as AgentMetadata;
        }
      }
    }

    return {
      version: 1,
      default_node: defaultNode,
      nodes,
      node_info_cache: nodeInfoCache,
    };
  }

  save(data: DynamicNodeStoreData): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${this.filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    const serialized = `${JSON.stringify(data, null, 2)}\n`;
    try {
      fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
      try {
        fs.chmodSync(tmpPath, 0o600);
      } catch {
        // ignore on platforms without POSIX chmod
      }
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }
}
