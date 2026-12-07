import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { DASHBOARD_CLIENT } from "../src/ui/dashboard-client.js";
import { pickLang } from "../src/ui/i18n.js";
import { MESSAGES, type MessageKey } from "../src/ui/messages.js";
import {
  renderConsentPage,
  renderDashboardPage,
  renderLoginPage,
  renderMessagePage,
} from "../src/ui/templates.js";

const keys = Object.keys(MESSAGES) as MessageKey[];
const holes = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("page language", () => {
  it("follows the browser, unless the reader has chosen", () => {
    expect(pickLang("zh-CN,zh;q=0.9,en;q=0.8", undefined)).toBe("zh");
    expect(pickLang("en-GB,en;q=0.9,zh;q=0.1", undefined)).toBe("en");
    expect(pickLang("fr-FR,fr;q=0.9,zh;q=0.5,en;q=0.4", undefined)).toBe("zh");
    expect(pickLang("fr", undefined)).toBe("en");
    expect(pickLang(undefined, undefined)).toBe("en");
    expect(pickLang("zh-CN", "a=b; host_repl_lang=en")).toBe("en");
    expect(pickLang("en", "host_repl_lang=xx")).toBe("en");
  });

  it("marks the page with it", () => {
    expect(renderLoginPage({ lang: "zh" })).toContain('<html lang="zh-Hans">');
    expect(renderLoginPage()).toContain('<html lang="en">');
  });
});

describe("page strings", () => {
  it("are in both languages with the same placeholders", () => {
    for (const key of keys) {
      const { en, zh } = MESSAGES[key];
      expect(en.trim(), key).not.toBe("");
      expect(zh, key).toMatch(/[\u4e00-\u9fff]|^(SSH|HTTP|Shell)$/);
      expect(holes(zh), key).toEqual(holes(en));
    }
  });

  it("are all used, and nothing asks for one that does not exist", () => {
    const dir = path.resolve(__dirname, "../src/ui");
    const source = fs
      .readdirSync(dir)
      .filter((f) => f !== "messages.ts")
      .map((f) => fs.readFileSync(path.join(dir, f), "utf8"))
      .join("\n");
    // Keys built at run time, such as t("event_" + name) or t(`login_hint_${kind}`).
    const families = [
      /^event_/,
      /^connection_/,
      /^login_/,
      /^consent_/,
      /_(title|body|one|other)$/,
    ];
    const unused = keys.filter(
      (k) => !source.includes(`"${k}"`) && !families.some((f) => f.test(k)),
    );
    expect(unused).toEqual([]);

    const asked = [...DASHBOARD_CLIENT.matchAll(/\bt\("([a-z_]+)"[,)]/g)].map((m) => m[1]);
    expect(asked.length).toBeGreaterThan(20);
    expect(asked.filter((k) => !keys.includes(k as MessageKey))).toEqual([]);
    const plurals = [...DASHBOARD_CLIENT.matchAll(/\bcount\("([a-z_]+)"/g)].map((m) => m[1]);
    for (const p of plurals) {
      expect(keys).toContain(`${p}_one`);
      expect(keys).toContain(`${p}_other`);
    }
  });
});

describe("dashboard page", () => {
  it("has a browser script that parses and can be inlined", () => {
    expect(() => new vm.Script(DASHBOARD_CLIENT)).not.toThrow();
    expect(DASHBOARD_CLIENT).not.toMatch(/<\/script|`|\$\{/i);
  });

  it("finds every element its script looks up", () => {
    const html = renderDashboardPage();
    const ids = [...DASHBOARD_CLIENT.matchAll(/\$\("([a-z-]+)"\)/g)].map((m) => m[1]);
    for (const id of ids) expect(html).toContain(`id="${id}"`);
  });

  it("carries the first data without letting it break out of its block", () => {
    const html = renderDashboardPage({
      initial: { audit: [{ args: { command: "echo '</script><script>alert(1)</script>'" } }] },
    });
    expect(html).not.toContain("<script>alert(1)");
    const boot = /id="boot">(.*?)<\/script>/s.exec(html)?.[1] ?? "";
    expect(JSON.parse(boot).initial.audit[0].args.command).toContain("</script>");
  });

  it("asks for nothing outside the hub", () => {
    const pages = [
      renderDashboardPage(),
      renderLoginPage(),
      renderConsentPage({ clientName: "x", redirectUri: "x", fields: {} }),
      renderMessagePage({ kind: "auth_error" }),
    ];
    for (const html of pages) {
      expect(html).not.toMatch(/(?:src|href)="(?:https?:)?\/\//);
      expect(html).not.toMatch(/url\(|@import/);
    }
  });
});

describe("consent page", () => {
  const html = renderConsentPage({
    clientName: '<img src=x onerror="alert(1)">',
    redirectUri: "https://app.example/callback?a=1&b=2",
    fields: { csrf: 'tok"en' },
  });

  it("needs no script, which its Content-Security-Policy would block", () => {
    expect(html).not.toMatch(/<script|\son\w+="(?!alert)/);
  });

  it("escapes what the app says about itself", () => {
    expect(html).not.toContain("<img");
    expect(html).toContain("https://app.example/callback?a=1&amp;b=2");
    expect(html).toContain('name="csrf" value="tok&quot;en"');
  });

  it("allows on Enter and denies without the password", () => {
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
    expect(buttons[0]).toContain('value="approve"');
    expect(buttons[1]).toContain('value="deny"');
    expect(buttons[1]).toContain("formnovalidate");
  });
});

describe("message page", () => {
  it("shows the reason as text", () => {
    const html = renderMessagePage({ kind: "callback_failed", reason: "<b>expired</b>" });
    expect(html).toContain("&lt;b&gt;expired&lt;/b&gt;");
  });
});
