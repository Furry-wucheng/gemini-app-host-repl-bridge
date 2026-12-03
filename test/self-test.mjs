import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(__dirname, "..");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForHealth(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Server health check timed out");
}

function createBridgeClient(stateDir, port) {
  const proc = spawn(process.execPath, [path.join(REPO_DIR, "src", "bridge.mjs")], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      HOST_REPL_DIR: stateDir,
      HOST_REPL_PORT: String(port),
    },
  });

  const pending = new Map();
  let nextId = 1;

  const rl = readline.createInterface({ input: proc.stdout });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  proc.stderr.on("data", (d) => {
    process.stderr.write(`[bridge-stderr] ${d}`);
  });

  function request(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`RPC timeout for ${method}`));
      }, 15_000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  function notify(method, params = {}) {
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  function close() {
    proc.stdin.end();
    proc.kill("SIGTERM");
  }

  return { request, notify, close };
}

async function run() {
  const isWin = process.platform === "win32";
  const port = await getFreePort();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-test-"));
  const zdotDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-zdotdir-"));
  const customBinDir = "/tmp/host-repl-custom-rc-bin";
  fs.writeFileSync(
    path.join(zdotDir, ".zshrc"),
    [
      'echo "noisy-rc-startup-banner"',
      'export TEST_RC_INHERITED_VAR="from-zshrc-ok"',
      `export PATH="${customBinDir}:$PATH"`,
    ].join("\n") + "\n",
    "utf8"
  );
  const token = crypto.randomBytes(24).toString("hex");
  fs.writeFileSync(path.join(stateDir, "token"), token + "\n", { mode: 0o600 });

  const serverProc = spawn(process.execPath, [path.join(REPO_DIR, "src", "server.mjs")], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      ...(isWin ? {} : { ZDOTDIR: zdotDir, HOST_REPL_SHELL: "/bin/zsh" }),
      HOST_REPL_DIR: stateDir,
      HOST_REPL_PORT: String(port),
    },
  });

  serverProc.stderr.on("data", (d) => process.stderr.write(`[server-stderr] ${d}`));

  let client;
  try {
    const health = await waitForHealth(port);
    assert.equal(health.ok, true);
    assert.equal(health.transport, "streamable-http");

    // 1. Verify unauthorized requests are rejected
    const unauth = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(unauth.status, 401);

    // 2. Connect via stdio bridge
    client = createBridgeClient(stateDir, port);

    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "self-test", version: "1.0.0" },
    });
    assert.equal(init.result.serverInfo.name, "gemini-host-repl-bridge");
    client.notify("notifications/initialized");

    const toolsResp = await client.request("tools/list");
    const toolNames = toolsResp.result.tools.map((t) => t.name);
    for (const expected of [
      "shell_exec",
      "shell_session_reset",
      "shell_bg_start",
      "shell_bg_status",
      "shell_bg_kill",
      "js_eval",
      "js_reset",
      "host_status",
    ]) {
      assert.ok(toolNames.includes(expected), `Missing tool: ${expected}`);
    }

    const callTool = async (name, args = {}) => {
      const resp = await client.request("tools/call", { name, arguments: args });
      return {
        isError: Boolean(resp.result.isError),
        data: JSON.parse(resp.result.content[0].text),
      };
    };

    // 3. host_status + startup interactive shell env inheritance
    const status = await callTool("host_status");
    assert.equal(status.isError, false);
    assert.equal(status.data.ok, true);
    assert.equal(status.data.port, port);
    if (!isWin) {
      assert.equal(status.data.shell_env.loaded, true);
      assert.ok(status.data.shell_env.var_count > 0);

      // 3b. Verify .zshrc env & PATH order inherited by both shell_exec (without rc banner noise) and js_eval
      const rcShell = await callTool("shell_exec", {
        command: 'printf "%s|%s" "$TEST_RC_INHERITED_VAR" "${PATH%%:*}"',
      });
      assert.equal(rcShell.isError, false);
      assert.equal(rcShell.data.stdout, `from-zshrc-ok|${customBinDir}`);

      const rcJs = await callTool("js_eval", {
        session_id: "rc-check",
        code: "process.env.TEST_RC_INHERITED_VAR",
      });
      assert.equal(rcJs.isError, false);
      assert.equal(rcJs.data.result, "'from-zshrc-ok'");
    }

    // 4. shell_exec basic + stateful cwd persistence
    const tmpSub = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-cwd-"));
    const sh1 = await callTool("shell_exec", {
      command: isWin ? `Set-Location -LiteralPath "${tmpSub}"; (Get-Location).Path` : `cd "${tmpSub}" && pwd`,
      session_id: "s1",
      login: false,
    });
    assert.equal(sh1.isError, false);
    assert.equal(fs.realpathSync(sh1.data.cwd), fs.realpathSync(tmpSub));

    const sh2 = await callTool("shell_exec", {
      command: isWin ? "(Get-Location).Path" : "pwd",
      session_id: "s1",
      login: false,
    });
    assert.equal(sh2.isError, false);
    assert.equal(fs.realpathSync(sh2.data.stdout.trim()), fs.realpathSync(tmpSub));

    // Non-zero exit code
    const shFail = await callTool("shell_exec", {
      command: isWin ? "[Console]::Error.WriteLine('fail-msg'); exit 7" : "echo fail-msg >&2; exit 7",
      login: false,
    });
    assert.equal(shFail.isError, true);
    assert.equal(shFail.data.exit_code, 7);
    assert.match(shFail.data.stderr, /fail-msg/);

    // Reset shell session
    const shReset = await callTool("shell_session_reset", { session_id: "s1" });
    assert.equal(shReset.data.existed, true);
    fs.rmSync(tmpSub, { recursive: true, force: true });

    // 5. Background shell job lifecycle
    const bgStart = await callTool("shell_bg_start", {
      command: isWin ? "Write-Output 'bg-started'; Start-Sleep -Seconds 30" : "echo bg-started; sleep 30",
      login: false,
    });
    assert.equal(bgStart.isError, false);
    assert.ok(bgStart.data.job_id);
    await new Promise((r) => setTimeout(r, 250));

    const bgStat = await callTool("shell_bg_status", { job_id: bgStart.data.job_id });
    assert.equal(bgStat.data.running, true);
    assert.match(bgStat.data.stdout, /bg-started/);

    const bgKill = await callTool("shell_bg_kill", { job_id: bgStart.data.job_id });
    assert.equal(bgKill.data.was_running, true);

    // 6. JS REPL persistence, console capture, top-level await, require, and reset
    const js1 = await callTool("js_eval", {
      session_id: "r1",
      code: 'var counter = 10; console.log("init", counter); counter + 5',
    });
    assert.equal(js1.isError, false);
    assert.equal(js1.data.result, "15");
    assert.equal(js1.data.console, "init 10");

    const js2 = await callTool("js_eval", {
      session_id: "r1",
      code: "counter += 32; counter",
    });
    assert.equal(js2.isError, false);
    assert.equal(js2.data.result, "42");

    const jsAsync = await callTool("js_eval", {
      session_id: "r1",
      code: 'const os = require("node:os"); await Promise.resolve(os.platform() + ":" + counter)',
    });
    assert.equal(jsAsync.isError, false);
    assert.match(jsAsync.data.result, new RegExp(`${process.platform}:42`));

    const jsReset = await callTool("js_reset", { session_id: "r1" });
    assert.equal(jsReset.data.existed, true);

    const jsAfterReset = await callTool("js_eval", {
      session_id: "r1",
      code: "typeof counter",
    });
    assert.equal(jsAfterReset.data.result, "'undefined'");

    // 6b. JS REPL cwd applies to process.cwd() and relative fs paths without concurrent races
    const cwdDirA = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-cwd-a-"));
    const cwdDirB = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-cwd-b-"));
    fs.writeFileSync(path.join(cwdDirA, "marker.txt"), "from-a", "utf8");
    fs.writeFileSync(path.join(cwdDirB, "marker.txt"), "from-b", "utf8");
    try {
      const [jsCwdA, jsCwdB] = await Promise.all([
        callTool("js_eval", {
          session_id: "cwd-a",
          cwd: cwdDirA,
          code: 'await new Promise((r) => setTimeout(r, 40)); const f = require("node:fs"); f.readFileSync("marker.txt", "utf8") + "|" + process.cwd()',
        }),
        callTool("js_eval", {
          session_id: "cwd-b",
          cwd: cwdDirB,
          code: 'const f = require("node:fs"); f.readFileSync("marker.txt", "utf8") + "|" + process.cwd()',
        }),
      ]);
      assert.equal(jsCwdA.isError, false);
      assert.equal(jsCwdB.isError, false);
      assert.ok(jsCwdA.data.result.includes("from-a|" + fs.realpathSync(cwdDirA)));
      assert.ok(jsCwdB.data.result.includes("from-b|" + fs.realpathSync(cwdDirB)));
    } finally {
      fs.rmSync(cwdDirA, { recursive: true, force: true });
      fs.rmSync(cwdDirB, { recursive: true, force: true });
    }

    // 7. Verify audit log was written
    const auditLog = fs.readFileSync(path.join(stateDir, "audit.jsonl"), "utf8");
    assert.ok(auditLog.includes('"tool":"shell_exec"'));
    assert.ok(auditLog.includes('"tool":"js_eval"'));

    console.log("ALL SELF-TESTS PASSED!");
  } finally {
    if (client) client.close();
    serverProc.kill("SIGTERM");
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(zdotDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("SELF-TEST FAILED:", err);
  process.exit(1);
});
