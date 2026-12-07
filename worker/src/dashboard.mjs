import {
  escapeHtml,
  htmlResponse,
  jsonResponse,
  parseCookies,
  randomUrlSafe,
  sha256Hex,
  timingSafeEqualStr,
} from "./utils.mjs";

const SESSION_COOKIE = "host_repl_ui_session";
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

export class WorkerDashboardUI {
  constructor({ sql, env, isBearerAuthorized, getFleetData }) {
    this.sql = sql;
    this.env = env;
    this.isBearerAuthorized = isBearerAuthorized;
    this.getFleetData = getFleetData;
    this.password = env.OAUTH_PASSWORD ? String(env.OAUTH_PASSWORD) : "";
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

    if (pathname === "/login" && request.method === "GET") {
      return this._renderLogin("");
    }

    if (pathname === "/login" && request.method === "POST") {
      const form = new URLSearchParams(await request.text());
      const submitted = form.get("password") || "";
      if (!this.password || !timingSafeEqualStr(submitted, this.password)) {
        return this._renderLogin("Invalid password.", 401);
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
      return jsonResponse(this.getFleetData());
    }

    if (pathname === "/" && request.method === "GET") {
      const authed = (await this._isCookieAuthed(request)) || (await this.isBearerAuthorized(request));
      if (!authed) {
        return Response.redirect(new URL("/login", url).toString(), 302);
      }
      return this._renderDashboard();
    }

    return null;
  }

  _renderLogin(errorMsg = "", status = 200) {
    return htmlResponse(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Host REPL Hub · Login</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#090d16; color:#e5e7eb; font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif; padding:24px; }
  .card { width:100%; max-width:380px; background:#111827; border:1px solid #1f2937; border-radius:16px; padding:28px; box-shadow:0 20px 50px rgba(0,0,0,.45); }
  h1 { margin:0 0 6px; font-size:20px; }
  p { margin:0 0 18px; font-size:13px; color:#9ca3af; }
  .err { background:#3f1519; border:1px solid #7f1d1d; color:#fecaca; padding:10px 12px; border-radius:8px; font-size:13px; margin-bottom:14px; }
  input { width:100%; box-sizing:border-box; padding:10px 12px; border-radius:8px; border:1px solid #374151; background:#0b1220; color:#f9fafb; font-size:14px; margin-bottom:14px; }
  button { width:100%; padding:10px 14px; border-radius:8px; border:none; background:#3b82f6; color:#fff; font-size:14px; font-weight:600; cursor:pointer; }
</style>
</head>
<body>
  <div class="card">
    <h1>Host REPL Hub</h1>
    <p>Cloudflare Workers + Durable Objects Fleet Dashboard</p>
    ${errorMsg ? `<div class="err">${escapeHtml(errorMsg)}</div>` : ""}
    <form method="POST" action="/login">
      <input name="password" type="password" placeholder="Hub OAuth password" required autofocus />
      <button type="submit">Sign In</button>
    </form>
  </div>
</body>
</html>`, status);
  }

  _renderDashboard() {
    return htmlResponse(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Host REPL Hub · Fleet Dashboard</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; background:#090d16; color:#e5e7eb; font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif; }
  header { display:flex; justify-content:space-between; align-items:center; padding:16px 24px; border-bottom:1px solid #1f2937; background:#0d1322; }
  header h1 { margin:0; font-size:18px; }
  header .sub { font-size:12px; color:#9ca3af; }
  main { max-width:1100px; margin:24px auto; padding:0 20px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:16px; margin-bottom:28px; }
  .card { background:#111827; border:1px solid #1f2937; border-radius:12px; padding:16px; }
  .row { display:flex; justify-content:space-between; align-items:center; gap:8px; }
  .badge { font-size:11px; padding:2px 8px; border-radius:999px; font-weight:600; }
  .on { background:#064e3b; color:#6ee7b7; }
  .off { background:#3f1519; color:#fca5a5; }
  .meta { font-size:12px; color:#9ca3af; margin-top:8px; line-height:1.6; }
  table { width:100%; border-collapse:collapse; font-size:12px; background:#111827; border:1px solid #1f2937; border-radius:12px; overflow:hidden; }
  th, td { text-align:left; padding:10px 12px; border-bottom:1px solid #1f2937; }
  th { color:#9ca3af; font-weight:600; }
  button { background:#1f2937; color:#e5e7eb; border:1px solid #374151; border-radius:8px; padding:6px 12px; cursor:pointer; font-size:12px; }
</style>
</head>
<body>
  <header>
    <div>
      <h1>Host REPL Hub</h1>
      <div class="sub" id="summary">Loading fleet...</div>
    </div>
    <form method="POST" action="/logout"><button type="submit">Sign out</button></form>
  </header>
  <main>
    <h2>Nodes</h2>
    <div class="grid" id="nodes"></div>
    <h2>Recent Audit</h2>
    <table>
      <thead><tr><th>Time</th><th>Event / Tool</th><th>Node</th><th>Status</th><th>Details</th></tr></thead>
      <tbody id="audit"></tbody>
    </table>
  </main>
<script>
async function refresh() {
  const res = await fetch('/api/fleet');
  if (res.status === 401) { location.href = '/login'; return; }
  const data = await res.json();
  document.getElementById('summary').textContent =
    'Online ' + data.hub.online_nodes + '/' + data.hub.total_nodes +
    ' · Default: ' + (data.hub.default_node || 'none') +
    ' · OAuth tokens: ' + data.oauth.activeAccessTokens;

  const nodesEl = document.getElementById('nodes');
  nodesEl.innerHTML = '';
  for (const n of data.nodes) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML =
      '<div class="row"><strong>' + n.id + (n.is_default ? ' ★' : '') + '</strong>' +
      '<span class="badge ' + (n.online ? 'on' : 'off') + '">' + (n.online ? 'ONLINE' : 'OFFLINE') + '</span></div>' +
      '<div class="meta">Type: ' + n.type +
      '<br>Platform: ' + (n.platform || '-') + ' / ' + (n.arch || '-') +
      '<br>Host: ' + (n.hostname || '-') +
      '<br>Shell: ' + (n.default_shell || '-') +
      (n.description ? '<br>' + n.description : '') + '</div>';
    nodesEl.appendChild(card);
  }

  const auditEl = document.getElementById('audit');
  auditEl.innerHTML = '';
  for (const a of (data.audit || [])) {
    const tr = document.createElement('tr');
    const detail = a.args ? JSON.stringify(a.args) : (a.error || a.client_id || '');
    tr.innerHTML =
      '<td>' + new Date(a.ts).toLocaleTimeString() + '</td>' +
      '<td>' + (a.tool || a.event || '-') + '</td>' +
      '<td>' + (a.node || '-') + '</td>' +
      '<td>' + (a.ok === false ? 'ERR' : 'OK') + '</td>' +
      '<td><code>' + detail.slice(0, 120) + '</code></td>';
    auditEl.appendChild(tr);
  }
}
refresh();
setInterval(refresh, 5000);
</script>
</body>
</html>`);
  }
}
