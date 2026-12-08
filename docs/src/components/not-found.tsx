"use client";

import { CLOUD } from "@hub/props";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Thing } from "@/components/things";
import { homeCopy } from "@/lib/home-copy";
import { htmlLang } from "@/lib/i18n";

/** In the hub, rain on a dark screen means a machine that cannot be reached. */
export function NotFound() {
  const path = usePathname();
  const [lang, setLang] = useState("en");
  useEffect(() => {
    const zh = /(^|\/)zh(\/|$)/.test(location.pathname) || (!/(^|\/)en(\/|$)/.test(location.pathname) && navigator.language.startsWith("zh"));
    setLang(zh ? "zh" : "en");
    document.documentElement.lang = htmlLang(zh ? "zh" : "en");
  }, [path]);
  const t = homeCopy(lang);

  return (
    <main className="home lost">
      <div className="page-wrap">
        <h1>{t.nf_title}</h1>
        <p className="sub">{t.nf_body}</p>
        <div className="acts">
          <Link className="btn big fill" href={`/${lang}/docs`}>
            {t.nf_docs}
          </Link>
          <Link className="btn big paper" href={`/${lang}`}>
            {t.nf_home}
          </Link>
        </div>
      </div>
      <div className="dev off" aria-hidden="true">
        <Thing kind="laptop" />
        <span dangerouslySetInnerHTML={{ __html: CLOUD }} />
      </div>
    </main>
  );
}
