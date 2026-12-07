import {
  escapeHtml,
  htmlResponse,
  jsonResponse,
  randomUrlSafe,
  sha256Base64Url,
  sha256Hex,
  timingSafeEqualStr,
} from "./utils.mjs";

const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const CSRF_TTL_MS = 10 * 60 * 1000;

export class WorkerOAuthProvider {
  constructor({ sql, env, writeAudit }) {
    this.sql = sql;
    this.env = env;
    this.writeAudit = writeAudit;
    this.enabled = env.OAUTH_ENABLED !== "0";
    this.publicUrl = env.PUBLIC_URL ? String(env.PUBLIC_URL).replace(/\/+$/, "") : null;
    this.accessTtlSec = Math.max(60, Number(env.OAUTH_TOKEN_TTL || 3600));
    this.refreshTtlSec = Math.max(300, Number(env.OAUTH_REFRESH_TTL || 30 * 24 * 3600));
    this.password = env.OAUTH_PASSWORD ? String(env.OAUTH_PASSWORD) : "";

    this._initSchema();
    this._seedStaticClient();
  }

  _initSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id TEXT PRIMARY KEY,
        client_secret TEXT,
        client_name TEXT,
        redirect_uris TEXT NOT NULL,
        grant_types TEXT NOT NULL,
        response_types TEXT NOT NULL,
        token_endpoint_auth_method TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_auth_codes (
        code TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        scope TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        code_challenge_method TEXT NOT NULL,
        resource TEXT,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_csrf (
        token TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_access_tokens (
        token_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        resource TEXT,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
        token_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        resource TEXT,
        expires_at INTEGER NOT NULL
      );
    `);
  }

  _seedStaticClient() {
    const clientId = this.env.OAUTH_CLIENT_ID;
    if (!clientId) return;
    const redirectUris = String(this.env.OAUTH_REDIRECT_URIS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const clientSecret = this.env.OAUTH_CLIENT_SECRET || null;
    this.sql.exec(
      `INSERT OR REPLACE INTO oauth_clients
       (client_id, client_secret, client_name, redirect_uris, grant_types, response_types, token_endpoint_auth_method, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      clientId,
      clientSecret,
      "Configured Static Client",
      JSON.stringify(redirectUris),
      JSON.stringify(["authorization_code", "refresh_token"]),
      JSON.stringify(["code"]),
      clientSecret ? "client_secret_post" : "none",
      Date.now()
    );
  }

  getOrigin(request) {
    if (this.publicUrl) return this.publicUrl;
    const url = new URL(request.url);
    return `${url.protocol}//${url.host}`;
  }

  getWwwAuthenticateHeader(request) {
    const origin = this.getOrigin(request);
    return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
  }

  _pruneExpired() {
    const now = Date.now();
    this.sql.exec("DELETE FROM oauth_auth_codes WHERE expires_at <= ?", now);
    this.sql.exec("DELETE FROM oauth_csrf WHERE expires_at <= ?", now);
    this.sql.exec("DELETE FROM oauth_access_tokens WHERE expires_at <= ?", now);
    this.sql.exec("DELETE FROM oauth_refresh_tokens WHERE expires_at <= ?", now);
  }

  getStats() {
    this._pruneExpired();
    const count = (table) => {
      const row = this.sql.exec(`SELECT COUNT(*) AS c FROM ${table}`).toArray()[0];
      return Number(row?.c || 0);
    };
    return {
      enabled: this.enabled,
      publicUrl: this.publicUrl,
      passwordConfigured: Boolean(this.password),
      registeredClients: count("oauth_clients"),
      activeAccessTokens: count("oauth_access_tokens"),
      activeRefreshTokens: count("oauth_refresh_tokens"),
    };
  }

  async validateAccessToken(request) {
    if (!this.enabled) return false;
    const auth = request.headers.get("authorization") || "";
    if (!auth.startsWith("Bearer ")) return false;
    const raw = auth.slice(7).trim();
    if (!raw) return false;
    const hash = await sha256Hex(raw);
    const rows = this.sql
      .exec("SELECT expires_at FROM oauth_access_tokens WHERE token_hash = ?", hash)
      .toArray();
    if (rows.length === 0) return false;
    if (Number(rows[0].expires_at) <= Date.now()) {
      this.sql.exec("DELETE FROM oauth_access_tokens WHERE token_hash = ?", hash);
      return false;
    }
    return true;
  }

  _getClient(clientId) {
    const rows = this.sql.exec("SELECT * FROM oauth_clients WHERE client_id = ?", clientId).toArray();
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      client_id: r.client_id,
      client_secret: r.client_secret || null,
      client_name: r.client_name || "MCP Client",
      redirect_uris: JSON.parse(r.redirect_uris || "[]"),
      grant_types: JSON.parse(r.grant_types || "[]"),
      response_types: JSON.parse(r.response_types || "[]"),
      token_endpoint_auth_method: r.token_endpoint_auth_method || "none",
    };
  }

  async handleRequest(request, url) {
    if (!this.enabled) return null;
    const { pathname } = url;

    if (
      (pathname === "/.well-known/oauth-protected-resource" ||
        pathname === "/.well-known/oauth-protected-resource/mcp") &&
      request.method === "GET"
    ) {
      const origin = this.getOrigin(request);
      return jsonResponse({
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: ["mcp:tools"],
        bearer_methods_supported: ["header"],
      });
    }

    if (pathname === "/.well-known/oauth-authorization-server" && request.method === "GET") {
      const origin = this.getOrigin(request);
      return jsonResponse({
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        revocation_endpoint: `${origin}/oauth/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
        scopes_supported: ["mcp:tools"],
      });
    }

    if (pathname === "/oauth/register" && request.method === "POST") {
      return this._handleRegister(request);
    }

    if (pathname === "/oauth/authorize" && request.method === "GET") {
      return this._handleAuthorizeGet(url);
    }

    if (pathname === "/oauth/authorize" && request.method === "POST") {
      return this._handleAuthorizePost(request);
    }

    if (pathname === "/oauth/token" && request.method === "POST") {
      return this._handleToken(request);
    }

    if (pathname === "/oauth/revoke" && request.method === "POST") {
      return this._handleRevoke(request);
    }

    return null;
  }

  async _handleRegister(request) {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "invalid_client_metadata", error_description: "Invalid JSON body" }, 400);
    }

    const redirectUris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.filter((u) => typeof u === "string") : [];
    if (redirectUris.length === 0) {
      return jsonResponse({ error: "invalid_redirect_uri", error_description: "redirect_uris is required" }, 400);
    }
    for (const uri of redirectUris) {
      let parsed;
      try {
        parsed = new URL(uri);
      } catch {
        return jsonResponse({ error: "invalid_redirect_uri", error_description: `Invalid URI: ${uri}` }, 400);
      }
      const isHttps = parsed.protocol === "https:";
      const isLoopback =
        parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]");
      if (!isHttps && !isLoopback) {
        return jsonResponse({ error: "invalid_redirect_uri", error_description: "redirect_uri must be https or localhost" }, 400);
      }
    }

    const authMethod = body.token_endpoint_auth_method || "none";
    const clientId = `mcp_${randomUrlSafe(18)}`;
    const clientSecret = authMethod === "none" ? null : randomUrlSafe(24);
    const clientName = String(body.client_name || "MCP Client").slice(0, 120);
    const grantTypes = Array.isArray(body.grant_types) ? body.grant_types : ["authorization_code", "refresh_token"];
    const responseTypes = Array.isArray(body.response_types) ? body.response_types : ["code"];
    const createdAt = Math.floor(Date.now() / 1000);

    this.sql.exec(
      `INSERT INTO oauth_clients
       (client_id, client_secret, client_name, redirect_uris, grant_types, response_types, token_endpoint_auth_method, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      clientId,
      clientSecret,
      clientName,
      JSON.stringify(redirectUris),
      JSON.stringify(grantTypes),
      JSON.stringify(responseTypes),
      authMethod,
      Date.now()
    );

    this.writeAudit?.({ event: "oauth_client_registered", client_id: clientId, client_name: clientName });

    const resp = {
      client_id: clientId,
      client_id_issued_at: createdAt,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: responseTypes,
      token_endpoint_auth_method: authMethod,
    };
    if (clientSecret) resp.client_secret = clientSecret;
    return jsonResponse(resp, 201);
  }

  _validateAuthorizeParams(params) {
    const clientId = params.get("client_id") || "";
    const redirectUri = params.get("redirect_uri") || "";
    const responseType = params.get("response_type") || "";
    const codeChallenge = params.get("code_challenge") || "";
    const codeChallengeMethod = params.get("code_challenge_method") || "S256";
    const state = params.get("state") || "";
    const scope = params.get("scope") || "mcp:tools";
    const resource = params.get("resource") || "";

    const client = this._getClient(clientId);
    if (!client) return { error: "Unknown client_id" };
    if (client.redirect_uris.length > 0 && !client.redirect_uris.includes(redirectUri)) {
      return { error: "Unregistered redirect_uri" };
    }
    if (responseType !== "code") return { error: "Unsupported response_type (expected 'code')" };
    if (!codeChallenge || codeChallengeMethod !== "S256") {
      return { error: "PKCE S256 code_challenge is required" };
    }
    return { client, clientId, redirectUri, codeChallenge, codeChallengeMethod, state, scope, resource };
  }

  _renderConsentPage(v, csrfToken, errorMsg = "") {
    const disabledNote = !this.password
      ? `<div class="err">OAUTH_PASSWORD secret is not configured on this Worker. Run <code>wrangler secret put OAUTH_PASSWORD</code>.</div>`
      : "";
    return htmlResponse(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Authorize MCP Access</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#090d16; color:#e5e7eb; font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif; padding:24px; }
  .card { width:100%; max-width:440px; background:#111827; border:1px solid #1f2937; border-radius:16px; padding:28px; box-shadow:0 20px 50px rgba(0,0,0,.45); }
  h1 { margin:0 0 8px; font-size:20px; color:#f9fafb; }
  p { margin:0 0 16px; font-size:14px; color:#9ca3af; line-height:1.5; }
  .meta { background:#0b1220; border:1px solid #1f2937; border-radius:10px; padding:12px 14px; font-size:13px; margin-bottom:16px; }
  .meta div { margin:4px 0; word-break:break-all; }
  .meta span { color:#9ca3af; }
  .err { background:#3f1519; border:1px solid #7f1d1d; color:#fecaca; padding:10px 12px; border-radius:8px; font-size:13px; margin-bottom:14px; }
  label { display:block; font-size:13px; color:#d1d5db; margin-bottom:6px; }
  input[type=password] { width:100%; box-sizing:border-box; padding:10px 12px; border-radius:8px; border:1px solid #374151; background:#0b1220; color:#f9fafb; font-size:14px; margin-bottom:16px; }
  .actions { display:flex; gap:10px; }
  button { flex:1; padding:10px 14px; border-radius:8px; border:none; font-size:14px; font-weight:600; cursor:pointer; }
  .approve { background:#3b82f6; color:#fff; }
  .approve:hover { background:#2563eb; }
  .deny { background:#1f2937; color:#d1d5db; }
  .deny:hover { background:#374151; }
</style>
</head>
<body>
  <div class="card">
    <h1>Authorize Host REPL Hub</h1>
    <p>An MCP client is requesting unsandboxed shell &amp; JS REPL access to your connected remote nodes.</p>
    <div class="meta">
      <div><span>Client:</span> ${escapeHtml(v.client.client_name)}</div>
      <div><span>Scope:</span> ${escapeHtml(v.scope)}</div>
      <div><span>Redirect:</span> ${escapeHtml(v.redirectUri)}</div>
    </div>
    ${disabledNote}
    ${errorMsg ? `<div class="err">${escapeHtml(errorMsg)}</div>` : ""}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}" />
      <input type="hidden" name="client_id" value="${escapeHtml(v.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(v.redirectUri)}" />
      <input type="hidden" name="response_type" value="code" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(v.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(v.codeChallengeMethod)}" />
      <input type="hidden" name="state" value="${escapeHtml(v.state)}" />
      <input type="hidden" name="scope" value="${escapeHtml(v.scope)}" />
      <input type="hidden" name="resource" value="${escapeHtml(v.resource)}" />
      <label for="password">Hub Approval Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus />
      <div class="actions">
        <button class="deny" type="submit" name="decision" value="deny" formnovalidate>Deny</button>
        <button class="approve" type="submit" name="decision" value="approve">Approve</button>
      </div>
    </form>
  </div>
</body>
</html>`);
  }

  _handleAuthorizeGet(url) {
    this._pruneExpired();
    const v = this._validateAuthorizeParams(url.searchParams);
    if (v.error) {
      return htmlResponse(`<h1>Authorization Error</h1><p>${escapeHtml(v.error)}</p>`, 400);
    }
    const csrfToken = randomUrlSafe(24);
    this.sql.exec("INSERT INTO oauth_csrf (token, expires_at) VALUES (?, ?)", csrfToken, Date.now() + CSRF_TTL_MS);
    return this._renderConsentPage(v, csrfToken);
  }

  async _handleAuthorizePost(request) {
    this._pruneExpired();
    const raw = await request.text();
    const form = new URLSearchParams(raw);
    const v = this._validateAuthorizeParams(form);
    if (v.error) {
      return htmlResponse(`<h1>Authorization Error</h1><p>${escapeHtml(v.error)}</p>`, 400);
    }

    const csrfToken = form.get("csrf_token") || "";
    const csrfRows = this.sql.exec("SELECT expires_at FROM oauth_csrf WHERE token = ?", csrfToken).toArray();
    if (csrfRows.length === 0 || Number(csrfRows[0].expires_at) <= Date.now()) {
      const nextCsrf = randomUrlSafe(24);
      this.sql.exec("INSERT INTO oauth_csrf (token, expires_at) VALUES (?, ?)", nextCsrf, Date.now() + CSRF_TTL_MS);
      return this._renderConsentPage(v, nextCsrf, "Session expired. Please try again.");
    }
    this.sql.exec("DELETE FROM oauth_csrf WHERE token = ?", csrfToken);

    const redirect = new URL(v.redirectUri);
    if (form.get("decision") === "deny") {
      redirect.searchParams.set("error", "access_denied");
      if (v.state) redirect.searchParams.set("state", v.state);
      return Response.redirect(redirect.toString(), 302);
    }

    const submittedPassword = form.get("password") || "";
    if (!this.password || !timingSafeEqualStr(submittedPassword, this.password)) {
      const nextCsrf = randomUrlSafe(24);
      this.sql.exec("INSERT INTO oauth_csrf (token, expires_at) VALUES (?, ?)", nextCsrf, Date.now() + CSRF_TTL_MS);
      this.writeAudit?.({ event: "oauth_authorize_denied_bad_password", client_id: v.clientId });
      return this._renderConsentPage(v, nextCsrf, "Invalid password.");
    }

    const code = randomUrlSafe(32);
    this.sql.exec(
      `INSERT INTO oauth_auth_codes
       (code, client_id, redirect_uri, scope, code_challenge, code_challenge_method, resource, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      code,
      v.clientId,
      v.redirectUri,
      v.scope,
      v.codeChallenge,
      v.codeChallengeMethod,
      v.resource || null,
      Date.now() + AUTH_CODE_TTL_MS
    );

    this.writeAudit?.({ event: "oauth_authorize_approved", client_id: v.clientId });

    redirect.searchParams.set("code", code);
    if (v.state) redirect.searchParams.set("state", v.state);
    return Response.redirect(redirect.toString(), 302);
  }

  _extractClientCredentials(request, form) {
    let clientId = form.get("client_id") || "";
    let clientSecret = form.get("client_secret") || "";
    const auth = request.headers.get("authorization") || "";
    if (auth.startsWith("Basic ")) {
      try {
        const decoded = atob(auth.slice(6).trim());
        const idx = decoded.indexOf(":");
        if (idx !== -1) {
          clientId = decodeURIComponent(decoded.slice(0, idx));
          clientSecret = decodeURIComponent(decoded.slice(idx + 1));
        }
      } catch {
        // ignore
      }
    }
    return { clientId, clientSecret };
  }

  async _issueTokens({ clientId, scope, resource }) {
    const accessToken = randomUrlSafe(32);
    const refreshToken = randomUrlSafe(36);
    const accessHash = await sha256Hex(accessToken);
    const refreshHash = await sha256Hex(refreshToken);
    const now = Date.now();

    this.sql.exec(
      `INSERT INTO oauth_access_tokens (token_hash, client_id, scope, resource, expires_at) VALUES (?, ?, ?, ?, ?)`,
      accessHash,
      clientId,
      scope,
      resource || null,
      now + this.accessTtlSec * 1000
    );
    this.sql.exec(
      `INSERT INTO oauth_refresh_tokens (token_hash, client_id, scope, resource, expires_at) VALUES (?, ?, ?, ?, ?)`,
      refreshHash,
      clientId,
      scope,
      resource || null,
      now + this.refreshTtlSec * 1000
    );

    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: this.accessTtlSec,
      refresh_token: refreshToken,
      scope,
    };
  }

  async _handleToken(request) {
    this._pruneExpired();
    const contentType = (request.headers.get("content-type") || "").toLowerCase();
    let form;
    if (contentType.includes("application/json")) {
      try {
        const obj = await request.json();
        form = new URLSearchParams(obj);
      } catch {
        return jsonResponse({ error: "invalid_request" }, 400);
      }
    } else {
      form = new URLSearchParams(await request.text());
    }

    const grantType = form.get("grant_type") || "";
    const { clientId, clientSecret } = this._extractClientCredentials(request, form);

    if (grantType === "authorization_code") {
      const code = form.get("code") || "";
      const redirectUri = form.get("redirect_uri") || "";
      const codeVerifier = form.get("code_verifier") || "";

      const rows = this.sql.exec("SELECT * FROM oauth_auth_codes WHERE code = ?", code).toArray();
      if (rows.length === 0) {
        return jsonResponse({ error: "invalid_grant", error_description: "Invalid or expired authorization code" }, 400);
      }
      const record = rows[0];
      this.sql.exec("DELETE FROM oauth_auth_codes WHERE code = ?", code);

      if (Number(record.expires_at) <= Date.now()) {
        return jsonResponse({ error: "invalid_grant", error_description: "Authorization code expired" }, 400);
      }
      if (clientId && record.client_id !== clientId) {
        return jsonResponse({ error: "invalid_grant", error_description: "client_id mismatch" }, 400);
      }
      if (record.redirect_uri !== redirectUri) {
        return jsonResponse({ error: "invalid_grant", error_description: "redirect_uri mismatch" }, 400);
      }

      const client = this._getClient(record.client_id);
      if (client?.client_secret && !timingSafeEqualStr(clientSecret, client.client_secret)) {
        return jsonResponse({ error: "invalid_client", error_description: "Invalid client_secret" }, 401);
      }

      const expectedChallenge = await sha256Base64Url(codeVerifier);
      if (!codeVerifier || !timingSafeEqualStr(expectedChallenge, record.code_challenge)) {
        return jsonResponse({ error: "invalid_grant", error_description: "PKCE verification failed" }, 400);
      }

      const tokens = await this._issueTokens({
        clientId: record.client_id,
        scope: record.scope,
        resource: record.resource,
      });
      this.writeAudit?.({ event: "oauth_token_issued", grant_type: grantType, client_id: record.client_id });
      return jsonResponse(tokens, 200, { "Cache-Control": "no-store" });
    }

    if (grantType === "refresh_token") {
      const refreshToken = form.get("refresh_token") || "";
      if (!refreshToken) {
        return jsonResponse({ error: "invalid_request", error_description: "refresh_token is required" }, 400);
      }
      const hash = await sha256Hex(refreshToken);
      const rows = this.sql.exec("SELECT * FROM oauth_refresh_tokens WHERE token_hash = ?", hash).toArray();
      if (rows.length === 0) {
        return jsonResponse({ error: "invalid_grant", error_description: "Invalid refresh_token" }, 400);
      }
      const record = rows[0];
      this.sql.exec("DELETE FROM oauth_refresh_tokens WHERE token_hash = ?", hash);

      if (Number(record.expires_at) <= Date.now()) {
        return jsonResponse({ error: "invalid_grant", error_description: "refresh_token expired" }, 400);
      }
      if (clientId && record.client_id !== clientId) {
        return jsonResponse({ error: "invalid_grant", error_description: "client_id mismatch" }, 400);
      }
      const client = this._getClient(record.client_id);
      if (client?.client_secret && !timingSafeEqualStr(clientSecret, client.client_secret)) {
        return jsonResponse({ error: "invalid_client", error_description: "Invalid client_secret" }, 401);
      }

      const tokens = await this._issueTokens({
        clientId: record.client_id,
        scope: record.scope,
        resource: record.resource,
      });
      this.writeAudit?.({ event: "oauth_token_refreshed", client_id: record.client_id });
      return jsonResponse(tokens, 200, { "Cache-Control": "no-store" });
    }

    return jsonResponse({ error: "unsupported_grant_type" }, 400);
  }

  async _handleRevoke(request) {
    const form = new URLSearchParams(await request.text());
    const token = form.get("token") || "";
    if (token) {
      const hash = await sha256Hex(token);
      this.sql.exec("DELETE FROM oauth_access_tokens WHERE token_hash = ?", hash);
      this.sql.exec("DELETE FROM oauth_refresh_tokens WHERE token_hash = ?", hash);
    }
    return new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } });
  }
}
