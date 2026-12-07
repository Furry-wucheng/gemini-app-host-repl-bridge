import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { InboundOAuthServer } from "../src/auth/oauth-server.js";
import { AuditLogger } from "../src/infra/audit.js";
import { FleetDashboardUI, redactString, sanitizeValue } from "../src/ui/dashboard.js";

describe("FleetDashboardUI", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-ui-test-"));

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("redacts tokens and sensitive keys from audit entries", () => {
    expect(redactString("Authorization: Bearer abcdef1234567890")).toContain("Bearer [REDACTED]");
    expect(redactString("api_key=sk-1234567890abcdef1234")).toContain("[REDACTED]");
    const sanitized = sanitizeValue({
      command: "echo ok",
      password: "secret",
      nested: { token: "xyz", safe: 42 },
    }) as Record<string, unknown>;
    expect(sanitized.password).toBe("[REDACTED]");
    expect((sanitized.nested as Record<string, unknown>).token).toBe("[REDACTED]");
    expect((sanitized.nested as Record<string, unknown>).safe).toBe(42);
  });

  it("handles login, cookie sessions, bearer auth on /api/fleet, and logout", async () => {
    const oauthProvider = new InboundOAuthServer({
      enabled: true,
      stateDir: tmpDir,
      password: "dashboard-secret-pw",
    });
    const auditLogger = new AuditLogger(tmpDir, true);
    auditLogger.write({ tool: "shell_exec", args: { password: "leak", command: "ls" }, ok: true });

    const ui = new FleetDashboardUI({
      oauthProvider,
      auditLogger,
      staticToken: "static-tok",
      isAuthorized: (auth) => auth === "Bearer static-tok",
      getStats: () => ({ activeSessions: 2 }),
    });
    expect(ui.enabled).toBe(true);
    const app = ui.createRoutes();

    // Unauthenticated / redirects to /login
    const rootRes = await app.request("/");
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get("location")).toBe("/login");

    // GET /login renders login page
    const loginPage = await app.request("/login");
    expect(loginPage.status).toBe(200);
    expect(await loginPage.text()).toContain("Host REPL Fleet");

    // Wrong password returns 403
    const badLogin = await app.request("/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password: "wrong" }),
    });
    expect(badLogin.status).toBe(403);

    // Correct password sets HttpOnly cookie & redirects to /
    const goodLogin = await app.request("/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password: "dashboard-secret-pw" }),
    });
    expect(goodLogin.status).toBe(302);
    const setCookie = goodLogin.headers.get("set-cookie") || "";
    expect(setCookie).toContain("host_repl_ui_session=");
    const cookiePair = setCookie.split(";")[0] || "";

    // Authenticated GET / returns dashboard HTML
    const authedDash = await app.request("/", { headers: { Cookie: cookiePair } });
    expect(authedDash.status).toBe(200);
    expect(await authedDash.text()).toContain("/api/fleet");

    // Authenticated GET /api/fleet via cookie returns redacted audit & hub stats
    const fleetRes = await app.request("/api/fleet", { headers: { Cookie: cookiePair } });
    expect(fleetRes.status).toBe(200);
    const fleet = (await fleetRes.json()) as {
      ok: boolean;
      hub: { active_sessions: number };
      audit: Array<{ args?: { password?: string } }>;
    };
    expect(fleet.ok).toBe(true);
    expect(fleet.hub.active_sessions).toBe(2);
    const shellAudit = fleet.audit.find((a) => a.args?.password !== undefined);
    expect(shellAudit?.args?.password).toBe("[REDACTED]");

    // Bearer auth also works on /api/fleet
    const bearerRes = await app.request("/api/fleet", {
      headers: { Authorization: "Bearer static-tok" },
    });
    expect(bearerRes.status).toBe(200);

    // Unauthenticated /api/fleet returns 401
    const unauthFleet = await app.request("/api/fleet");
    expect(unauthFleet.status).toBe(401);

    // Logout clears session
    const logoutRes = await app.request("/logout", {
      method: "POST",
      headers: { Cookie: cookiePair },
    });
    expect(logoutRes.status).toBe(302);

    const afterLogout = await app.request("/api/fleet", { headers: { Cookie: cookiePair } });
    expect(afterLogout.status).toBe(401);
  });
});
