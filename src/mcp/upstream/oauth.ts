import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

export class OAuthAuthorizationRequiredError extends Error {
  readonly serverName: string;
  readonly authorizationUrl: string;
  readonly browserOpened: boolean;

  constructor(serverName: string, authorizationUrl: string, browserOpened: boolean) {
    super(
      `Upstream MCP server "${serverName}" requires OAuth authorization. ` +
        (browserOpened
          ? `Opened browser for authorization: ${authorizationUrl}`
          : `Open this URL in your browser to authorize: ${authorizationUrl}`),
    );
    this.name = "OAuthAuthorizationRequiredError";
    this.serverName = serverName;
    this.authorizationUrl = authorizationUrl;
    this.browserOpened = browserOpened;
  }
}

interface PersistedOAuthState {
  clientInformation?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  codeVerifier?: string;
  pendingState?: string;
  lastAuthUrl?: string;
}

export interface FileOAuthProviderOptions {
  serverName: string;
  stateDir: string;
  redirectUrl: string;
  scope?: string;
  staticClientId?: string;
  staticClientSecret?: string;
  onPendingState?: (state: string, serverName: string) => void;
}

export function openUrlInBrowser(url: string): boolean {
  if (process.platform !== "darwin") return false;
  try {
    const child = spawn("open", [url], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function safeFileKey(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

export class FileOAuthClientProvider implements OAuthClientProvider {
  readonly serverName: string;
  private readonly filePath: string;
  private readonly _redirectUrl: string;
  private readonly scope?: string;
  private readonly staticClientId?: string;
  private readonly staticClientSecret?: string;
  private readonly onPendingState?: (state: string, serverName: string) => void;
  private autoOpenBrowser = false;

  constructor(options: FileOAuthProviderOptions) {
    this.serverName = options.serverName;
    this.filePath = path.join(options.stateDir, "oauth", `${safeFileKey(options.serverName)}.json`);
    this._redirectUrl = options.redirectUrl;
    this.scope = options.scope;
    this.staticClientId = options.staticClientId;
    this.staticClientSecret = options.staticClientSecret;
    this.onPendingState = options.onPendingState;
  }

  setAutoOpenBrowser(enabled: boolean): void {
    this.autoOpenBrowser = enabled;
  }

  private readState(): PersistedOAuthState {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      return JSON.parse(fs.readFileSync(this.filePath, "utf8")) as PersistedOAuthState;
    } catch {
      return {};
    }
  }

  private writeState(next: PersistedOAuthState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.filePath, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  get redirectUrl(): string {
    return this._redirectUrl;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      redirect_uris: [this._redirectUrl],
      client_name: `gemini-mac-host-repl-bridge (${this.serverName})`,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: this.staticClientSecret ? "client_secret_post" : "none",
      ...(this.scope ? { scope: this.scope } : {}),
    };
  }

  state(): string {
    const nonce = crypto.randomBytes(16).toString("hex");
    const encoded = `${Buffer.from(this.serverName, "utf8").toString("base64url")}.${nonce}`;
    const cur = this.readState();
    cur.pendingState = encoded;
    this.writeState(cur);
    this.onPendingState?.(encoded, this.serverName);
    return encoded;
  }

  verifyAndConsumeState(incomingState: string): boolean {
    const cur = this.readState();
    if (!cur.pendingState || cur.pendingState !== incomingState) {
      return false;
    }
    delete cur.pendingState;
    this.writeState(cur);
    return true;
  }

  hasTokens(): boolean {
    const cur = this.readState();
    return Boolean(cur.tokens?.access_token);
  }

  getLastAuthUrl(): string | undefined {
    return this.readState().lastAuthUrl;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    const cur = this.readState();
    if (cur.clientInformation) return cur.clientInformation;
    if (this.staticClientId) {
      return {
        client_id: this.staticClientId,
        ...(this.staticClientSecret ? { client_secret: this.staticClientSecret } : {}),
      };
    }
    return undefined;
  }

  saveClientInformation(clientInformation: OAuthClientInformationMixed): void {
    const cur = this.readState();
    cur.clientInformation = clientInformation;
    this.writeState(cur);
  }

  tokens(): OAuthTokens | undefined {
    return this.readState().tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    const cur = this.readState();
    cur.tokens = tokens;
    delete cur.lastAuthUrl;
    delete cur.pendingState;
    this.writeState(cur);
  }

  saveCodeVerifier(codeVerifier: string): void {
    const cur = this.readState();
    cur.codeVerifier = codeVerifier;
    this.writeState(cur);
  }

  codeVerifier(): string {
    const verifier = this.readState().codeVerifier;
    if (!verifier) {
      throw new Error(`Missing PKCE code verifier for OAuth server "${this.serverName}"`);
    }
    return verifier;
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    const urlStr = authorizationUrl.toString();
    const cur = this.readState();
    cur.lastAuthUrl = urlStr;
    this.writeState(cur);

    const opened = this.autoOpenBrowser ? openUrlInBrowser(urlStr) : false;
    throw new OAuthAuthorizationRequiredError(this.serverName, urlStr, opened);
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    const cur = this.readState();
    if (scope === "all") {
      this.writeState({});
      return;
    }
    if (scope === "client") delete cur.clientInformation;
    if (scope === "tokens") delete cur.tokens;
    if (scope === "verifier") delete cur.codeVerifier;
    this.writeState(cur);
  }
}

export function decodeServerNameFromState(state: string): string | null {
  const dotIdx = state.indexOf(".");
  if (dotIdx <= 0) return null;
  try {
    return Buffer.from(state.slice(0, dotIdx), "base64url").toString("utf8");
  } catch {
    return null;
  }
}
