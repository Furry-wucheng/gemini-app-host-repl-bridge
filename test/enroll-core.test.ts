import { describe, expect, it } from "vitest";
import {
  AGENT_CLOSE_CODE_REPLACED,
  AGENT_CLOSE_CODE_REVOKED,
  checkWorkerPreflight,
  DEFAULT_AGENT_CAPABILITIES,
  DEFAULT_MAX_DYNAMIC_NODES,
  extractBearerToken,
  isValidNodeId,
  MAX_DYNAMIC_NODES_CEILING,
  MAX_ENROLL_BODY_BYTES,
  mergeNodes,
  NODE_ID_MAX_LEN,
  normalizeNodeId,
  parseAutoApproveFlag,
  parseMaxDynamicNodes,
  resolveDefaultNodeId,
  timingSafeEqualUtf8,
  validateEnrollRequest,
} from "../src/hub/enroll-core.js";

describe("enroll-core", () => {
  it("exports expected constants", () => {
    expect(AGENT_CLOSE_CODE_REPLACED).toBe(4000);
    expect(AGENT_CLOSE_CODE_REVOKED).toBe(4003);
    expect(DEFAULT_MAX_DYNAMIC_NODES).toBe(50);
    expect(MAX_DYNAMIC_NODES_CEILING).toBe(500);
    expect(MAX_ENROLL_BODY_BYTES).toBe(64 * 1024);
    expect(DEFAULT_AGENT_CAPABILITIES).toEqual([
      "shell_exec",
      "shell_bg",
      "js_eval",
      "read_image",
      "host_status",
    ]);
  });

  it("compares UTF-8 strings safely with timingSafeEqualUtf8", () => {
    expect(timingSafeEqualUtf8("abc", "abc")).toBe(true);
    expect(timingSafeEqualUtf8("héllo-🔐", "héllo-🔐")).toBe(true);
    expect(timingSafeEqualUtf8("abc", "abd")).toBe(false);
    expect(timingSafeEqualUtf8("abc", "abcd")).toBe(false);
    expect(timingSafeEqualUtf8("", "")).toBe(true);
    expect(timingSafeEqualUtf8("", "a")).toBe(false);
    expect(timingSafeEqualUtf8(null as unknown as string, "a")).toBe(false);
  });

  it("extracts Bearer tokens strictly", () => {
    expect(extractBearerToken("Bearer secret-123")).toBe("secret-123");
    expect(extractBearerToken("Bearer   padded  ")).toBe("padded");
    expect(extractBearerToken("Bearer   ")).toBeNull();
    expect(extractBearerToken("bearer lower")).toBeNull();
    expect(extractBearerToken("Basic abc")).toBeNull();
    expect(extractBearerToken(null)).toBeNull();
    expect(extractBearerToken(undefined)).toBeNull();
  });

  it("validates and normalizes node IDs", () => {
    expect(isValidNodeId("mac")).toBe(true);
    expect(isValidNodeId("gpu-01.us_west")).toBe(true);
    expect(isValidNodeId("a".repeat(NODE_ID_MAX_LEN))).toBe(true);
    expect(isValidNodeId("a".repeat(NODE_ID_MAX_LEN + 1))).toBe(false);
    expect(isValidNodeId("")).toBe(false);
    expect(isValidNodeId("-leading")).toBe(false);
    expect(isValidNodeId(".dot")).toBe(false);
    expect(isValidNodeId("_under")).toBe(false);
    expect(isValidNodeId("UpperCase")).toBe(false);
    expect(isValidNodeId("has space")).toBe(false);
    expect(isValidNodeId("a/b")).toBe(false);

    expect(normalizeNodeId("  My-MacBook.Local  ")).toBe("my-macbook.local");
    expect(normalizeNodeId("Alice's Linux Box!!")).toBe("alice-s-linux-box");
    expect(normalizeNodeId("...___---abc---___...")).toBe("abc");
    expect(normalizeNodeId("!!!")).toBe("");
    expect(normalizeNodeId("   ")).toBe("");
    expect(normalizeNodeId(`${"a".repeat(63)}-b`)).toBe("a".repeat(63));
    expect(normalizeNodeId("x".repeat(80))).toBe("x".repeat(NODE_ID_MAX_LEN));
  });

  it("validates enrollment request payloads", () => {
    expect(validateEnrollRequest(null)).toMatchObject({ ok: false, status: 400 });
    expect(validateEnrollRequest([])).toMatchObject({ ok: false, status: 400 });
    expect(validateEnrollRequest({})).toMatchObject({ ok: false, status: 400 });
    expect(validateEnrollRequest({ node_id: 123 })).toMatchObject({ ok: false, status: 400 });
    expect(validateEnrollRequest({ node_id: "../escape" })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(validateEnrollRequest({ hostname: "!!!" })).toMatchObject({ ok: false, status: 400 });

    const fromNodeId = validateEnrollRequest({
      node_id: "  GPU-Box.01 ",
      description: `  ${"d".repeat(250)}`,
      tags: ["gpu", " gpu ", "", 42, "linux", ...Array.from({ length: 20 }, (_, i) => `t${i}`)],
      capabilities: ["shell_exec", "shell_exec", "host_status"],
      info: { platform: "linux", hostname: "raw-host" },
    });
    expect(fromNodeId.ok).toBe(true);
    if (fromNodeId.ok) {
      expect(fromNodeId.value.nodeId).toBe("gpu-box.01");
      expect(fromNodeId.value.description).toHaveLength(200);
      expect(fromNodeId.value.tags).toHaveLength(16);
      expect(fromNodeId.value.tags.slice(0, 2)).toEqual(["gpu", "linux"]);
      expect(fromNodeId.value.capabilities).toEqual(["shell_exec", "host_status"]);
      expect(fromNodeId.value.info).toEqual({ platform: "linux", hostname: "raw-host" });
    }

    const fromHostname = validateEnrollRequest({ hostname: "Dev Laptop.local" });
    expect(fromHostname).toEqual({
      ok: true,
      value: {
        nodeId: "dev-laptop.local",
        description: "",
        tags: [],
        capabilities: [...DEFAULT_AGENT_CAPABILITIES],
        info: {},
      },
    });

    const fromInfoHostname = validateEnrollRequest({
      node_id: "   ",
      info: { hostname: "Build_Server_02", platform: "linux" },
    });
    expect(fromInfoHostname.ok).toBe(true);
    if (fromInfoHostname.ok) {
      expect(fromInfoHostname.value.nodeId).toBe("build_server_02");
    }
  });

  it("parses ENROLL_AUTO_APPROVE and MAX_DYNAMIC_NODES flags", () => {
    expect(parseAutoApproveFlag(undefined)).toBe(true);
    expect(parseAutoApproveFlag(null)).toBe(true);
    expect(parseAutoApproveFlag("")).toBe(true);
    expect(parseAutoApproveFlag("   ")).toBe(true);
    expect(parseAutoApproveFlag("1")).toBe(true);
    expect(parseAutoApproveFlag("true")).toBe(true);
    expect(parseAutoApproveFlag("yes")).toBe(true);
    expect(parseAutoApproveFlag("0")).toBe(false);
    expect(parseAutoApproveFlag("false")).toBe(false);
    expect(parseAutoApproveFlag("FALSE")).toBe(false);
    expect(parseAutoApproveFlag("no")).toBe(false);
    expect(parseAutoApproveFlag("off")).toBe(false);

    expect(parseMaxDynamicNodes(undefined)).toBe(50);
    expect(parseMaxDynamicNodes(null)).toBe(50);
    expect(parseMaxDynamicNodes("")).toBe(50);
    expect(parseMaxDynamicNodes("0")).toBe(50);
    expect(parseMaxDynamicNodes("-5")).toBe(50);
    expect(parseMaxDynamicNodes("NaN")).toBe(50);
    expect(parseMaxDynamicNodes("12.9")).toBe(12);
    expect(parseMaxDynamicNodes("1")).toBe(1);
    expect(parseMaxDynamicNodes("9999")).toBe(500);
  });

  it("merges static and dynamic nodes with static precedence and ordering", () => {
    const merged = mergeNodes(
      [
        { id: "mac", token: "static-mac" },
        { id: "nas", token: "static-nas" },
      ],
      [
        { id: "mac", token_hash: "shadowed-dynamic" },
        { id: "linux", token_hash: "dyn-linux" },
      ],
    );
    expect(Array.from(merged.keys())).toEqual(["mac", "nas", "linux"]);
    expect(merged.get("mac")).toEqual({ id: "mac", token: "static-mac", source: "static" });
    expect(merged.get("nas")).toEqual({ id: "nas", token: "static-nas", source: "static" });
    expect(merged.get("linux")).toEqual({
      id: "linux",
      token_hash: "dyn-linux",
      source: "dynamic",
    });
  });

  it("resolves default node ID with persisted -> static -> first active fallback", () => {
    expect(
      resolveDefaultNodeId({
        persistedDefault: "linux",
        staticDefault: "mac",
        activeNodeIds: ["mac", "linux"],
      }),
    ).toBe("linux");

    expect(
      resolveDefaultNodeId({
        persistedDefault: "pending-or-removed",
        staticDefault: "nas",
        activeNodeIds: ["mac", "nas"],
      }),
    ).toBe("nas");

    expect(
      resolveDefaultNodeId({
        persistedDefault: "gone",
        staticDefault: "also-gone",
        activeNodeIds: ["linux", "gpu"],
      }),
    ).toBe("linux");

    expect(
      resolveDefaultNodeId({
        persistedDefault: "mac",
        staticDefault: "mac",
        activeNodeIds: [],
      }),
    ).toBeNull();
  });

  it("short-circuits preflight requests without waking the Durable Object", async () => {
    const base = "https://hub.example.workers.dev";

    // OPTIONS CORS preflight
    const optRes = checkWorkerPreflight(new Request(`${base}/mcp`, { method: "OPTIONS" }), {});
    expect(optRes?.status).toBe(204);
    expect(optRes?.headers.get("access-control-allow-origin")).toBe("*");

    // POST /agent/register when disabled
    const disabledRes = checkWorkerPreflight(
      new Request(`${base}/agent/register`, { method: "POST", body: "{}" }),
      {},
    );
    expect(disabledRes?.status).toBe(403);
    expect(await disabledRes?.json()).toEqual({
      ok: false,
      error: "Dynamic host enrollment is not enabled on this hub.",
    });

    // POST /agent/register with missing or bad token
    const noTokRes = checkWorkerPreflight(
      new Request(`${base}/agent/register`, { method: "POST", body: "{}" }),
      { ENROLL_TOKEN: "enroll-secret" },
    );
    expect(noTokRes?.status).toBe(401);

    const badTokRes = checkWorkerPreflight(
      new Request(`${base}/agent/register`, {
        method: "POST",
        headers: { Authorization: "Bearer wrong" },
        body: "{}",
      }),
      { ENROLL_TOKEN: "enroll-secret" },
    );
    expect(badTokRes?.status).toBe(401);

    // POST /agent/register oversized Content-Length
    const bigRes = checkWorkerPreflight(
      new Request(`${base}/agent/register`, {
        method: "POST",
        headers: {
          Authorization: "Bearer enroll-secret",
          "Content-Length": String(MAX_ENROLL_BODY_BYTES + 1),
        },
        body: "{}",
      }),
      { ENROLL_TOKEN: "enroll-secret" },
    );
    expect(bigRes?.status).toBe(413);

    // POST /agent/register valid passes through (returns null)
    const okReg = checkWorkerPreflight(
      new Request(`${base}/agent/register`, {
        method: "POST",
        headers: {
          Authorization: "Bearer enroll-secret",
          "Content-Length": "20",
        },
        body: '{"node_id":"linux"}',
      }),
      { ENROLL_TOKEN: "  enroll-secret  " },
    );
    expect(okReg).toBeNull();

    // GET /agent/ws without Upgrade: websocket -> 426
    const noUpgrade = checkWorkerPreflight(new Request(`${base}/agent/ws`), {});
    expect(noUpgrade?.status).toBe(426);
    expect(noUpgrade?.headers.get("upgrade")).toBe("websocket");

    // GET /agent/ws without Bearer token -> 401
    const noWsAuth = checkWorkerPreflight(
      new Request(`${base}/agent/ws`, { headers: { Upgrade: "websocket" } }),
      {},
    );
    expect(noWsAuth?.status).toBe(401);

    // GET /agent/ws valid upgrade + Bearer passes through
    const okWs = checkWorkerPreflight(
      new Request(`${base}/agent/ws`, {
        headers: { Upgrade: "WebSocket", Authorization: "Bearer nt_any" },
      }),
      {},
    );
    expect(okWs).toBeNull();

    // Unrelated route passes through
    expect(checkWorkerPreflight(new Request(`${base}/health`), {})).toBeNull();
  });
});
