import fs from "node:fs";
import path from "node:path";

const JS_RESERVED_WORDS = new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

export function sanitizeIdentifier(raw: string): string {
  let cleaned = raw.replace(/[^a-zA-Z0-9_$]+/g, "_").replace(/^_+|_+$/g, "");
  if (!cleaned) cleaned = "_tool";
  if (/^[0-9]/.test(cleaned)) cleaned = `_${cleaned}`;
  if (JS_RESERVED_WORDS.has(cleaned)) cleaned = `${cleaned}_`;
  return cleaned;
}

export interface CachedToolDef {
  name: string;
  jsName: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface CachedServerCatalog {
  updatedAt: string;
  serverInfo?: { name?: string; version?: string };
  tools: CachedToolDef[];
}

export function buildCachedTools(
  rawTools: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>,
): CachedToolDef[] {
  const usedNames = new Set<string>();
  return rawTools.map((tool) => {
    const base = sanitizeIdentifier(tool.name);
    let jsName = base;
    let suffix = 2;
    while (usedNames.has(jsName)) {
      jsName = `${base}_${suffix++}`;
    }
    usedNames.add(jsName);
    return {
      name: tool.name,
      jsName,
      description: tool.description,
      inputSchema: tool.inputSchema,
    };
  });
}

function schemaToTsType(schema: unknown, depth = 0): string {
  if (!schema || typeof schema !== "object" || depth > 4) return "unknown";
  const s = schema as Record<string, unknown>;

  if (Array.isArray(s.enum) && s.enum.length > 0) {
    return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  }
  if (s.const !== undefined) {
    return JSON.stringify(s.const);
  }
  if (Array.isArray(s.anyOf) && s.anyOf.length > 0) {
    return s.anyOf.map((sub) => schemaToTsType(sub, depth + 1)).join(" | ");
  }
  if (Array.isArray(s.oneOf) && s.oneOf.length > 0) {
    return s.oneOf.map((sub) => schemaToTsType(sub, depth + 1)).join(" | ");
  }

  const typeVal = s.type;
  if (Array.isArray(typeVal)) {
    return typeVal.map((t) => schemaToTsType({ ...s, type: t }, depth + 1)).join(" | ");
  }

  switch (typeVal) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return `Array<${schemaToTsType(s.items, depth + 1)}>`;
    case "object": {
      const props = s.properties as Record<string, unknown> | undefined;
      if (!props || Object.keys(props).length === 0) {
        if (s.additionalProperties && typeof s.additionalProperties === "object") {
          return `Record<string, ${schemaToTsType(s.additionalProperties, depth + 1)}>`;
        }
        return "Record<string, unknown>";
      }
      const req = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
      const fields = Object.entries(props).map(([k, v]) => {
        const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
        const opt = req.has(k) ? "" : "?";
        return `${key}${opt}: ${schemaToTsType(v, depth + 1)}`;
      });
      return `{ ${fields.join("; ")} }`;
    }
    default:
      return "unknown";
  }
}

export function formatToolSignature(serverJsName: string, tool: CachedToolDef): string {
  const schema = tool.inputSchema;
  const props = schema?.properties as Record<string, unknown> | undefined;
  const hasArgs = props && Object.keys(props).length > 0;
  const argsType = hasArgs ? schemaToTsType(schema) : "{}";
  const opt = hasArgs && Array.isArray(schema?.required) && schema.required.length > 0 ? "" : "?";
  const desc = tool.description
    ? ` // ${tool.description.replace(/\s+/g, " ").trim().slice(0, 140)}`
    : "";
  return `mcp.${serverJsName}.${tool.jsName}(args${opt}: ${argsType}): Promise<unknown>${desc}`;
}

export class ToolCatalogCache {
  private readonly cachePath: string | null;
  private catalogs = new Map<string, CachedServerCatalog>();

  constructor(stateDir: string | null | undefined) {
    this.cachePath = stateDir ? path.join(stateDir, "cache", "tools.json") : null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.cachePath || !fs.existsSync(this.cachePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.cachePath, "utf8")) as Record<
        string,
        CachedServerCatalog
      >;
      if (parsed && typeof parsed === "object") {
        for (const [server, catalog] of Object.entries(parsed)) {
          if (catalog && Array.isArray(catalog.tools)) {
            this.catalogs.set(server, catalog);
          }
        }
      }
    } catch {
      // Ignore corrupt cache file
    }
  }

  private saveToDisk(): void {
    if (!this.cachePath) return;
    try {
      fs.mkdirSync(path.dirname(this.cachePath), { recursive: true, mode: 0o700 });
      const data: Record<string, CachedServerCatalog> = {};
      for (const [server, catalog] of this.catalogs) {
        data[server] = catalog;
      }
      fs.writeFileSync(this.cachePath, `${JSON.stringify(data, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
    } catch {
      // Non-fatal cache write error
    }
  }

  get(serverName: string): CachedServerCatalog | undefined {
    return this.catalogs.get(serverName);
  }

  set(serverName: string, catalog: CachedServerCatalog): void {
    this.catalogs.set(serverName, catalog);
    this.saveToDisk();
  }

  delete(serverName: string): void {
    if (this.catalogs.delete(serverName)) {
      this.saveToDisk();
    }
  }
}
