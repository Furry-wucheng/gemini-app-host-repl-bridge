import { LANG_COOKIE, type Lang } from "./i18n.js";
import type { PagePrefs } from "./prefs.js";

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** JSON that is safe inside a `<script>` block, whatever strings it holds. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value ?? null).replace(/</g, "\\u003c");
}

const ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect x='5' y='6' width='22' height='15' rx='2.5' fill='%231a1d21'/%3E%3Crect x='7.5' y='8.5' width='17' height='10' rx='1' fill='%2358b0f0'/%3E%3Cpath d='M2 22h28v1.5a2.5 2.5 0 0 1-2.5 2.5h-23a2.5 2.5 0 0 1-2.5-2.5z' fill='%238a98a5'/%3E%3C/svg%3E";

export interface PageOptions extends PagePrefs {
  title: string;
  css: string;
  body: string;
  /** Pages under a strict Content-Security-Policy cannot load even an inline icon. */
  icon?: boolean;
}

const WALL = { light: "#d3e6f5", dark: "#182b3a" };

export function page({ lang, theme, title, css, body, icon = true }: PageOptions): string {
  return `<!doctype html>
<html lang="${lang === "zh" ? "zh-Hans" : "en"}"${theme ? ` data-theme="${theme}"` : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="${WALL[theme ?? "light"]}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${WALL[theme ?? "dark"]}" media="(prefers-color-scheme: dark)">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
${icon ? `<link rel="icon" href="${ICON}">\n` : ""}<style>${css}</style>
</head>
<body>
${body}
</body>
</html>`;
}

/** Switches to the other language: remembers the choice and loads the page again. */
export function languageButton(lang: Lang, cls: string, href: string): string {
  const other = lang === "zh" ? "en" : "zh";
  const action = `document.cookie='${LANG_COOKIE}=${other};path=/;max-age=31536000;samesite=lax';location.href='${href}'`;
  return `<button type="button" class="${cls}" lang="${other === "zh" ? "zh-Hans" : "en"}" onclick="${action}">${other === "zh" ? "中文" : "English"}</button>`;
}
