import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildWakeEmailBody,
  buildWakeGmailFilter,
  buildWakeSubject,
  getWakeMailerConfig,
  type SendWakeEmailOptions,
} from "../src/infra/wake-mailer.js";
import { createLocalToolExecutor } from "../src/mcp/server.js";
import { BgWakeManager } from "../src/runtime/bg-wake.js";
import { JsReplRuntime } from "../src/runtime/js-repl.js";
import { ShellRuntime } from "../src/runtime/shell.js";

describe("wake-mailer helpers", () => {
  it("formats subject, gmail filter, and email body cleanly", () => {
    expect(buildWakeSubject("bg_1234abcd")).toBe("[REPL-DONE:bg_1234abcd]");
    expect(buildWakeGmailFilter("bg_1234abcd")).toBe(
      'from:me to:me subject:"[REPL-DONE:bg_1234abcd]"',
    );

    const body = buildWakeEmailBody({
      jobId: "bg_1234abcd",
      node: "win-pc",
      command: "npm run build",
      cwd: "/tmp",
      exitCode: 0,
      signal: null,
      durationMs: 12_340,
      stdout: "build ok",
      stderr: "",
      wakeNote: "Proceed to deploy if build succeeded",
    });

    expect(body).toContain("Job ID: bg_1234abcd");
    expect(body).toContain("Node: win-pc");
    expect(body).toContain("Status: succeeded");
    expect(body).toContain("Proceed to deploy if build succeeded");
    expect(body).toContain('from:me to:me subject:"[REPL-DONE:bg_1234abcd]"');
    expect(body).toContain("build ok");
  });

  it("reads SMTP config from env vars", () => {
    const unconfigured = getWakeMailerConfig({});
    expect(unconfigured.configured).toBe(false);

    const configured = getWakeMailerConfig({
      HOST_REPL_SMTP_USER: "alice@gmail.com",
      HOST_REPL_SMTP_PASS: "app-pass",
    });
    expect(configured.configured).toBe(true);
    expect(configured.host).toBe("smtp.gmail.com");
    expect(configured.port).toBe(465);
    expect(configured.to).toBe("alice@gmail.com");
  });
});

describe("BgWakeManager & shell_bg_start notify_on_exit", () => {
  const managers: BgWakeManager[] = [];
  const runtimes: ShellRuntime[] = [];

  afterEach(() => {
    for (const m of managers.splice(0)) m.cleanupAll();
    for (const r of runtimes.splice(0)) r.cleanupAll();
  });

  it("fails fast when notify_on_exit=true and SMTP is not configured", async () => {
    const shellRuntime = new ShellRuntime();
    const jsRepl = new JsReplRuntime();
    const bgWakeManager = new BgWakeManager({
      getConfig: () => getWakeMailerConfig({}),
    });
    runtimes.push(shellRuntime);
    managers.push(bgWakeManager);

    const exec = createLocalToolExecutor({
      shellRuntime,
      jsRepl,
      bgWakeManager,
      localNodeId: "hub-vm",
    });

    const res = await exec("shell_bg_start", {
      command: "echo hi",
      notify_on_exit: true,
    });
    expect(res.isError).toBe(true);
    const text = res.content[0]?.type === "text" ? res.content[0].text : "";
    expect(text).toContain("Wake-on-exit SMTP is not configured");
    expect(shellRuntime.getStats().total_bg_jobs).toBe(0);
  });

  it("sends wake email on local background job exit and reflects status in shell_bg_status", async () => {
    const sent: SendWakeEmailOptions[] = [];
    const shellRuntime = new ShellRuntime();
    const jsRepl = new JsReplRuntime();
    const bgWakeManager = new BgWakeManager({
      getConfig: () =>
        getWakeMailerConfig({
          HOST_REPL_SMTP_USER: "bot@gmail.com",
          HOST_REPL_SMTP_PASS: "secret",
          HOST_REPL_WAKE_TO: "owner@gmail.com",
        }),
      sendEmail: async (opts) => {
        sent.push(opts);
        return { ok: true, to: opts.to ?? "owner@gmail.com", subject: opts.subject };
      },
    });
    runtimes.push(shellRuntime);
    managers.push(bgWakeManager);

    const exec = createLocalToolExecutor({
      shellRuntime,
      jsRepl,
      bgWakeManager,
      localNodeId: "hub-vm",
    });

    const startRes = await exec("shell_bg_start", {
      command: 'echo "hello-from-bg" && echo "warn-line" >&2',
      notify_on_exit: true,
      wake_note: "Run follow-up verification",
    });
    expect(startRes.isError).toBe(false);
    const started = JSON.parse(
      startRes.content[0]?.type === "text" ? startRes.content[0].text : "{}",
    );
    expect(started.job_id).toMatch(/^bg_/);
    expect(started.wake).toMatchObject({
      enabled: true,
      node: "hub-vm",
      subject: `[REPL-DONE:${started.job_id}]`,
      gmail_filter: `from:me to:me subject:"[REPL-DONE:${started.job_id}]"`,
      to: "owner@gmail.com",
      status: "armed",
    });

    await vi.waitFor(
      () => {
        expect(sent.length).toBe(1);
      },
      { timeout: 5000 },
    );

    expect(sent[0].subject).toBe(`[REPL-DONE:${started.job_id}]`);
    expect(sent[0].to).toBe("owner@gmail.com");
    expect(sent[0].text).toContain("hello-from-bg");
    expect(sent[0].text).toContain("warn-line");
    expect(sent[0].text).toContain("Run follow-up verification");
    expect(sent[0].text).toContain("Exit Code: 0");

    const statusRes = await exec("shell_bg_status", { job_id: started.job_id });
    const status = JSON.parse(
      statusRes.content[0]?.type === "text" ? statusRes.content[0].text : "{}",
    );
    expect(status.running).toBe(false);
    expect(status.wake.status).toBe("sent");
    expect(status.wake.sent_at).toBeTruthy();
  });

  it("polls remote node status until exit and delivers wake email", async () => {
    const sent: SendWakeEmailOptions[] = [];
    const bgWakeManager = new BgWakeManager({
      pollIntervalMs: 25,
      getConfig: () =>
        getWakeMailerConfig({
          HOST_REPL_SMTP_USER: "bot@gmail.com",
          HOST_REPL_SMTP_PASS: "secret",
          HOST_REPL_WAKE_TO: "owner@gmail.com",
        }),
      sendEmail: async (opts) => {
        sent.push(opts);
        return { ok: true, to: opts.to ?? "owner@gmail.com", subject: opts.subject };
      },
    });
    managers.push(bgWakeManager);

    let polls = 0;
    const rec = bgWakeManager.armRemote({
      jobId: "bg_remote99",
      node: "mac-studio",
      command: "cargo test",
      cwd: "/Users/me/app",
      wakeNote: "Summarize test failures",
      pollStatus: async () => {
        polls += 1;
        if (polls < 3) {
          return { running: true };
        }
        return {
          running: false,
          exit_code: 1,
          signal: null,
          duration_ms: 4200,
          stdout: "running 10 tests",
          stderr: "test foo FAILED",
        };
      },
    });

    expect(rec.subject).toBe("[REPL-DONE:bg_remote99]");
    expect(rec.status).toBe("armed");

    await vi.waitFor(
      () => {
        expect(sent.length).toBe(1);
      },
      { timeout: 3000 },
    );

    expect(polls).toBe(3);
    expect(sent[0].subject).toBe("[REPL-DONE:bg_remote99]");
    expect(sent[0].text).toContain("Node: mac-studio");
    expect(sent[0].text).toContain("Status: failed (exit_code=1)");
    expect(sent[0].text).toContain("test foo FAILED");
    expect(sent[0].text).toContain("Summarize test failures");
    expect(bgWakeManager.getRecord("mac-studio", "bg_remote99")?.status).toBe("sent");
  });
});
