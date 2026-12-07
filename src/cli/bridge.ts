#!/usr/bin/env node
import readline from "node:readline";
import { readTokenOrThrow } from "../infra/auth.js";
import { loadConfig } from "../infra/config.js";

const config = loadConfig();
const token = readTokenOrThrow(config.tokenPath);
let sessionId: string | null = null;
let initGate: Promise<void> | null = null;

interface JsonRpcMessage {
  id?: string | number | null;
  method?: string;
  [key: string]: unknown;
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });

let stdoutClosed = false;
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED") {
    stdoutClosed = true;
    process.exit(0);
  }
  throw err;
});

function writeStdoutLine(line: string): void {
  if (stdoutClosed || process.stdout.destroyed || !process.stdout.writable) return;
  process.stdout.write(`${line}\n`);
}

async function forwardMessage(msg: JsonRpcMessage): Promise<void> {
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    };
    if (sessionId) {
      headers["Mcp-Session-Id"] = sessionId;
    }

    const res = await fetch(config.bridgeUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(msg),
    });

    const returnedSession = res.headers.get("mcp-session-id");
    if (returnedSession) {
      sessionId = returnedSession;
    }

    if (res.status === 202) return;

    const text = await res.text();
    if (!res.ok) {
      if (msg.id !== undefined && msg.id !== null) {
        writeStdoutLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            error: {
              code: -32603,
              message: `host-repl-mcp HTTP ${res.status}: ${text.trim() || res.statusText}`,
            },
          }),
        );
      }
      return;
    }

    if (text.trim()) {
      writeStdoutLine(text.trim());
    }
  } catch (err) {
    if (msg.id !== undefined && msg.id !== null) {
      writeStdoutLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32603,
            message: `host-repl-mcp bridge error: ${err instanceof Error ? err.message : String(err)}`,
          },
        }),
      );
    }
  }
}

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg: JsonRpcMessage;
  try {
    msg = JSON.parse(trimmed) as JsonRpcMessage;
  } catch {
    return;
  }

  if (msg.method === "initialize") {
    initGate = forwardMessage(msg);
    return;
  }

  const gate = initGate;
  if (gate) {
    void gate.then(() => forwardMessage(msg));
  } else {
    void forwardMessage(msg);
  }
});

rl.on("close", () => {
  if (!sessionId) return;
  fetch(config.bridgeUrl, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
      "Mcp-Session-Id": sessionId,
    },
  }).catch(() => {});
});
