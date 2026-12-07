import {
  buildIdpAuthorizationUrl,
  deriveIdpDisplayName,
  exchangeIdpCode,
  fetchIdpUser,
  IDP_LOGIN_TTL_MS,
  IDP_TX_COOKIE,
  isIdpConfigured,
  isIdpUserAllowed,
  normalizeProviderKind,
  resolveIdpEndpoints,
  resolveIdpScopes,
  sanitizeReturnTo,
} from "../../src/auth/idp-core.ts";
import { parseCookies, randomUrlSafe, sha256Base64Url } from "./utils.mjs";

export class WorkerExternalIdp {
  constructor({ sql, env, issueSession, renderError }) {
    this.sql = sql;
    this.issueSession = issueSession;
    this.renderError = renderError;
    this.provider = normalizeProviderKind(env.IDP_PROVIDER);
    this.publicUrl = env.PUBLIC_URL ? String(env.PUBLIC_URL).trim().replace(/\/+$/, "") : "";
    this.config = {
      provider: this.provider,
      name: env.IDP_NAME ? String(env.IDP_NAME).trim() : undefined,
      issuer: env.IDP_ISSUER ? String(env.IDP_ISSUER).trim().replace(/\/+$/, "") : undefined,
      authorizationUrl: env.IDP_AUTH_URL ? String(env.IDP_AUTH_URL).trim() : undefined,
      tokenUrl: env.IDP_TOKEN_URL ? String(env.IDP_TOKEN_URL).trim() : undefined,
      userinfoUrl: env.IDP_USERINFO_URL ? String(env.IDP_USERINFO_URL).trim() : undefined,
      clientId: env.IDP_CLIENT_ID ? String(env.IDP_CLIENT_ID).trim() : undefined,
      clientSecret: env.IDP_CLIENT_SECRET ? String(env.IDP_CLIENT_SECRET).trim() : undefined,
      scopes: env.IDP_SCOPES ? String(env.IDP_SCOPES).trim() : undefined,
    };
    this.allowedEmails = new Set(
      String(env.IDP_ALLOWED_EMAILS || "")
        .split(",")
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean)
    );
    this.allowedUsers = new Set(
      String(env.IDP_ALLOWED_USERS || "")
        .split(",")
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean)
    );
    this.enabled = isIdpConfigured(this.config, this.provider);
    this.displayName = deriveIdpDisplayName(this.config, this.provider);
    this._discovered = null;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS idp_states (
        state TEXT PRIMARY KEY,
        tx_token TEXT NOT NULL,
        code_verifier TEXT NOT NULL,
        return_to TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);
  }

  async _getEndpoints() {
    if (!this._discovered) {
      this._discovered = await resolveIdpEndpoints(this.config, this.provider);
    }
    return this._discovered;
  }

  async handleRequest(request, url) {
    if (!this.enabled) return null;
    const { pathname } = url;
    const origin = this.publicUrl || url.origin;

    if (pathname === "/auth/idp/login" && request.method === "GET") {
      let endpoints;
      try {
        endpoints = await this._getEndpoints();
      } catch (err) {
        return this.renderError(request, `Failed to initialize external sign-in: ${err.message}`, 502);
      }

      const state = randomUrlSafe(24);
      const txToken = randomUrlSafe(24);
      const codeVerifier = randomUrlSafe(32);
      const returnTo = sanitizeReturnTo(url.searchParams.get("return_to"));

      this.sql.exec("DELETE FROM idp_states WHERE expires_at <= ?", Date.now());
      this.sql.exec(
        "INSERT INTO idp_states (state, tx_token, code_verifier, return_to, expires_at) VALUES (?, ?, ?, ?, ?)",
        state,
        txToken,
        codeVerifier,
        returnTo,
        Date.now() + IDP_LOGIN_TTL_MS
      );

      const authUrl = buildIdpAuthorizationUrl({
        authorizationUrl: endpoints.authorizationUrl,
        clientId: this.config.clientId,
        redirectUri: `${origin}/auth/idp/callback`,
        scopes: resolveIdpScopes(this.config, this.provider),
        state,
        codeChallenge: await sha256Base64Url(codeVerifier),
      });

      const secure = url.protocol === "https:" ? "; Secure" : "";
      return new Response(null, {
        status: 302,
        headers: {
          Location: authUrl,
          "Set-Cookie": `${IDP_TX_COOKIE}=${encodeURIComponent(txToken)}; Path=/auth/idp/callback; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(IDP_LOGIN_TTL_MS / 1000)}${secure}`,
        },
      });
    }

    if (pathname === "/auth/idp/callback" && request.method === "GET") {
      const idpError = url.searchParams.get("error");
      if (idpError) {
        const desc = url.searchParams.get("error_description") || idpError;
        return this.renderError(request, `Sign-in denied by ${this.displayName}: ${desc}`, 403);
      }

      const code = url.searchParams.get("code")?.trim();
      const state = url.searchParams.get("state")?.trim();
      if (!code || !state) return this.renderError(request, "Missing OAuth callback parameters.", 400);

      const rows = this.sql
        .exec("SELECT tx_token, code_verifier, return_to, expires_at FROM idp_states WHERE state = ?", state)
        .toArray();
      this.sql.exec("DELETE FROM idp_states WHERE state = ?", state);

      const cookies = parseCookies(request.headers.get("cookie"));
      if (
        rows.length === 0 ||
        Number(rows[0].expires_at) <= Date.now() ||
        !cookies[IDP_TX_COOKIE] ||
        cookies[IDP_TX_COOKIE] !== rows[0].tx_token
      ) {
        return this.renderError(request, "Sign-in session expired or invalid. Please try again.", 400);
      }

      try {
        const endpoints = await this._getEndpoints();
        const accessToken = await exchangeIdpCode({
          tokenUrl: endpoints.tokenUrl,
          code,
          redirectUri: `${origin}/auth/idp/callback`,
          clientId: this.config.clientId,
          clientSecret: this.config.clientSecret,
          codeVerifier: rows[0].code_verifier,
        });
        const user = await fetchIdpUser({
          userinfoUrl: endpoints.userinfoUrl,
          accessToken,
          provider: this.provider,
          displayName: this.displayName,
        });
        if (!isIdpUserAllowed(user, this.allowedEmails, this.allowedUsers)) {
          return this.renderError(request, 
            `Account ${user.email || user.username || user.sub} is not authorized to access this bridge.`,
            403
          );
        }
        const sessionCookie = await this.issueSession(url, user);
        const clearTx = `${IDP_TX_COOKIE}=; Path=/auth/idp/callback; HttpOnly; SameSite=Lax; Max-Age=0`;
        const headers = new Headers({
          Location: new URL(rows[0].return_to || "/", url).toString(),
        });
        headers.append("Set-Cookie", sessionCookie);
        headers.append("Set-Cookie", clearTx);
        return new Response(null, { status: 302, headers });
      } catch (err) {
        return this.renderError(request, err.message || String(err), 502);
      }
    }

    return null;
  }
}
