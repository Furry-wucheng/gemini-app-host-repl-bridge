import { type Lang, pickLang } from "./i18n.js";

export type Theme = "light" | "dark";

/** Set by the lamp on the dashboard. Without it, the pages follow the system. */
export const THEME_COOKIE = "host_repl_theme";

/** How a reader wants the pages. */
export interface PagePrefs {
  lang: Lang;
  theme?: Theme;
}

/** Reads a request's Accept-Language and Cookie headers. */
export function pickPrefs(
  acceptLanguage: string | null | undefined,
  cookie: string | null | undefined,
): PagePrefs {
  const theme = /(?:^|;\s*)host_repl_theme=(light|dark)(?:;|$)/.exec(cookie ?? "")?.[1];
  return { lang: pickLang(acceptLanguage, cookie), theme: theme as Theme | undefined };
}
