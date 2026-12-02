import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const DEFAULT_SHELL = process.env.HOST_REPL_SHELL || process.env.SHELL || "/bin/zsh";
const DEFAULT_TIMEOUT_MS = Number(process.env.HOST_REPL_SHELL_ENV_TIMEOUT_MS || 10_000);

const VOLATILE_ENV_KEYS = new Set([
  "PWD",
  "OLDPWD",
  "SHLVL",
  "_",
  "__HOST_REPL_NODE_BIN",
]);

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function killProcessGroup(pid, signal = "SIGTERM") {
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

function buildProbeArgs(shellPath, startMarker, endMarker) {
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

export function extractCapturedEnv(stdout, startMarker, endMarker) {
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
  const parsed = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Shell env probe returned invalid JSON object");
  }

  const cleaned = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (VOLATILE_ENV_KEYS.has(key)) continue;
    if (typeof value === "string") {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

export function mergePath(capturedPath, existingPath) {
  const merged = [];
  const seen = new Set();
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

export function mergeShellEnvIntoProcessEnv(capturedEnv, targetEnv = process.env) {
  const preservedHostRepl = {};
  for (const [key, value] of Object.entries(targetEnv)) {
    if (key.startsWith("HOST_REPL_") && value !== undefined) {
      preservedHostRepl[key] = value;
    }
  }

  const existingPath = targetEnv.PATH;
  let appliedCount = 0;

  for (const [key, value] of Object.entries(capturedEnv)) {
    if (Object.prototype.hasOwnProperty.call(preservedHostRepl, key)) continue;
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

export async function loadUserShellEnv(options = {}) {
  const shellPath = options.shell || process.env.HOST_REPL_SHELL || process.env.SHELL || DEFAULT_SHELL;
  const disabled = options.disabled ?? process.env.HOST_REPL_INHERIT_SHELL_ENV === "0";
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
    let killTimer = null;
    const stdoutChunks = [];
    const stderrChunks = [];

    const finish = (result) => {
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

    let child;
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
        error: err && err.message ? err.message : String(err),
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

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));

    child.on("error", (err) => {
      finish({
        loaded: false,
        skipped: false,
        var_count: 0,
        error: err && err.message ? err.message : String(err),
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
        const detail = err && err.message ? err.message : String(err);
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

export async function hydrateProcessEnvFromUserShell(options = {}) {
  if (process.platform === "win32" && !options.shell) {
    return {
      loaded: false,
      skipped: true,
      shell: process.env.HOST_REPL_SHELL || "powershell.exe",
      duration_ms: 0,
      var_count: 0,
      error: null,
    };
  }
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
