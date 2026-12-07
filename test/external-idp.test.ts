import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ExternalIdpAuth, sanitizeReturnTo } from "../src/auth/external-idp.js";
import { InboundOAuthServer } from "../src/auth/oauth-server.js";
import { AuditLogger } from "../src/infra/audit.js";
import { FleetDashboardUI } from "../src/ui/dashboard.js";

function sha256Base64Url(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("base64url");
}

describe("External OAuth 2.0 / OIDC Identity Provider", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-idp-test-"));
  let idpServer: http.Server;
  let idpBaseUrl = "";
  let mockUser = { sub: "u_1", email: "owner@imyan.ren", name: "Yanren" };
  const issuedCodes = new Map<
    string,
    { codeChallenge: string; redirectUri: string; clientId: string; user: typeof mockUser }
  >();

  beforeAll(async () => {
    idpServer = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");

      if (url.pathname === "/.well-known/openid-configuration") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: idpBaseUrl,
            authorization_endpoint: `${idpBaseUrl}/oauth/authorize`,
            token_endpoint: `${idpBaseUrl}/oauth/token`,
            userinfo_endpoint: `${idpBaseUrl}/oauth/userinfo`,
          }),
        );
        return;
      }

      if (url.pathname === "/oauth/authorize") {
        const clientId = url.searchParams.get("client_id") || "";
        const redirectUri = url.searchParams.get("redirect_uri") || "";
        const state = url.searchParams.get("state") || "";
        const codeChallenge = url.searchParams.get("code_challenge") || "";
        const code = crypto.randomBytes(16).toString("base64url");
        issuedCodes.set(code, { codeChallenge, redirectUri, clientId, user: { ...mockUser } });
        const target = new URL(redirectUri);
        target.searchParams.set("code", code);
        target.searchParams.set("state", state);
        res.writeHead(302, { Location: target.toString() });
        res.end();
        return;
      }

      if (url.pathname === "/oauth/token" && req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const form = new URLSearchParams(body);
        const code = form.get("code") || "";
        const verifier = form.get("code_verifier") || "";
        const rec = issuedCodes.get(code);
        issuedCodes.delete(code);
        if (
          !rec ||
          form.get("client_id") !== rec.clientId ||
          form.get("redirect_uri") !== rec.redirectUri ||
          sha256Base64Url(verifier) !== rec.codeChallenge
        ) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        const token = Buffer.from(JSON.stringify(rec.user), "utf8").toString("base64url");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ access_token: token, token_type: "Bearer", expires_in: 3600 }));
        return;
      }

      if (url.pathname === "/oauth/userinfo") {
        const auth = req.headers.authorization || "";
        if (!auth.startsWith("Bearer ")) {
          res.writeHead(401);
          res.end();
          return;
        }
        const user = JSON.parse(Buffer.from(auth.slice(7), "base64url").toString("utf8"));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(user));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => idpServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = idpServer.address() as AddressInfo;
    idpBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => idpServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("sanitizes return_to paths to prevent open redirects", () => {
    expect(sanitizeReturnTo("/oauth/authorize?a=1")).toBe("/oauth/authorize?a=1");
    expect(sanitizeReturnTo("https://evil.example.com")).toBe("/");
    expect(sanitizeReturnTo("//evil.example.com")).toBe("/");
    expect(sanitizeReturnTo("/foo\r\nbar")).toBe("/");
  });

  it("completes passwordless Dashboard login and MCP OAuth consent via OIDC discovery + PKCE", async () => {
    const idp = new ExternalIdpAuth({
      provider: "oidc",
      name: "auth.imyan.ren",
      issuer: idpBaseUrl,
      clientId: "host-repl-client",
      clientSecret: "host-repl-secret",
      allowedEmails: ["owner@imyan.ren"],
      publicUrl: "https://hub.imyan.ren",
    });
    expect(idp.enabled).toBe(true);
    expect(idp.displayName).toBe("auth.imyan.ren");

    const auditLogger = new AuditLogger(tmpDir, true);
    let fleetUiRef: FleetDashboardUI | null = null;
    const oauth = new InboundOAuthServer({
      enabled: true,
      stateDir: tmpDir,
      publicUrl: "https://hub.imyan.ren",
      allowPassword: false,
      externalIdp: idp,
      getBrowserSession: (c) => fleetUiRef?.getSession(c) ?? { authenticated: false },
    });
    const ui = new FleetDashboardUI({
      oauthProvider: oauth,
      auditLogger,
      externalIdp: idp,
      allowPassword: false,
    });
    fleetUiRef = ui;

    const app = new Hono();
    app.route(
      "/",
      idp.createRoutes({
        onAuthenticated: (c, user) => ui.issueSession(c, user),
        onError: (c, msg, status) =>
          ui.renderLoginError(c, msg, (status as 400 | 401 | 403 | 502) || 403),
      }),
    );
    app.route("/", oauth.createRoutes());
    app.route("/", ui.createRoutes());

    // 1. Login page shows SSO button and hides password form
    const loginPageRes = await app.request("https://hub.imyan.ren/login");
    expect(loginPageRes.status).toBe(200);
    const loginHtml = await loginPageRes.text();
    expect(loginHtml).toContain("Sign in with auth.imyan.ren");
    expect(loginHtml).not.toContain('name="password"');

    // Password POST is rejected when passwordless
    const pwPostRes = await app.request("https://hub.imyan.ren/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password: "anything" }),
    });
    expect(pwPostRes.status).toBe(403);

    // 2. Register an MCP OAuth client and hit /oauth/authorize while unauthenticated
    const regRes = await app.request("https://hub.imyan.ren/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Gemini Test",
        redirect_uris: ["https://client.example.com/cb"],
      }),
    });
    expect(regRes.status).toBe(201);
    const client = (await regRes.json()) as { client_id: string };

    const mcpVerifier = "mcp_pkce_verifier_1234567890_abcdefghijklmnopqrstuvwxyz";
    const mcpChallenge = sha256Base64Url(mcpVerifier);
    const authorizeUrl = `https://hub.imyan.ren/oauth/authorize?client_id=${encodeURIComponent(
      client.client_id,
    )}&redirect_uri=${encodeURIComponent(
      "https://client.example.com/cb",
    )}&response_type=code&code_challenge=${encodeURIComponent(
      mcpChallenge,
    )}&code_challenge_method=S256&state=s1`;

    // Unauthenticated /oauth/authorize auto-redirects to /auth/idp/login
    const unauthConsent = await app.request(authorizeUrl);
    expect(unauthConsent.status).toBe(302);
    const idpLoginPath = unauthConsent.headers.get("location") || "";
    expect(idpLoginPath.startsWith("/auth/idp/login?return_to=")).toBe(true);

    // 3. Follow /auth/idp/login -> mock IdP -> /auth/idp/callback
    const idpStartRes = await app.request(`https://hub.imyan.ren${idpLoginPath}`);
    expect(idpStartRes.status).toBe(302);
    const txCookie = (idpStartRes.headers.get("set-cookie") || "").split(";")[0] || "";
    expect(txCookie).toContain("host_repl_idp_tx=");
    const idpAuthUrl = idpStartRes.headers.get("location") || "";

    const idpAuthRes = await fetch(idpAuthUrl, { redirect: "manual" });
    expect(idpAuthRes.status).toBe(302);
    const callbackLocation = idpAuthRes.headers.get("location") || "";

    const callbackRes = await app.request(callbackLocation, {
      headers: { Cookie: txCookie },
    });
    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers.get("location")).toContain("/oauth/authorize?");
    const allSetCookies = callbackRes.headers.getSetCookie?.() || [
      callbackRes.headers.get("set-cookie") || "",
    ];
    const uiSessionCookie =
      allSetCookies.find((c) => c.startsWith("host_repl_ui_session="))?.split(";")[0] || "";
    expect(uiSessionCookie).toContain("host_repl_ui_session=");

    // 4. Revisit /oauth/authorize with session cookie -> passwordless consent page
    const consentRes = await app.request(authorizeUrl, {
      headers: { Cookie: uiSessionCookie },
    });
    expect(consentRes.status).toBe(200);
    const consentHtml = await consentRes.text();
    expect(consentHtml).toContain("owner@imyan.ren");
    expect(consentHtml).not.toContain('name="password"');
    const csrfMatch = consentHtml.match(/name="csrf" value="([^"]+)"/);
    expect(csrfMatch?.[1]).toBeTruthy();

    // 5. Approve with zero password -> receives auth code -> exchange for access token
    const approveRes = await app.request("https://hub.imyan.ren/oauth/authorize", {
      method: "POST",
      headers: {
        Cookie: uiSessionCookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        csrf: csrfMatch?.[1] || "",
        decision: "approve",
      }),
    });
    expect(approveRes.status).toBe(302);
    const cbUrl = new URL(approveRes.headers.get("location") || "");
    const mcpCode = cbUrl.searchParams.get("code") || "";
    expect(mcpCode).toBeTruthy();

    const tokenRes = await app.request("https://hub.imyan.ren/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: mcpCode,
        redirect_uri: "https://client.example.com/cb",
        client_id: client.client_id,
        code_verifier: mcpVerifier,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as { access_token: string };
    expect(oauth.verifyAccessToken(`Bearer ${tokens.access_token}`)).toBe(true);

    // 6. Same session cookie accesses /api/fleet
    const fleetRes = await app.request("https://hub.imyan.ren/api/fleet", {
      headers: { Cookie: uiSessionCookie },
    });
    expect(fleetRes.status).toBe(200);

    // 7. Unauthorized user email is rejected with 403
    mockUser = { sub: "u_2", email: "stranger@evil.example", name: "Stranger" };
    const start2 = await app.request("https://hub.imyan.ren/auth/idp/login?return_to=%2F");
    const tx2 = (start2.headers.get("set-cookie") || "").split(";")[0] || "";
    const idp2 = await fetch(start2.headers.get("location") || "", { redirect: "manual" });
    const cb2 = await app.request(idp2.headers.get("location") || "", {
      headers: { Cookie: tx2 },
    });
    expect(cb2.status).toBe(403);
    expect(await cb2.text()).toContain("not authorized");
  });
});
