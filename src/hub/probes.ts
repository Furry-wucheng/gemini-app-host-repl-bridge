import net from "node:net";

export const DEFAULT_PROBE_INTERVAL_MS = 30_000;
export const DEFAULT_PROBE_TIMEOUT_MS = 4_000;

export interface ProbeResult {
  online: boolean;
  latencyMs: number | null;
  error: string | null;
}

export interface NodeProbeStatus extends ProbeResult {
  checkedAt: string;
}

function parseSshHost(target: string): string {
  const raw = String(target || "").trim();
  const atIdx = raw.lastIndexOf("@");
  const hostPart = atIdx >= 0 ? raw.slice(atIdx + 1) : raw;
  if (hostPart.startsWith("[") && hostPart.endsWith("]")) {
    return hostPart.slice(1, -1);
  }
  return hostPart;
}

export function probeSshBanner(
  target: string,
  port = 22,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<ProbeResult> {
  const host = parseSshHost(target);
  if (!host) {
    return Promise.resolve({ online: false, latencyMs: null, error: "Invalid SSH target" });
  }
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let settled = false;
    let buf = "";

    const socket = net.createConnection({ host, port: Number(port) || 22 });
    const finish = (online: boolean, error: string | null = null) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve({ online, latencyMs: Date.now() - startedAt, error });
    };

    socket.setTimeout(timeoutMs);
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (buf.includes("SSH-")) {
        finish(true, null);
      } else if (buf.length > 256) {
        finish(false, "Invalid SSH banner");
      }
    });
    socket.on("timeout", () => finish(false, "Timeout"));
    socket.on("error", (err: NodeJS.ErrnoException) =>
      finish(false, err.code || err.message || "Connection error"),
    );
    socket.on("end", () => finish(false, "Closed before SSH banner"));
    socket.on("close", () => finish(false, "Closed before SSH banner"));
  });
}

export async function probeHttpEndpoint(
  baseUrl: string,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<ProbeResult> {
  const startedAt = Date.now();
  try {
    const normalized = baseUrl.replace(/\/+$/, "").replace(/\/mcp$/, "");
    const res = await fetch(`${normalized}/health`, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - startedAt;
    if (res.status < 500) {
      return { online: true, latencyMs, error: null };
    }
    return { online: false, latencyMs, error: `HTTP ${res.status}` };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    return {
      online: false,
      latencyMs: Date.now() - startedAt,
      error: e.name === "TimeoutError" ? "Timeout" : e.cause?.code || e.message || "Unreachable",
    };
  }
}
