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

function toWebSocketUrl(baseUrl) {
  if (/^wss?:\/\//i.test(baseUrl)) {
    return baseUrl.endsWith("/agent/ws") ? baseUrl : `${baseUrl}/agent/ws`;
  }
  const wsBase = baseUrl.replace(/^http:\/\//i, "ws://").replace(/^https:\/\//i, "wss://");
  return `${wsBase}/agent/ws`;
}

function toHttpBaseUrl(baseUrl) {
  return baseUrl
    .replace(/^ws:\/\//i, "http://")
    .replace(/^wss:\/\//i, "https://")
    .replace(/\/agent\/ws$/, "");
}

export async function runAgentClient({
  hubUrl,
  nodeToken,
  nodeId,
  router,
  shellRuntime,
  transport = process.env.HOST_REPL_AGENT_TRANSPORT || "auto",
}) {
  if (!hubUrl) {
    throw new Error("Hub URL is required (--connect <url> or HOST_REPL_HUB_URL).");
  }
  if (!nodeToken) {
    throw new Error("Node token is required (HOST_REPL_NODE_TOKEN).");
  }

  const normalizedUrl = hubUrl.replace(/\/+$/, "").replace(/\/mcp$/, "");
  const explicitWsUrl = /^wss?:\/\//i.test(normalizedUrl);
  const mode = explicitWsUrl ? "ws" : String(transport || "auto").toLowerCase();
  const wsUrl = toWebSocketUrl(normalizedUrl);
  const httpBaseUrl = toHttpBaseUrl(normalizedUrl);

  const readTimeoutMs = Math.max(15_000, Number(process.env.HOST_REPL_READ_TIMEOUT_MS || 65_000));
  const wsPingMs = Math.max(5_000, Number(process.env.HOST_REPL_WS_PING_MS || 30_000));
  let stopped = false;
  let activeAbort = null;
  let activeWs = null;
  let backoffMs = 1000;
  let preferSseFallback = false;

  const stop = (sig) => {
    if (stopped) return;
    stopped = true;
    console.log(`[host-repl-agent] shutting down (${sig})...`);
    if (activeAbort) activeAbort.abort();
    if (activeWs) {
      try {
        activeWs.close(1000, "Agent shutting down");
      } catch {
        // ignore
      }
    }
    shellRuntime.cleanupAll();
    process.exit(0);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  const buildNodeInfo = () => ({
    platform: process.platform,
    arch: process.arch,
    hostname: os.hostname(),
    user: os.userInfo().username,
    home: os.homedir(),
    node_version: process.version,
    default_shell: shellRuntime.getStats().default_shell,
  });

  const buildHeaders = (extra = {}) => {
    const headers = {
      Authorization: `Bearer ${nodeToken}`,
      "X-Node-Info": Buffer.from(JSON.stringify(buildNodeInfo()), "utf8").toString("base64"),
      ...extra,
    };
    if (nodeId) {
      headers["X-Node-Id"] = nodeId;
    }
    return headers;
  };

  async function executeToolCall(callMsg) {
    const { req_id, tool, args } = callMsg;
    try {
      const mcpResult = await router.callTool(tool, args || {});
      return { req_id, ok: true, mcpResult };
    } catch (err) {
      return { req_id, ok: false, error: err?.message || String(err) };
    }
  }

  async function handleSseCall(callMsg) {
    const body = await executeToolCall(callMsg);
    const headers = {
      Authorization: `Bearer ${nodeToken}`,
      "Content-Type": "application/json",
    };
    if (nodeId) headers["X-Node-Id"] = nodeId;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(`${httpBaseUrl}/agent/result`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        if (res.ok || res.status === 404 || res.status === 401) break;
        throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        if (attempt === 3) {
          console.error(`[host-repl-agent] failed to post result for ${callMsg.req_id}: ${err?.message || err}`);
        } else {
          await new Promise((r) => setTimeout(r, attempt * 300));
        }
      }
    }
  }

  function connectWebSocketOnce() {
    return new Promise((resolve) => {
      if (typeof WebSocket !== "function") {
        resolve({ opened: false, error: new Error("Global WebSocket is not available in this Node.js runtime") });
        return;
      }

      console.log(`[host-repl-agent] connecting via WebSocket to ${wsUrl}...`);
      let opened = false;
      let settled = false;
      let lastError = null;
      let pingTimer = null;
      let idleTimer = null;

      let ws;
      try {
        ws = new WebSocket(wsUrl, {
          headers: buildHeaders(),
        });
      } catch (err) {
        resolve({ opened: false, error: err });
        return;
      }
      activeWs = ws;

      const clearTimers = () => {
        if (pingTimer) clearInterval(pingTimer);
        if (idleTimer) clearTimeout(idleTimer);
        pingTimer = null;
        idleTimer = null;
      };

      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          console.error(`[host-repl-agent] WebSocket idle for ${readTimeoutMs}ms, closing to reconnect...`);
          try {
            ws.close(4001, "Idle timeout");
          } catch {
            // ignore
          }
        }, readTimeoutMs);
        idleTimer.unref?.();
      };

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (activeWs === ws) activeWs = null;
        resolve(result);
      };

      ws.addEventListener("open", () => {
        opened = true;
        backoffMs = 1000;
        resetIdleTimer();
        pingTimer = setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          try {
            ws.send("ping");
          } catch {
            // ignore
          }
        }, wsPingMs);
        pingTimer.unref?.();
      });

      ws.addEventListener("message", async (evt) => {
        resetIdleTimer();
        const data = typeof evt.data === "string" ? evt.data : String(evt.data);
        if (data === "pong") return;

        let msg;
        try {
          msg = JSON.parse(data);
        } catch {
          return;
        }

        if (msg.type === "ready") {
          console.log(`[host-repl-agent] connected via WebSocket as node '${msg.node_id}'`);
        } else if (msg.type === "call") {
          const result = await executeToolCall(msg);
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: "result", ...result }));
            } catch (err) {
              console.error(`[host-repl-agent] failed to send WS result for ${msg.req_id}: ${err?.message || err}`);
            }
          }
        }
      });

      ws.addEventListener("error", (evt) => {
        lastError = evt?.error || new Error(evt?.message || "WebSocket connection failed");
        if (!opened) {
          finish({ opened: false, error: lastError });
        }
      });

      ws.addEventListener("close", (evt) => {
        finish({
          opened,
          code: evt?.code,
          reason: evt?.reason,
          error: lastError,
        });
      });
    });
  }

  async function connectSseOnce() {
    activeAbort = new AbortController();
    console.log(`[host-repl-agent] connecting via SSE to ${httpBaseUrl}/agent/stream...`);
    const res = await fetch(`${httpBaseUrl}/agent/stream`, {
      method: "GET",
      headers: buildHeaders({ Accept: "text/event-stream" }),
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
            handleSseCall(callMsg);
          }
        }
      }
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
    }
  }

  while (!stopped) {
    try {
      const tryWs = mode === "ws" || (mode === "auto" && !preferSseFallback);
      if (tryWs) {
        const wsOutcome = await connectWebSocketOnce();
        if (stopped) break;
        if (!wsOutcome.opened && mode === "auto") {
          console.log("[host-repl-agent] WebSocket handshake failed, trying SSE fallback...");
          try {
            preferSseFallback = true;
            await connectSseOnce();
          } catch (sseErr) {
            if (/HTTP 404\b/.test(String(sseErr?.message || ""))) {
              preferSseFallback = false;
            }
            throw sseErr;
          }
        } else if (!wsOutcome.opened && wsOutcome.error) {
          throw wsOutcome.error;
        }
      } else {
        await connectSseOnce();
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
