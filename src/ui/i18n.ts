import { MESSAGES, type MessageKey } from "./messages.js";

/** The languages the pages are written in. Simplified Chinese is `zh`. */
export type Lang = "en" | "zh";

/** Set by the language switch; it outranks the browser's own preference. */
export const LANG_COOKIE = "host_repl_lang";

const DEFAULT_LANG: Lang = "en";

/** Picks the page language from a request's Cookie and Accept-Language headers. */
export function pickLang(
  acceptLanguage: string | null | undefined,
  cookie: string | null | undefined,
): Lang {
  const chosen = /(?:^|;\s*)host_repl_lang=(en|zh)(?:;|$)/.exec(cookie ?? "")?.[1];
  if (chosen) return chosen as Lang;

  let best: Lang | undefined;
  let bestWeight = 0;
  for (const part of (acceptLanguage ?? "").split(",")) {
    const [range = "", ...params] = part.trim().toLowerCase().split(";");
    const primary = range.trim().split("-")[0];
    if (primary !== "en" && primary !== "zh") continue;
    const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find(Boolean);
    const weight = q === undefined ? 1 : Number(q);
    if (weight > bestWeight) {
      best = primary;
      bestWeight = weight;
    }
  }
  return best ?? DEFAULT_LANG;
}

export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

export function translator(lang: Lang): Translate {
  return (key, vars = {}) =>
    MESSAGES[key][lang].replace(/\{(\w+)\}/g, (hole, name: string) =>
      name in vars ? String(vars[name]) : hole,
    );
}

/** Every string in one language, for the dashboard's browser script. */
export function stringsFor(lang: Lang): Record<string, string> {
  return Object.fromEntries(Object.entries(MESSAGES).map(([key, text]) => [key, text[lang]]));
}
