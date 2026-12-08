import defaultMdxComponents from "fumadocs-ui/mdx";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/page";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CeilingLamp } from "@/components/night";
import { type Kind, Thing } from "@/components/things";
import { source } from "@/lib/source";

interface PageProps {
  params: Promise<{ lang: string; slug?: string[] }>;
}

/** What stands on the desk at the top of a page: the same drawing as on the home page's shelves. */
const STANDS: Record<string, Kind> = {
  tools: "laptop",
  "getting-started": "laptop",
  "upstream-mcp": "toolbox",
  "oauth-remote": "consent",
  "multi-node-hub": "cabinet",
  "cloudflare-worker": "globe",
  "android-agent": "phone",
  configuration: "books",
};

export default async function Page(props: PageProps) {
  const params = await props.params;
  const page = source.getPage(params.slug, params.lang);
  if (!page) notFound();

  const MDX = page.data.body;

  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <header className="band">
        <CeilingLamp />
        <div className="title">
          <DocsTitle>{page.data.title}</DocsTitle>
          <DocsDescription>{page.data.description}</DocsDescription>
        </div>
        <Thing kind={STANDS[params.slug?.[0] ?? ""] ?? "plant"} />
      </header>
      <DocsBody>
        <MDX components={{ ...defaultMdxComponents }} />
      </DocsBody>
    </DocsPage>
  );
}

export async function generateStaticParams() {
  return source.generateParams("slug", "lang");
}

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug, params.lang);
  if (!page) notFound();

  return {
    title: page.data.title,
    description: page.data.description,
  };
}
