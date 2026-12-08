import tls from "node:tls";

function b64(str: string): string {
  return Buffer.from(String(str), "utf8").toString("base64");
}

function encodeHeaderUtf8(str: string): string {
  return `=?UTF-8?B?${b64(str)}?=`;
}

export interface WakeMailerConfig {
  configured: boolean;
  host: string;
  port: number;
  user: string;
  pass: string;
  to: string;
  fromName: string;
}

export interface SendWakeEmailOptions {
  subject: string;
  text: string;
  to?: string;
  env?: NodeJS.ProcessEnv;
}

export interface SendWakeEmailResult {
  ok: true;
  to: string;
  subject: string;
}

export interface BgWakeCompletionInfo {
  jobId: string;
  node: string;
  command: string;
  cwd?: string;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  stdoutTruncated?: boolean;
  stderrTruncated?: boolean;
  wakeNote?: string;
  error?: string;
}

export function getWakeMailerConfig(env: NodeJS.ProcessEnv = process.env): WakeMailerConfig {
  const host = (env.HOST_REPL_SMTP_HOST || "smtp.gmail.com").trim();
  const port = Number(env.HOST_REPL_SMTP_PORT || 465);
  const user = (env.HOST_REPL_SMTP_USER || "").trim();
  const pass = (env.HOST_REPL_SMTP_PASS || "").trim();
  const to = (env.HOST_REPL_WAKE_TO || user).trim();
  const fromName = (env.HOST_REPL_WAKE_FROM_NAME || "Host REPL Bridge").trim();
  return {
    configured: Boolean(user && pass && to),
    host,
    port: Number.isFinite(port) && port > 0 ? port : 465,
    user,
    pass,
    to,
    fromName,
  };
}

export function buildWakeSubject(jobId: string): string {
  return `[REPL-DONE:${jobId}]`;
}

export function buildWakeGmailFilter(jobId: string): string {
  return `from:me to:me subject:"[REPL-DONE:${jobId}]"`;
}

export function buildWakeEmailBody(info: BgWakeCompletionInfo): string {
  const status = info.error
    ? "watcher_error"
    : info.signal
      ? `killed (${info.signal})`
      : info.exitCode === 0
        ? "succeeded"
        : `failed (exit_code=${info.exitCode ?? "unknown"})`;

  const durationSec = (info.durationMs / 1000).toFixed(1);
  const lines: string[] = [
    "Host REPL Bridge — Background Job Completed",
    "",
    `Job ID: ${info.jobId}`,
    `Node: ${info.node}`,
    `Status: ${status}`,
    `Exit Code: ${info.exitCode ?? "null"}`,
    `Signal: ${info.signal ?? "null"}`,
    `Duration: ${durationSec}s (${info.durationMs}ms)`,
    ...(info.cwd ? [`CWD: ${info.cwd}`] : []),
    `Command: ${info.command}`,
  ];

  if (info.error) {
    lines.push("", `Watcher Error: ${info.error}`);
  }

  if (info.wakeNote?.trim()) {
    lines.push("", "Continuation Note:", info.wakeNote.trim());
  }

  lines.push(
    "",
    `Cleanup Reminder: Delete or mark completed the temporary Gmail schedule matching ${buildWakeGmailFilter(info.jobId)} after resuming.`,
  );

  lines.push(
    "",
    `--- STDOUT${info.stdoutTruncated ? " (truncated tail)" : ""} ---`,
    info.stdout.trim() ? info.stdout : "(empty)",
  );

  if (info.stderr.trim()) {
    lines.push("", `--- STDERR${info.stderrTruncated ? " (truncated tail)" : ""} ---`, info.stderr);
  }

  return lines.join("\n");
}

export async function sendWakeEmail({
  subject,
  text,
  to,
  env = process.env,
}: SendWakeEmailOptions): Promise<SendWakeEmailResult> {
  const cfg = getWakeMailerConfig(env);
  const targetTo = (to || cfg.to).trim();
  if (!cfg.configured || !targetTo) {
    throw new Error(
      "Wake SMTP is not configured. Set HOST_REPL_SMTP_USER, HOST_REPL_SMTP_PASS, and HOST_REPL_WAKE_TO in hub.env.",
    );
  }

  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: cfg.host,
      port: cfg.port,
      servername: cfg.host,
      timeout: 15_000,
    });
    let buffer = "";
    let step = 0;
    let settled = false;

    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(err);
    };

    const finishOk = () => {
      if (settled) return;
      settled = true;
      socket.end();
      resolve({ ok: true, to: targetTo, subject });
    };

    const sendLine = (line: string) => socket.write(`${line}\r\n`);

    const mimeMsg = [
      `From: ${cfg.fromName} <${cfg.user}>`,
      `To: <${targetTo}>`,
      `Subject: ${encodeHeaderUtf8(subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `MIME-Version: 1.0`,
      `Content-Type: text/plain; charset=UTF-8`,
      `Content-Transfer-Encoding: base64`,
      "",
      b64(text),
      ".",
    ].join("\r\n");

    const commands = [
      () => sendLine("EHLO host-repl-bridge.local"),
      () => sendLine("AUTH LOGIN"),
      () => sendLine(b64(cfg.user)),
      () => sendLine(b64(cfg.pass)),
      () => sendLine(`MAIL FROM:<${cfg.user}>`),
      () => sendLine(`RCPT TO:<${targetTo}>`),
      () => sendLine("DATA"),
      () => socket.write(`${mimeMsg}\r\n`),
      () => sendLine("QUIT"),
    ];

    socket.on("timeout", () => finishErr(new Error("SMTP connection timed out")));
    socket.on("error", (err) => finishErr(err));
    socket.on("close", () => {
      if (!settled) {
        finishErr(new Error("SMTP connection closed unexpectedly"));
      }
    });
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\r\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line || /^\d{3}-/.test(line)) continue;
        const code = Number(line.slice(0, 3));
        if (code >= 400) {
          finishErr(new Error(`SMTP error (${code}): ${line}`));
          return;
        }
        if (step < commands.length) {
          commands[step++]?.();
        } else {
          finishOk();
        }
      }
    });
  });
}
