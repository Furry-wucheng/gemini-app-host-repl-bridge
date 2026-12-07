import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { i18n } from "@/lib/i18n";

export function baseOptions(locale = "en"): BaseLayoutProps {
  const isZh = locale === "zh";
  return {
    i18n,
    nav: {
      title: "Host REPL Bridge",
      url: `/${locale}`,
    },
    githubUrl: "https://github.com/SlopCommunistCooperative/gemini-app-host-repl-bridge",
    links: [
      {
        text: isZh ? "文档" : "Documentation",
        url: `/${locale}/docs`,
        active: "nested-url",
      },
      {
        text: isZh ? "多节点 Hub" : "Multi-Node Hub",
        url: `/${locale}/docs/multi-node-hub`,
      },
      {
        text: "Cloudflare Worker",
        url: `/${locale}/docs/cloudflare-worker`,
      },
    ],
  };
}
