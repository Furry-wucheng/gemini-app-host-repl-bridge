"use client";

import { RootProvider } from "fumadocs-ui/provider/next";
import { type ReactNode, useEffect } from "react";
import { htmlLang, i18nUI } from "@/lib/i18n";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";

export function Provider({
  children,
  lang = "en",
}: {
  children: ReactNode;
  lang?: string;
}) {
  /* The layout that draws <html> does not know the language. */
  useEffect(() => {
    document.documentElement.lang = htmlLang(lang);
  }, [lang]);

  return (
    <RootProvider
      /* The hub's colours look at data-theme, Fumadocs at the class. */
      theme={{ attribute: ["class", "data-theme"] }}
      i18n={i18nUI.provider(lang)}
      search={{
        options: {
          type: "static",
          api: `${basePath}/api/search`,
        },
      }}
    >
      {children}
    </RootProvider>
  );
}
