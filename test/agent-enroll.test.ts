import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultAgentCredentialsPath,
  loadAgentCredential,
  markAgentCredentialActive,
  normalizeHubKey,
  resolveOrEnrollAgentCredentials,
  runAgentClient,
  saveAgentCredential,
} from "../src/cli/agent.js";
import {
  AGENT_CLOSE_CODE_REVOKED,
  checkWorkerPreflight,
  DEFAULT_AGENT_CAPABILITIES,
  validateEnrollRequest,
} from "../src/hub/enroll-core.js";

const tmpDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-agent-enroll-"));
  tmpDirs.push(dir);
  return dir;
}

const noopCallTool = async (): Promise<CallToolResult> => ({
  content: [{ type: "text", text: "ok" }],
  isError: false,
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type WsListener = (evt: Record<string, unknown>) => void;

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readonly options?: { headers?: Record<string, string> };
  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  private listeners = new Map<string, WsListener[]>();

  constructor(url: string, options?: { headers?: Record<string, string> }) {
    this.url = url;
    this.options = options;
  }

  addEventListener(type: string, fn: WsListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.emit("close", { code, reason });
  }

  emit(type: string, evt: Record<string, unknown> = {}): void {
    if (type === "open") this.readyState = MockWebSocket.OPEN;
    if (type === "close") this.readyState = MockWebSocket.CLOSED;
    for (const fn of this.listeners.get(type) ?? []) {
      fn(evt);
    }
  }
}

function installMockWebSocket(onCreate: (ws: MockWebSocket, attempt: number) => void): {
  instances: MockWebSocket[];
} {
  const original = globalThis.WebSocket;
  const instances: MockWebSocket[] = [];
  class StubWs extends MockWebSocket {
    constructor(url: string, options?: { headers?: Record<string, string> }) {
      super(url, options);
      instances.push(this);
      const attempt = instances.length;
      queueMicrotask(() => onCreate(this, attempt));
    }
  }
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = StubWs;
  cleanups.push(() => {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = original;
  });
  return { instances };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (let fn = cleanups.pop(); fn; fn = cleanups.pop()) {
    await fn();
  }
  for (let dir = tmpDirs.pop(); dir; dir = tmpDirs.pop()) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Agent credential store & URL normalization", () => {
  it("normalizes hub URLs consistently across http/https/ws/wss, /mcp, /agent/ws, trailing slashes, and default ports", () => {
    expect(normalizeHubKey("https://hub.example.com/")).toBe("https://hub.example.com");
    expect(normalizeHubKey("https://hub.example.com///")).toBe("https://hub.example.com");
    expect(normalizeHubKey("https://hub.example.com/mcp")).toBe("https://hub.example.com");
    expect(normalizeHubKey("https://hub.example.com/mcp/")).toBe("https://hub.example.com");
    expect(normalizeHubKey("wss://hub.example.com/agent/ws")).toBe("https://hub.example.com");
    expect(normalizeHubKey("wss://hub.example.com:443/agent/ws/")).toBe("https://hub.example.com");
    expect(normalizeHubKey("HTTPS://HUB.EXAMPLE.COM/MCP")).toBe("https://hub.example.com");
    expect(normalizeHubKey("ws://127.0.0.1:8787/agent/ws")).toBe("http://127.0.0.1:8787");
    expect(normalizeHubKey("http://hub.local:80/sub/mcp/")).toBe("http://hub.local/sub");
  });

  it("returns default credentials path inside stateDir", () => {
    expect(defaultAgentCredentialsPath("/var/lib/host-repl")).toBe(
      path.join("/var/lib/host-repl", "agent-credentials.json"),
    );
  });

  it("handles missing, empty, corrupt, and unexpected-shape credentials files gracefully", () => {
    const dir = makeTmpDir();
    const missing = path.join(dir, "nope.json");
    expect(loadAgentCredential(missing, "https://hub.example.com")).toBeNull();

    const empty = path.join(dir, "empty.json");
    fs.writeFileSync(empty, "   \n");
    expect(loadAgentCredential(empty, "https://hub.example.com")).toBeNull();

    const corrupt = path.join(dir, "corrupt.json");
    fs.writeFileSync(corrupt, "{ not valid json");
    expect(loadAgentCredential(corrupt, "https://hub.example.com")).toBeNull();

    const wrongShape = path.join(dir, "wrong.json");
    fs.writeFileSync(wrongShape, JSON.stringify({ version: 1, entries: "nope" }));
    expect(loadAgentCredential(wrongShape, "https://hub.example.com")).toBeNull();

    // Saving over a corrupt file replaces it cleanly
    saveAgentCredential(corrupt, {
      hubUrl: "https://hub.example.com/mcp",
      nodeId: "box-1",
      nodeToken: "tok-recovered",
      status: "active",
      registeredAt: "2026-01-01T00:00:00.000Z",
    });
    const loaded = loadAgentCredential(corrupt, "https://hub.example.com");
    expect(loaded?.nodeId).toBe("box-1");
    expect(loaded?.nodeToken).toBe("tok-recovered");
  });

  it("stores credentials atomically with 0600 file mode and 0700 parent dir mode on POSIX", () => {
    const base = makeTmpDir();
    const nestedDir = path.join(base, "secrets", "nested");
    const credPath = path.join(nestedDir, "agent-credentials.json");

    saveAgentCredential(credPath, {
      hubUrl: "https://hub.example.com/",
      nodeId: "linux-box",
      nodeToken: "secret-node-token",
      status: "active",
      registeredAt: "2026-01-02T03:04:05.000Z",
    });

    const raw = JSON.parse(fs.readFileSync(credPath, "utf8")) as {
      version: number;
      entries: Array<Record<string, unknown>>;
    };
    expect(raw.version).toBe(1);
    expect(raw.entries).toHaveLength(1);
    expect(raw.entries[0]).toEqual({
      hubUrl: "https://hub.example.com",
      nodeId: "linux-box",
      nodeToken: "secret-node-token",
      status: "active",
      registeredAt: "2026-01-02T03:04:05.000Z",
    });

    // No leftover temp files
    expect(fs.readdirSync(nestedDir)).toEqual(["agent-credentials.json"]);

    if (process.platform !== "win32") {
      expect(fs.statSync(credPath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(nestedDir).mode & 0o777).toBe(0o700);
    }
  });

  it("supports multi-hub coexistence and URL variant lookup without clobbering", () => {
    const dir = makeTmpDir();
    const credPath = path.join(dir, "agent-credentials.json");

    saveAgentCredential(credPath, {
      hubUrl: "https://hub-a.example.com/mcp/",
      nodeId: "dev-box",
      nodeToken: "tok-a",
      status: "active",
      registeredAt: "2026-01-01T00:00:00.000Z",
    });
    saveAgentCredential(credPath, {
      hubUrl: "wss://hub-b.example.com/agent/ws",
      nodeId: "dev-box",
      nodeToken: "tok-b",
      status: "pending",
      registeredAt: "2026-01-02T00:00:00.000Z",
    });

    expect(loadAgentCredential(credPath, "https://hub-a.example.com")?.nodeToken).toBe("tok-a");
    expect(loadAgentCredential(credPath, "wss://hub-a.example.com:443/agent/ws")?.nodeToken).toBe(
      "tok-a",
    );
    expect(loadAgentCredential(credPath, "https://hub-b.example.com/")?.nodeToken).toBe("tok-b");
    expect(loadAgentCredential(credPath, "https://hub-b.example.com/mcp")?.status).toBe("pending");
    expect(loadAgentCredential(credPath, "https://hub-c.example.com")).toBeNull();
  });

  it("matches preferredNodeId case-insensitively and preserves multiple nodes on the same hub", () => {
    const dir = makeTmpDir();
    const credPath = path.join(dir, "agent-credentials.json");

    saveAgentCredential(credPath, {
      hubUrl: "https://hub.example.com",
      nodeId: "default-host",
      nodeToken: "tok-default",
      status: "active",
      registeredAt: "2026-01-01T00:00:00.000Z",
    });
    saveAgentCredential(credPath, {
      hubUrl: "https://hub.example.com",
      nodeId: "gpu-host",
      nodeToken: "tok-gpu",
      status: "active",
      registeredAt: "2026-01-02T00:00:00.000Z",
    });

    expect(
      loadAgentCredential(credPath, "https://hub.example.com", "default-host")?.nodeToken,
    ).toBe("tok-default");
    expect(loadAgentCredential(credPath, "https://hub.example.com", " GPU-HOST ")?.nodeToken).toBe(
      "tok-gpu",
    );
    expect(loadAgentCredential(credPath, "https://hub.example.com", "other")).toBeNull();
    // Without preferredNodeId, returns the most recently registered entry
    expect(loadAgentCredential(credPath, "https://hub.example.com")?.nodeId).toBe("gpu-host");
  });

  it("flips a pending credential to active via markAgentCredentialActive without altering others", () => {
    const dir = makeTmpDir();
    const credPath = path.join(dir, "agent-credentials.json");

    saveAgentCredential(credPath, {
      hubUrl: "https://hub.example.com",
      nodeId: "pending-box",
      nodeToken: "tok-p",
      status: "pending",
      registeredAt: "2026-01-05T00:00:00.000Z",
    });
    saveAgentCredential(credPath, {
      hubUrl: "https://hub.example.com",
      nodeId: "other-pending",
      nodeToken: "tok-o",
      status: "pending",
      registeredAt: "2026-01-05T00:00:01.000Z",
    });

    expect(markAgentCredentialActive(credPath, "https://hub.example.com/mcp", "pending-box")).toBe(
      true,
    );
    expect(markAgentCredentialActive(credPath, "https://hub.example.com", "pending-box")).toBe(
      false,
    );
    expect(markAgentCredentialActive(credPath, "https://hub.example.com", "missing")).toBe(false);

    const updated = loadAgentCredential(credPath, "https://hub.example.com", "pending-box");
    expect(updated?.status).toBe("active");
    expect(updated?.nodeToken).toBe("tok-p");
    expect(updated?.registeredAt).toBe("2026-01-05T00:00:00.000Z");
    expect(loadAgentCredential(credPath, "https://hub.example.com", "other-pending")?.status).toBe(
      "pending",
    );
  });
});

describe("resolveOrEnrollAgentCredentials", () => {
  it("gives explicit nodeToken highest precedence and bypasses store and network", async () => {
    const dir = makeTmpDir();
    const credPath = path.join(dir, "agent-credentials.json");
    saveAgentCredential(credPath, {
      hubUrl: "https://hub.example.com",
      nodeId: "stored-node",
      nodeToken: "stored-token",
      status: "pending",
      registeredAt: "2026-01-01T00:00:00.000Z",
    });

    const fetchSpy = vi.fn<typeof fetch>();
    const resolved = await resolveOrEnrollAgentCredentials({
      hubUrl: "https://hub.example.com",
      nodeToken: "  explicit-secret  ",
      enrollToken: "enroll-secret",
      nodeId: "explicit-node",
      credentialsPath: credPath,
      fetchImpl: fetchSpy,
    });

    expect(resolved).toEqual({
      nodeId: "explicit-node",
      nodeToken: "explicit-secret",
      status: "active",
      enrolled: false,
      source: "explicit",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("enrolls via POST /agent/register, normalizes hostname, persists 0600 credentials, and reuses them on restart", async () => {
    const dir = makeTmpDir();
    const credDir = path.join(dir, "state");
    const credPath = path.join(credDir, "agent-credentials.json");

    let capturedUrl = "";
    let capturedMethod = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      capturedUrl = String(input);
      capturedMethod = init?.method ?? "";
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return jsonResponse(
        {
          ok: true,
          node_id: "my-linux.local",
          node_token: "issued-node-token-123",
          status: "active",
        },
        201,
      );
    });

    const first = await resolveOrEnrollAgentCredentials({
      hubUrl: "https://hub.example.com/mcp/",
      enrollToken: "super-enroll-secret",
      credentialsPath: credPath,
      hostname: "My-Linux.Local",
      description: "  Office workstation  ",
      tags: [" linux ", "", "prod"],
      defaultShell: "/bin/bash",
      fetchImpl: fetchMock,
    });

    expect(first).toEqual({
      nodeId: "my-linux.local",
      nodeToken: "issued-node-token-123",
      status: "active",
      enrolled: true,
      source: "enrolled",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedUrl).toBe("https://hub.example.com/agent/register");
    expect(capturedMethod).toBe("POST");
    expect(capturedHeaders).toMatchObject({
      Authorization: "Bearer super-enroll-secret",
      "Content-Type": "application/json",
      Accept: "application/json",
    });
    expect(capturedBody).toMatchObject({
      node_id: "my-linux.local",
      hostname: "My-Linux.Local",
      description: "Office workstation",
      tags: ["linux", "prod"],
      capabilities: [...DEFAULT_AGENT_CAPABILITIES],
    });
    expect(capturedBody.info).toMatchObject({
      platform: process.platform,
      arch: process.arch,
      hostname: "My-Linux.Local",
      node_version: process.version,
      default_shell: "/bin/bash",
      capabilities: [...DEFAULT_AGENT_CAPABILITIES],
    });

    // Validate against frozen server-side schema helper
    const validation = validateEnrollRequest(capturedBody);
    expect(validation.ok).toBe(true);

    if (process.platform !== "win32") {
      expect(fs.statSync(credPath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(credDir).mode & 0o777).toBe(0o700);
    }

    // Subsequent call reuses stored credential without hitting fetch
    const second = await resolveOrEnrollAgentCredentials({
      hubUrl: "wss://hub.example.com/agent/ws",
      enrollToken: "super-enroll-secret",
      credentialsPath: credPath,
      hostname: "My-Linux.Local",
      fetchImpl: fetchMock,
    });

    expect(second).toEqual({
      nodeId: "my-linux.local",
      nodeToken: "issued-node-token-123",
      status: "active",
      enrolled: false,
      source: "stored",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("omits node_id when hostname cannot be normalized and no explicit nodeId is given", async () => {
    let capturedBody: Record<string, unknown> = {};
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return jsonResponse({ ok: true, node_id: "fallback-1", node_token: "tok", status: "active" });
    });

    const res = await resolveOrEnrollAgentCredentials({
      hubUrl: "https://hub.example.com",
      enrollToken: "enroll-tok",
      hostname: "!!!",
      fetchImpl: fetchMock,
    });

    expect(res.nodeId).toBe("fallback-1");
    expect("node_id" in capturedBody).toBe(false);
    expect(capturedBody.hostname).toBe("!!!");
  });

  it("does not reuse credential for default-host when explicit --node-id differs", async () => {
    const dir = makeTmpDir();
    const credPath = path.join(dir, "agent-credentials.json");
    saveAgentCredential(credPath, {
      hubUrl: "https://hub.example.com",
      nodeId: "default-host",
      nodeToken: "tok-default",
      status: "active",
      registeredAt: "2026-01-01T00:00:00.000Z",
    });

    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { node_id?: string };
      return jsonResponse(
        { ok: true, node_id: body.node_id, node_token: "tok-other", status: "active" },
        201,
      );
    });

    const res = await resolveOrEnrollAgentCredentials({
      hubUrl: "https://hub.example.com",
      enrollToken: "enroll-tok",
      nodeId: "Other",
      credentialsPath: credPath,
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      nodeId: "other",
      nodeToken: "tok-other",
      status: "active",
      enrolled: true,
      source: "enrolled",
    });
    // Both entries coexist
    expect(
      loadAgentCredential(credPath, "https://hub.example.com", "default-host")?.nodeToken,
    ).toBe("tok-default");
    expect(loadAgentCredential(credPath, "https://hub.example.com", "other")?.nodeToken).toBe(
      "tok-other",
    );
  });

  it("saves pending enrollment and does NOT re-enroll on restart", async () => {
    const dir = makeTmpDir();
    const credPath = path.join(dir, "agent-credentials.json");

    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        { ok: true, node_id: "edge-pi", node_token: "tok-pending", status: "pending" },
        201,
      ),
    );

    const first = await resolveOrEnrollAgentCredentials({
      hubUrl: "https://hub.example.com",
      enrollToken: "enroll-tok",
      nodeId: "edge-pi",
      credentialsPath: credPath,
      fetchImpl: fetchMock,
    });
    expect(first.status).toBe("pending");
    expect(first.enrolled).toBe(true);
    expect(first.source).toBe("enrolled");

    const second = await resolveOrEnrollAgentCredentials({
      hubUrl: "https://hub.example.com",
      enrollToken: "enroll-tok",
      nodeId: "edge-pi",
      credentialsPath: credPath,
      fetchImpl: fetchMock,
    });
    expect(second).toEqual({
      nodeId: "edge-pi",
      nodeToken: "tok-pending",
      status: "pending",
      enrolled: false,
      source: "stored",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("surfaces clear, actionable errors for 409, 401, 403, 429, 400, 413, missing tokens, and malformed responses", async () => {
    const secretEnroll = "do-not-leak-enroll-token-xyz";

    // Missing both nodeToken and enrollToken
    await expect(
      resolveOrEnrollAgentCredentials({ hubUrl: "https://hub.example.com" }),
    ).rejects.toThrow(
      "Node token is required (HOST_REPL_NODE_TOKEN), or provide --enroll / HOST_REPL_ENROLL_TOKEN to auto-register.",
    );

    // 409 conflict
    await expect(
      resolveOrEnrollAgentCredentials({
        hubUrl: "https://hub.example.com",
        enrollToken: secretEnroll,
        nodeId: "dup-node",
        fetchImpl: async () => jsonResponse({ ok: false, error: "Node already exists" }, 409),
      }),
    ).rejects.toThrow(/409.*--node-id.*HOST_REPL_NODE_TOKEN/s);

    // 401 invalid enroll token (never leaks token)
    let err401 = "";
    try {
      await resolveOrEnrollAgentCredentials({
        hubUrl: "https://hub.example.com",
        enrollToken: secretEnroll,
        fetchImpl: async () =>
          jsonResponse({ ok: false, error: "Unauthorized enrollment token." }, 401),
      });
    } catch (err) {
      err401 = err instanceof Error ? err.message : String(err);
    }
    expect(err401).toMatch(/401/);
    expect(err401).toMatch(/ENROLL_TOKEN/);
    expect(err401).not.toContain(secretEnroll);

    // 403 enrollment disabled
    await expect(
      resolveOrEnrollAgentCredentials({
        hubUrl: "https://hub.example.com",
        enrollToken: secretEnroll,
        fetchImpl: async () =>
          jsonResponse({ ok: false, error: "Dynamic host enrollment is not enabled." }, 403),
      }),
    ).rejects.toThrow(/403.*disabled/i);

    // 429 dynamic node limit reached
    await expect(
      resolveOrEnrollAgentCredentials({
        hubUrl: "https://hub.example.com",
        enrollToken: secretEnroll,
        fetchImpl: async () => jsonResponse({ ok: false, error: "Too many dynamic nodes." }, 429),
      }),
    ).rejects.toThrow(/429.*limit/i);

    // 400 invalid payload
    await expect(
      resolveOrEnrollAgentCredentials({
        hubUrl: "https://hub.example.com",
        enrollToken: secretEnroll,
        fetchImpl: async () => jsonResponse({ ok: false, error: "Invalid node_id format." }, 400),
      }),
    ).rejects.toThrow(/HTTP 400.*Invalid node_id format\./);

    // 413 payload too large
    await expect(
      resolveOrEnrollAgentCredentials({
        hubUrl: "https://hub.example.com",
        enrollToken: secretEnroll,
        fetchImpl: async () =>
          jsonResponse({ ok: false, error: "Enrollment payload too large." }, 413),
      }),
    ).rejects.toThrow(/HTTP 413.*Enrollment payload too large\./);

    // Malformed responses: non-JSON, missing node_token, empty node_id, ok: false with 200
    for (const badRes of [
      new Response("not-json", { status: 201 }),
      jsonResponse({ ok: true, node_id: "box" }, 201),
      jsonResponse({ ok: true, node_id: "   ", node_token: "tok", status: "active" }, 200),
      jsonResponse({ ok: false, node_id: "box", node_token: "tok", error: "nope" }, 200),
    ]) {
      await expect(
        resolveOrEnrollAgentCredentials({
          hubUrl: "https://hub.example.com",
          enrollToken: secretEnroll,
          fetchImpl: async () => badRes,
        }),
      ).rejects.toThrow(/malformed response/i);
    }
  });

  it("interoperates end-to-end with checkWorkerPreflight and validateEnrollRequest over HTTP", async () => {
    const dir = makeTmpDir();
    const credPath = path.join(dir, "agent-credentials.json");
    const env = { ENROLL_TOKEN: "shared-enroll-token" };
    const app = new Hono();
    app.post("/agent/register", async (c) => {
      const preflight = checkWorkerPreflight(c.req.raw, env);
      if (preflight) return preflight;
      const checked = validateEnrollRequest(await c.req.json());
      if (!checked.ok) return c.json({ ok: false, error: checked.error }, checked.status as 400);
      return c.json(
        {
          ok: true,
          node_id: checked.value.nodeId,
          node_token: `tok-${checked.value.nodeId}`,
          status: "active",
        },
        201,
      );
    });

    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once("listening", () => resolve());
    });
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const { port } = server.address() as AddressInfo;

    const enrolled = await resolveOrEnrollAgentCredentials({
      hubUrl: `http://127.0.0.1:${port}`,
      enrollToken: "shared-enroll-token",
      hostname: "Build-Box_01",
      credentialsPath: credPath,
      tags: ["ci", "linux"],
    });
    expect(enrolled).toEqual({
      nodeId: "build-box_01",
      nodeToken: "tok-build-box_01",
      status: "active",
      enrolled: true,
      source: "enrolled",
    });
  });
});

describe("runAgentClient WebSocket lifecycle (pending & revoked)", () => {
  it("handles close code 4003 (revoked) cleanly, logs warning without token, and skips SSE fallback on retry", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const controller = new AbortController();
    const secretToken = "super-secret-revoked-token";

    const { instances } = installMockWebSocket((ws, attempt) => {
      if (attempt === 1) {
        ws.emit("open");
        ws.emit("close", { code: AGENT_CLOSE_CODE_REVOKED, reason: "Token revoked" });
      } else if (attempt === 2) {
        // Subsequent handshake rejected (generic undici error with no HTTP status)
        ws.emit("error", { message: "WebSocket connection failed" });
        ws.emit("close", { code: 1006, reason: "" });
      } else {
        controller.abort();
      }
    });

    await runAgentClient({
      hubUrl: "https://hub.example.com",
      nodeToken: secretToken,
      nodeId: "revoked-box",
      callTool: noopCallTool,
      signal: controller.signal,
      revokedRetryMs: 10,
    });

    expect(instances.length).toBe(3);
    expect(fetchSpy).not.toHaveBeenCalled();

    const warnings = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(warnings).toMatch(/revoked or rotated/i);
    expect(warnings).toContain(String(AGENT_CLOSE_CODE_REVOKED));
    expect(warnings).not.toContain(secretToken);
  });

  it("retries pending node over WS without SSE fallback, then fires onStatusActive once approved", async () => {
    const dir = makeTmpDir();
    const credPath = path.join(dir, "agent-credentials.json");
    const hubUrl = "https://hub.example.com";
    saveAgentCredential(credPath, {
      hubUrl,
      nodeId: "pending-box",
      nodeToken: "tok-pending",
      status: "pending",
      registeredAt: "2026-01-01T00:00:00.000Z",
    });

    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const controller = new AbortController();
    const readyCalls: string[] = [];
    const activeCalls: string[] = [];

    const { instances } = installMockWebSocket((ws, attempt) => {
      if (attempt <= 2) {
        // Simulates CF Worker rejecting /agent/ws with HTTP 403 while pending
        ws.emit("error", { message: "" });
        ws.emit("close", { code: 1006, reason: "" });
      } else {
        ws.emit("open");
        ws.emit("message", { data: JSON.stringify({ type: "ready", node_id: "pending-box" }) });
        ws.emit("message", { data: JSON.stringify({ type: "ready", node_id: "pending-box" }) });
        queueMicrotask(() => controller.abort());
      }
    });

    await runAgentClient({
      hubUrl,
      nodeToken: "tok-pending",
      nodeId: "pending-box",
      callTool: noopCallTool,
      signal: controller.signal,
      initialStatus: "pending",
      pendingRetryMs: 10,
      onReady: (id) => readyCalls.push(id),
      onStatusActive: (id) => {
        activeCalls.push(id);
        markAgentCredentialActive(credPath, hubUrl, id);
      },
    });

    expect(instances).toHaveLength(3);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(readyCalls).toEqual(["pending-box", "pending-box"]);
    expect(activeCalls).toEqual(["pending-box"]);
    expect(loadAgentCredential(credPath, hubUrl, "pending-box")?.status).toBe("active");
  });

  it("does not latch SSE fallback when WS handshake fails with HTTP 403 or SSE returns 404", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const controller = new AbortController();
    const activeCalls: string[] = [];

    const { instances } = installMockWebSocket((ws, attempt) => {
      if (attempt === 1) {
        ws.emit("error", { error: new Error("Unexpected server response: HTTP 403") });
        ws.emit("close", { code: 1006, reason: "" });
      } else {
        ws.emit("open");
        ws.emit("message", { data: JSON.stringify({ type: "ready", node_id: "auto-box" }) });
        queueMicrotask(() => controller.abort());
      }
    });

    await runAgentClient({
      hubUrl: "https://hub.example.com",
      nodeToken: "tok-auto",
      nodeId: "auto-box",
      transport: "auto",
      callTool: noopCallTool,
      signal: controller.signal,
      pendingRetryMs: 10,
      onStatusActive: (id) => activeCalls.push(id),
    });

    expect(instances).toHaveLength(2);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(activeCalls).toEqual(["auto-box"]);
  });

  it("does not latch SSE fallback when /agent/stream fails transiently or returns 404", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }));

    vi.useFakeTimers();
    cleanups.push(() => vi.useRealTimers());

    const controller = new AbortController();
    const activeCalls: string[] = [];
    const { instances } = installMockWebSocket((ws, attempt) => {
      if (attempt === 1) {
        ws.emit("error", { error: new Error("handshake failed") });
        ws.emit("close", { code: 1006, reason: "" });
      } else {
        ws.emit("open");
        ws.emit("message", { data: JSON.stringify({ type: "ready", node_id: "ws-box" }) });
        queueMicrotask(() => controller.abort());
      }
    });

    const loop = runAgentClient({
      hubUrl: "https://hub.example.com",
      nodeToken: "tok-ws",
      nodeId: "ws-box",
      transport: "auto",
      callTool: noopCallTool,
      signal: controller.signal,
      onStatusActive: (id) => activeCalls.push(id),
    });

    await vi.advanceTimersByTimeAsync(1_200);
    await loop;

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(instances).toHaveLength(2);
    expect(activeCalls).toEqual(["ws-box"]);
  });

  it("uses CF-Free-friendly default backoff (5s..30s for pending, 15s..30s for revoked)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useFakeTimers();
    cleanups.push(() => vi.useRealTimers());

    // Pending backoff: 5s -> 10s -> 20s -> 30s (capped)
    const pendingTimes: number[] = [];
    const pendingCtrl = new AbortController();
    installMockWebSocket((ws, attempt) => {
      pendingTimes.push(Date.now());
      if (attempt < 5) {
        ws.emit("error", { message: "" });
        ws.emit("close", { code: 1006, reason: "" });
      } else {
        pendingCtrl.abort();
      }
    });
    const pendingLoop = runAgentClient({
      hubUrl: "https://hub.example.com",
      nodeToken: "tok-p",
      nodeId: "p-box",
      initialStatus: "pending",
      callTool: noopCallTool,
      signal: pendingCtrl.signal,
    });
    await vi.advanceTimersByTimeAsync(70_000);
    await pendingLoop;

    const pendingDeltas = pendingTimes.slice(1).map((t, i) => t - (pendingTimes[i] ?? 0));
    expect(pendingDeltas).toEqual([5_000, 10_000, 20_000, 30_000]);

    // Revoked backoff: 15s -> 30s (capped)
    const revokedTimes: number[] = [];
    const revokedCtrl = new AbortController();
    installMockWebSocket((ws, attempt) => {
      revokedTimes.push(Date.now());
      if (attempt === 1) {
        ws.emit("open");
        ws.emit("close", { code: AGENT_CLOSE_CODE_REVOKED, reason: "revoked" });
      } else if (attempt === 2) {
        ws.emit("error", { message: "" });
        ws.emit("close", { code: 1006, reason: "" });
      } else {
        revokedCtrl.abort();
      }
    });
    const revokedLoop = runAgentClient({
      hubUrl: "https://hub.example.com",
      nodeToken: "tok-r",
      nodeId: "r-box",
      callTool: noopCallTool,
      signal: revokedCtrl.signal,
    });
    await vi.advanceTimersByTimeAsync(50_000);
    await revokedLoop;

    const revokedDeltas = revokedTimes.slice(1).map((t, i) => t - (revokedTimes[i] ?? 0));
    expect(revokedDeltas).toEqual([15_000, 30_000]);
  });
});
