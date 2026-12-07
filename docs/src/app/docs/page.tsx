import Link from "next/link";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";

export default function DocsRedirectPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <script
        dangerouslySetInnerHTML={{
          __html: `
            (function () {
              var lang = (navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en";
              window.location.replace("${basePath}/" + lang + "/docs/");
            })();
          `,
        }}
      />
      <noscript>
        <meta httpEquiv="refresh" content={`0;url=${basePath}/en/docs/`} />
      </noscript>
      <p className="text-sm text-fd-muted-foreground">Redirecting to documentation…</p>
      <div className="flex gap-4 text-sm">
        <Link href="/en/docs" className="underline">
          English Docs
        </Link>
        <Link href="/zh/docs" className="underline">
          中文文档
        </Link>
      </div>
    </main>
  );
}
