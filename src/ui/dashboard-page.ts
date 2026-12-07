import { DASHBOARD_CLIENT } from "./dashboard-client.js";
import { type Lang, stringsFor, translator } from "./i18n.js";
import { jsonForScript, languageButton, page } from "./layout.js";
import { LAMP, PLANT } from "./props.js";
import { DASHBOARD_CSS } from "./styles.js";

export interface DashboardPageOptions {
  lang?: Lang;
  /** The same payload as /api/fleet, so the page has something to show before its first request. */
  initial?: unknown;
}

const CHEVRON =
  '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5"/></svg>';

export function renderDashboardPage({ lang = "en", initial }: DashboardPageOptions = {}): string {
  const t = translator(lang);
  const boot = jsonForScript({ lang, strings: stringsFor(lang), initial });

  return page({
    lang,
    title: "Host REPL",
    css: DASHBOARD_CSS,
    body: `<main>
<section class="scene">
  <div class="wrap bar">
    <span class="brand">Host REPL</span>
    <span class="updated" id="updated"></span>
    <button type="button" class="btn onwall" id="pause">${t("pause")}</button>
    <details class="menu" id="menu">
      <summary class="btn onwall">${t("hub_about")}${CHEVRON}</summary>
      <div class="menu-body">
        <dl class="facts" id="hub"></dl>
        <div class="menu-acts">
          ${languageButton(lang, "btn", "/")}
          <form method="post" action="/logout"><button class="btn">${t("sign_out")}</button></form>
        </div>
      </div>
    </details>
  </div>
  <div class="wrap intro">
    <p class="alert bad stale" id="stale" role="status" hidden></p>
    <h1 id="headline">${t("headline_loading")}</h1>
    <p class="sub" id="sub"></p>
    <p class="down" id="down" hidden></p>
    <noscript><p class="alert bad">${t("noscript")}</p></noscript>
  </div>
  <div class="room" id="room" hidden>
    <ul class="desk" id="desk" aria-label="${t("machines")}"></ul>
    ${LAMP}${PLANT}
  </div>
</section>
<section class="wrap list" id="list" aria-labelledby="list-title" hidden>
  <div class="panel">
    <div class="log-head">
      <h2 id="list-title"></h2>
      <div class="tools">
        <input class="pill" id="list-q" type="search" placeholder="${t("list_search")}" aria-label="${t("list_search")}" autocomplete="off" spellcheck="false" enterkeyhint="search">
        <button type="button" class="btn" id="list-off" aria-pressed="false">${t("list_off")}</button>
        <button type="button" class="btn" id="list-close">${t("list_close")}</button>
      </div>
    </div>
    <ul class="minis" id="minis"></ul>
    <p class="note" id="list-empty" hidden>${t("list_empty")}</p>
  </div>
</section>
<section class="wrap log" aria-labelledby="log-title">
  <div class="log-head" id="log-head">
    <h2 id="log-title">${t("activity")}</h2>
    <button type="button" class="btn" id="all" hidden>${t("show_all")}</button>
    <div class="tools" id="tools">
      <input class="pill" id="q" type="search" placeholder="${t("search")}" aria-label="${t("search")}" autocomplete="off" spellcheck="false" enterkeyhint="search">
      <select class="pill" id="tool" aria-label="${t("tool_filter")}" hidden></select>
      <button type="button" class="btn" id="failed" aria-pressed="false">${t("failed_only")}</button>
    </div>
  </div>
  <div class="machine" id="machine" hidden></div>
  <div id="rows"></div>
  <div class="empty" id="empty" hidden></div>
  <p class="note" id="note" hidden>${t("activity_note")}</p>
</section>
</main>
<p class="sr" id="said" role="status"></p>
<script type="application/json" id="boot">${boot}</script>
<script>${DASHBOARD_CLIENT}</script>`,
  });
}
