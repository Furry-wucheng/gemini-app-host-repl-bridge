import { HomeLayout } from "fumadocs-ui/layouts/home";
import type { ReactNode } from "react";
import { baseOptions } from "@/lib/layout.shared";

export default async function Layout({
  params,
  children,
}: {
  params: Promise<{ lang: string }>;
  children: ReactNode;
}) {
  const { lang } = await params;
  const isZh = lang === "zh";
  return (
    <HomeLayout
      {...baseOptions(lang)}
      links={[
        {
          text: isZh ? "文档" : "Documentation",
          url: `/${lang}/docs`,
          active: "nested-url",
        },
        {
          text: isZh ? "多节点 Hub" : "Multi-Node Hub",
          url: `/${lang}/docs/multi-node-hub`,
        },
        {
          text: "Cloudflare Worker",
          url: `/${lang}/docs/cloudflare-worker`,
        },
      ]}
    >
      {children}
    </HomeLayout>
  );
}
