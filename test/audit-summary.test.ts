import { describe, expect, it } from "vitest";
import { extractOutputFromMcpResult, summarizeAuditOutput } from "../src/infra/audit-summary.js";

describe("summarizeAuditOutput", () => {
  it("strips ANSI codes and keeps the trailing lines of shell_exec stdout", () => {
    const out = summarizeAuditOutput("shell_exec", {
      ok: true,
      exit_code: 0,
      stdout: "\u001b[32mRUN v3.2.7\u001b[0m\n\n  ✓ a.test.ts\n  ✓ b.test.ts\n33 passed\n",
      stderr: "",
    });
    expect(out).toBe("RUN v3.2.7\n  ✓ a.test.ts\n  ✓ b.test.ts\n33 passed");
  });

  it("prefers stderr on failed shell_exec and falls back to exit code or timeout", () => {
    expect(
      summarizeAuditOutput("shell_exec", {
        ok: false,
        exit_code: 1,
        stdout: "running tests...",
        stderr: "1 failed, 32 passed\n",
      }),
    ).toBe("1 failed, 32 passed");

    expect(
      summarizeAuditOutput("shell_exec", {
        ok: false,
        exit_code: 127,
        stdout: "",
        stderr: "",
      }),
    ).toBe("exit 127");

    expect(
      summarizeAuditOutput("shell_exec", {
        ok: false,
        exit_code: null,
        timed_out: true,
        stdout: "",
        stderr: "",
      }),
    ).toBe("timed out");
  });

  it("redacts secrets in output summaries", () => {
    const out = summarizeAuditOutput("shell_exec", {
      ok: true,
      stdout: "Authorization: Bearer supersecretvalue12345\napi_key=sk-1234567890abcdef1234",
      stderr: "",
    });
    expect(out).toContain("Bearer [REDACTED]");
    expect(out).toContain("api_key=[REDACTED]");
    expect(out).not.toContain("supersecretvalue12345");
    expect(out).not.toContain("sk-1234567890abcdef1234");
  });

  it("summarizes js_eval, read_image, host_status, list_nodes, and background jobs", () => {
    expect(summarizeAuditOutput("js_eval", { ok: true, result: "42", console: "" })).toBe("42");
    expect(
      summarizeAuditOutput("js_eval", { ok: true, result: "undefined", console: "hello\n" }),
    ).toBe("hello");
    expect(
      summarizeAuditOutput("js_eval", {
        ok: true,
        result: "undefined",
        console: "",
        emitted_images: 2,
      }),
    ).toBe("[2 images]");
    expect(
      summarizeAuditOutput("js_eval", { ok: false, error: "ReferenceError: x is not defined" }),
    ).toBe("ReferenceError: x is not defined");

    expect(
      summarizeAuditOutput("read_image", { ok: true, mimeType: "image/png", bytes: 4096 }),
    ).toBe("image/png (4 KB)");
    expect(
      summarizeAuditOutput("host_status", { ok: true, hostname: "DDC-AZU-VM", platform: "linux" }),
    ).toBe("DDC-AZU-VM (linux)");
    expect(summarizeAuditOutput("list_nodes", { ok: true, online_count: 13, total: 13 })).toBe(
      "13/13 online",
    );
    expect(summarizeAuditOutput("shell_bg_start", { ok: true, job_id: "job_1", pid: 1234 })).toBe(
      "pid 1234 (job_1)",
    );
    expect(
      summarizeAuditOutput("shell_bg_input", {
        job_id: "job_1",
        running: false,
        exit_code: 0,
        stdout: "OK:done\n",
      }),
    ).toBe("OK:done");
    expect(summarizeAuditOutput("shell_bg_kill", { ok: true, job_id: "job_1" })).toBe(
      "killed job_1",
    );
  });

  it("extracts output from an MCP CallToolResult", () => {
    const out = extractOutputFromMcpResult("shell_exec", {
      isError: false,
      content: [
        { type: "text", text: JSON.stringify({ ok: true, stdout: "33 passed\n", stderr: "" }) },
      ],
    });
    expect(out).toBe("33 passed");
  });
});
