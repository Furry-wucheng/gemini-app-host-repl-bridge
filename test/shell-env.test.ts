import { describe, expect, it } from "vitest";
import {
  extractCapturedEnv,
  mergePath,
  mergeShellEnvIntoProcessEnv,
} from "../src/runtime/shell-env.js";

describe("shell-env helpers", () => {
  it("extracts JSON env between markers and drops volatile keys", () => {
    const stdout = [
      "noisy startup banner",
      "__START__",
      JSON.stringify({ FOO: "bar", PWD: "/tmp", SHLVL: "2", PATH: "/opt/bin:/usr/bin" }),
      "__END__",
      "trailing",
    ].join("");

    const env = extractCapturedEnv(stdout, "__START__", "__END__");
    expect(env).toEqual({ FOO: "bar", PATH: "/opt/bin:/usr/bin" });
  });

  it("merges PATH preserving captured precedence without duplicates", () => {
    expect(mergePath("/custom/bin:/usr/bin", "/usr/bin:/bin")).toBe("/custom/bin:/usr/bin:/bin");
  });

  it("preserves HOST_REPL_* keys in target env", () => {
    const target: NodeJS.ProcessEnv = {
      HOST_REPL_PORT: "19999",
      PATH: "/usr/bin:/bin",
    };
    const applied = mergeShellEnvIntoProcessEnv(
      { HOST_REPL_PORT: "18766", FOO: "ok", PATH: "/custom/bin:/usr/bin" },
      target,
    );
    expect(applied).toBe(2);
    expect(target.HOST_REPL_PORT).toBe("19999");
    expect(target.FOO).toBe("ok");
    expect(target.PATH).toBe("/custom/bin:/usr/bin:/bin");
  });
});
