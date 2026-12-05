import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NodeRegistry } from "../src/node-registry.mjs";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-reload-"));
const cfgPath = path.join(tmpDir, "nodes.json");

try {
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      default_node: "hub",
      local_node: { id: "hub", description: "Hub" },
      nodes: [
        {
          id: "phone",
          type: "agent",
          token: "tok_phone_1",
          description: "Android phone",
          capabilities: ["shell_exec", "shell_bg", "shell_session_reset", "host_status"],
        },
      ],
    }),
    "utf8"
  );

  const reg = new NodeRegistry({ configPath: cfgPath, localDefaultShell: "/bin/bash" });

  // Verify local node listNodes() works and offline agent uses static capabilities
  let listed = reg.listNodes();
  assert.equal(listed.total, 2);
  const localNode = listed.nodes.find((n) => n.id === "hub");
  assert.equal(localNode.online, true);
  assert.deepEqual(localNode.capabilities, ["shell_exec", "shell_bg", "js_eval", "host_status"]);

  let phone = listed.nodes.find((n) => n.id === "phone");
  assert.equal(phone.online, false);
  assert.deepEqual(phone.capabilities, ["shell_exec", "shell_bg", "shell_session_reset", "host_status"]);

  // Simulate connected agent + lastAgentInfo cache
  const fakeRes = { writableEnded: false, end() { this.writableEnded = true; } };
  const fakeHeartbeat = setInterval(() => {}, 60_000);
  fakeHeartbeat.unref();
  const phoneInfo = {
    platform: "android",
    arch: "arm64",
    hostname: "Xiaomi 17 Pro Max",
    node_version: "go1.26.4 (agent-go)",
    default_shell: "/system/bin/sh",
    capabilities: ["shell_exec", "shell_bg", "shell_session_reset", "host_status"],
  };
  reg.agentConnections.set("phone", {
    res: fakeRes,
    heartbeat: fakeHeartbeat,
    info: phoneInfo,
    connectedAt: Date.now(),
  });
  reg.lastAgentInfo.set("phone", phoneInfo);

  // Hot-reload adding a second node must keep 'phone' connected
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      default_node: "hub",
      local_node: { id: "hub", description: "Hub" },
      nodes: [
        { id: "phone", type: "agent", token: "tok_phone_1", description: "Android phone" },
        { id: "router", type: "ssh", target: "root@example.com", port: 23 },
      ],
    }),
    "utf8"
  );
  const reloadRes = reg.reload();
  assert.equal(reloadRes.ok, true);
  assert.deepEqual(reloadRes.added, ["router"]);
  assert.deepEqual(reloadRes.removed, []);
  assert.equal(fakeRes.writableEnded, false);
  assert.equal(reg.agentConnections.has("phone"), true);

  // Invalid JSON on reload must fail atomically without dropping current state
  fs.writeFileSync(cfgPath, "{ broken json", "utf8");
  assert.throws(() => reg.reload());
  assert.equal(reg.nodes.size, 3);
  assert.equal(fakeRes.writableEnded, false);

  // When agent goes offline, lastAgentInfo keeps metadata & capabilities intact
  clearInterval(fakeHeartbeat);
  reg.agentConnections.delete("phone");
  listed = reg.listNodes();
  phone = listed.nodes.find((n) => n.id === "phone");
  assert.equal(phone.online, false);
  assert.equal(phone.platform, "android");
  assert.equal(phone.hostname, "Xiaomi 17 Pro Max");
  assert.deepEqual(phone.capabilities, ["shell_exec", "shell_bg", "shell_session_reset", "host_status"]);

  console.log("node-registry-reload-test PASS");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
