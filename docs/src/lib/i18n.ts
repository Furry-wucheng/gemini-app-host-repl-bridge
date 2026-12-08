import { defineI18n } from "fumadocs-core/i18n";
import { defineI18nUI } from "fumadocs-ui/i18n";

export const i18n = defineI18n({
  defaultLanguage: "en",
  languages: ["en", "zh"],
  hideLocale: "never",
});

/** What the `lang` attribute says for one of our languages. */
export function htmlLang(lang: string): string {
  return lang === "zh" ? "zh-Hans" : "en";
}

export const i18nUI = defineI18nUI(i18n, {
  en: {
    displayName: "English",
  },
  zh: {
    displayName: "简体中文",
    "Choose a language(language switcher)": "选择语言",
    "Close Search(search dialog)(aria-label)": "关闭搜索",
    "Close Sidebar(aria-label)": "关闭侧边栏",
    "Close Sidebar(sidebar)(aria-label)": "关闭侧边栏",
    "Collapse Sidebar(sidebar)(aria-label)": "收起侧边栏",
    "Copied Anchor Link(heading anchor)(aria-label)": "已复制锚点链接",
    "Copied Text(code block)(aria-label)": "已复制代码",
    "Copy Anchor Link(heading anchor)(aria-label)": "复制锚点链接",
    "Copy Text(code block)(aria-label)": "复制代码",
    "Hide Sidebar(sidebar)": "隐藏侧边栏",
    "Next Page(pagination)": "下一页",
    "No Headings(table of contents)": "暂无目录",
    "No results found(search dialog)": "未找到相关内容",
    "On this page(table of contents)": "本页目录",
    "Open Search(search trigger)(aria-label)": "打开搜索",
    "Open Sidebar(sidebar)(aria-label)": "打开侧边栏",
    "Previous Page(pagination)": "上一页",
    "Search failed(search dialog)": "搜索失败",
    "Search failed, showing results for {query}(search dialog)": "搜索失败，当前显示“{query}”的结果",
    "Search(search dialog)": "搜索文档",
    "Search(search trigger)": "搜索文档",
    "Show Sidebar(sidebar)": "显示侧边栏",
    "Skip to Content(skip link)": "跳转到正文",
    "Table of Contents(inline table of contents)": "目录",
    "Toggle Menu(home layout header)(aria-label)": "切换菜单",
    "Zoom In(image zoom)(aria-label)": "放大图片",
    "Close(image zoom)(aria-label)": "关闭",
  },
});
