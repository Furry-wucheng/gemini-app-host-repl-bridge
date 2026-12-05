import os from "node:os";

function parseSseBlock(block) {
  let event = "message";
  const dataLines = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}

export async function runAgentClient({
  hubUrl,
  nodeToken,
  nodeId,
  router,
  shellRuntime,
}) {
  if (!hubUrl) {
    throw new Error("Hub URL is required (--connect <url> or HOST_REPL_HUB_URL).");
  }
  if (!nodeToken) {
    throw new Error("Node token is required (HOST_REPL_NODE_TOKEN).");
  }

  const baseUrl = hubUrl.replace(/\/+$/, "").replace(/\/mcp$/, "");
  const readTimeoutMs = Math.max(15_000, Number(process.env.HOST_REPL_READ_TIMEOUT_MS || 65_000));
  let stopped = false;
  let activeAbort = null;
  let backoffMs = 1000;

  const stop = (sig) => {
    if (stopped) return;
    stopped = true;
    console.log(`[host-repl-agent] shutting down (${sig})...`);
    if (activeAbort) activeAbort.abort();
    shellRuntime.cleanupAll();
    process.exit(0);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  const buildHeaders = () => {
    const info = {
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      user: os.userInfo().username,
      home: os.homedir(),
      node_version: process.version,
      default_shell: shellRuntime.getStats().default_shell,
    };
    const headers = {
      Authorization: `Bearer ${nodeToken}`,
      Accept: "text/event-stream",
      "X-Node-Info": Buffer.from(JSON.stringify(info), "utf8").toString("base64"),
    };
    if (nodeId) {
      headers["X-Node-Id"] = nodeId;
    }
    return headers;
  };

  async function handleCall(callMsg) {
    const { req_id, tool, args } = callMsg;
    let body;
    try {
      const mcpResult = await router.callTool(tool, args || {});
      body = { req_id, ok: true, mcpResult };
    } catch (err) {
      body = { req_id, ok: false, error: err?.message || String(err) };
    }

    const headers = {
      Authorization: `Bearer ${nodeToken}`,
      "Content-Type": "application/json",
    };
    if (nodeId) headers["X-Node-Id"] = nodeId;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(`${baseUrl}/agent/result`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        if (res.ok || res.status === 404 || res.status === 401) break;
        throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        if (attempt === 3) {
          console.error(`[host-repl-agent] failed to post result for ${req_id}: ${err?.message || err}`);
        } else {
          await new Promise((r) => setTimeout(r, attempt * 300));
        }
      }
    }
  }

  while (!stopped) {
    activeAbort = new AbortController();
    try {
      console.log(`[host-repl-agent] connecting to ${baseUrl}/agent/stream...`);
      const res = await fetch(`${baseUrl}/agent/stream`, {
        method: "GET",
        headers: buildHeaders(),
        signal: activeAbort.signal,
      });

      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}: ${txt.trim() || res.statusText}`);
      }
      if (!res.body) {
        throw new Error("Empty response stream from hub");
      }

      backoffMs = 1000;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      let idleTimer = null;
      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          console.error(`[host-repl-agent] SSE stream idle for ${readTimeoutMs}ms, aborting to reconnect...`);
          if (activeAbort) activeAbort.abort();
        }, readTimeoutMs);
        idleTimer.unref?.();
      };
      resetIdleTimer();
      try {
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        resetIdleTimer();
        buffer += decoder.decode(value, { stream: true });

        let sepIdx;
        while ((sepIdx = buffer.search(/\r?\n\r?\n/)) !== -1) {
          const block = buffer.slice(0, sepIdx);
          const sepMatch = buffer.slice(sepIdx).match(/^\r?\n\r?\n/);
          buffer = buffer.slice(sepIdx + (sepMatch ? sepMatch[0].length : 2));

          const parsed = parseSseBlock(block);
          if (!parsed) continue;
          if (parsed.event === "ready") {
            const info = JSON.parse(parsed.data);
            console.log(`[host-repl-agent] connected as node '${info.node_id}'`);
          } else if (parsed.event === "call") {
            const callMsg = JSON.parse(parsed.data);
            handleCall(callMsg);
          }
        }
      }
      } finally {
        if (idleTimer) clearTimeout(idleTimer);
      }
    } catch (err) {
      if (stopped) break;
      console.error(`[host-repl-agent] connection error: ${err?.message || err}`);
    }

    if (stopped) break;
    console.log(`[host-repl-agent] reconnecting in ${backoffMs}ms...`);
    await new Promise((r) => setTimeout(r, backoffMs));
    backoffMs = Math.min(15_000, backoffMs * 2);
  }
}
