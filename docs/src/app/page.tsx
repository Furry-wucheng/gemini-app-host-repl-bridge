import Link from "next/link";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";

export default function RootRedirectPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <script
        dangerouslySetInnerHTML={{
          __html: `
            (function () {
              var lang = (navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en";
              window.location.replace("${basePath}/" + lang + "/");
            })();
          `,
        }}
      />
      <noscript>
        <meta httpEquiv="refresh" content={`0;url=${basePath}/en/`} />
      </noscript>
      <p className="text-sm text-fd-muted-foreground">Redirecting…</p>
      <div className="flex gap-4 text-sm">
        <Link href="/en" className="underline">
          English
        </Link>
        <Link href="/zh" className="underline">
          简体中文
        </Link>
      </div>
    </main>
  );
}
