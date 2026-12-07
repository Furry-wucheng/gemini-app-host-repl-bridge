import { spawn } from "node:child_process";
import crypto from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { inferImageMimeType, MAX_IMAGE_BYTES } from "../runtime/image.js";
import type { SshNodeConfig } from "./config.js";

const SSH_MAX_OUTPUT_BYTES = 65_536;
const MAX_SESSIONS_PER_NODE = 32;

interface SshSessionState {
  cwd: string | null;
  env: Record<string, string>;
}

function shellQuotePosix(str: string): string {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

function appendLimited(
  chunks: Buffer[],
  totalBytes: number,
  chunk: Buffer,
  maxBytes: number,
): { totalBytes: number; truncated: boolean } {
  if (totalBytes >= maxBytes) return { totalBytes, truncated: true };
  const remaining = maxBytes - totalBytes;
  if (chunk.length <= remaining) {
    chunks.push(chunk);
    return { totalBytes: totalBytes + chunk.length, truncated: false };
  }
  chunks.push(chunk.subarray(0, remaining));
  return { totalBytes: maxBytes, truncated: true };
}

function buildSshBaseArgs(cfg: SshNodeConfig): string[] {
  const args = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
  if (cfg.port) {
    args.push("-p", String(cfg.port));
  }
  if (cfg.identity_file) {
    args.push("-i", cfg.identity_file);
  }
  if (cfg.strict_host_key_checking === false) {
    args.push(
      "-o",
      "StrictHostKeyChecking=no",
      "-o",
      "UserKnownHostsFile=/dev/null",
      "-o",
      "LogLevel=ERROR",
    );
  }
  if (Array.isArray(cfg.ssh_options)) {
    for (const opt of cfg.ssh_options) {
      args.push("-o", String(opt));
    }
  }
  args.push(cfg.target);
  return args;
}

export class SshNodeExecutor {
  private readonly sessions = new Map<string, Map<string, SshSessionState>>();

  private touchNodeSession(nodeId: string, sessionId: string, sess: SshSessionState): void {
    let nodeSessions = this.sessions.get(nodeId);
    if (!nodeSessions) {
      nodeSessions = new Map<string, SshSessionState>();
      this.sessions.set(nodeId, nodeSessions);
    }
    nodeSessions.delete(sessionId);
    nodeSessions.set(sessionId, sess);
    while (nodeSessions.size > MAX_SESSIONS_PER_NODE) {
      const oldest = nodeSessions.keys().next().value;
      if (oldest === undefined) break;
      nodeSessions.delete(oldest);
    }
  }

  async executeTool(
    cfg: SshNodeConfig,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    if (toolName === "shell_session_reset") {
      const sid = typeof args.session_id === "string" ? args.session_id.trim() : "";
      if (!sid) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  ok: false,
                  node: cfg.id,
                  error: "Parameter 'session_id' must be a non-empty string.",
                },
                null,
                2,
              ),
            },
          ],
        };
      }
      if (sid === "*") {
        const nodeSessions = this.sessions.get(cfg.id);
        const cleared = nodeSessions ? nodeSessions.size : 0;
        this.sessions.delete(cfg.id);
        return {
          isError: false,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { reset: "all", node: cfg.id, clearedSessions: cleared },
                null,
                2,
              ),
            },
          ],
        };
      }
      const existed = this.sessions.get(cfg.id)?.delete(sid) ?? false;
      return {
        isError: false,
        content: [
          {
            type: "text",
            text: JSON.stringify({ node: cfg.id, session_id: sid, existed }, null, 2),
          },
        ],
      };
    }

    if (toolName === "host_status") {
      const probe = await this.runCommand(cfg, {
        command: 'printf "%s|%s|%s|%s" "$(uname -s)" "$(uname -m)" "$(hostname)" "$(whoami)"',
        timeout_ms: 10_000,
      });
      const parts = probe.stdout.trim().split("|");
      return {
        isError: !probe.ok,
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                ok: probe.ok,
                node: cfg.id,
                type: "ssh",
                target: cfg.target,
                platform: parts[0] || null,
                arch: parts[1] || null,
                hostname: parts[2] || null,
                user: parts[3] || null,
                capabilities: ["shell_exec", "shell_session_reset", "read_image", "host_status"],
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    if (toolName === "read_image") {
      const rawPath = typeof args.path === "string" ? args.path.trim() : "";
      if (!rawPath) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  ok: false,
                  node: cfg.id,
                  error: "read_image requires a non-empty 'path' string.",
                },
                null,
                2,
              ),
            },
          ],
        };
      }
      const quoted = shellQuotePosix(rawPath);
      const script = [
        `p=${quoted}`,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX parameter expansion
        'case "$p" in "~") p="$HOME" ;; "~/"*) p="$HOME/${p#~/}" ;; esac',
        'if [ ! -e "$p" ]; then echo "File not found: $p" >&2; exit 2; fi',
        'if [ -d "$p" ]; then echo "Path is a directory, not an image file: $p" >&2; exit 2; fi',
        'sz=$(wc -c < "$p" | tr -d " \t\r\n")',
        `if [ "$sz" -gt ${MAX_IMAGE_BYTES} ]; then echo "Image exceeds ${MAX_IMAGE_BYTES} byte limit ($sz bytes): $p" >&2; exit 2; fi`,
        'base64 < "$p" | tr -d "\r\n"',
      ].join("; ");
      const probe = await this.runCommand(cfg, {
        command: script,
        timeout_ms: 60_000,
        max_output_bytes: Math.ceil(MAX_IMAGE_BYTES * 1.4) + 1024,
      });
      if (!probe.ok) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  ok: false,
                  node: cfg.id,
                  error:
                    probe.stderr.trim() ||
                    `Failed to read image over SSH (exit ${probe.exit_code})`,
                },
                null,
                2,
              ),
            },
          ],
        };
      }
      const b64 = probe.stdout.trim();
      const buf = Buffer.from(b64, "base64");
      const mimeType =
        typeof args.mime_type === "string" && args.mime_type.trim()
          ? args.mime_type.trim()
          : inferImageMimeType(rawPath, buf);
      return {
        isError: false,
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { ok: true, node: cfg.id, path: rawPath, mimeType, bytes: buf.length },
              null,
              2,
            ),
          },
          { type: "image", data: b64, mimeType },
        ],
      };
    }

    if (toolName !== "shell_exec") {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                ok: false,
                node: cfg.id,
                error: `Tool '${toolName}' is not supported on SSH-only node '${cfg.id}'. Supported tools: shell_exec, shell_session_reset, read_image, host_status.`,
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    const res = await this.runCommand(cfg, args);
    return {
      isError: !res.ok,
      content: [{ type: "text", text: JSON.stringify({ node: cfg.id, ...res }, null, 2) }],
    };
  }

  private runCommand(
    cfg: SshNodeConfig,
    args: Record<string, unknown>,
  ): Promise<{
    ok: boolean;
    exit_code: number | null;
    signal: NodeJS.Signals | null;
    timed_out: boolean;
    cwd: string | null;
    session_id: string | null;
    duration_ms: number;
    stdout: string;
    stderr: string;
    stdout_truncated: boolean;
    stderr_truncated: boolean;
  }> {
    const command = args.command;
    if (typeof command !== "string" || !command.trim()) {
      throw new Error("Parameter 'command' must be a non-empty string.");
    }
    const timeoutMs = Math.max(500, Math.min(600_000, Number(args.timeout_ms) || 30_000));
    const maxBytes = Math.max(
      1024,
      Math.min(2 * 1024 * 1024, Number(args.max_output_bytes) || SSH_MAX_OUTPUT_BYTES),
    );
    const sessionId =
      typeof args.session_id === "string" && args.session_id ? args.session_id : null;
    const cwd = typeof args.cwd === "string" && args.cwd ? args.cwd : null;
    const envArg =
      args.env && typeof args.env === "object" && !Array.isArray(args.env)
        ? (args.env as Record<string, string>)
        : undefined;
    const login = args.login !== false;

    const sess = sessionId
      ? this.sessions.get(cfg.id)?.get(sessionId) || { cwd: null, env: {} }
      : null;
    if (sess && envArg) {
      Object.assign(sess.env, envArg);
    }

    const effectiveCwd = cwd || sess?.cwd || cfg.default_cwd || null;
    const mergedEnv = { ...(sess?.env || {}), ...(envArg || {}) };
    const envPrefix = Object.entries(mergedEnv)
      .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
      .map(([k, v]) => `export ${k}=${shellQuotePosix(v)};`)
      .join(" ");

    const pwdMarker = `__HOST_REPL_SSH_PWD_${crypto.randomBytes(6).toString("hex")}__`;
    const parts: string[] = [];
    if (login) {
      parts.push(
        '{ [ -f "$HOME/.bash_profile" ] && . "$HOME/.bash_profile" || [ -f "$HOME/.profile" ] && . "$HOME/.profile"; } >/dev/null 2>&1 || true; [ -d "$HOME/.local/bin" ] && case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) PATH="$HOME/.local/bin:$PATH"; export PATH ;; esac',
      );
    }
    if (envPrefix) parts.push(envPrefix);
    if (effectiveCwd) parts.push(`cd ${shellQuotePosix(effectiveCwd)} || exit 1`);
    parts.push(command);
    const remoteScript = sess
      ? `${parts.join("\n")}\n__rc=$?\nprintf "\\n${pwdMarker}%s${pwdMarker}" "$PWD"\nexit $__rc`
      : parts.join("\n");

    const sshArgs = [...buildSshBaseArgs(cfg), remoteScript];
    const startedAt = Date.now();

    return new Promise((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let stdoutTruncated = false;
      let stderrTruncated = false;

      const child = spawn("ssh", sshArgs, { stdio: ["ignore", "pipe", "pipe"] });
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 2000).unref();
      }, timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        const r = appendLimited(stdoutChunks, stdoutBytes, chunk, maxBytes);
        stdoutBytes = r.totalBytes;
        if (r.truncated) stdoutTruncated = true;
      });
      child.stderr.on("data", (chunk: Buffer) => {
        const r = appendLimited(stderrChunks, stderrBytes, chunk, maxBytes);
        stderrBytes = r.totalBytes;
        if (r.truncated) stderrTruncated = true;
      });
      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        let stdout = Buffer.concat(stdoutChunks).toString("utf8");
        let finalCwd = effectiveCwd;
        if (sess && sessionId) {
          const markerRe = new RegExp(`\\n?${pwdMarker}(.*?)${pwdMarker}$`);
          const m = stdout.match(markerRe);
          if (m) {
            finalCwd = m[1]?.trim() || finalCwd;
            stdout = stdout.slice(0, m.index);
          }
          sess.cwd = finalCwd;
          this.touchNodeSession(cfg.id, sessionId, sess);
        }

        resolve({
          ok: !timedOut && code === 0,
          exit_code: code,
          signal: signal || null,
          timed_out: timedOut,
          cwd: finalCwd,
          session_id: sessionId,
          duration_ms: Date.now() - startedAt,
          stdout,
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          stdout_truncated: stdoutTruncated,
          stderr_truncated: stderrTruncated,
        });
      });
    });
  }
}
