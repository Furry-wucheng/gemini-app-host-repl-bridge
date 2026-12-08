import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { runAgentClient } from "../src/cli/agent.js";
import { MAX_ENROLL_BODY_BYTES } from "../src/hub/enroll-core.js";
import { NodeRegistry } from "../src/hub/registry.js";
import { FleetDashboardUI } from "../src/ui/dashboard.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeStaticNodesConfig(dir: string): string {
  const file = path.join(dir, "nodes.json");
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        default_node: "hk",
        local_node: {
          id: "hk",
          description: "Local Hub",
          tags: ["hub"],
        },
        nodes: [
          {
            id: "static-worker",
            type: "agent",
            token: "static-secret-token",
            description: "Static agent",
            tags: ["static"],
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );
  return file;
}

describe("Node.js Hub dynamic host auto-enrollment & management", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  async function startTestHub(opts: {
    enrollToken?: string | null;
    enrollAutoApprove?: boolean;
    maxDynamicNodes?: number;
    adminToken?: string;
    dynamicNodesPath?: string;
    configPath?: string;
  }) {
    const dir = makeTempDir("host-repl-node-enroll-");
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const configPath = opts.configPath ?? writeStaticNodesConfig(dir);
    const dynamicNodesPath = opts.dynamicNodesPath ?? path.join(dir, "dynamic-nodes.json");
    const adminToken = opts.adminToken ?? "admin-bearer-token";

    const registry = new NodeRegistry({
      configPath,
      dynamicNodesPath,
      enrollToken: opts.enrollToken,
      enrollAutoApprove: opts.enrollAutoApprove,
      maxDynamicNodes: opts.maxDynamicNodes,
      probeIntervalMs: 0,
    });

    const ui = new FleetDashboardUI({
      nodeRegistry: registry,
      staticToken: adminToken,
      isAuthorized: (hdr) => hdr === `Bearer ${adminToken}`,
    });

    const app = new Hono();
    app.route("/", registry.createRoutes());
    app.route("/", ui.createRoutes());

    const server = serve({
      fetch: app.fetch,
      hostname: "127.0.0.1",
      port: 0,
    });
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once("listening", () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    cleanups.push(async () => {
      await registry.cleanupAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    return { dir, configPath, dynamicNodesPath, adminToken, registry, ui, baseUrl };
  }

  it("enforces enrollment auth, payload limits, ID conflicts, and dynamic node caps", async () => {
    const disabled = await startTestHub({ enrollToken: null });
    const rDisabled = await fetch(`${disabled.baseUrl}/agent/register`, {
      method: "POST",
      headers: { Authorization: "Bearer anything", "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: "box-1" }),
    });
    expect(rDisabled.status).toBe(403);

    const hub = await startTestHub({
      enrollToken: "enroll-secret-123",
      enrollAutoApprove: true,
      maxDynamicNodes: 1,
    });

    // Wrong enroll token -> 401
    const r401 = await fetch(`${hub.baseUrl}/agent/register`, {
      method: "POST",
      headers: { Authorization: "Bearer wrong", "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: "box-1" }),
    });
    expect(r401.status).toBe(401);

    // Oversized body -> 413
    const r413 = await fetch(`${hub.baseUrl}/agent/register`, {
      method: "POST",
      headers: { Authorization: "Bearer enroll-secret-123", "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: "box-1", description: "x".repeat(MAX_ENROLL_BODY_BYTES) }),
    });
    expect(r413.status).toBe(413);

    // Invalid node_id -> 400
    const r400 = await fetch(`${hub.baseUrl}/agent/register`, {
      method: "POST",
      headers: { Authorization: "Bearer enroll-secret-123", "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: "INVALID SPACE!" }),
    });
    expect(r400.status).toBe(400);

    // Conflict with static node -> 409
    const rStaticConflict = await fetch(`${hub.baseUrl}/agent/register`, {
      method: "POST",
      headers: { Authorization: "Bearer enroll-secret-123", "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: "static-worker" }),
    });
    expect(rStaticConflict.status).toBe(409);

    // Valid enrollment -> 201
    const r201 = await fetch(`${hub.baseUrl}/agent/register`, {
      method: "POST",
      headers: { Authorization: "Bearer enroll-secret-123", "Content-Type": "application/json" },
      body: JSON.stringify({
        node_id: "box-1",
        description: "Dynamic Box 1",
        tags: ["linux", "gpu"],
      }),
    });
    expect(r201.status).toBe(201);
    const enrolled = (await r201.json()) as {
      ok: boolean;
      node_id: string;
      node_token: string;
      status: string;
    };
    expect(enrolled.ok).toBe(true);
    expect(enrolled.node_id).toBe("box-1");
    expect(enrolled.node_token.startsWith("nt_")).toBe(true);
    expect(enrolled.status).toBe("active");

    // Duplicate dynamic node -> 409
    const rDup = await fetch(`${hub.baseUrl}/agent/register`, {
      method: "POST",
      headers: { Authorization: "Bearer enroll-secret-123", "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: "box-1" }),
    });
    expect(rDup.status).toBe(409);

    // Limit reached (maxDynamicNodes=1) -> 429
    const r429 = await fetch(`${hub.baseUrl}/agent/register`, {
      method: "POST",
      headers: { Authorization: "Bearer enroll-secret-123", "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: "box-2" }),
    });
    expect(r429.status).toBe(429);

    // Persisted file is 0600 and never stores plaintext token
    const rawFile = fs.readFileSync(hub.dynamicNodesPath, "utf8");
    expect(rawFile).not.toContain(enrolled.node_token);
    expect(rawFile).toContain("token_hash");
    if (process.platform !== "win32") {
      const mode = fs.statSync(hub.dynamicNodesPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  it("supports auto-enroll -> SSE connect -> dispatch -> rotate -> remove -> restart persistence", async () => {
    const hub = await startTestHub({
      enrollToken: "enroll-secret-456",
      enrollAutoApprove: true,
    });

    const r = await fetch(`${hub.baseUrl}/agent/register`, {
      method: "POST",
      headers: { Authorization: "Bearer enroll-secret-456", "Content-Type": "application/json" },
      body: JSON.stringify({
        hostname: "My-Workstation.local",
        description: "Dev laptop",
        tags: ["laptop"],
        info: { platform: "darwin", arch: "arm64", hostname: "My-Workstation.local" },
      }),
    });
    expect(r.status).toBe(201);
    const { node_id: nodeId, node_token: nodeToken } = (await r.json()) as {
      node_id: string;
      node_token: string;
    };
    expect(nodeId).toBe("my-workstation.local");

    // Connect real SSE reverse-tunnel agent
    const agentAc = new AbortController();
    const agentPromise = runAgentClient({
      hubUrl: hub.baseUrl,
      nodeId,
      nodeToken,
      transport: "sse",
      signal: agentAc.signal,
      callTool: async (tool, args) => ({
        content: [{ type: "text", text: JSON.stringify({ tool, args, from: nodeId }) }],
      }),
    });
    cleanups.push(async () => {
      agentAc.abort();
      await agentPromise.catch(() => {});
    });

    // Wait for agent to come online
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const listed = hub.registry.listNodes();
      const found = listed.nodes.find((n) => n.id === nodeId);
      if (found?.online) break;
      await new Promise((res) => setTimeout(res, 50));
    }

    const res = await hub.registry.dispatch(nodeId, "shell_exec", { command: "echo hi" });
    expect(res.isError).not.toBe(true);
    const textBlock = res.content[0];
    expect(textBlock?.type === "text" && textBlock.text).toContain(nodeId);

    // Reload static nodes.json -> dynamic node & active SSE connection survive
    const reloadRes = hub.registry.reload();
    expect(reloadRes.ok).toBe(true);
    expect(hub.registry.listNodes().nodes.find((n) => n.id === nodeId)?.online).toBe(true);

    // Set dynamic node as default via admin API
    const setDef = await fetch(`${hub.baseUrl}/api/nodes/${encodeURIComponent(nodeId)}/default`, {
      method: "POST",
      headers: { Authorization: `Bearer ${hub.adminToken}` },
    });
    expect(setDef.status).toBe(200);
    expect(hub.registry.defaultNodeId).toBe(nodeId);

    // Reloading a fresh NodeRegistry from the same dynamicNodesPath restores dynamic node & default
    const restored = new NodeRegistry({
      configPath: hub.configPath,
      dynamicNodesPath: hub.dynamicNodesPath,
      enrollToken: "enroll-secret-456",
      probeIntervalMs: 0,
    });
    expect(restored.defaultNodeId).toBe(nodeId);
    expect(restored.listNodes().nodes.some((n) => n.id === nodeId)).toBe(true);

    // Rotate token -> disconnects old agent & invalidates old token
    const rot = await fetch(`${hub.baseUrl}/api/nodes/${encodeURIComponent(nodeId)}/rotate-token`, {
      method: "POST",
      headers: { Authorization: `Bearer ${hub.adminToken}` },
    });
    expect(rot.status).toBe(200);
    const rotBody = (await rot.json()) as { ok: boolean; node_token: string };
    expect(rotBody.node_token.startsWith("nt_")).toBe(true);
    expect(rotBody.node_token).not.toBe(nodeToken);
    agentAc.abort();
    await agentPromise.catch(() => {});

    const oldStream = await fetch(`${hub.baseUrl}/agent/stream`, {
      headers: { Authorization: `Bearer ${nodeToken}`, "X-Node-Id": nodeId },
    });
    expect(oldStream.status).toBe(401);

    // Delete dynamic node -> falls back to static default ("hk")
    const del = await fetch(`${hub.baseUrl}/api/nodes/${encodeURIComponent(nodeId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${hub.adminToken}` },
    });
    expect(del.status).toBe(200);
    const delBody = (await del.json()) as { ok: boolean; removed: boolean; default_node: string };
    expect(delBody.removed).toBe(true);
    expect(delBody.default_node).toBe("hk");
    expect(hub.registry.defaultNodeId).toBe("hk");

    // Static nodes cannot be deleted dynamically -> 400
    const delStatic = await fetch(`${hub.baseUrl}/api/nodes/static-worker`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${hub.adminToken}` },
    });
    expect(delStatic.status).toBe(400);
  });

  it("handles manual approval workflow (pending -> 403 -> approve -> active) and CSRF Origin guard", async () => {
    const hub = await startTestHub({
      enrollToken: "enroll-manual",
      enrollAutoApprove: false,
    });

    const reg = await fetch(`${hub.baseUrl}/agent/register`, {
      method: "POST",
      headers: { Authorization: "Bearer enroll-manual", "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: "pending-box" }),
    });
    expect(reg.status).toBe(201);
    const { node_token: pendingToken, status } = (await reg.json()) as {
      node_token: string;
      status: string;
    };
    expect(status).toBe("pending");

    // Hidden from default MCP listNodes, visible in admin API
    expect(hub.registry.listNodes().nodes.some((n) => n.id === "pending-box")).toBe(false);
    expect(hub.registry.listNodes().pending_count).toBe(1);

    // Agent SSE stream rejected with 403 while pending
    const streamRes = await fetch(`${hub.baseUrl}/agent/stream`, {
      headers: { Authorization: `Bearer ${pendingToken}`, "X-Node-Id": "pending-box" },
    });
    expect(streamRes.status).toBe(403);

    // Setting pending node as default rejected with 409
    const defRes = await fetch(`${hub.baseUrl}/api/nodes/pending-box/default`, {
      method: "POST",
      headers: { Authorization: `Bearer ${hub.adminToken}` },
    });
    expect(defRes.status).toBe(409);

    // Unauthenticated admin API -> 401
    const unauth = await fetch(`${hub.baseUrl}/api/nodes`);
    expect(unauth.status).toBe(401);

    // Login via Dashboard cookie to test same-origin CSRF check
    const loginRes = await fetch(`${hub.baseUrl}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: hub.adminToken }),
      redirect: "manual",
    });
    const setCookie = loginRes.headers.get("set-cookie") || "";
    const cookieHeader = setCookie.split(";")[0];
    expect(cookieHeader).toContain("host_repl_ui_session=");

    // Cross-origin mutating cookie request -> 403
    const csrfRes = await fetch(`${hub.baseUrl}/api/nodes/pending-box/approve`, {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: "https://evil.example.com" },
    });
    expect(csrfRes.status).toBe(403);

    // Same-origin mutating cookie request -> 200
    const approveRes = await fetch(`${hub.baseUrl}/api/nodes/pending-box/approve`, {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: hub.baseUrl },
    });
    expect(approveRes.status).toBe(200);
    expect(hub.registry.listNodes().nodes.some((n) => n.id === "pending-box")).toBe(true);

    // Fleet payload advertises dynamic_nodes & enroll_enabled features
    const fleetRes = await fetch(`${hub.baseUrl}/api/fleet`, {
      headers: { Authorization: `Bearer ${hub.adminToken}` },
    });
    const fleet = (await fleetRes.json()) as {
      hub: {
        features: { dynamic_nodes: boolean; enroll_enabled: boolean; enroll_auto_approve: boolean };
      };
    };
    expect(fleet.hub.features).toEqual({
      dynamic_nodes: true,
      enroll_enabled: true,
      enroll_auto_approve: false,
    });
  });
});
