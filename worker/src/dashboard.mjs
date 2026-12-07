import { pickLang, renderDashboardPage, renderLoginPage } from "../../src/ui/templates.ts";
import {
  htmlResponse,
  jsonResponse,
  parseCookies,
  randomUrlSafe,
  sha256Hex,
  timingSafeEqualStr,
} from "./utils.mjs";

const SESSION_COOKIE = "host_repl_ui_session";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export class WorkerDashboardUI {
  constructor({ sql, env, isBearerAuthorized, getFleetData }) {
    this.sql = sql;
    this.env = env;
    this.isBearerAuthorized = isBearerAuthorized;
    this.getFleetData = getFleetData;
    this.oauthEnabled = env.OAUTH_ENABLED !== "0";
    this.password = env.OAUTH_PASSWORD
      ? String(env.OAUTH_PASSWORD)
      : env.HOST_REPL_TOKEN
        ? String(env.HOST_REPL_TOKEN).trim()
        : "";
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS ui_sessions (
        token_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
    `);
  }

  async _isCookieAuthed(request) {
    const cookies = parseCookies(request.headers.get("cookie"));
    const raw = cookies[SESSION_COOKIE];
    if (!raw) return false;
    const hash = await sha256Hex(raw);
    const rows = this.sql.exec("SELECT expires_at FROM ui_sessions WHERE token_hash = ?", hash).toArray();
    if (rows.length === 0) return false;
    if (Number(rows[0].expires_at) <= Date.now()) {
      this.sql.exec("DELETE FROM ui_sessions WHERE token_hash = ?", hash);
      return false;
    }
    return true;
  }

  async handleRequest(request, url) {
    const { pathname } = url;
    const lang = pickLang(request.headers.get("accept-language"), request.headers.get("cookie"));

    if (pathname === "/login" && request.method === "GET") {
      if (await this._isCookieAuthed(request)) {
        return Response.redirect(new URL("/", url).toString(), 302);
      }
      return htmlResponse(renderLoginPage({ lang, oauthEnabled: this.oauthEnabled }));
    }

    if (pathname === "/login" && request.method === "POST") {
      const ct = (request.headers.get("content-type") || "").toLowerCase();
      let submitted = "";
      if (ct.includes("application/json")) {
        try {
          submitted = String((await request.json())?.password || "");
        } catch {
          submitted = "";
        }
      } else {
        submitted = new URLSearchParams(await request.text()).get("password") || "";
      }

      if (!this.password) {
        return htmlResponse(
          renderLoginPage({ lang, error: "not_configured", oauthEnabled: this.oauthEnabled }),
          503
        );
      }
      if (!timingSafeEqualStr(submitted, this.password)) {
        return htmlResponse(
          renderLoginPage({ lang, error: "wrong", oauthEnabled: this.oauthEnabled }),
          403
        );
      }

      const raw = randomUrlSafe(32);
      const hash = await sha256Hex(raw);
      this.sql.exec("DELETE FROM ui_sessions WHERE expires_at <= ?", Date.now());
      this.sql.exec(
        "INSERT INTO ui_sessions (token_hash, expires_at) VALUES (?, ?)",
        hash,
        Date.now() + SESSION_TTL_MS
      );
      const secure = url.protocol === "https:" ? "; Secure" : "";
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/",
          "Set-Cookie": `${SESSION_COOKIE}=${encodeURIComponent(raw)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`,
        },
      });
    }

    if (pathname === "/logout" && request.method === "POST") {
      const cookies = parseCookies(request.headers.get("cookie"));
      const raw = cookies[SESSION_COOKIE];
      if (raw) {
        const hash = await sha256Hex(raw);
        this.sql.exec("DELETE FROM ui_sessions WHERE token_hash = ?", hash);
      }
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/login",
          "Set-Cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
        },
      });
    }

    if (pathname === "/api/fleet" && request.method === "GET") {
      const authed = (await this._isCookieAuthed(request)) || (await this.isBearerAuthorized(request));
      if (!authed) {
        return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
      }
      return jsonResponse(this.getFleetData(url.searchParams.get("node")));
    }

    if (pathname === "/" && request.method === "GET") {
      const authed = (await this._isCookieAuthed(request)) || (await this.isBearerAuthorized(request));
      if (!authed) {
        return Response.redirect(new URL("/login", url).toString(), 302);
      }
      return htmlResponse(renderDashboardPage({ lang, initial: this.getFleetData() }));
    }

    return null;
  }
}
