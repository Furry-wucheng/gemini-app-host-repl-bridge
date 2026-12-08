import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { DASHBOARD_CLIENT } from "../src/ui/dashboard-client.js";
import { pickLang } from "../src/ui/i18n.js";
import { MESSAGES, type MessageKey } from "../src/ui/messages.js";
import { PLAY_CLIENT } from "../src/ui/play-client.js";
import {
  type PagePrefs,
  pickPrefs,
  renderConsentPage,
  renderDashboardPage,
  renderLoginPage,
  renderMessagePage,
} from "../src/ui/templates.js";

const keys = Object.keys(MESSAGES) as MessageKey[];
const everyPage = (prefs: Partial<PagePrefs> = {}) => [
  renderDashboardPage(prefs),
  renderLoginPage(prefs),
  renderConsentPage({ ...prefs, clientName: "x", redirectUri: "x", fields: {} }),
  renderMessagePage({ ...prefs, kind: "auth_error" }),
];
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

describe("page theme", () => {
  it("follows the system, unless the reader has chosen", () => {
    expect(pickPrefs("zh", undefined)).toEqual({ lang: "zh", theme: undefined });
    expect(pickPrefs("en", "a=b; host_repl_theme=dark").theme).toBe("dark");
    expect(pickPrefs("en", "host_repl_theme=light; a=b").theme).toBe("light");
    expect(pickPrefs("en", "host_repl_theme=pink").theme).toBeUndefined();
  });

  it("is the same on every page", () => {
    for (const html of everyPage()) expect(html).toContain('<html lang="en">');
    for (const html of everyPage({ theme: "dark" })) {
      expect(html).toContain('<html lang="en" data-theme="dark">');
      expect(html).not.toContain('name="theme-color" content="#d3e6f5"');
    }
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
  const scripts = [DASHBOARD_CLIENT, PLAY_CLIENT];

  it("has browser scripts that parse and can be inlined", () => {
    for (const script of scripts) {
      expect(() => new vm.Script(script)).not.toThrow();
      expect(script).not.toMatch(/<\/script|`|\$\{/i);
    }
  });

  it("has every element its scripts look up", () => {
    const html = renderDashboardPage();
    const ids = [...scripts.join("\n").matchAll(/\$\("([a-z-]+)"\)/g)].map((m) => m[1]);
    for (const id of ids) expect(html).toContain(`id="${id}"`);

    const toybox = /<template id="toys">.*?<\/template>/s.exec(html)?.[0];
    const toys = [...PLAY_CLIENT.matchAll(/\btoy\("([a-z]+)"\)/g)].map((m) => m[1]);
    expect(toys.length).toBeGreaterThan(3);
    for (const toy of toys) expect(toybox).toMatch(new RegExp(`class="${toy}[ "]`));
  });

  it("carries the first data without letting it break out of its block", () => {
    const html = renderDashboardPage({
      initial: { audit: [{ args: { command: "echo '</script><script>alert(1)</script>'" } }] },
    });
    expect(html).not.toContain("<script>alert(1)");
    const boot = /id="boot">(.*?)<\/script>/s.exec(html)?.[1] ?? "";
    expect(JSON.parse(boot).initial.audit[0].args.command).toContain("</script>");
  });

  it("draws tablets as tablets even when tagged with android or phone", () => {
    const html = renderDashboardPage();
    expect(html).toContain(".tablet .scr");
    expect(html).toContain(".tablet .eq");
    expect(html).toContain(".tablet .cloud");

    const kindOfMatch = /var KINDS = \[.*?\];\s*function kindOf\(n\) \{.*?\n {2}\}/s.exec(
      DASHBOARD_CLIENT,
    );
    expect(kindOfMatch).not.toBeNull();
    const kindOf = vm.runInNewContext(`${kindOfMatch?.[0]}; kindOf`) as (n: {
      tags?: string[];
      platform?: string;
    }) => string;

    expect(
      kindOf({ tags: ["android", "xiaomi", "tablet", "phone", "mobile"], platform: "android" }),
    ).toBe("tablet");
    expect(kindOf({ tags: ["ipad"], platform: "ios" })).toBe("tablet");
    expect(kindOf({ tags: ["pad"], platform: "android" })).toBe("tablet");
    expect(kindOf({ tags: ["tablet"], platform: "win32" })).toBe("tablet");
    expect(kindOf({ platform: "ipados" })).toBe("tablet");
    expect(kindOf({ tags: ["android", "phone", "mobile"], platform: "android" })).toBe("phone");
  });

  it("asks for nothing outside the hub", () => {
    for (const html of everyPage()) {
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
