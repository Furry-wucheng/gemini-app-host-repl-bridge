import { describe, expect, it } from "vitest";
import {
  buildShellArgs,
  isCmdExe,
  isPowerShell,
  PS_UTF8_PREAMBLE,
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
