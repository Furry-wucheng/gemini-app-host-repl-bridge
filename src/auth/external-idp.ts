import crypto from "node:crypto";
import { type Context, Hono } from "hono";
import {
  buildIdpAuthorizationUrl,
  deriveIdpDisplayName,
  type ExternalIdpConfig,
  type ExternalIdpProviderKind,
  type ExternalIdpUser,
  exchangeIdpCode,
  fetchIdpUser,
  IDP_LOGIN_TTL_MS,
  IDP_TX_COOKIE,
  isIdpConfigured,
  isIdpUserAllowed,
  normalizeProviderKind,
  type ResolvedIdpEndpoints,
  resolveIdpEndpoints,
  resolveIdpScopes,
  sanitizeReturnTo,
} from "./idp-core.js";

export type { ExternalIdpConfig, ExternalIdpProviderKind, ExternalIdpUser };
export { sanitizeReturnTo };

interface PendingIdpLogin {
  txToken: string;
  codeVerifier: string;
  returnTo: string;
  expiresAt: number;
}

export interface ExternalIdpRouteHandlers {
  onAuthenticated: (c: Context, user: ExternalIdpUser) => void;
  onError?: (c: Context, message: string, status?: number) => Response;
}

function randomUrlSafe(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

function sha256Base64Url(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("base64url");
}

function parseCookies(rawHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (rawHeader || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function isSecureRequest(c: Context): boolean {
  const xfProto = c.req.header("x-forwarded-proto");
  if (xfProto?.split(",")[0]?.trim().toLowerCase() === "https") return true;
  try {
    return new URL(c.req.url).protocol === "https:";
  } catch {
    return false;
  }
}

export class ExternalIdpAuth {
  readonly enabled: boolean;
  readonly provider: ExternalIdpProviderKind;
  readonly displayName: string;
  private readonly config: ExternalIdpConfig;
  private readonly allowedEmails: Set<string>;
  private readonly allowedUsers: Set<string>;
  private readonly publicUrl?: string;
  private readonly pending = new Map<string, PendingIdpLogin>();
  private discoveredEndpoints: ResolvedIdpEndpoints | null = null;

  constructor(config: ExternalIdpConfig = {}) {
    this.config = config;
    this.provider = normalizeProviderKind(config.provider);
    this.publicUrl = config.publicUrl?.replace(/\/+$/, "");
    this.allowedEmails = new Set(
      (config.allowedEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean),
    );
    this.allowedUsers = new Set(
      (config.allowedUsers ?? []).map((u) => u.trim().toLowerCase()).filter(Boolean),
    );
    this.enabled = isIdpConfigured(config, this.provider);
    this.displayName = deriveIdpDisplayName(config, this.provider);
  }

  private getOrigin(c: Context): string {
    if (this.publicUrl) return this.publicUrl;
    const xfProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
    const xfHost = c.req.header("x-forwarded-host")?.split(",")[0]?.trim();
    if (xfProto && xfHost) return `${xfProto}://${xfHost}`;
    const host = c.req.header("host");
    if (host) {
      return `${xfProto || (isSecureRequest(c) ? "https" : "http")}://${host}`;
    }
    return new URL(c.req.url).origin;
  }

  private async getEndpoints(): Promise<ResolvedIdpEndpoints> {
    if (!this.discoveredEndpoints) {
      this.discoveredEndpoints = await resolveIdpEndpoints(this.config, this.provider);
    }
    return this.discoveredEndpoints;
  }

  private buildTxCookie(c: Context, value: string, maxAgeSec: number): string {
    const parts = [
      `${IDP_TX_COOKIE}=${encodeURIComponent(value)}`,
      "HttpOnly",
      "SameSite=Lax",
      "Path=/auth/idp/callback",
      `Max-Age=${maxAgeSec}`,
    ];
    if (isSecureRequest(c)) parts.push("Secure");
    return parts.join("; ");
  }

  createRoutes(handlers: ExternalIdpRouteHandlers): Hono {
    const app = new Hono();
    const fail = (c: Context, msg: string, status: 400 | 401 | 403 | 502 = 400) =>
      handlers.onError ? handlers.onError(c, msg, status) : c.text(msg, status);

    app.get("/auth/idp/login", async (c) => {
      if (!this.enabled || !this.config.clientId) {
        return fail(c, "External IdP is not configured.", 400);
      }

      const now = Date.now();
      for (const [k, v] of this.pending.entries()) {
        if (v.expiresAt <= now) this.pending.delete(k);
      }

      let endpoints: ResolvedIdpEndpoints;
      try {
        endpoints = await this.getEndpoints();
      } catch (err) {
        return fail(
          c,
          `Failed to initialize external sign-in: ${err instanceof Error ? err.message : String(err)}`,
          502,
        );
      }

      const state = randomUrlSafe(24);
      const txToken = randomUrlSafe(24);
      const codeVerifier = randomUrlSafe(32);
      const returnTo = sanitizeReturnTo(c.req.query("return_to"));
      const redirectUri = `${this.getOrigin(c)}/auth/idp/callback`;

      this.pending.set(state, {
        txToken,
        codeVerifier,
        returnTo,
        expiresAt: now + IDP_LOGIN_TTL_MS,
      });

      const authUrl = buildIdpAuthorizationUrl({
        authorizationUrl: endpoints.authorizationUrl,
        clientId: this.config.clientId,
        redirectUri,
        scopes: resolveIdpScopes(this.config, this.provider),
        state,
        codeChallenge: sha256Base64Url(codeVerifier),
      });

      c.header("Set-Cookie", this.buildTxCookie(c, txToken, Math.floor(IDP_LOGIN_TTL_MS / 1000)));
      return c.redirect(authUrl, 302);
    });

    app.get("/auth/idp/callback", async (c) => {
      if (!this.enabled || !this.config.clientId) {
        return fail(c, "External IdP is not configured.", 400);
      }

      const idpError = c.req.query("error");
      if (idpError) {
        const desc = c.req.query("error_description") || idpError;
        c.header("Set-Cookie", this.buildTxCookie(c, "", 0));
        return fail(c, `Sign-in denied by ${this.displayName}: ${desc}`, 403);
      }

      const code = c.req.query("code")?.trim();
      const state = c.req.query("state")?.trim();
      if (!code || !state) return fail(c, "Missing OAuth callback parameters.", 400);

      const pending = this.pending.get(state);
      this.pending.delete(state);
      c.header("Set-Cookie", this.buildTxCookie(c, "", 0));

      const cookies = parseCookies(c.req.header("cookie"));
      if (
        !pending ||
        pending.expiresAt <= Date.now() ||
        !cookies[IDP_TX_COOKIE] ||
        cookies[IDP_TX_COOKIE] !== pending.txToken
      ) {
        return fail(c, "Sign-in session expired or invalid. Please try again.", 400);
      }

      try {
        const endpoints = await this.getEndpoints();
        const accessToken = await exchangeIdpCode({
          tokenUrl: endpoints.tokenUrl,
          code,
          redirectUri: `${this.getOrigin(c)}/auth/idp/callback`,
          clientId: this.config.clientId,
          clientSecret: this.config.clientSecret,
          codeVerifier: pending.codeVerifier,
        });
        const user = await fetchIdpUser({
          userinfoUrl: endpoints.userinfoUrl,
          accessToken,
          provider: this.provider,
          displayName: this.displayName,
        });
        if (!isIdpUserAllowed(user, this.allowedEmails, this.allowedUsers)) {
          return fail(
            c,
            `Account ${user.email || user.username || user.sub} is not authorized to access this bridge.`,
            403,
          );
        }
        handlers.onAuthenticated(c, user);
        return c.redirect(pending.returnTo, 302);
      } catch (err) {
        return fail(c, err instanceof Error ? err.message : String(err), 502);
      }
    });

    return app;
  }
}
