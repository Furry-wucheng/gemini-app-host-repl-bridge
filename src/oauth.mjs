import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const AUTH_CODE_TTL_MS = 60 * 1000;
const CSRF_TTL_MS = 10 * 60 * 1000;
const DEFAULT_ACCESS_TTL_SEC = 3600;
const DEFAULT_REFRESH_TTL_SEC = 30 * 24 * 3600;
const MAX_BODY_BYTES = 1 * 1024 * 1024;

function base64Url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomToken(bytes = 32) {
  return base64Url(crypto.randomBytes(bytes));
}

function sha256Base64Url(input) {
  return base64Url(crypto.createHash("sha256").update(input, "utf8").digest());
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isValidRedirectUri(uri) {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function readRequestBody(req, maxBytes = MAX_BODY_BYTES) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > maxBytes) {
      const err = new Error("Payload Too Large");
      err.statusCode = 413;
      throw err;
    }
  }
  return body;
}

function parseFormOrJson(req, rawBody) {
  const ct = (req.headers["content-type"] || "").toLowerCase();
  if (ct.includes("application/json")) {
    return rawBody.trim() ? JSON.parse(rawBody) : {};
  }
  const params = new URLSearchParams(rawBody);
  const out = {};
  for (const [k, v] of params.entries()) {
    out[k] = v;
  }
  return out;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    Pragma: "no-cache",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
  });
  res.end(html);
}

function parseBasicAuth(req) {
  const auth = req.headers["authorization"] || "";
  if (!auth.startsWith("Basic ")) return null;
  try {
    const decoded = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8");
    const idx = decoded.indexOf(":");
    if (idx === -1) return null;
    return {
      client_id: decodeURIComponent(decoded.slice(0, idx)),
      client_secret: decodeURIComponent(decoded.slice(idx + 1)),
    };
  } catch {
    return null;
  }
}

export class OAuthProvider {
  constructor({ stateDir, auditLogger, publicUrl, defaultOrigin, env = process.env }) {
    this.enabled = env.HOST_REPL_OAUTH_ENABLED === "1" || env.HOST_REPL_OAUTH_ENABLED === "true";
    this.stateDir = stateDir;
    this.auditLogger = auditLogger;
    this.configuredPublicUrl = publicUrl ? publicUrl.replace(/\/+$/, "") : null;
    this.defaultOrigin = defaultOrigin.replace(/\/+$/, "");
    this.accessTokenTtlSec = Number(env.HOST_REPL_OAUTH_TOKEN_TTL || DEFAULT_ACCESS_TTL_SEC);
    this.refreshTokenTtlSec = Number(env.HOST_REPL_OAUTH_REFRESH_TTL || DEFAULT_REFRESH_TTL_SEC);

    this.statePath = stateDir ? path.join(stateDir, "oauth-state.json") : null;
    this.passwordPath = stateDir ? path.join(stateDir, "oauth_password") : null;

    this.clients = new Map();
    this.authCodes = new Map();
    this.csrfTokens = new Map();
    this.accessTokens = new Map();
    this.refreshTokens = new Map();
    this.password = null;

    if (this.enabled) {
      this._initPassword(env);
      this._loadState();
      this._registerStaticClient(env);
    }
  }

  _initPassword(env) {
    if (env.HOST_REPL_OAUTH_PASSWORD && env.HOST_REPL_OAUTH_PASSWORD.trim()) {
      this.password = env.HOST_REPL_OAUTH_PASSWORD.trim();
      return;
    }
    if (this.passwordPath && fs.existsSync(this.passwordPath)) {
      const saved = fs.readFileSync(this.passwordPath, "utf8").trim();
      if (saved) {
        this.password = saved;
        return;
      }
    }
    this.password = randomToken(18);
    if (this.passwordPath) {
      fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.passwordPath, this.password + "\n", { mode: 0o600 });
      console.error(
        `[host-repl-mcp] Generated OAuth approval password at ${this.passwordPath} (set HOST_REPL_OAUTH_PASSWORD to override)`
      );
    }
  }

  _registerStaticClient(env) {
    const clientId = env.HOST_REPL_OAUTH_CLIENT_ID?.trim();
    if (!clientId) return;
    const clientSecret = env.HOST_REPL_OAUTH_CLIENT_SECRET?.trim() || null;
    const redirectUrisRaw = env.HOST_REPL_OAUTH_REDIRECT_URIS?.trim();
    const redirectUris = redirectUrisRaw
      ? redirectUrisRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : ["https://*.googleusercontent.com/*", "https://*.google.com/*", "http://localhost/*", "http://127.0.0.1/*"];
    this.clients.set(clientId, {
      client_id: clientId,
      client_secret: clientSecret,
      client_name: env.HOST_REPL_OAUTH_CLIENT_NAME?.trim() || "Configured MCP Client",
      redirect_uris: redirectUris,
      token_endpoint_auth_method: clientSecret ? "client_secret_post" : "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      is_static: true,
      created_at: Date.now(),
    });
  }

  _loadState() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
      const now = Date.now();
      for (const c of raw.clients || []) {
        if (c && c.client_id) this.clients.set(c.client_id, c);
      }
      for (const t of raw.accessTokens || []) {
        if (t && t.token && t.expiresAt > now) this.accessTokens.set(t.token, t);
      }
      for (const t of raw.refreshTokens || []) {
        if (t && t.token && t.expiresAt > now) this.refreshTokens.set(t.token, t);
      }
    } catch {
      // Ignore corrupt state file and start clean
    }
  }

  _saveState() {
    if (!this.statePath) return;
    try {
      this._pruneExpired();
      const payload = {
        clients: Array.from(this.clients.values()).filter((c) => !c.is_static),
        accessTokens: Array.from(this.accessTokens.values()),
        refreshTokens: Array.from(this.refreshTokens.values()),
      };
      fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.statePath, JSON.stringify(payload, null, 2), { mode: 0o600 });
    } catch {
      // Never break requests on state persistence failure
    }
  }

  _pruneExpired() {
    const now = Date.now();
    for (const [k, v] of this.authCodes.entries()) {
      if (v.expiresAt <= now) this.authCodes.delete(k);
    }
    for (const [k, v] of this.csrfTokens.entries()) {
      if (v.expiresAt <= now) this.csrfTokens.delete(k);
    }
    for (const [k, v] of this.accessTokens.entries()) {
      if (v.expiresAt <= now) this.accessTokens.delete(k);
    }
    for (const [k, v] of this.refreshTokens.entries()) {
      if (v.expiresAt <= now) this.refreshTokens.delete(k);
    }
  }

  getOrigin(req) {
    if (this.configuredPublicUrl) return this.configuredPublicUrl;
    const xfProto = req.headers["x-forwarded-proto"];
    const xfHost = req.headers["x-forwarded-host"];
    const host = (Array.isArray(xfHost) ? xfHost[0] : xfHost) || req.headers["host"];
    if (host) {
      const proto = (Array.isArray(xfProto) ? xfProto[0] : xfProto)?.split(",")[0]?.trim() || "http";
      return `${proto}://${host.split(",")[0].trim()}`;
    }
    return this.defaultOrigin;
  }

  getWwwAuthenticateHeader(req) {
    const origin = this.getOrigin(req);
    return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
  }

  validateAccessToken(req) {
    if (!this.enabled) return false;
    const auth = req.headers["authorization"] || "";
    if (!auth.startsWith("Bearer ")) return false;
    const token = auth.slice(7).trim();
    if (!token) return false;
    const record = this.accessTokens.get(token);
    if (!record) return false;
    if (record.expiresAt <= Date.now()) {
      this.accessTokens.delete(token);
      return false;
    }
    return true;
  }

  getStats() {
    this._pruneExpired();
    return {
      enabled: this.enabled,
      publicUrl: this.configuredPublicUrl,
      registeredClients: this.clients.size,
      activeAccessTokens: this.accessTokens.size,
      activeRefreshTokens: this.refreshTokens.size,
    };
  }

  async handleRequest(req, res, url) {
    if (!this.enabled) return false;
    const pathname = url.pathname;

    if (
      (pathname === "/.well-known/oauth-protected-resource" ||
        pathname === "/.well-known/oauth-protected-resource/mcp") &&
      req.method === "GET"
    ) {
      const origin = this.getOrigin(req);
      sendJson(res, 200, {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        bearer_methods_supported: ["header"],
        scopes_supported: ["mcp:tools"],
      });
      return true;
    }

    if (pathname === "/.well-known/oauth-authorization-server" && req.method === "GET") {
      const origin = this.getOrigin(req);
      sendJson(res, 200, {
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
      return true;
    }

    if (pathname === "/oauth/register" && req.method === "POST") {
      await this._handleRegister(req, res);
      return true;
    }

    if (pathname === "/oauth/authorize" && req.method === "GET") {
      this._handleAuthorizeGet(req, res, url);
      return true;
    }

    if (pathname === "/oauth/authorize" && req.method === "POST") {
      await this._handleAuthorizePost(req, res);
      return true;
    }

    if (pathname === "/oauth/token" && req.method === "POST") {
      await this._handleToken(req, res);
      return true;
    }

    if (pathname === "/oauth/revoke" && req.method === "POST") {
      await this._handleRevoke(req, res);
      return true;
    }

    return false;
  }

  async _handleRegister(req, res) {
    let body;
    try {
      const raw = await readRequestBody(req);
      body = raw.trim() ? JSON.parse(raw) : {};
    } catch (err) {
      sendJson(res, err.statusCode || 400, {
        error: "invalid_client_metadata",
        error_description: "Invalid JSON body",
      });
      return;
    }

    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || !redirectUris.every(isValidRedirectUri)) {
      sendJson(res, 400, {
        error: "invalid_redirect_uri",
        error_description: "redirect_uris must be a non-empty array of valid HTTPS or localhost URIs",
      });
      return;
    }

    const authMethod = body.token_endpoint_auth_method || "none";
    if (!["none", "client_secret_post", "client_secret_basic"].includes(authMethod)) {
      sendJson(res, 400, {
        error: "invalid_client_metadata",
        error_description: "Unsupported token_endpoint_auth_method",
      });
      return;
    }

    const clientId = "mcp_" + randomToken(16);
    const clientSecret = authMethod === "none" ? null : "sec_" + randomToken(24);
    const clientName = typeof body.client_name === "string" && body.client_name.trim()
      ? body.client_name.trim().slice(0, 120)
      : "MCP Client";

    const record = {
      client_id: clientId,
      client_secret: clientSecret,
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: authMethod,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      created_at: Date.now(),
    };

    this.clients.set(clientId, record);
    this._saveState();
    this.auditLogger?.write({
      event: "oauth_register",
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      auth_method: authMethod,
    });

    const response = {
      client_id: clientId,
      client_id_issued_at: Math.floor(record.created_at / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: authMethod,
      grant_types: record.grant_types,
      response_types: record.response_types,
    };
    if (clientSecret) {
      response.client_secret = clientSecret;
      response.client_secret_expires_at = 0;
    }
    sendJson(res, 201, response);
  }

  _isAllowedRedirectUri(client, redirectUri) {
    if (!isValidRedirectUri(redirectUri)) return false;
    if (client.redirect_uris.includes(redirectUri)) return true;
    try {
      const target = new URL(redirectUri);
      for (const pattern of client.redirect_uris) {
        if (!pattern.includes("*")) continue;
        if (pattern.startsWith("https://*.") && target.protocol === "https:") {
          const suffix = pattern.slice("https://*.".length).split("/")[0].toLowerCase();
          const host = target.hostname.toLowerCase();
          if (host === suffix || host.endsWith("." + suffix)) return true;
        }
        if (pattern === "http://localhost/*" && target.protocol === "http:" && target.hostname === "localhost") return true;
        if (pattern === "http://127.0.0.1/*" && target.protocol === "http:" && target.hostname === "127.0.0.1") return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  _validateAuthorizeParams(params) {
    const responseType = params.response_type;
    const clientId = params.client_id;
    const redirectUri = params.redirect_uri;
    const codeChallenge = params.code_challenge;
    const codeChallengeMethod = params.code_challenge_method || "S256";
    const scope = params.scope || "mcp:tools";
    const state = params.state || "";
    const resource = params.resource || "";

    const client = this.clients.get(clientId);
    if (!client) {
      return { fatalError: "Unknown client_id" };
    }
    if (!redirectUri || !this._isAllowedRedirectUri(client, redirectUri)) {
      return { fatalError: "Invalid or unregistered redirect_uri" };
    }
    if (responseType !== "code") {
      return { redirectError: "unsupported_response_type", redirectUri, state };
    }
    if (!codeChallenge || codeChallengeMethod !== "S256") {
      return {
        redirectError: "invalid_request",
        errorDescription: "PKCE with code_challenge_method=S256 is required",
        redirectUri,
        state,
      };
    }

    return {
      ok: true,
      client,
      clientId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod,
      scope,
      state,
      resource,
    };
  }

  _redirectWithError(res, redirectUri, error, state, description) {
    const target = new URL(redirectUri);
    target.searchParams.set("error", error);
    if (description) target.searchParams.set("error_description", description);
    if (state) target.searchParams.set("state", state);
    res.writeHead(302, { Location: target.toString() });
    res.end();
  }

  _renderAuthorizePage({ csrf, clientName, redirectUri, scope, params, errorMsg = "" }) {
    const hiddenFields = [
      ["csrf", csrf],
      ["response_type", "code"],
      ["client_id", params.clientId],
      ["redirect_uri", params.redirectUri],
      ["code_challenge", params.codeChallenge],
      ["code_challenge_method", params.codeChallengeMethod],
      ["scope", params.scope],
      ["state", params.state],
      ["resource", params.resource],
    ]
      .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
      .join("\n");

    const errorHtml = errorMsg
      ? `<div class="err">${escapeHtml(errorMsg)}</div>`
      : "";

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize Host REPL MCP</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f172a; color: #e2e8f0; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 16px; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px; max-width: 440px; width: 100%; box-shadow: 0 12px 32px rgba(0,0,0,.4); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  .warn { background: rgba(239,68,68,.15); border: 1px solid rgba(239,68,68,.4); color: #fca5a5; padding: 12px; border-radius: 8px; font-size: 13px; margin: 14px 0; }
  .meta { font-size: 13px; color: #94a3b8; margin: 12px 0; word-break: break-all; }
  .meta strong { color: #f8fafc; }
  label { display: block; font-size: 13px; margin: 14px 0 6px; }
  input[type=password] { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 14px; }
  .err { color: #fca5a5; font-size: 13px; margin-top: 10px; }
  .actions { display: flex; gap: 10px; margin-top: 18px; }
  button { flex: 1; padding: 10px 14px; border-radius: 8px; border: 0; font-size: 14px; font-weight: 600; cursor: pointer; }
  .approve { background: #2563eb; color: #fff; }
  .deny { background: #334155; color: #e2e8f0; }
</style>
</head>
<body>
  <div class="card">
    <h1>Authorize MCP Access</h1>
    <div class="meta">
      <div><strong>Client:</strong> ${escapeHtml(clientName)}</div>
      <div><strong>Redirect URI:</strong> ${escapeHtml(redirectUri)}</div>
      <div><strong>Scope:</strong> ${escapeHtml(scope)}</div>
    </div>
    <div class="warn">
      <strong>High-privilege access:</strong> Approving grants this client unsandboxed host shell execution and Node.js REPL access on this machine.
    </div>
    ${errorHtml}
    <form method="POST" action="/oauth/authorize">
      ${hiddenFields}
      <label for="password">Approval Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
      <div class="actions">
        <button class="deny" type="submit" name="decision" value="deny" formnovalidate>Deny</button>
        <button class="approve" type="submit" name="decision" value="approve">Approve</button>
      </div>
    </form>
  </div>
</body>
</html>`;
  }

  _handleAuthorizeGet(req, res, url) {
    this._pruneExpired();
    const params = Object.fromEntries(url.searchParams.entries());
    const checked = this._validateAuthorizeParams(params);
    if (checked.fatalError) {
      sendHtml(res, 400, `<h1>Invalid Authorization Request</h1><p>${escapeHtml(checked.fatalError)}</p>`);
      return;
    }
    if (checked.redirectError) {
      this._redirectWithError(res, checked.redirectUri, checked.redirectError, checked.state, checked.errorDescription);
      return;
    }

    const csrf = randomToken(24);
    this.csrfTokens.set(csrf, { expiresAt: Date.now() + CSRF_TTL_MS });
    const html = this._renderAuthorizePage({
      csrf,
      clientName: checked.client.client_name,
      redirectUri: checked.redirectUri,
      scope: checked.scope,
      params: checked,
    });
    sendHtml(res, 200, html);
  }

  async _handleAuthorizePost(req, res) {
    this._pruneExpired();
    let params;
    try {
      const raw = await readRequestBody(req);
      params = parseFormOrJson(req, raw);
    } catch (err) {
      sendHtml(res, err.statusCode || 400, "<h1>Invalid Request Body</h1>");
      return;
    }

    const checked = this._validateAuthorizeParams(params);
    if (checked.fatalError) {
      sendHtml(res, 400, `<h1>Invalid Authorization Request</h1><p>${escapeHtml(checked.fatalError)}</p>`);
      return;
    }
    if (checked.redirectError) {
      this._redirectWithError(res, checked.redirectUri, checked.redirectError, checked.state, checked.errorDescription);
      return;
    }

    const csrfEntry = this.csrfTokens.get(params.csrf);
    if (!csrfEntry || csrfEntry.expiresAt <= Date.now()) {
      sendHtml(res, 403, "<h1>Expired or invalid authorization form</h1><p>Please restart the OAuth flow.</p>");
      return;
    }
    this.csrfTokens.delete(params.csrf);

    if (params.decision !== "approve") {
      this.auditLogger?.write({
        event: "oauth_authorize_denied",
        client_id: checked.clientId,
        reason: "user_denied",
      });
      this._redirectWithError(res, checked.redirectUri, "access_denied", checked.state, "User denied access");
      return;
    }

    if (!timingSafeEqualStr(params.password, this.password)) {
      this.auditLogger?.write({
        event: "oauth_authorize_denied",
        client_id: checked.clientId,
        reason: "invalid_password",
      });
      const newCsrf = randomToken(24);
      this.csrfTokens.set(newCsrf, { expiresAt: Date.now() + CSRF_TTL_MS });
      sendHtml(
        res,
        403,
        this._renderAuthorizePage({
          csrf: newCsrf,
          clientName: checked.client.client_name,
          redirectUri: checked.redirectUri,
          scope: checked.scope,
          params: checked,
          errorMsg: "Invalid approval password.",
        })
      );
      return;
    }

    const code = randomToken(32);
    this.authCodes.set(code, {
      code,
      clientId: checked.clientId,
      redirectUri: checked.redirectUri,
      codeChallenge: checked.codeChallenge,
      scope: checked.scope,
      resource: checked.resource,
      expiresAt: Date.now() + AUTH_CODE_TTL_MS,
    });

    this.auditLogger?.write({
      event: "oauth_authorize_granted",
      client_id: checked.clientId,
      redirect_uri: checked.redirectUri,
    });

    const target = new URL(checked.redirectUri);
    target.searchParams.set("code", code);
    if (checked.state) target.searchParams.set("state", checked.state);
    res.writeHead(302, { Location: target.toString() });
    res.end();
  }

  _authenticateClient(req, params) {
    const basic = parseBasicAuth(req);
    const clientId = basic?.client_id || params.client_id;
    const clientSecret = basic?.client_secret ?? params.client_secret ?? null;

    const client = this.clients.get(clientId);
    if (!client) return null;
    if (client.client_secret) {
      if (!clientSecret || !timingSafeEqualStr(clientSecret, client.client_secret)) {
        return null;
      }
    }
    return client;
  }

  _issueTokenPair({ clientId, scope, resource }) {
    const now = Date.now();
    const accessToken = "at_" + randomToken(32);
    const refreshToken = "rt_" + randomToken(32);

    this.accessTokens.set(accessToken, {
      token: accessToken,
      clientId,
      scope,
      resource,
      expiresAt: now + this.accessTokenTtlSec * 1000,
    });
    this.refreshTokens.set(refreshToken, {
      token: refreshToken,
      clientId,
      scope,
      resource,
      expiresAt: now + this.refreshTokenTtlSec * 1000,
    });
    this._saveState();

    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: this.accessTokenTtlSec,
      refresh_token: refreshToken,
      scope,
    };
  }

  async _handleToken(req, res) {
    this._pruneExpired();
    let params;
    try {
      const raw = await readRequestBody(req);
      params = parseFormOrJson(req, raw);
    } catch (err) {
      sendJson(res, err.statusCode || 400, { error: "invalid_request" });
      return;
    }

    const client = this._authenticateClient(req, params);
    if (!client) {
      sendJson(res, 401, { error: "invalid_client", error_description: "Client authentication failed" });
      return;
    }

    const grantType = params.grant_type;
    if (grantType === "authorization_code") {
      const code = params.code;
      const redirectUri = params.redirect_uri;
      const codeVerifier = params.code_verifier;

      const entry = this.authCodes.get(code);
      if (!entry || entry.expiresAt <= Date.now()) {
        this.authCodes.delete(code);
        sendJson(res, 400, { error: "invalid_grant", error_description: "Invalid or expired authorization code" });
        return;
      }
      // Single-use code: consume immediately
      this.authCodes.delete(code);

      if (entry.clientId !== client.client_id || entry.redirectUri !== redirectUri) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "Client or redirect_uri mismatch" });
        return;
      }
      if (!codeVerifier || !timingSafeEqualStr(sha256Base64Url(codeVerifier), entry.codeChallenge)) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed" });
        return;
      }

      const tokenPair = this._issueTokenPair({
        clientId: client.client_id,
        scope: entry.scope,
        resource: entry.resource,
      });
      this.auditLogger?.write({
        event: "oauth_token_issued",
        client_id: client.client_id,
        grant_type: "authorization_code",
      });
      sendJson(res, 200, tokenPair);
      return;
    }

    if (grantType === "refresh_token") {
      const refreshToken = params.refresh_token;
      const entry = this.refreshTokens.get(refreshToken);
      if (!entry || entry.expiresAt <= Date.now() || entry.clientId !== client.client_id) {
        this.refreshTokens.delete(refreshToken);
        sendJson(res, 400, { error: "invalid_grant", error_description: "Invalid or expired refresh token" });
        return;
      }
      // Rotate refresh token
      this.refreshTokens.delete(refreshToken);
      const tokenPair = this._issueTokenPair({
        clientId: client.client_id,
        scope: entry.scope,
        resource: entry.resource,
      });
      this.auditLogger?.write({
        event: "oauth_token_refreshed",
        client_id: client.client_id,
      });
      sendJson(res, 200, tokenPair);
      return;
    }

    sendJson(res, 400, { error: "unsupported_grant_type" });
  }

  async _handleRevoke(req, res) {
    let params;
    try {
      const raw = await readRequestBody(req);
      params = parseFormOrJson(req, raw);
    } catch (err) {
      sendJson(res, err.statusCode || 400, { error: "invalid_request" });
      return;
    }

    const token = params.token;
    if (token) {
      const deletedAccess = this.accessTokens.delete(token);
      const deletedRefresh = this.refreshTokens.delete(token);
      if (deletedAccess || deletedRefresh) {
        this._saveState();
        this.auditLogger?.write({
          event: "oauth_token_revoked",
          type: deletedAccess ? "access_token" : "refresh_token",
        });
      }
    }
    res.writeHead(200, { "Cache-Control": "no-store" });
    res.end();
  }
}
