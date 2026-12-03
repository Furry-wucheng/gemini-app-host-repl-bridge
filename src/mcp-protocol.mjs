import os from "node:os";

const SERVER_INFO = {
  name: "gemini-host-repl-bridge",
  version: "1.0.0",
};

const TOOLS = [
  {
    name: "shell_exec",
    description:
      "Execute an unsandboxed shell command directly on the host machine (outside Gemini's App Sandbox). Args: { command (required), cwd?, env?, session_id?, timeout_ms?, shell?, login?, max_output_bytes? }. Prefer passing cwd (or session_id to persist cwd/env across calls) instead of prefixing commands with cd. On Windows PowerShell nodes, UTF-8 I/O is enforced automatically, but for writing multi-line or non-ASCII (e.g. CJK) files reliably without BOM/escaping issues, prefer js_eval with fs.writeFileSync(..., 'utf8').",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "Shell command or multi-line script to execute.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory (supports ~). Overrides session cwd for this call and updates the session cwd if session_id is set.",
        },
        env: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional environment variables to merge into the command environment.",
        },
        session_id: {
          type: "string",
          description: "Optional session name (e.g. 'default') to persist cwd and env across calls.",
        },
        timeout_ms: {
          type: "integer",
          description: "Execution timeout in milliseconds (default 30000, max 600000).",
        },
        shell: {
          type: "string",
          description: "Optional shell binary path (default: $SHELL or /bin/zsh).",
        },
        login: {
          type: "boolean",
          description: "Whether to run as a login shell (-lc). Defaults to false when the interactive shell environment snapshot was loaded at startup (preserving rc PATH order), or true otherwise.",
        },
        max_output_bytes: {
          type: "integer",
          description: "Max bytes captured for stdout and stderr each (default 65536).",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "shell_session_reset",
    description: "Reset a stateful shell session's saved working directory and environment variables. Args: { session_id? } (default 'default'; pass '*' to clear all sessions).",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID to reset (default 'default'; use '*' for all sessions).",
        },
      },
    },
  },
  {
    name: "shell_bg_start",
    description:
      "Start a long-running unsandboxed background shell process (e.g. dev server, watch build, slow verify/test) and return its job_id and pid. Args: { command (required), cwd?, env?, session_id?, shell?, login? }.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "Command to run in the background.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory.",
        },
        env: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional extra environment variables.",
        },
        session_id: {
          type: "string",
          description: "Optional shell session_id whose cwd/env should be inherited.",
        },
        shell: {
          type: "string",
          description: "Optional shell binary path.",
        },
        login: {
          type: "boolean",
          description: "Run as login shell (-lc). Defaults to false when startup shell environment snapshot is loaded, or true otherwise.",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "shell_bg_status",
    description: "Inspect status and recent stdout/stderr of a background shell job, or list all tracked jobs when job_id is omitted. Args: { job_id?, tail_bytes? }.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description: "Background job ID returned by shell_bg_start. Omit to list all jobs.",
        },
        tail_bytes: {
          type: "integer",
          description: "Max trailing bytes of stdout/stderr to return (default 16384).",
        },
      },
    },
  },
  {
    name: "shell_bg_kill",
    description: "Terminate a background shell job and its process group. Args: { job_id (required), signal? }.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description: "Background job ID to terminate.",
        },
        signal: {
          type: "string",
          enum: ["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP"],
          description: "Signal to send (default SIGTERM).",
        },
      },
      required: ["job_id"],
    },
  },
  {
    name: "js_eval",
    description:
      "Evaluate JavaScript in a persistent unsandboxed Node.js REPL session (vm.Context) with full Node built-ins (require, dynamic import, fetch, fs, child_process), top-level await, and console capture. Args: { code (required), session_id?, cwd?, timeout_ms?, max_output_bytes? }. Prefer js_eval over shell_exec + python/sed/heredoc for reading/parsing JSON and multi-file edits (define reusable globalThis helpers like edit(file, from, to) once and reuse across calls with zero shell-escaping overhead). cwd sets process.cwd(), __dirname, and relative require() for the session; persist values via globalThis.x or bare x = ...; last result is in $_.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description: "JavaScript code to evaluate.",
        },
        session_id: {
          type: "string",
          description: "Persistent REPL session ID (default 'default').",
        },
        cwd: {
          type: "string",
          description: "Optional working directory (supports ~). Sets process.cwd(), __dirname, and relative require() for the session.",
        },
        timeout_ms: {
          type: "integer",
          description: "Evaluation timeout in milliseconds (default 30000, max 600000).",
        },
        max_output_bytes: {
          type: "integer",
          description: "Max bytes returned for result and console output each (default 65536).",
        },
      },
      required: ["code"],
    },
  },
  {
    name: "js_reset",
    description: "Clear and recreate a persistent JS REPL session context. Args: { session_id? } (default 'default'; pass '*' to clear all JS sessions).",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "JS REPL session ID to reset (default 'default'; use '*' for all sessions).",
        },
      },
    },
  },
  {
    name: "host_status",
    description: "Return unsandboxed host runtime status (Node version, user, hostname, uptime, active shell/JS sessions, running background jobs).",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

const LIST_NODES_TOOL = {
  name: "list_nodes",
  description:
    "List all configured host nodes (local, reverse-tunnel agents, direct HTTP nodes, and SSH nodes) with their online status, platform, hostname, tags, and supported capabilities.",
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    type: "object",
    properties: {},
  },
};

function withNodeParam(tool) {
  return {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        node: {
          type: "string",
          description:
            "Target node ID to execute on (call list_nodes to inspect available nodes and status; omit to use the hub default node).",
        },
        ...(tool.inputSchema?.properties || {}),
      },
    },
  };
}

function summarizeForAudit(name, args) {
  if (!args || typeof args !== "object") return {};
  if (name === "shell_exec" || name === "shell_bg_start") {
    return {
      command: String(args.command || "").slice(0, 300),
      cwd: args.cwd || null,
      session_id: args.session_id || null,
    };
  }
  if (name === "js_eval") {
    return {
      code: String(args.code || "").slice(0, 300),
      session_id: args.session_id || "default",
      cwd: args.cwd || null,
    };
  }
  return args;
}

export class McpRouter {
  constructor({ shellRuntime, jsRepl, auditLogger, startedAt = Date.now(), port = null, shellEnvReady = null, getShellEnvStatus = null, nodeRegistry = null }) {
    this.shellRuntime = shellRuntime;
    this.jsRepl = jsRepl;
    this.auditLogger = auditLogger;
    this.startedAt = startedAt;
    this.port = port;
    this.shellEnvReady = shellEnvReady;
    this.getShellEnvStatus = getShellEnvStatus;
    this.nodeRegistry = nodeRegistry;
  }

  getTools() {
    if (this.nodeRegistry?.enabled) {
      return [LIST_NODES_TOOL, ...TOOLS.map(withNodeParam)];
    }
    return TOOLS;
  }

  async handleMessage(msg) {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
      return {
        jsonrpc: "2.0",
        id: msg?.id ?? null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
      };
    }

    const { id, method, params } = msg;

    // Notifications (no id) require no response
    if (id === undefined || id === null) {
      return null;
    }

    try {
      if (method === "initialize") {
        const protocolVersion = params?.protocolVersion || "2024-11-05";
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: SERVER_INFO,
          },
        };
      }

      if (method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }

      if (method === "tools/list") {
        return {
          jsonrpc: "2.0",
          id,
          result: { tools: this.getTools() },
        };
      }

      if (method === "tools/call") {
        const toolName = params?.name;
        const args = params?.arguments || {};
        const toolResult = await this.callTool(toolName, args);
        return {
          jsonrpc: "2.0",
          id,
          result: toolResult,
        };
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: String(err?.message || err) },
      };
    }
  }

  async callTool(name, args = {}) {
    const startedAt = Date.now();
    if (this.nodeRegistry?.enabled) {
      if (name === "list_nodes") {
        const payload = this.nodeRegistry.listNodes();
        this.auditLogger?.write({
          tool: name,
          ok: true,
          duration_ms: Date.now() - startedAt,
        });
        return {
          isError: false,
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        };
      }

      let targetNodeId;
      try {
        targetNodeId = this.nodeRegistry.resolveNodeId(args?.node);
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: String(err?.message || err) }, null, 2) }],
        };
      }

      if (!this.nodeRegistry.isLocalNode(targetNodeId)) {
        const { node: _ignored, ...forwardArgs } = args || {};
        try {
          const remoteResult = await this.nodeRegistry.dispatch(targetNodeId, name, forwardArgs);
          this.auditLogger?.write({
            tool: name,
            node: targetNodeId,
            args: summarizeForAudit(name, forwardArgs),
            ok: !remoteResult?.isError,
            duration_ms: Date.now() - startedAt,
          });
          return remoteResult;
        } catch (err) {
          this.auditLogger?.write({
            tool: name,
            node: targetNodeId,
            args: summarizeForAudit(name, forwardArgs),
            ok: false,
            error: String(err?.message || err),
            duration_ms: Date.now() - startedAt,
          });
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({ ok: false, node: targetNodeId, error: String(err?.message || err) }, null, 2),
              },
            ],
          };
        }
      }
    }

    if (this.shellEnvReady) {
      await this.shellEnvReady;
    }
    try {
      let payload;
      let isError = false;

      switch (name) {
        case "shell_exec": {
          payload = await this.shellRuntime.exec(args);
          isError = !payload.ok;
          break;
        }
        case "shell_session_reset": {
          payload = this.shellRuntime.resetSession(args.session_id || "default");
          break;
        }
        case "shell_bg_start": {
          payload = this.shellRuntime.startBackground(args);
          break;
        }
        case "shell_bg_status": {
          payload = this.shellRuntime.getBackgroundStatus(args);
          break;
        }
        case "shell_bg_kill": {
          payload = this.shellRuntime.killBackground(args);
          break;
        }
        case "js_eval": {
          payload = await this.jsRepl.eval(args);
          isError = !payload.ok;
          break;
        }
        case "js_reset": {
          payload = this.jsRepl.reset(args);
          break;
        }
        case "host_status": {
          payload = {
            ok: true,
            server: SERVER_INFO,
            node_version: process.version,
            platform: process.platform,
            arch: process.arch,
            hostname: os.hostname(),
            user: os.userInfo().username,
            home: os.homedir(),
            pid: process.pid,
            port: this.port,
            uptime_ms: Date.now() - this.startedAt,
            shell_env: this.getShellEnvStatus ? this.getShellEnvStatus() : null,
            shell: this.shellRuntime.getStats(),
            js_repl: this.jsRepl.getStats(),
          };
          break;
        }
        default: {
          return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify({ error: `Unknown tool: ${name}` }) }],
          };
        }
      }

      this.auditLogger?.write({
        tool: name,
        args: summarizeForAudit(name, args),
        ok: !isError,
        duration_ms: Date.now() - startedAt,
      });

      return {
        isError,
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      };
    } catch (err) {
      this.auditLogger?.write({
        tool: name,
        args: summarizeForAudit(name, args),
        ok: false,
        error: String(err?.message || err),
        duration_ms: Date.now() - startedAt,
      });

      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: false, error: String(err?.message || err) }, null, 2),
          },
        ],
      };
    }
  }
}
