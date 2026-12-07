import type { ReactNode } from "react";
import { Provider } from "@/components/provider";
import { i18n } from "@/lib/i18n";

export function generateStaticParams() {
  return i18n.languages.map((lang) => ({ lang }));
}

export default async function LangLayout({
  params,
  children,
}: {
  params: Promise<{ lang: string }>;
  children: ReactNode;
}) {
  const { lang } = await params;
  return <Provider lang={lang}>{children}</Provider>;
}
