import { describe, expect, it } from "vitest";
import { JsReplRuntime } from "../src/runtime/js-repl.js";
import {
  buildShellArgs,
  isCmdExe,
  isPowerShell,
  PS_UTF8_PREAMBLE,
  ShellRuntime,
  wrapCommandWithPwdCapture,
} from "../src/runtime/shell.js";

describe("cross-platform shell helpers", () => {
  it("detects PowerShell and cmd.exe accurately", () => {
    expect(isPowerShell("pwsh.exe")).toBe(true);
    expect(isPowerShell("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")).toBe(
      true,
    );
    expect(isPowerShell("/usr/local/bin/pwsh")).toBe(true);
    expect(isPowerShell("/bin/zsh")).toBe(false);

    expect(isCmdExe("cmd.exe")).toBe(true);
    expect(isCmdExe("cmd")).toBe(true);
    expect(isCmdExe("/bin/bash")).toBe(false);
  });

  it("encodes PowerShell scripts as UTF-16LE base64 with UTF-8 preamble", () => {
    const script = 'Write-Output "你好世界"';
    const args = buildShellArgs("pwsh.exe", script, false);
    expect(args.slice(0, 4)).toEqual([
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
    ]);
    const decoded = Buffer.from(args[4] ?? "", "base64").toString("utf16le");
    expect(decoded).toBe(PS_UTF8_PREAMBLE + script);
    expect(decoded).toContain("$ProgressPreference = 'SilentlyContinue'");
    expect(decoded).toContain("你好世界");
  });

  it("builds cmd.exe and POSIX shell arguments properly", () => {
    expect(buildShellArgs("cmd.exe", "echo hi", true)).toEqual(["/d", "/s", "/c", "echo hi"]);
    expect(buildShellArgs("/bin/zsh", "echo hi", true)).toEqual(["-lc", "echo hi"]);
    expect(buildShellArgs("/bin/zsh", "echo hi", false)).toEqual(["-c", "echo hi"]);
    expect(buildShellArgs("/bin/sh", "echo hi", true)).toEqual(["-c", "echo hi"]);
  });

  it("wraps commands with shell-appropriate pwd capture", () => {
    const psWrapped = wrapCommandWithPwdCapture("powershell.exe", "cd C:\\Temp", "C:\\pwd.tmp");
    expect(psWrapped).toContain("__HOST_REPL_PWD_FILE");
    expect(psWrapped).toContain("Get-Location");

    const cmdWrapped = wrapCommandWithPwdCapture("cmd.exe", "cd C:\\Temp", "C:\\pwd.tmp");
    expect(cmdWrapped).toContain("%__HOST_REPL_PWD_FILE%");

    const posixWrapped = wrapCommandWithPwdCapture("/bin/zsh", "cd /tmp", "/tmp/pwd.tmp");
    expect(posixWrapped).toContain("trap ");
    expect(posixWrapped).toContain("$__HOST_REPL_PWD_FILE");
  });
});

describe("session LRU eviction (cap 32 per node)", () => {
  it("evicts the least-recently-used shell session once active sessions exceed 32", () => {
    const rt = new ShellRuntime();
    for (let i = 0; i < 32; i++) {
      rt.getSession(`s-${i}`);
    }
    expect(rt.getStats().active_sessions).toBe(32);

    // Touch s-0 so s-1 becomes the oldest
    rt.getSession("s-0");
    rt.getSession("s-32");

    expect(rt.getStats().active_sessions).toBe(32);
    expect(rt.resetSession("s-1").existed).toBe(false);
    expect(rt.resetSession("s-0").existed).toBe(true);
    expect(rt.resetSession("s-32").existed).toBe(true);
  });

  it("evicts the least-recently-used JS REPL session once active sessions exceed 32", async () => {
    const repl = new JsReplRuntime();
    for (let i = 0; i < 32; i++) {
      await repl.eval({ session_id: `j-${i}`, code: `var tag = ${i}; tag` });
    }
    expect(repl.getStats().active_sessions).toBe(32);

    // Touch j-0 so j-1 becomes the oldest
    const kept = await repl.eval({ session_id: "j-0", code: "tag" });
    expect(kept.result).toBe("0");

    // Creating j-32 should evict j-1
    await repl.eval({ session_id: "j-32", code: "var tag = 32; tag" });
    expect(repl.getStats().active_sessions).toBe(32);
    expect(repl.reset({ session_id: "j-1" }).existed).toBe(false);
    expect(repl.reset({ session_id: "j-0" }).existed).toBe(true);
    expect(repl.reset({ session_id: "j-32" }).existed).toBe(true);
  });
});
