import type { Context } from "hono";
import { type Lang, pickLang } from "./i18n.js";

export function langOf(c: Context): Lang {
  return pickLang(c.req.header("accept-language"), c.req.header("cookie"));
}
