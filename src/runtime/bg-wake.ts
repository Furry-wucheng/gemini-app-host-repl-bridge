import type { AuditLogger } from "../infra/audit.js";
import {
  type BgWakeCompletionInfo,
  buildWakeEmailBody,
  buildWakeGmailFilter,
  buildWakeSubject,
  getWakeMailerConfig,
  type SendWakeEmailOptions,
  type SendWakeEmailResult,
  sendWakeEmail,
  type WakeMailerConfig,
} from "../infra/wake-mailer.js";
import type { ShellRuntime } from "./shell.js";

const DEFAULT_WAKE_TAIL_BYTES = 8192;
const MAX_WAKE_TAIL_BYTES = 32_768;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_MAX_WATCH_MS = 24 * 60 * 60 * 1000;
const MAX_RECORDS = 100;

export type BgWakeDeliveryStatus = "armed" | "sending" | "sent" | "failed";

export interface BgWakeRecord {
  enabled: true;
  job_id: string;
  node: string;
  subject: string;
  gmail_filter: string;
  to: string;
  status: BgWakeDeliveryStatus;
  armed_at: string;
  sent_at?: string;
  error?: string;
}

export interface RemoteBgStatusPayload {
  running: boolean;
  exit_code?: number | null;
  signal?: string | null;
  cwd?: string;
  command?: string;
  duration_ms?: number;
  stdout?: string;
  stderr?: string;
  stdout_truncated?: boolean;
  stderr_truncated?: boolean;
}

export interface BgWakeManagerOptions {
  sendEmail?: (opts: SendWakeEmailOptions) => Promise<SendWakeEmailResult>;
  getConfig?: () => WakeMailerConfig;
  auditLogger?: AuditLogger;
  pollIntervalMs?: number;
  maxWatchMs?: number;
}

function clampTailBytes(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return DEFAULT_WAKE_TAIL_BYTES;
  return Math.max(512, Math.min(MAX_WAKE_TAIL_BYTES, Math.floor(n)));
}

function makeKey(node: string, jobId: string): string {
  return `${node}::${jobId}`;
}

export class BgWakeManager {
  private readonly sendEmail: (opts: SendWakeEmailOptions) => Promise<SendWakeEmailResult>;
  private readonly getConfig: () => WakeMailerConfig;
  private readonly auditLogger?: AuditLogger;
  private readonly pollIntervalMs: number;
  private readonly maxWatchMs: number;
  private readonly records = new Map<string, BgWakeRecord>();
  private readonly remoteTimers = new Map<string, NodeJS.Timeout>();

  constructor(opts: BgWakeManagerOptions = {}) {
    this.sendEmail = opts.sendEmail ?? sendWakeEmail;
    this.getConfig = opts.getConfig ?? (() => getWakeMailerConfig());
    this.auditLogger = opts.auditLogger;
    this.pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxWatchMs = opts.maxWatchMs ?? DEFAULT_MAX_WATCH_MS;
  }

  assertConfigured(): WakeMailerConfig {
    const cfg = this.getConfig();
    if (!cfg.configured) {
      throw new Error(
        "Wake-on-exit SMTP is not configured on this Hub. Set HOST_REPL_SMTP_USER, HOST_REPL_SMTP_PASS, and HOST_REPL_WAKE_TO in hub.env.",
      );
    }
    return cfg;
  }

  private createRecord(jobId: string, node: string, to: string): BgWakeRecord {
    const key = makeKey(node, jobId);
    const rec: BgWakeRecord = {
      enabled: true,
      job_id: jobId,
      node,
      subject: buildWakeSubject(jobId),
      gmail_filter: buildWakeGmailFilter(jobId),
      to,
      status: "armed",
      armed_at: new Date().toISOString(),
    };
    this.records.set(key, rec);
    if (this.records.size > MAX_RECORDS) {
      for (const [k, existing] of this.records) {
        if (existing.status === "sent" || existing.status === "failed") {
          this.records.delete(k);
          if (this.records.size <= MAX_RECORDS) break;
        }
      }
    }
    return rec;
  }

  private async deliver(rec: BgWakeRecord, info: BgWakeCompletionInfo): Promise<void> {
    rec.status = "sending";
    const text = buildWakeEmailBody(info);
    try {
      await this.sendEmail({
        subject: rec.subject,
        text,
        to: rec.to,
      });
      rec.status = "sent";
      rec.sent_at = new Date().toISOString();
      this.auditLogger?.write({
        tool: "shell_bg_wake",
        node: rec.node,
        args: { job_id: rec.job_id, subject: rec.subject, exit_code: info.exitCode },
        ok: true,
        duration_ms: info.durationMs,
      });
    } catch (err) {
      rec.status = "failed";
      rec.error = err instanceof Error ? err.message : String(err);
      this.auditLogger?.write({
        tool: "shell_bg_wake",
        node: rec.node,
        args: { job_id: rec.job_id, subject: rec.subject },
        ok: false,
        error: rec.error,
        duration_ms: info.durationMs,
      });
    }
  }

  armLocal(opts: {
    shellRuntime: ShellRuntime;
    jobId: string;
    node: string;
    wakeNote?: string;
    wakeTailBytes?: number;
  }): BgWakeRecord {
    const cfg = this.assertConfigured();
    const tailBytes = clampTailBytes(opts.wakeTailBytes);
    const rec = this.createRecord(opts.jobId, opts.node, cfg.to);

    opts.shellRuntime.onBackgroundExit(opts.jobId, () => {
      try {
        const status = opts.shellRuntime.getBackgroundStatus({
          job_id: opts.jobId,
          tail_bytes: tailBytes,
        });
        if ("jobs" in status) return;
        void this.deliver(rec, {
          jobId: opts.jobId,
          node: opts.node,
          command: status.command,
          cwd: status.cwd,
          exitCode: status.exit_code,
          signal: status.signal,
          durationMs: status.duration_ms,
          stdout: status.stdout,
          stderr: status.stderr,
          stdoutTruncated: status.stdout_truncated,
          stderrTruncated: status.stderr_truncated,
          wakeNote: opts.wakeNote,
        });
      } catch (err) {
        void this.deliver(rec, {
          jobId: opts.jobId,
          node: opts.node,
          command: "(unavailable)",
          exitCode: null,
          signal: null,
          durationMs: 0,
          stdout: "",
          stderr: "",
          wakeNote: opts.wakeNote,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    return { ...rec };
  }

  armRemote(opts: {
    jobId: string;
    node: string;
    command: string;
    cwd?: string;
    wakeNote?: string;
    wakeTailBytes?: number;
    pollStatus: (jobId: string, tailBytes: number) => Promise<RemoteBgStatusPayload>;
  }): BgWakeRecord {
    const cfg = this.assertConfigured();
    const tailBytes = clampTailBytes(opts.wakeTailBytes);
    const rec = this.createRecord(opts.jobId, opts.node, cfg.to);
    const key = makeKey(opts.node, opts.jobId);
    const startedAt = Date.now();
    let consecutiveErrors = 0;
    let polling = false;

    const stopTimer = () => {
      const t = this.remoteTimers.get(key);
      if (t) {
        clearInterval(t);
        this.remoteTimers.delete(key);
      }
    };

    const tick = async () => {
      if (polling) return;
      polling = true;
      try {
        if (Date.now() - startedAt > this.maxWatchMs) {
          stopTimer();
          await this.deliver(rec, {
            jobId: opts.jobId,
            node: opts.node,
            command: opts.command,
            cwd: opts.cwd,
            exitCode: null,
            signal: null,
            durationMs: Date.now() - startedAt,
            stdout: "",
            stderr: "",
            wakeNote: opts.wakeNote,
            error: `Remote wake watcher timed out after ${Math.round(this.maxWatchMs / 1000)}s.`,
          });
          return;
        }

        const status = await opts.pollStatus(opts.jobId, tailBytes);
        consecutiveErrors = 0;
        if (!status.running) {
          stopTimer();
          await this.deliver(rec, {
            jobId: opts.jobId,
            node: opts.node,
            command: status.command ?? opts.command,
            cwd: status.cwd ?? opts.cwd,
            exitCode: status.exit_code ?? null,
            signal: status.signal ?? null,
            durationMs: status.duration_ms ?? Date.now() - startedAt,
            stdout: status.stdout ?? "",
            stderr: status.stderr ?? "",
            stdoutTruncated: status.stdout_truncated,
            stderrTruncated: status.stderr_truncated,
            wakeNote: opts.wakeNote,
          });
        }
      } catch (err) {
        consecutiveErrors += 1;
        if (consecutiveErrors >= 12) {
          stopTimer();
          await this.deliver(rec, {
            jobId: opts.jobId,
            node: opts.node,
            command: opts.command,
            cwd: opts.cwd,
            exitCode: null,
            signal: null,
            durationMs: Date.now() - startedAt,
            stdout: "",
            stderr: "",
            wakeNote: opts.wakeNote,
            error: `Failed to poll remote node '${opts.node}' 12 times in a row: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      } finally {
        polling = false;
      }
    };

    const timer = setInterval(() => {
      void tick();
    }, this.pollIntervalMs);
    timer.unref();
    this.remoteTimers.set(key, timer);

    return { ...rec };
  }

  getRecord(node: string, jobId: string): BgWakeRecord | null {
    const rec = this.records.get(makeKey(node, jobId));
    return rec ? { ...rec } : null;
  }

  getStatus() {
    const cfg = this.getConfig();
    let armedCount = 0;
    for (const rec of this.records.values()) {
      if (rec.status === "armed" || rec.status === "sending") armedCount += 1;
    }
    return {
      configured: cfg.configured,
      to: cfg.configured ? cfg.to : null,
      armed_watchers: armedCount,
      remote_poll_watchers: this.remoteTimers.size,
      tracked_records: this.records.size,
    };
  }

  cleanupAll(): void {
    for (const timer of this.remoteTimers.values()) {
      clearInterval(timer);
    }
    this.remoteTimers.clear();
  }
}
