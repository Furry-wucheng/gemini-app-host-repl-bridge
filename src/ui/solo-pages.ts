import { translator } from "./i18n.js";
import { escapeHtml, languageButton, page } from "./layout.js";
import type { PagePrefs } from "./prefs.js";
import { LAMP, PLANT } from "./props.js";
import { SOLO_CSS } from "./styles.js";

interface SoloOptions extends PagePrefs {
  title: string;
  content: string;
  device: "laptop" | "monitor";
  /** Extra markup for the top bar. */
  corner?: string;
  icon?: boolean;
}

/** A page with one job, shown on the screen of a device that stands on the desk. */
function soloPage({ lang, theme, title, content, device, corner = "", icon }: SoloOptions): string {
  const stand =
    device === "laptop"
      ? `<div class="base"></div>${LAMP}${PLANT}`
      : '<div class="leg"></div><div class="foot"></div>';
  return page({
    lang,
    theme,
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

export interface LoginPageOptions extends Partial<PagePrefs> {
  error?: "wrong" | "not_configured" | "password_disabled";
  /** Free-form error message (e.g. from external IdP callback). */
  errorMessage?: string;
  /** With inbound OAuth on, people sign in with its approval password instead of the token. */
  oauthEnabled?: boolean;
  /** External OAuth 2.0 / OIDC provider display name (e.g. "auth.imyan.ren"). */
  idpName?: string;
  /** Whether the local password/token form is shown. Defaults to true. */
  allowPassword?: boolean;
}

export function renderLoginPage({
  lang = "en",
  theme,
  error,
  errorMessage,
  oauthEnabled = false,
  idpName,
  allowPassword = true,
}: LoginPageOptions = {}): string {
  const t = translator(lang);
  const kind = oauthEnabled ? "password" : "token";
  const hasIdp = Boolean(idpName);
  const safeIdpName = idpName ? escapeHtml(idpName) : "";
  const hint =
    hasIdp && !allowPassword
      ? t("login_hint_idp", { name: safeIdpName })
      : hasIdp
        ? t("login_hint_hybrid", { name: safeIdpName })
        : t(`login_hint_${kind}`);
  const errText = errorMessage
    ? escapeHtml(errorMessage)
    : error === "password_disabled"
      ? t("login_password_disabled", { name: safeIdpName || "SSO" })
      : error
        ? t(`login_${error}`)
        : "";
  const ssoBlock = hasIdp
    ? `<div class="acts"><a class="btn fill" href="/auth/idp/login?return_to=%2F">${t("login_sso_button", { name: safeIdpName })}</a></div>`
    : "";
  const sepBlock =
    hasIdp && allowPassword ? `<div class="sep"><span>${t("login_or_password")}</span></div>` : "";
  const toggle = `var i=document.getElementById('password'),h=i.type==='password';i.type=h?'text':'password';this.textContent=h?this.dataset.hide:this.dataset.show`;
  const formBlock = allowPassword
    ? `<form method="post" action="/login">
  <div class="field">
    <label for="password">${t(`login_label_${kind}`)}</label>
    <div class="pw">
      <input class="input" id="password" name="password" type="password" autocomplete="current-password" aria-describedby="hint" enterkeyhint="go" spellcheck="false" autocapitalize="off" required${hasIdp ? "" : " autofocus"}>
      <button type="button" class="btn bare" data-show="${t("show_password")}" data-hide="${t("hide_password")}" onclick="${toggle}">${t("show_password")}</button>
    </div>
  </div>
  <div class="acts"><button class="btn${hasIdp ? "" : " fill"}">${t("login_title")}</button></div>
</form>`
    : "";
  return soloPage({
    lang,
    theme,
    title: t("login_title"),
    device: "laptop",
    corner: languageButton(lang, "btn onwall", "/login"),
    content: `<h1>${t("login_title")}</h1>
<p id="hint">${hint}</p>
${errText ? alertBlock(errText) : ""}
${ssoBlock}
${sepBlock}
${formBlock}
<p class="note">${t("login_note")}</p>`,
  });
}

export interface ConsentPageOptions extends Partial<PagePrefs> {
  clientName: string;
  redirectUri: string;
  /** Hidden fields the host needs back with the decision, its CSRF token among them. */
  fields: Record<string, string>;
  error?: "wrong" | "expired" | "no_password" | "sso_required";
  idpName?: string;
  allowPassword?: boolean;
  /** Display label of the already-authenticated browser SSO user (omits password input). */
  authenticatedUser?: string;
  returnTo?: string;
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
  theme,
  clientName,
  redirectUri,
  fields,
  error,
  idpName,
  allowPassword = true,
  authenticatedUser,
  returnTo,
}: ConsentPageOptions): string {
  const t = translator(lang);
  const name = escapeHtml(clientName);
  const safeIdpName = idpName ? escapeHtml(idpName) : "";
  const hidden = Object.entries(fields)
    .map(
      ([key, value]) =>
        `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`,
    )
    .join("\n  ");
  const message =
    error === "no_password"
      ? t("consent_no_password", { command: "<code>wrangler secret put OAUTH_PASSWORD</code>" })
      : error === "sso_required"
        ? t("consent_sso_required", { name: safeIdpName || "SSO" })
        : error && t(`consent_${error}`);
  const identityRow = authenticatedUser
    ? `\n  <div><dt>${t("consent_signed_in_as")}</dt><dd>${escapeHtml(authenticatedUser)}</dd></div>`
    : "";
  const ssoHref = `/auth/idp/login?return_to=${encodeURIComponent(returnTo || "/")}`;
  const ssoButton =
    !authenticatedUser && idpName
      ? `<div class="acts"><a class="btn fill" href="${escapeHtml(ssoHref)}">${t("consent_sso_button", { name: safeIdpName })}</a></div>`
      : "";
  const passwordField =
    !authenticatedUser && allowPassword
      ? `<div class="field">
    <label for="password">${t("consent_password")}</label>
    <input class="input" id="password" name="password" type="password" autocomplete="current-password" enterkeyhint="go" required>
  </div>`
      : "";
  const canApprove = Boolean(authenticatedUser || allowPassword);
  return soloPage({
    lang,
    theme,
    title: t("consent_title", { name: clientName }),
    device: "monitor",
    icon: false,
    content: `<h1>${t("consent_title", { name })}</h1>
<p class="alert">${t("consent_body")}</p>
<dl class="facts">
  <div><dt>${t("consent_app")}</dt><dd>${name}</dd><dd class="note">${t("consent_app_note")}</dd></div>
  <div><dt>${t("consent_redirect")}</dt><dd><code>${escapeHtml(redirectUri)}</code></dd></div>${identityRow}
</dl>
${message ? alertBlock(message) : ""}
${ssoButton}
<form method="post" action="/oauth/authorize">
  ${passwordField}
  <div class="acts">
    ${canApprove ? `<button class="btn fill" name="decision" value="approve">${t("consent_allow")}</button>` : ""}
    <button class="btn" name="decision" value="deny" formnovalidate>${t("consent_deny")}</button>
  </div>
  ${hidden}
</form>`,
  });
}

export interface MessagePageOptions extends Partial<PagePrefs> {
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
  theme,
  kind,
  name = "",
  reason,
}: MessagePageOptions): string {
  const t = translator(lang);
  return soloPage({
    lang,
    theme,
    title: t(`${kind}_title`, { name }),
    device: "laptop",
    content: `<h1>${t(`${kind}_title`, { name: escapeHtml(name) })}</h1>
<p>${t(`${kind}_body`)}</p>
${reason ? `<dl class="facts reason"><div><dt>${t("reason")}</dt><dd>${escapeHtml(reason)}</dd></div></dl>` : ""}`,
  });
}
