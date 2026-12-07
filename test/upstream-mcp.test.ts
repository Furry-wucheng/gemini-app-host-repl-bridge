import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildCachedTools,
  formatToolSignature,
  sanitizeIdentifier,
} from "../src/mcp/upstream/cache.js";
import { UpstreamMcpManager, unwrapToolResult } from "../src/mcp/upstream/manager.js";
import {
  decodeServerNameFromState,
  FileOAuthClientProvider,
  OAuthAuthorizationRequiredError,
} from "../src/mcp/upstream/oauth.js";
import { JsReplRuntime } from "../src/runtime/js-repl.js";

describe("upstream MCP helpers", () => {
  it("sanitizes identifiers and formats compact TS signatures", () => {
    expect(sanitizeIdentifier("list-pull.requests")).toBe("list_pull_requests");
    expect(sanitizeIdentifier("3d-render")).toBe("_3d_render");
    expect(sanitizeIdentifier("delete")).toBe("delete_");

    const tools = buildCachedTools([
      {
        name: "add-numbers",
        description: "Add two numbers together",
        inputSchema: {
          type: "object",
          properties: {
            a: { type: "number" },
            b: { type: "number" },
            label: { type: "string" },
          },
          required: ["a", "b"],
        },
      },
    ]);
    const tool = tools[0];
    if (!tool) throw new Error("Expected tool");
    expect(tool.jsName).toBe("add_numbers");
    const sig = formatToolSignature("demo", tool);
    expect(sig).toContain(
      "mcp.demo.add_numbers(args: { a: number; b: number; label?: string }): Promise<unknown>",
    );
  });

  it("unwraps structuredContent, JSON text, plain text, and throws on isError", () => {
    const structured = unwrapToolResult({
      content: [{ type: "text", text: "ignored" }],
      structuredContent: { sum: 42 },
    }) as { sum: number; $raw?: unknown };
    expect(structured.sum).toBe(42);
    expect(structured.$raw).toBeDefined();
    expect(Object.keys(structured)).toEqual(["sum"]);

    const parsedJson = unwrapToolResult({
      content: [{ type: "text", text: '{"items":[1,2,3]}' }],
    }) as { items: number[]; $raw?: unknown };
    expect(parsedJson.items).toEqual([1, 2, 3]);
    expect(parsedJson.$raw).toBeDefined();

    const plain = unwrapToolResult({
      content: [{ type: "text", text: "hello world" }],
    });
    expect(plain).toBe("hello world");

    expect(() =>
      unwrapToolResult({
        isError: true,
        content: [{ type: "text", text: "boom" }],
      }),
    ).toThrow("boom");

    const rawErr = unwrapToolResult(
      { isError: true, content: [{ type: "text", text: "boom" }] },
      { throwOnError: false, raw: true },
    ) as { isError?: boolean };
    expect(rawErr.isError).toBe(true);
  });

  it("persists OAuth provider state with state verification and throws auth required", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-oauth-"));
    try {
      const provider = new FileOAuthClientProvider({
        serverName: "my-linear",
        stateDir: tmpDir,
        redirectUrl: "http://127.0.0.1:18766/oauth/callback",
      });

      const st = provider.state();
      expect(decodeServerNameFromState(st)).toBe("my-linear");
      expect(provider.verifyAndConsumeState("wrong-state")).toBe(false);
      expect(provider.verifyAndConsumeState(st)).toBe(true);
      expect(provider.verifyAndConsumeState(st)).toBe(false);

      expect(() =>
        provider.redirectToAuthorization(new URL("https://auth.example.com/authorize")),
      ).toThrow(OAuthAuthorizationRequiredError);
      expect(provider.getLastAuthUrl()).toBe("https://auth.example.com/authorize");

      provider.saveTokens({ access_token: "tok_123", token_type: "Bearer" });
      expect(provider.hasTokens()).toBe(true);
      expect(provider.tokens()?.access_token).toBe("tok_123");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("upstream MCP integration inside JsReplRuntime", () => {
  let stateDir: string;
  let fixturePath: string;
  let configPath: string;
  let manager: UpstreamMcpManager;
  let repl: JsReplRuntime;

  beforeAll(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-upstream-"));
    fixturePath = path.join(stateDir, "mock-mcp.mjs");
    configPath = path.join(stateDir, "mcp-servers.json");

    const sdkBase = path.resolve("node_modules/@modelcontextprotocol/sdk/dist/esm");
    const zodPath = path.resolve("node_modules/zod/index.js");

    // Tiny real MCP stdio server fixture
    const mockServerCode = `
import { McpServer } from "${sdkBase}/server/mcp.js";
import { StdioServerTransport } from "${sdkBase}/server/stdio.js";
import { z } from "${zodPath}";

const server = new McpServer({ name: "mock-upstream", version: "1.0.0" });

server.registerTool(
  "add-numbers",
  {
    description: "Add two numbers and return JSON",
    inputSchema: { a: z.number(), b: z.number() },
  },
  async ({ a, b }) => ({
    content: [{ type: "text", text: JSON.stringify({ sum: a + b, pid: process.pid }) }],
  }),
);

server.registerTool(
  "fail-always",
  {
    description: "Always returns an MCP error",
    inputSchema: {},
  },
  async () => ({
    isError: true,
    content: [{ type: "text", text: "intentional upstream error" }],
  }),
);

server.registerTool(
  "crash-now",
  {
    description: "Exits the process to simulate a crash",
    inputSchema: {},
  },
  async () => {
    setTimeout(() => process.exit(1), 10);
    return { content: [{ type: "text", text: "bye" }] };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
`;
    fs.writeFileSync(fixturePath, mockServerCode, "utf8");

    fs.writeFileSync(
      configPath,
      JSON.stringify(
        {
          mcpServers: {
            "demo-calc": {
              command: process.execPath,
              args: [fixturePath],
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    manager = new UpstreamMcpManager({
      stateDir,
      configPath,
      callbackBaseUrl: "http://127.0.0.1:18766",
    });

    repl = new JsReplRuntime({
      extraGlobals: {
        mcp: manager.createReplNamespace(),
      },
    });
  });

  afterAll(async () => {
    await manager?.closeAll();
    if (stateDir) fs.rmSync(stateDir, { recursive: true, force: true });
  });

  it("stays disconnected lazily until first discovery/call", async () => {
    const res = await repl.eval({
      session_id: "u1",
      code: "mcp.status()",
    });
    expect(res.ok).toBe(true);
    expect(res.result).toContain("disconnected");
    expect(res.result).toContain("demo_calc");
  });

  it("discovers tools, caches them, calls via proxy namespace, and unwraps JSON", async () => {
    const searchRes = await repl.eval({
      session_id: "u1",
      code: 'await mcp.search("add")',
    });
    expect(searchRes.ok).toBe(true);
    expect(searchRes.result).toContain("mcp.demo_calc.add_numbers");

    const callRes = await repl.eval({
      session_id: "u1",
      code: "const r = await mcp.demo_calc.add_numbers({ a: 19, b: 23 }); r.sum",
    });
    expect(callRes.ok).toBe(true);
    expect(callRes.result).toBe("42");

    // Verify tool catalog cache was persisted on disk
    const cacheFile = path.join(stateDir, "cache", "tools.json");
    expect(fs.existsSync(cacheFile)).toBe(true);

    // Verify a fresh manager can search from cache without connecting
    const freshManager = new UpstreamMcpManager({
      stateDir,
      configPath,
      callbackBaseUrl: "http://127.0.0.1:18766",
    });
    const cachedSearch = await freshManager.search("add", { connectUncached: false });
    expect(cachedSearch.total).toBe(1);
    expect(freshManager.status()[0]?.state).toBe("disconnected");
  });

  it("throws on upstream isError by default", async () => {
    const uncaught = await repl.eval({
      session_id: "u1",
      code: "await mcp.demo_calc.fail_always()",
    });
    expect(uncaught.ok).toBe(false);
    expect(uncaught.error).toContain("intentional upstream error");

    const caught = await repl.eval({
      session_id: "u1",
      code: 'try { await mcp.demo_calc.fail_always(); return "no-throw"; } catch (e) { return e.message; }',
    });
    expect(caught.ok).toBe(true);
    expect(caught.result).toContain("intentional upstream error");
  });

  it("automatically reconnects on the next call after upstream crashes", async () => {
    const first = await repl.eval({
      session_id: "u1",
      code: "(await mcp.demo_calc.add_numbers({ a: 1, b: 2 })).pid",
    });
    expect(first.ok).toBe(true);
    const pid1 = first.result;

    await repl.eval({
      session_id: "u1",
      code: "await mcp.demo_calc.crash_now()",
    });
    await new Promise((r) => setTimeout(r, 150));

    const second = await repl.eval({
      session_id: "u1",
      code: "const r = await mcp.demo_calc.add_numbers({ a: 10, b: 5 }); r.sum + ':' + r.pid",
    });
    expect(second.ok).toBe(true);
    expect(second.result).toContain("15:");
    expect(second.result).not.toContain(`15:${pid1}`);
  });
});
