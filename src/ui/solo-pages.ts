import { type Lang, translator } from "./i18n.js";
import { escapeHtml, languageButton, page } from "./layout.js";
import { LAMP, PLANT } from "./props.js";
import { SOLO_CSS } from "./styles.js";

interface SoloOptions {
  lang: Lang;
  title: string;
  content: string;
  device: "laptop" | "monitor";
  /** Extra markup for the top bar. */
  corner?: string;
  icon?: boolean;
}

/** A page with one job, shown on the screen of a device that stands on the desk. */
function soloPage({ lang, title, content, device, corner = "", icon }: SoloOptions): string {
  const stand =
    device === "laptop"
      ? `<div class="base"></div>${LAMP}${PLANT}`
      : '<div class="leg"></div><div class="foot"></div>';
  return page({
    lang,
    title: `${title} – Host REPL`,
    css: SOLO_CSS,
    icon,
    body: `<header class="wrap bar"><span class="brand">Host REPL</span>${corner}</header>
<main class="stage"><div class="solo ${device}"><div class="scr"><div class="sheet">
${content}
</div></div>${stand}</div></main>`,
  });
}

function alertBlock(message: string): string {
  return `<p class="alert bad" role="alert">${message}</p>`;
}

export interface LoginPageOptions {
  lang?: Lang;
  error?: "wrong" | "not_configured";
  /** With inbound OAuth on, people sign in with its approval password instead of the token. */
  oauthEnabled?: boolean;
}

export function renderLoginPage({
  lang = "en",
  error,
  oauthEnabled = false,
}: LoginPageOptions = {}): string {
  const t = translator(lang);
  const kind = oauthEnabled ? "password" : "token";
  const toggle = `var i=document.getElementById('password'),h=i.type==='password';i.type=h?'text':'password';this.textContent=h?this.dataset.hide:this.dataset.show`;
  return soloPage({
    lang,
    title: t("login_title"),
    device: "laptop",
    corner: languageButton(lang, "btn onwall", "/login"),
    content: `<h1>${t("login_title")}</h1>
<p id="hint">${t(`login_hint_${kind}`)}</p>
${error ? alertBlock(t(`login_${error}`)) : ""}
<form method="post" action="/login">
  <div class="field">
    <label for="password">${t(`login_label_${kind}`)}</label>
    <div class="pw">
      <input class="input" id="password" name="password" type="password" autocomplete="current-password" aria-describedby="hint" enterkeyhint="go" spellcheck="false" autocapitalize="off" required autofocus>
      <button type="button" class="btn bare" data-show="${t("show_password")}" data-hide="${t("hide_password")}" onclick="${toggle}">${t("show_password")}</button>
    </div>
  </div>
  <div class="acts"><button class="btn fill">${t("login_title")}</button></div>
</form>
<p class="note">${t("login_note")}</p>`,
  });
}

export interface ConsentPageOptions {
  lang?: Lang;
  clientName: string;
  redirectUri: string;
  /** Hidden fields the host needs back with the decision, its CSRF token among them. */
  fields: Record<string, string>;
  error?: "wrong" | "expired" | "no_password";
}

/**
 * Asks the owner whether an app may run commands on their machines. Contains no script: the Node.js
 * host serves it under a Content-Security-Policy that allows inline styles only.
 *
 * Allow comes first in the form because the first submit button is what Enter in the password field
 * presses. Deny skips validation, so refusing never needs the password.
 */
export function renderConsentPage({
  lang = "en",
  clientName,
  redirectUri,
  fields,
  error,
}: ConsentPageOptions): string {
  const t = translator(lang);
  const name = escapeHtml(clientName);
  const hidden = Object.entries(fields)
    .map(
      ([key, value]) =>
        `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`,
    )
    .join("\n  ");
  const message =
    error === "no_password"
      ? t("consent_no_password", { command: "<code>wrangler secret put OAUTH_PASSWORD</code>" })
      : error && t(`consent_${error}`);
  return soloPage({
    lang,
    title: t("consent_title", { name: clientName }),
    device: "monitor",
    icon: false,
    content: `<h1>${t("consent_title", { name })}</h1>
<p class="alert">${t("consent_body")}</p>
<dl class="facts">
  <div><dt>${t("consent_app")}</dt><dd>${name}</dd><dd class="note">${t("consent_app_note")}</dd></div>
  <div><dt>${t("consent_redirect")}</dt><dd><code>${escapeHtml(redirectUri)}</code></dd></div>
</dl>
${message ? alertBlock(message) : ""}
<form method="post" action="/oauth/authorize">
  <div class="field">
    <label for="password">${t("consent_password")}</label>
    <input class="input" id="password" name="password" type="password" autocomplete="current-password" enterkeyhint="go" required>
  </div>
  <div class="acts">
    <button class="btn fill" name="decision" value="approve">${t("consent_allow")}</button>
    <button class="btn" name="decision" value="deny" formnovalidate>${t("consent_deny")}</button>
  </div>
  ${hidden}
</form>`,
  });
}

export interface MessagePageOptions {
  lang?: Lang;
  /**
   * - `auth_error`: an app's request for access cannot be shown or has expired.
   * - `callback_ok`, `callback_failed`: the outcome of signing in to an upstream MCP server.
   */
  kind: "auth_error" | "callback_ok" | "callback_failed";
  /** The upstream server's name, for `callback_ok`. */
  name?: string;
  /** The technical reason, shown as is. */
  reason?: string;
}

export function renderMessagePage({
  lang = "en",
  kind,
  name = "",
  reason,
}: MessagePageOptions): string {
  const t = translator(lang);
  return soloPage({
    lang,
    title: t(`${kind}_title`, { name }),
    device: "laptop",
    content: `<h1>${t(`${kind}_title`, { name: escapeHtml(name) })}</h1>
<p>${t(`${kind}_body`)}</p>
${reason ? `<dl class="facts reason"><div><dt>${t("reason")}</dt><dd>${escapeHtml(reason)}</dd></div></dl>` : ""}`,
  });
}
