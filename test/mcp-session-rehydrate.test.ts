import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("failed to get free port")));
        return;
      }
      srv.close(() => resolve(addr.port));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Server health check timed out");
}

describe("MCP Streamable HTTP session rehydration across restarts", () => {
  let tmpDir: string;
  let token: string;
  let port: number;
  let baseUrl: string;
  let proc: ChildProcess | null = null;

  async function startServer(): Promise<void> {
    proc = spawn(process.execPath, [path.resolve("dist/cli/server.js")], {
      env: {
        ...process.env,
        HOST_REPL_HOST: "127.0.0.1",
        HOST_REPL_PORT: String(port),
        HOST_REPL_DIR: tmpDir,
        HOST_REPL_AUDIT: "0",
        HOST_REPL_INHERIT_SHELL_ENV: "0",
        HOST_REPL_OAUTH_ENABLED: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForHealth(baseUrl);
  }

  async function stopServer(): Promise<void> {
    if (!proc) return;
    const child = proc;
    proc = null;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 3000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async function mcpPost(body: unknown, sessionId?: string, auth = true) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-03-26",
    };
    if (auth) headers.Authorization = `Bearer ${token}`;
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    return fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-rehydrate-"));
    token = "test-rehydrate-token-12345";
    fs.writeFileSync(path.join(tmpDir, "token"), `${token}\n`, { mode: 0o600 });
    port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    await startServer();
  });

  afterAll(async () => {
    await stopServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rehydrates an existing Mcp-Session-Id seamlessly after server restart", async () => {
    const initRes = await mcpPost({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      },
    });
    expect(initRes.status).toBe(200);
    const sid = initRes.headers.get("mcp-session-id");
    expect(sid).toBeTruthy();
    if (!sid) throw new Error("missing session id");

    // Simulate a hub restart (in-memory sessions map is wiped)
    await stopServer();
    await startServer();

    // Unauthenticated request with the old session ID must still be rejected
    const unauthRes = await mcpPost(
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      sid,
      false,
    );
    expect(unauthRes.status).toBe(401);

    // Authorized request carrying the pre-restart session ID succeeds transparently
    const listRes = await mcpPost({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }, sid);
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { result?: { tools?: Array<{ name: string }> } };
    expect(listJson.result?.tools?.some((t) => t.name === "host_status")).toBe(true);

    // Subsequent tool call on the rehydrated session also succeeds
    const callRes = await mcpPost(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "host_status", arguments: {} },
      },
      sid,
    );
    expect(callRes.status).toBe(200);
    const callJson = (await callRes.json()) as { result?: { content?: Array<{ text: string }> } };
    expect(callJson.result?.content?.[0]?.text).toContain("gemini-host-repl-bridge");

    // DELETE on an unknown session ID is idempotent (204)
    const delUnknown = await fetch(`${baseUrl}/mcp`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token}`,
        "Mcp-Session-Id": "unknown-session-id-after-restart",
      },
    });
    expect(delUnknown.status).toBe(204);
  });
});
