/**
 * The web pages. Shared by the Node.js hub and the Cloudflare Worker, which imports this file, so
 * nothing under src/ui except dashboard.ts may use a Node.js API.
 */
export { type DashboardPageOptions, renderDashboardPage } from "./dashboard-page.js";
export type { Lang } from "./i18n.js";
export { type PagePrefs, pickPrefs, type Theme } from "./prefs.js";
export {
  type ConsentPageOptions,
  type LoginPageOptions,
  type MessagePageOptions,
  renderConsentPage,
  renderLoginPage,
  renderMessagePage,
} from "./solo-pages.js";
