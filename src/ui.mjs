import { renderDashboardPage, renderLoginPage } from "./ui-templates.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";

const SESSION_COOKIE = "host_repl_ui_session";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_LOGIN_BODY_BYTES = 64 * 1024;
const AUDIT_TAIL_BYTES = 256 * 1024;
const AUDIT_MAX_ENTRIES = 50;

const SENSITIVE_KEY_RE = /(password|passwd|secret|token|authorization|api[_-]?key|cookie|credential)/i;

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

function parseCookies(req) {
  const raw = req.headers.cookie || "";
  const out = {};
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isSecureRequest(req) {
  if (req.socket?.encrypted) return true;
  const xfProto = req.headers["x-forwarded-proto"];
  const proto = (Array.isArray(xfProto) ? xfProto[0] : xfProto || "").split(",")[0].trim().toLowerCase();
  return proto === "https";
}

async function readBody(req, maxBytes = MAX_LOGIN_BODY_BYTES) {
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

function redactString(str) {
  let s = String(str);
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [REDACTED]");
  s = s.replace(/Basic\s+[A-Za-z0-9+/=]{6,}/gi, "Basic [REDACTED]");
  s = s.replace(
    /((?:password|passwd|token|secret|api_key|apikey|auth_token|node_token|client_secret)\s*[:=]\s*['"]?)[^\s'"&;]+/gi,
    "$1[REDACTED]"
  );
  s = s.replace(/\b(?:at|rt|sec)_[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_TOKEN]");
  s = s.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[REDACTED_GH_TOKEN]");
  s = s.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_KEY]");
  if (s.length > 4000) {
    s = s.slice(0, 4000) + "\n… (truncated)";
  }
  return s;
}

function sanitizeValue(val, depth = 0) {
  if (depth > 6) return "[…]";
  if (val === null || val === undefined) return val;
  if (typeof val === "string") return redactString(val);
  if (typeof val === "number" || typeof val === "boolean") return val;
  if (Array.isArray(val)) {
    return val.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(val);
}

function readRecentAuditEntries(logPath, limit = AUDIT_MAX_ENTRIES) {
  if (!logPath) return [];
  try {
    if (!fs.existsSync(logPath)) return [];
    const stat = fs.statSync(logPath);
    if (!stat.size) return [];
    const readSize = Math.min(stat.size, AUDIT_TAIL_BYTES);
    const start = stat.size - readSize;
    const fd = fs.openSync(logPath, "r");
    let raw = "";
    try {
      const buf = Buffer.allocUnsafe(readSize);
      const bytesRead = fs.readSync(fd, buf, 0, readSize, start);
      raw = buf.subarray(0, bytesRead).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
    const lines = raw.split(/\r?\n/);
    if (start > 0 && lines.length > 1) {
      lines.shift();
    }
    const entries = [];
    for (let i = lines.length - 1; i >= 0 && entries.length < limit; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        entries.push(sanitizeValue(parsed));
      } catch {
        // Skip malformed or truncated line
      }
    }
    return entries;
  } catch {
    return [];
  }
}

function sendHtml(res, status, html, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    ...extraHeaders,
  });
  res.end(html);
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

export class FleetDashboardUI {
  constructor({
    oauthProvider,
    nodeRegistry,
    auditLogger,
    staticToken = null,
    startedAt = Date.now(),
    getStats = null,
    isAuthorized = null,
  }) {
    this.oauthProvider = oauthProvider || null;
    this.nodeRegistry = nodeRegistry || null;
    this.auditLogger = auditLogger || null;
    this.staticToken = staticToken ? String(staticToken).trim() : null;
    this.startedAt = startedAt;
    this.getStats = getStats;
    this.isAuthorized = isAuthorized;
    this.enabled = Boolean(this.oauthProvider?.enabled || this.nodeRegistry?.enabled);
    this.sessions = new Map();
  }

  _getExpectedPassword() {
    if (this.oauthProvider?.enabled && this.oauthProvider.password) {
      return this.oauthProvider.password;
    }
    return this.staticToken || null;
  }

  _pruneSessions() {
    const now = Date.now();
    for (const [k, v] of this.sessions.entries()) {
      if (v.expiresAt <= now) this.sessions.delete(k);
    }
  }

  _isCookieAuthenticated(req) {
    this._pruneSessions();
    const cookies = parseCookies(req);
    const sid = cookies[SESSION_COOKIE];
    if (!sid) return false;
    const sess = this.sessions.get(sid);
    if (!sess || sess.expiresAt <= Date.now()) {
      this.sessions.delete(sid);
      return false;
    }
    return true;
  }

  _buildSessionCookie(req, token, maxAgeSec) {
    const parts = [
      `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
      "HttpOnly",
      "SameSite=Lax",
      "Path=/",
      `Max-Age=${maxAgeSec}`,
    ];
    if (isSecureRequest(req)) {
      parts.push("Secure");
    }
    return parts.join("; ");
  }

  _buildFleetPayload() {
    const stats = this.getStats ? this.getStats() : {};
    let nodes = [];
    let defaultNode = "local";

    if (this.nodeRegistry?.enabled) {
      const listed = this.nodeRegistry.listNodes();
      nodes = listed.nodes || [];
      defaultNode = listed.default_node || "local";
    } else {
      nodes = [
        {
          id: "local",
          type: "local",
          online: true,
          is_default: true,
          description: `Local host (${os.hostname()})`,
          tags: ["local", process.platform],
          platform: process.platform,
          arch: process.arch,
          hostname: os.hostname(),
          node_version: process.version,
          default_shell: stats.shell?.default_shell || process.env.HOST_REPL_SHELL || process.env.SHELL || "",
          capabilities: ["shell_exec", "shell_bg", "js_eval", "host_status"],
        },
      ];
    }

    const onlineCount = nodes.filter((n) => n.online).length;
    const audit = readRecentAuditEntries(this.auditLogger?.logPath, AUDIT_MAX_ENTRIES);

    return {
      ok: true,
      now: Date.now(),
      hub: {
        enabled: Boolean(this.nodeRegistry?.enabled),
        default_node: defaultNode,
        total_nodes: nodes.length,
        online_nodes: onlineCount,
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        node_version: process.version,
        uptime_ms: Date.now() - this.startedAt,
        active_sessions: stats.activeSessions ?? 0,
        active_sse_streams: stats.activeSseStreams ?? 0,
        shell: stats.shell || null,
        js_repl: stats.jsRepl || null,
        oauth: this.oauthProvider ? this.oauthProvider.getStats() : { enabled: false },
      },
      nodes,
      audit,
    };
  }

  async handleRequest(req, res, url) {
    if (!this.enabled) return false;
    const pathname = url.pathname;

    if (pathname === "/login" && req.method === "GET") {
      if (this._isCookieAuthenticated(req)) {
        res.writeHead(302, { Location: "/" });
        res.end();
        return true;
      }
      sendHtml(res, 200, this._renderLoginPage());
      return true;
    }

    if (pathname === "/login" && req.method === "POST") {
      await this._handleLoginPost(req, res);
      return true;
    }

    if (pathname === "/logout" && req.method === "POST") {
      const cookies = parseCookies(req);
      const sid = cookies[SESSION_COOKIE];
      if (sid) this.sessions.delete(sid);
      res.writeHead(302, {
        Location: "/login",
        "Set-Cookie": this._buildSessionCookie(req, "", 0),
      });
      res.end();
      return true;
    }

    if (pathname === "/" && req.method === "GET") {
      if (!this._isCookieAuthenticated(req)) {
        res.writeHead(302, { Location: "/login" });
        res.end();
        return true;
      }
      sendHtml(res, 200, this._renderDashboardPage());
      return true;
    }

    if (pathname === "/api/fleet" && req.method === "GET") {
      const authed = this._isCookieAuthenticated(req) || Boolean(this.isAuthorized && this.isAuthorized(req));
      if (!authed) {
        sendJson(res, 401, { error: "Unauthorized" });
        return true;
      }
      sendJson(res, 200, this._buildFleetPayload());
      return true;
    }

    return false;
  }

  async _handleLoginPost(req, res) {
    const expected = this._getExpectedPassword();
    if (!expected) {
      sendHtml(res, 503, this._renderLoginPage("Authentication password is not configured."));
      return;
    }

    let raw;
    try {
      raw = await readBody(req);
    } catch (err) {
      sendHtml(res, err.statusCode || 400, this._renderLoginPage("Invalid request body."));
      return;
    }

    let password = "";
    const ct = (req.headers["content-type"] || "").toLowerCase();
    if (ct.includes("application/json")) {
      try {
        password = String(JSON.parse(raw || "{}").password || "");
      } catch {
        password = "";
      }
    } else {
      password = new URLSearchParams(raw).get("password") || "";
    }

    if (!timingSafeEqualStr(password, expected)) {
      this.auditLogger?.write({ event: "ui_login_failed" });
      sendHtml(res, 403, this._renderLoginPage("Invalid password. Please try again."));
      return;
    }

    const token = crypto.randomBytes(32).toString("base64url");
    this.sessions.set(token, { createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS });
    this.auditLogger?.write({ event: "ui_login_succeeded" });

    res.writeHead(302, {
      Location: "/",
      "Set-Cookie": this._buildSessionCookie(req, token, Math.floor(SESSION_TTL_MS / 1000)),
    });
    res.end();
  }

  _renderLoginPage(errorMsg = "") {
    return renderLoginPage({ errorMsg, oauthEnabled: Boolean(this.oauthProvider?.enabled) });
  }

  _renderDashboardPage() {
    return renderDashboardPage();
  }
}
