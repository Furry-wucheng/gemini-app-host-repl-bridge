import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(__dirname, "..");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

function base64Url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function sha256Base64Url(input) {
  return base64Url(crypto.createHash("sha256").update(input, "utf8").digest());
}

async function waitForHealth(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Server health check timed out");
}

async function run() {
  const port = await getFreePort();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-oauth-test-"));
  const approvalPassword = "super-secret-approval-pass";
  const staticClientId = "gemini-static-client";
  const staticClientSecret = "gemini-static-secret";

  // Start WITHOUT static token file to verify pure OAuth startup works
  const serverProc = spawn(process.execPath, [path.join(REPO_DIR, "src", "server.mjs")], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      HOST_REPL_DIR: stateDir,
      HOST_REPL_PORT: String(port),
      HOST_REPL_OAUTH_ENABLED: "1",
      HOST_REPL_OAUTH_PASSWORD: approvalPassword,
      HOST_REPL_OAUTH_CLIENT_ID: staticClientId,
      HOST_REPL_OAUTH_CLIENT_SECRET: staticClientSecret,
    },
  });

  serverProc.stderr.on("data", (d) => process.stderr.write(`[oauth-server-stderr] ${d}`));

  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const health = await waitForHealth(port);
    assert.equal(health.ok, true);
    assert.equal(health.oauth.enabled, true);
    assert.equal(health.oauth.registeredClients, 1);

    // 1. Unauthorized /mcp returns 401 + RFC 9728 WWW-Authenticate header
    const unauth = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(unauth.status, 401);
    const wwwAuth = unauth.headers.get("www-authenticate") || "";
    assert.match(wwwAuth, /Bearer resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource"/);

    // 2. Reverse proxy X-Forwarded-* origin derivation check
    const proxiedMetaRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`, {
      headers: {
        "X-Forwarded-Proto": "https",
        "X-Forwarded-Host": "repl.example.com",
      },
    });
    assert.equal(proxiedMetaRes.status, 200);
    const proxiedMeta = await proxiedMetaRes.json();
    assert.equal(proxiedMeta.resource, "https://repl.example.com/mcp");
    assert.deepEqual(proxiedMeta.authorization_servers, ["https://repl.example.com"]);

    // 3. RFC 8414 Authorization Server Metadata
    const asMetaRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    assert.equal(asMetaRes.status, 200);
    const asMeta = await asMetaRes.json();
    assert.equal(asMeta.issuer, baseUrl);
    assert.equal(asMeta.authorization_endpoint, `${baseUrl}/oauth/authorize`);
    assert.equal(asMeta.token_endpoint, `${baseUrl}/oauth/token`);
    assert.equal(asMeta.registration_endpoint, `${baseUrl}/oauth/register`);
    assert.deepEqual(asMeta.code_challenge_methods_supported, ["S256"]);

    // 4. RFC 7591 Dynamic Client Registration (reject invalid redirect_uri first)
    const badReg = await fetch(`${baseUrl}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Bad Client",
        redirect_uris: ["http://evil.example.com/callback"],
      }),
    });
    assert.equal(badReg.status, 400);

    const redirectUri = "https://oauth-redirect.googleusercontent.com/r/gemini";
    const regRes = await fetch(`${baseUrl}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Gemini Custom Connector",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
      }),
    });
    assert.equal(regRes.status, 201);
    const client = await regRes.json();
    assert.ok(client.client_id.startsWith("mcp_"));
    assert.equal(client.token_endpoint_auth_method, "none");

    // 5. GET /oauth/authorize renders HTML consent form with CSRF token
    const codeVerifier = base64Url(crypto.randomBytes(32));
    const codeChallenge = sha256Base64Url(codeVerifier);
    const state = "state-xyz-123";

    const authUrl = new URL(`${baseUrl}/oauth/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", client.client_id);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("scope", "mcp:tools");
    authUrl.searchParams.set("state", state);

    const authGet = await fetch(authUrl);
    assert.equal(authGet.status, 200);
    const html = await authGet.text();
    assert.match(html, /Gemini Custom Connector/);
    const csrfMatch = html.match(/name="csrf" value="([^"]+)"/);
    assert.ok(csrfMatch, "Missing CSRF token in consent page");
    const csrf1 = csrfMatch[1];

    // 6. POST /oauth/authorize with wrong password -> 403
    const wrongPassRes = await fetch(`${baseUrl}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({
        csrf: csrf1,
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        scope: "mcp:tools",
        state,
        decision: "approve",
        password: "wrong-password",
      }),
    });
    assert.equal(wrongPassRes.status, 403);
    const retryHtml = await wrongPassRes.text();
    const csrf2 = retryHtml.match(/name="csrf" value="([^"]+)"/)?.[1];
    assert.ok(csrf2, "Missing refreshed CSRF token after wrong password");

    // 7. POST /oauth/authorize with correct password -> 302 redirect with code
    const approveRes = await fetch(`${baseUrl}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({
        csrf: csrf2,
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        scope: "mcp:tools",
        state,
        decision: "approve",
        password: approvalPassword,
      }),
    });
    assert.equal(approveRes.status, 302);
    const location = new URL(approveRes.headers.get("location"));
    assert.equal(location.origin + location.pathname, redirectUri);
    assert.equal(location.searchParams.get("state"), state);
    const authCode = location.searchParams.get("code");
    assert.ok(authCode);

    // 8. POST /oauth/token with wrong PKCE verifier -> 400 (and consumes code)
    const badPkceRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: "wrong-verifier",
      }),
    });
    assert.equal(badPkceRes.status, 400);

    // Obtain a fresh code for valid exchange
    const authGet2 = await fetch(authUrl);
    const csrf3 = (await authGet2.text()).match(/name="csrf" value="([^"]+)"/)[1];
    const approveRes2 = await fetch(`${baseUrl}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({
        csrf: csrf3,
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        scope: "mcp:tools",
        state,
        decision: "approve",
        password: approvalPassword,
      }),
    });
    const authCode2 = new URL(approveRes2.headers.get("location")).searchParams.get("code");

    // 9. Valid token exchange
    const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode2,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: codeVerifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const tokenData = await tokenRes.json();
    assert.equal(tokenData.token_type, "Bearer");
    assert.ok(tokenData.access_token.startsWith("at_"));
    assert.ok(tokenData.refresh_token.startsWith("rt_"));

    // Replay of consumed code must fail
    const replayRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode2,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: codeVerifier,
      }),
    });
    assert.equal(replayRes.status, 400);

    // 10. Call /mcp using OAuth Bearer access token
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${tokenData.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "oauth-test", version: "1.0.0" },
        },
      }),
    });
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get("mcp-session-id");
    assert.ok(sessionId);

    const statusRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${tokenData.access_token}`,
        "Mcp-Session-Id": sessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "host_status", arguments: {} },
      }),
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    const statusPayload = JSON.parse(statusJson.result.content[0].text);
    assert.equal(statusPayload.ok, true);

    // 11. Refresh token rotation
    const refreshRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokenData.refresh_token,
        client_id: client.client_id,
      }),
    });
    assert.equal(refreshRes.status, 200);
    const refreshed = await refreshRes.json();
    assert.notEqual(refreshed.access_token, tokenData.access_token);
    assert.notEqual(refreshed.refresh_token, tokenData.refresh_token);

    // Old refresh token is now invalid
    const oldRefreshRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokenData.refresh_token,
        client_id: client.client_id,
      }),
    });
    assert.equal(oldRefreshRes.status, 400);

    // 12. Revoke token -> /mcp rejects with 401
    const revokeRes = await fetch(`${baseUrl}/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshed.access_token }),
    });
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${refreshed.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }),
    });
    assert.equal(afterRevoke.status, 401);

    // 13. Audit log recorded OAuth events
    const auditText = fs.readFileSync(path.join(stateDir, "audit.jsonl"), "utf8");
    assert.match(auditText, /"event":"oauth_register"/);
    assert.match(auditText, /"event":"oauth_authorize_granted"/);
    assert.match(auditText, /"event":"oauth_token_issued"/);
    assert.match(auditText, /"event":"oauth_token_refreshed"/);
    assert.match(auditText, /"event":"oauth_token_revoked"/);

    // 14. Verify OAuth authorize CSP has NO form-action and Fleet Dashboard UI works with OAuth password
    const authCsp = authGet.headers.get("content-security-policy") || "";
    assert.equal(authCsp, "default-src 'none'; style-src 'unsafe-inline'");
    assert.ok(!authCsp.includes("form-action"), "CSP must not include form-action");

    const uiRootUnauth = await fetch(`${baseUrl}/`, { redirect: "manual" });
    assert.equal(uiRootUnauth.status, 302);
    assert.equal(uiRootUnauth.headers.get("location"), "/login");

    const uiLoginPage = await fetch(`${baseUrl}/login`);
    assert.equal(uiLoginPage.status, 200);
    const uiLoginHtml = await uiLoginPage.text();
    assert.match(uiLoginHtml, /--bg-app:\s*#090b10/);

    const uiApiUnauth = await fetch(`${baseUrl}/api/fleet`);
    assert.equal(uiApiUnauth.status, 401);

    const uiBadLogin = await fetch(`${baseUrl}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({ password: "wrong-password" }),
    });
    assert.equal(uiBadLogin.status, 403);

    const uiGoodLogin = await fetch(`${baseUrl}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({ password: approvalPassword }),
    });
    assert.equal(uiGoodLogin.status, 302);
    const setCookie = uiGoodLogin.headers.get("set-cookie") || "";
    assert.match(setCookie, /host_repl_ui_session=/);
    assert.match(setCookie, /HttpOnly/i);
    const cookieHeader = setCookie.split(";")[0];

    const uiDashRes = await fetch(`${baseUrl}/`, { headers: { Cookie: cookieHeader } });
    assert.equal(uiDashRes.status, 200);
    const uiDashHtml = await uiDashRes.text();
    assert.match(uiDashHtml, /Host REPL Fleet/);

    const uiFleetRes = await fetch(`${baseUrl}/api/fleet`, { headers: { Cookie: cookieHeader } });
    assert.equal(uiFleetRes.status, 200);
    const uiFleet = await uiFleetRes.json();
    assert.equal(uiFleet.ok, true);
    assert.equal(uiFleet.hub.oauth.enabled, true);
    assert.ok(Array.isArray(uiFleet.nodes) && uiFleet.nodes.length >= 1);
    assert.ok(Array.isArray(uiFleet.audit) && uiFleet.audit.length >= 1);

    console.log("ALL OAUTH 2.1 TESTS PASSED!");
  } finally {
    serverProc.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
