import { LAMP, PLANT } from "@hub/props";
import type { Metadata } from "next";
import Link from "next/link";
import { CopyButton } from "@/components/copy-button";
import { Desk } from "@/components/desk";
import { type Kind, Thing } from "@/components/things";
import { type HomeCopy, homeCopy } from "@/lib/home-copy";
import { REPOSITORY } from "@/lib/layout.shared";

const GUIDES: { page: string; kind: Kind; name: keyof HomeCopy; about: keyof HomeCopy; screen?: string[] }[] = [
  { page: "tools", kind: "laptop", name: "g_tools", about: "g_tools_d", screen: ["$ npm run build", "$ npm test", "> await page.title()"] },
  { page: "upstream-mcp", kind: "toolbox", name: "g_mcp", about: "g_mcp_d" },
  { page: "oauth-remote", kind: "consent", name: "g_oauth", about: "g_oauth_d" },
  { page: "multi-node-hub", kind: "cabinet", name: "g_hub", about: "g_hub_d" },
  { page: "cloudflare-worker", kind: "globe", name: "g_worker", about: "g_worker_d" },
  { page: "android-agent", kind: "phone", name: "g_android", about: "g_android_d", screen: ["$ su", "# id"] },
];

const INSTALL = `git clone ${REPOSITORY}.git
cd gemini-app-host-repl-bridge
bash scripts/install.sh`;

interface PageProps {
  params: Promise<{ lang: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { lang } = await params;
  return { description: homeCopy(lang).sub };
}

export default async function HomePage({ params }: PageProps) {
  const { lang } = await params;
  const t = homeCopy(lang);
  const docs = `/${lang}/docs`;

  return (
    <div className="home">
      <Desk
        t={t}
        intro={
          <div>
            <h1>{t.h1}</h1>
            <p className="sub">{t.sub}</p>
            <div className="acts">
              <Link className="btn big fill" href={`${docs}/getting-started`}>
                {t.cta_install}
              </Link>
              <Link className="btn big paper" href={docs}>
                {t.cta_docs}
              </Link>
            </div>
          </div>
        }
      />

      <section className="guides" aria-labelledby="guides">
        <div className="page-wrap">
          <h2 id="guides">{t.guides_title}</h2>
          <ul className="shelves">
            {GUIDES.map(({ page, kind, name, about, screen }) => (
              <li key={page}>
                <Link href={`${docs}/${page}`}>
                  <Thing kind={kind}>
                    {screen?.map((line, i) => (
                      <i key={line} className={i === screen.length - 1 ? "now" : ""}>
                        {line}
                      </i>
                    ))}
                  </Thing>
                  <span className="tag">
                    <b>{t[name]}</b>
                    <span>{t[about]}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="yours" aria-labelledby="install">
        <div className="solo">
          <div className="scr">
            <div className="sheet">
              <h2 id="install">{t.install_title}</h2>
              <pre className="cmds">
                <code>{INSTALL}</code>
              </pre>
              <div className="foot">
                <CopyButton text={INSTALL} copy={t.copy} copied={t.copied} />
                <p className="note">{t.install_note}</p>
              </div>
            </div>
          </div>
          <div className="base" />
          <span dangerouslySetInnerHTML={{ __html: LAMP + PLANT }} />
        </div>
        <footer className="floor">
          <Link href={`${docs}/getting-started`}>{t.install_more}</Link>
          <a href={REPOSITORY}>GitHub</a>
        </footer>
      </section>
    </div>
  );
}
