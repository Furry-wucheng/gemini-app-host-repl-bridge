import { spawn } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";

const DEFAULT_SHELL = process.env.HOST_REPL_SHELL || process.env.SHELL || "/bin/zsh";
const DEFAULT_TIMEOUT_MS = Number(process.env.HOST_REPL_SHELL_ENV_TIMEOUT_MS || 10_000);

const VOLATILE_ENV_KEYS = new Set(["PWD", "OLDPWD", "SHLVL", "_", "__HOST_REPL_NODE_BIN"]);

export interface ShellEnvStatus {
  loaded: boolean;
  skipped: boolean;
  shell: string;
  duration_ms: number;
  var_count: number;
  error: string | null;
}

export interface LoadUserShellEnvResult extends ShellEnvStatus {
  env: Record<string, string>;
}

export interface ShellEnvOptions {
  shell?: string;
  disabled?: boolean;
  timeoutMs?: number;
  targetEnv?: NodeJS.ProcessEnv;
}

function clamp(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function killProcessGroup(pid: number | undefined, signal: NodeJS.Signals = "SIGTERM"): void {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Process already exited
    }
  }
}

function buildProbeArgs(shellPath: string, startMarker: string, endMarker: string): string[] {
  const base = path.basename(shellPath);
  const nodeExpr = "process.stdout.write(JSON.stringify(process.env))";

  if (base === "fish") {
    const script = `printf '%s' '${startMarker}'; $__HOST_REPL_NODE_BIN -e '${nodeExpr}'; printf '%s' '${endMarker}'`;
    return ["-i", "-l", "-c", script];
  }

  const script = `printf '%s' '${startMarker}'; "$__HOST_REPL_NODE_BIN" -e '${nodeExpr}'; printf '%s' '${endMarker}'`;
  if (base === "zsh" || base === "bash") {
    return ["-i", "-l", "-c", script];
  }
  return ["-l", "-c", script];
}

export function extractCapturedEnv(
  stdout: string,
  startMarker: string,
  endMarker: string,
): Record<string, string> {
  const startIdx = stdout.lastIndexOf(startMarker);
  if (startIdx === -1) {
    throw new Error("Shell env probe output missing start marker");
  }
  const payloadStart = startIdx + startMarker.length;
  const endIdx = stdout.indexOf(endMarker, payloadStart);
  if (endIdx === -1) {
    throw new Error("Shell env probe output missing end marker");
  }

  const rawJson = stdout.slice(payloadStart, endIdx);
  const parsed: unknown = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Shell env probe returned invalid JSON object");
  }

  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (VOLATILE_ENV_KEYS.has(key)) continue;
    if (typeof value === "string") {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

export function mergePath(capturedPath?: string, existingPath?: string): string {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const source of [capturedPath, existingPath]) {
    if (typeof source !== "string" || !source) continue;
    for (const entry of source.split(":")) {
      if (!entry || seen.has(entry)) continue;
      seen.add(entry);
      merged.push(entry);
    }
  }
  return merged.join(":");
}

export function mergeShellEnvIntoProcessEnv(
  capturedEnv: Record<string, string>,
  targetEnv: NodeJS.ProcessEnv = process.env,
): number {
  const preservedHostRepl: Record<string, string> = {};
  for (const [key, value] of Object.entries(targetEnv)) {
    if (key.startsWith("HOST_REPL_") && value !== undefined) {
      preservedHostRepl[key] = value;
    }
  }

  const existingPath = targetEnv.PATH;
  let appliedCount = 0;

  for (const [key, value] of Object.entries(capturedEnv)) {
    if (Object.hasOwn(preservedHostRepl, key)) continue;
    if (key === "PATH") {
      targetEnv.PATH = mergePath(value, existingPath);
    } else {
      targetEnv[key] = value;
    }
    appliedCount += 1;
  }

  for (const [key, value] of Object.entries(preservedHostRepl)) {
    targetEnv[key] = value;
  }

  return appliedCount;
}

export async function loadUserShellEnv(
  options: ShellEnvOptions = {},
): Promise<LoadUserShellEnvResult> {
  const shellPath =
    options.shell || process.env.HOST_REPL_SHELL || process.env.SHELL || DEFAULT_SHELL;
  const disabled =
    options.disabled ??
    (process.platform === "win32" || process.env.HOST_REPL_INHERIT_SHELL_ENV === "0");
  if (disabled) {
    return {
      loaded: false,
      skipped: true,
      shell: shellPath,
      duration_ms: 0,
      var_count: 0,
      error: null,
      env: {},
    };
  }

  const timeoutMs = clamp(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 500, 30_000, 10_000);
  const nonce = crypto.randomBytes(8).toString("hex");
  const startMarker = `__HOST_REPL_ENV_START_${nonce}__`;
  const endMarker = `__HOST_REPL_ENV_END_${nonce}__`;
  const args = buildProbeArgs(shellPath, startMarker, endMarker);
  const startedAt = Date.now();

  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let killTimer: NodeJS.Timeout | null = null;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const finish = (result: Omit<LoadUserShellEnvResult, "shell" | "duration_ms">): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        ...result,
        shell: shellPath,
        duration_ms: Date.now() - startedAt,
      });
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shellPath, args, {
        cwd: os.homedir(),
        env: {
          ...process.env,
          __HOST_REPL_NODE_BIN: process.execPath,
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      finish({
        loaded: false,
        skipped: false,
        var_count: 0,
        error: err instanceof Error ? err.message : String(err),
        env: {},
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child.pid, "SIGTERM");
      killTimer = setTimeout(() => {
        killProcessGroup(child.pid, "SIGKILL");
      }, 1500);
      killTimer.unref();
    }, timeoutMs);
    timer.unref();

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("error", (err) => {
      finish({
        loaded: false,
        skipped: false,
        var_count: 0,
        error: err.message || String(err),
        env: {},
      });
    });

    child.on("close", (code) => {
      if (timedOut) {
        finish({
          loaded: false,
          skipped: false,
          var_count: 0,
          error: `Timed out after ${timeoutMs}ms`,
          env: {},
        });
        return;
      }

      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      try {
        const env = extractCapturedEnv(stdout, startMarker, endMarker);
        finish({
          loaded: true,
          skipped: false,
          var_count: Object.keys(env).length,
          error: null,
          env,
        });
      } catch (err) {
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim().slice(0, 300);
        const detail = err instanceof Error ? err.message : String(err);
        finish({
          loaded: false,
          skipped: false,
          var_count: 0,
          error: `exit=${code}: ${detail}${stderr ? ` (${stderr})` : ""}`,
          env: {},
        });
      }
    });
  });
}

export async function hydrateProcessEnvFromUserShell(
  options: ShellEnvOptions = {},
): Promise<ShellEnvStatus> {
  const result = await loadUserShellEnv(options);
  if (result.loaded) {
    mergeShellEnvIntoProcessEnv(result.env, options.targetEnv || process.env);
  }
  return {
    loaded: result.loaded,
    skipped: result.skipped,
    shell: result.shell,
    duration_ms: result.duration_ms,
    var_count: result.var_count,
    error: result.error,
  };
}
