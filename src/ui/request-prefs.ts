import type { Context } from "hono";
import { type PagePrefs, pickPrefs } from "./prefs.js";

export function prefsOf(c: Context): PagePrefs {
  return pickPrefs(c.req.header("accept-language"), c.req.header("cookie"));
}
