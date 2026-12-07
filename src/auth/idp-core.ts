export type ExternalIdpProviderKind = "oidc" | "github" | "google";

export interface ExternalIdpConfig {
  provider?: ExternalIdpProviderKind;
  name?: string;
  issuer?: string;
  authorizationUrl?: string;
  tokenUrl?: string;
  userinfoUrl?: string;
  clientId?: string;
  clientSecret?: string;
  scopes?: string;
  allowedEmails?: string[];
  allowedUsers?: string[];
  publicUrl?: string;
}

export interface ExternalIdpUser {
  sub: string;
  email?: string;
  username?: string;
  name?: string;
  picture?: string;
  provider: string;
}

export interface ResolvedIdpEndpoints {
  authorizationUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
}

export const IDP_TX_COOKIE = "host_repl_idp_tx";
export const IDP_LOGIN_TTL_MS = 10 * 60 * 1000;

export const IDP_PROVIDER_PRESETS: Record<
  Exclude<ExternalIdpProviderKind, "oidc">,
  {
    name: string;
    authorizationUrl: string;
    tokenUrl: string;
    userinfoUrl: string;
    scopes: string;
  }
> = {
  github: {
    name: "GitHub",
    authorizationUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    userinfoUrl: "https://api.github.com/user",
    scopes: "read:user user:email",
  },
  google: {
    name: "Google",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
    scopes: "openid email profile",
  },
};

export function sanitizeReturnTo(raw: string | undefined | null): string {
  if (!raw) return "/";
  const trimmed = String(raw).trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "/";
  if (trimmed.includes("\r") || trimmed.includes("\n")) return "/";
  return trimmed;
}

export function normalizeProviderKind(raw?: string): ExternalIdpProviderKind {
  const v = String(raw || "oidc")
    .trim()
    .toLowerCase();
  if (v === "github" || v === "google") return v;
  return "oidc";
}

export function isIdpConfigured(
  config: ExternalIdpConfig,
  provider: ExternalIdpProviderKind,
): boolean {
  if (!config.clientId?.trim()) return false;
  return Boolean(
    provider !== "oidc" ||
      config.issuer?.trim() ||
      (config.authorizationUrl?.trim() && config.tokenUrl?.trim() && config.userinfoUrl?.trim()),
  );
}

export function deriveIdpDisplayName(
  config: ExternalIdpConfig,
  provider: ExternalIdpProviderKind,
): string {
  if (config.name?.trim()) return config.name.trim();
  if (provider !== "oidc") return IDP_PROVIDER_PRESETS[provider].name;
  for (const candidate of [config.issuer, config.authorizationUrl]) {
    if (!candidate) continue;
    try {
      return new URL(candidate).hostname;
    } catch {
      // ignore invalid URL
    }
  }
  return "SSO";
}

export function resolveIdpScopes(
  config: ExternalIdpConfig,
  provider: ExternalIdpProviderKind,
): string {
  if (config.scopes?.trim()) return config.scopes.trim();
  return provider !== "oidc" ? IDP_PROVIDER_PRESETS[provider].scopes : "openid email profile";
}

export async function resolveIdpEndpoints(
  config: ExternalIdpConfig,
  provider: ExternalIdpProviderKind,
): Promise<ResolvedIdpEndpoints> {
  const preset = provider !== "oidc" ? IDP_PROVIDER_PRESETS[provider] : null;
  let authorizationUrl = config.authorizationUrl?.trim() || preset?.authorizationUrl || "";
  let tokenUrl = config.tokenUrl?.trim() || preset?.tokenUrl || "";
  let userinfoUrl = config.userinfoUrl?.trim() || preset?.userinfoUrl || "";

  if ((!authorizationUrl || !tokenUrl || !userinfoUrl) && config.issuer?.trim()) {
    const issuerBase = config.issuer.trim().replace(/\/+$/, "");
    const res = await fetch(`${issuerBase}/.well-known/openid-configuration`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`OIDC discovery failed (${res.status}) for ${issuerBase}`);
    }
    const meta = (await res.json()) as {
      authorization_endpoint?: string;
      token_endpoint?: string;
      userinfo_endpoint?: string;
    };
    authorizationUrl ||= meta.authorization_endpoint || "";
    tokenUrl ||= meta.token_endpoint || "";
    userinfoUrl ||= meta.userinfo_endpoint || "";
  }

  if (!authorizationUrl || !tokenUrl || !userinfoUrl) {
    throw new Error("External IdP endpoints are incomplete");
  }
  return { authorizationUrl, tokenUrl, userinfoUrl };
}

export function buildIdpAuthorizationUrl(params: {
  authorizationUrl: string;
  clientId: string;
  redirectUri: string;
  scopes: string;
  state: string;
  codeChallenge: string;
}): string {
  const authUrl = new URL(params.authorizationUrl);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", params.clientId);
  authUrl.searchParams.set("redirect_uri", params.redirectUri);
  authUrl.searchParams.set("scope", params.scopes);
  authUrl.searchParams.set("state", params.state);
  authUrl.searchParams.set("code_challenge", params.codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  return authUrl.toString();
}

export async function exchangeIdpCode(params: {
  tokenUrl: string;
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret?: string;
  codeVerifier: string;
}): Promise<string> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    code_verifier: params.codeVerifier,
  });
  if (params.clientSecret) {
    form.set("client_secret", params.clientSecret);
  }
  const tokenRes = await fetch(params.tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": "host-repl-bridge",
    },
    body: form.toString(),
  });
  if (!tokenRes.ok) {
    throw new Error(`Token exchange failed (${tokenRes.status}).`);
  }
  const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string };
  if (!tokenJson.access_token) {
    throw new Error(`Token exchange error: ${tokenJson.error || "missing access_token"}`);
  }
  return tokenJson.access_token;
}

export async function fetchIdpUser(params: {
  userinfoUrl: string;
  accessToken: string;
  provider: ExternalIdpProviderKind;
  displayName: string;
}): Promise<ExternalIdpUser> {
  const res = await fetch(params.userinfoUrl, {
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: "application/json",
      "User-Agent": "host-repl-bridge",
    },
  });
  if (!res.ok) {
    throw new Error(`UserInfo request failed (${res.status})`);
  }
  const profile = (await res.json()) as Record<string, unknown>;
  let email = typeof profile.email === "string" ? profile.email.trim() : undefined;

  if (params.provider === "github" && !email) {
    try {
      const emailRes = await fetch("https://api.github.com/user/emails", {
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "host-repl-bridge",
        },
      });
      if (emailRes.ok) {
        const emails = (await emailRes.json()) as Array<{
          email?: string;
          primary?: boolean;
          verified?: boolean;
        }>;
        const preferred =
          emails.find((e) => e.primary && e.verified) ||
          emails.find((e) => e.verified) ||
          emails[0];
        if (preferred?.email) email = preferred.email.trim();
      }
    } catch {
      // Ignore secondary email lookup failures
    }
  }

  const sub = String(profile.sub ?? profile.id ?? email ?? profile.login ?? "");
  if (!sub) {
    throw new Error("IdP userinfo response missing subject identifier");
  }

  const username =
    typeof profile.login === "string"
      ? profile.login
      : typeof profile.preferred_username === "string"
        ? profile.preferred_username
        : undefined;

  return {
    sub,
    email,
    username,
    name: typeof profile.name === "string" ? profile.name : undefined,
    picture:
      typeof profile.picture === "string"
        ? profile.picture
        : typeof profile.avatar_url === "string"
          ? profile.avatar_url
          : undefined,
    provider: params.displayName,
  };
}

export function isIdpUserAllowed(
  user: ExternalIdpUser,
  allowedEmails: Set<string>,
  allowedUsers: Set<string>,
): boolean {
  if (allowedEmails.size === 0 && allowedUsers.size === 0) return true;
  if (user.email && allowedEmails.has(user.email.toLowerCase())) return true;
  for (const candidate of [user.sub, user.username].filter((v): v is string => Boolean(v))) {
    if (allowedUsers.has(candidate.toLowerCase())) return true;
  }
  return false;
}
