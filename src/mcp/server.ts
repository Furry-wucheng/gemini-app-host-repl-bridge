import os from "node:os";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { AuditLogger } from "../infra/audit.js";
import type { JsReplRuntime } from "../runtime/js-repl.js";
import type { ShellRuntime } from "../runtime/shell.js";
import type { ShellEnvStatus } from "../runtime/shell-env.js";
import type { UpstreamServerStatus } from "./upstream/manager.js";

export const SERVER_INFO = {
  name: "gemini-host-repl-bridge",
  version: "1.0.0",
} as const;

export interface McpServerDeps {
  shellRuntime: ShellRuntime;
  jsRepl: JsReplRuntime;
  auditLogger?: AuditLogger;
  startedAt?: number;
  port?: number | null;
  shellEnvReady?: Promise<ShellEnvStatus> | null;
  getShellEnvStatus?: () => ShellEnvStatus;
  getUpstreamMcpStatus?: () => UpstreamServerStatus[];
}

function summarizeForAudit(name: string, args: Record<string, unknown>): Record<string, unknown> {
  if (name === "shell_exec" || name === "shell_bg_start") {
    return {
      command: String(args.command ?? "").slice(0, 300),
      cwd: args.cwd ?? null,
      session_id: args.session_id ?? null,
    };
  }
  if (name === "js_eval") {
    return {
      code: String(args.code ?? "").slice(0, 300),
      session_id: args.session_id ?? "default",
      cwd: args.cwd ?? null,
    };
  }
  return args;
}

function jsonToolResult(payload: unknown, isError = false): CallToolResult {
  return {
    isError,
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

export function createMcpServer(deps: McpServerDeps): McpServer {
  const {
    shellRuntime,
    jsRepl,
    auditLogger,
    startedAt = Date.now(),
    port = null,
    shellEnvReady = null,
    getShellEnvStatus,
    getUpstreamMcpStatus,
  } = deps;

  const server = new McpServer(SERVER_INFO, {
    instructions:
      "Unsandboxed host shell and persistent Node.js REPL with integrated upstream MCP tools. " +
      "Inside js_eval, use the global `mcp` object (`mcp.status()`, `await mcp.search(query?)`, `await mcp.describe(server, tool?)`, `await mcp.<server>.<tool>(args)`, `await mcp.auth(server)`, `await mcp.reload()`). " +
      "Upstream MCP servers are configured in ~/.local/share/host-repl-mcp/mcp-servers.json (or HOST_REPL_MCP_CONFIG).",
  });

  const runAudited = async <TArgs extends Record<string, unknown>>(
    tool: string,
    args: TArgs,
    fn: () =>
      | Promise<{ payload: unknown; isError?: boolean }>
      | { payload: unknown; isError?: boolean },
  ): Promise<CallToolResult> => {
    const callStarted = Date.now();
    if (shellEnvReady) {
      await shellEnvReady;
    }
    try {
      const { payload, isError = false } = await fn();
      auditLogger?.write({
        tool,
        args: summarizeForAudit(tool, args),
        ok: !isError,
        duration_ms: Date.now() - callStarted,
      });
      return jsonToolResult(payload, isError);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      auditLogger?.write({
        tool,
        args: summarizeForAudit(tool, args),
        ok: false,
        error,
        duration_ms: Date.now() - callStarted,
      });
      return jsonToolResult({ ok: false, error }, true);
    }
  };

  server.registerTool(
    "shell_exec",
    {
      description:
        "Execute an unsandboxed shell command directly on the host machine (outside the client sandbox). On Windows, PowerShell runs via UTF-8 -EncodedCommand automatically. Args: { command (required), cwd?, env?, session_id?, timeout_ms?, shell?, login?, max_output_bytes? }. Prefer passing cwd (or session_id to persist cwd/env across calls) instead of prefixing commands with cd.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        command: z.string().describe("Shell command or multi-line script to execute."),
        cwd: z
          .string()
          .optional()
          .describe(
            "Optional working directory (supports ~). Overrides session cwd for this call and updates the session cwd if session_id is set.",
          ),
        env: z
          .record(z.string())
          .optional()
          .describe("Optional environment variables to merge into the command environment."),
        session_id: z
          .string()
          .optional()
          .describe("Optional session name (e.g. 'default') to persist cwd and env across calls."),
        timeout_ms: z
          .number()
          .int()
          .optional()
          .describe("Execution timeout in milliseconds (default 30000, max 600000)."),
        shell: z
          .string()
          .optional()
          .describe("Optional shell binary path (default: $SHELL or /bin/zsh)."),
        login: z
          .boolean()
          .optional()
          .describe(
            "Whether to run as a login shell (-lc). Defaults to false when the interactive shell environment snapshot was loaded at startup (preserving rc PATH order), or true otherwise.",
          ),
        max_output_bytes: z
          .number()
          .int()
          .optional()
          .describe("Max bytes captured for stdout and stderr each (default 65536)."),
      },
    },
    (args) =>
      runAudited("shell_exec", args, async () => {
        const payload = await shellRuntime.exec(args);
        return { payload, isError: !payload.ok };
      }),
  );

  server.registerTool(
    "shell_session_reset",
    {
      description:
        "Reset a stateful shell session's saved working directory and environment variables. Args: { session_id? } (default 'default'; pass '*' to clear all sessions).",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        session_id: z
          .string()
          .optional()
          .describe("Session ID to reset (default 'default'; use '*' for all sessions)."),
      },
    },
    (args) =>
      runAudited("shell_session_reset", args, () => ({
        payload: shellRuntime.resetSession(args.session_id || "default"),
      })),
  );

  server.registerTool(
    "shell_bg_start",
    {
      description:
        "Start a long-running unsandboxed background shell process (e.g. dev server, watch build, slow verify/test) and return its job_id and pid. Args: { command (required), cwd?, env?, session_id?, shell?, login? }.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        command: z.string().describe("Command to run in the background."),
        cwd: z.string().optional().describe("Optional working directory."),
        env: z.record(z.string()).optional().describe("Optional extra environment variables."),
        session_id: z
          .string()
          .optional()
          .describe("Optional shell session_id whose cwd/env should be inherited."),
        shell: z.string().optional().describe("Optional shell binary path."),
        login: z
          .boolean()
          .optional()
          .describe(
            "Run as login shell (-lc). Defaults to false when startup shell environment snapshot is loaded, or true otherwise.",
          ),
      },
    },
    (args) =>
      runAudited("shell_bg_start", args, () => ({
        payload: shellRuntime.startBackground(args),
      })),
  );

  server.registerTool(
    "shell_bg_status",
    {
      description:
        "Inspect status and recent stdout/stderr of a background shell job, or list all tracked jobs when job_id is omitted. Args: { job_id?, tail_bytes? }.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        job_id: z
          .string()
          .optional()
          .describe("Background job ID returned by shell_bg_start. Omit to list all jobs."),
        tail_bytes: z
          .number()
          .int()
          .optional()
          .describe("Max trailing bytes of stdout/stderr to return (default 16384)."),
      },
    },
    (args) =>
      runAudited("shell_bg_status", args, () => ({
        payload: shellRuntime.getBackgroundStatus(args),
      })),
  );

  server.registerTool(
    "shell_bg_kill",
    {
      description:
        "Terminate a background shell job and its process group. Args: { job_id (required), signal? }.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        job_id: z.string().describe("Background job ID to terminate."),
        signal: z
          .enum(["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP"])
          .optional()
          .describe("Signal to send (default SIGTERM)."),
      },
    },
    (args) =>
      runAudited("shell_bg_kill", args, () => ({
        payload: shellRuntime.killBackground(args),
      })),
  );

  server.registerTool(
    "js_eval",
    {
      description:
        "Evaluate JavaScript in a persistent unsandboxed Node.js REPL session (vm.Context) with full Node built-ins (require, dynamic import, fetch, fs, child_process), top-level await, console capture, and integrated upstream MCP servers via global `mcp`. " +
        "Args: { code (required), session_id?, cwd?, timeout_ms?, max_output_bytes? }. " +
        "Upstream MCP API inside js_eval: " +
        "(1) Discover: `mcp.status()`, `await mcp.search(query?)`, `await mcp.describe(server, tool?)` (returns compact TS signatures; lazy-connected & cached). " +
        "(2) Call: `await mcp.<server>.<tool>(args, opts?)` (hyphens/dots sanitized to `_`) or `await mcp.call(server, rawTool, args, opts?)`; auto-unwraps `structuredContent` or JSON text (raw MCP result on `.$raw`; pass `{ raw: true, throwOnError: false }` to override; throws on `isError: true` by default). " +
        "(3) Manage/OAuth: `await mcp.auth(server)` (starts OAuth 2.1 browser flow & returns `{ authorized, authorization_url, browser_opened }`), `await mcp.connect(server)`, `await mcp.disconnect(server)`, `await mcp.reload()`. " +
        "Config file: `~/.local/share/host-repl-mcp/mcp-servers.json` (`{ mcpServers: { name: { command, args, env?, idleTimeoutMs? } | { url, headers?, auth?: 'oauth', idleTimeoutMs? } } }`), call `await mcp.reload()` after edits. " +
        "Prefer js_eval over shell_exec for JSON/multi-file edits; `cwd` sets process.cwd(), __dirname, and relative require(); persist values via globalThis.x or bare x = ...; last result is in $_.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        code: z.string().describe("JavaScript code to evaluate."),
        session_id: z
          .string()
          .optional()
          .describe("Persistent REPL session ID (default 'default')."),
        cwd: z
          .string()
          .optional()
          .describe(
            "Optional working directory (supports ~). Sets process.cwd(), __dirname, and relative require() for the session.",
          ),
        timeout_ms: z
          .number()
          .int()
          .optional()
          .describe("Evaluation timeout in milliseconds (default 30000, max 600000)."),
        max_output_bytes: z
          .number()
          .int()
          .optional()
          .describe("Max bytes returned for result and console output each (default 65536)."),
      },
    },
    (args) =>
      runAudited("js_eval", args, async () => {
        const payload = await jsRepl.eval(args);
        return { payload, isError: !payload.ok };
      }),
  );

  server.registerTool(
    "js_reset",
    {
      description:
        "Clear and recreate a persistent JS REPL session context. Args: { session_id? } (default 'default'; pass '*' to clear all JS sessions).",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        session_id: z
          .string()
          .optional()
          .describe("JS REPL session ID to reset (default 'default'; use '*' for all sessions)."),
      },
    },
    (args) =>
      runAudited("js_reset", args, () => ({
        payload: jsRepl.reset(args),
      })),
  );

  server.registerTool(
    "host_status",
    {
      description:
        "Return unsandboxed host runtime status (Node version, user, hostname, uptime, inherited shell env, active shell/JS sessions, running background jobs, and configured upstream MCP servers with connection & OAuth status).",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {},
    },
    () =>
      runAudited("host_status", {}, () => ({
        payload: {
          ok: true,
          server: SERVER_INFO,
          node_version: process.version,
          platform: process.platform,
          arch: process.arch,
          hostname: os.hostname(),
          user: os.userInfo().username,
          home: os.homedir(),
          pid: process.pid,
          port,
          uptime_ms: Date.now() - startedAt,
          shell_env: getShellEnvStatus ? getShellEnvStatus() : null,
          shell: shellRuntime.getStats(),
          js_repl: jsRepl.getStats(),
          upstream_mcp: getUpstreamMcpStatus ? getUpstreamMcpStatus() : [],
        },
      })),
  );

  return server;
}
