import type { ReactNode } from "react";
import { Provider } from "@/components/provider";
import { htmlLang, i18n } from "@/lib/i18n";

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
  return (
    <Provider lang={lang}>
      {/* Right from the start, and without scripts too: <html> itself always arrives marked as English. */}
      <div className="contents" lang={htmlLang(lang)}>
        {children}
      </div>
    </Provider>
  );
}
