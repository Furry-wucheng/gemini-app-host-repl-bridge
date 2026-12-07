import { Cloud, Globe, Lock, Server, Smartphone, Terminal } from "lucide-react";
import Link from "next/link";

const features = [
  {
    icon: Terminal,
    title: "Unsandboxed Shell & Persistent JS REPL",
    description:
      "Stateful shell sessions, background jobs, and a persistent Node.js vm.Context REPL with interactive login shell env inheritance and Windows PowerShell UTF-8 support.",
    href: "/docs/tools",
  },
  {
    icon: Server,
    title: "Upstream MCP Tools in js_eval",
    description:
      "Compose any stdio or Streamable HTTP MCP server inside JavaScript via the global mcp object with lazy connect, disk tool caching, and built-in OAuth 2.1 client.",
    href: "/docs/upstream-mcp",
  },
  {
    icon: Lock,
    title: "Built-in OAuth 2.1 Server",
    description:
      "Expose your bridge securely to remote MCP clients with RFC 9728 / 8414 discovery, RFC 7591 Dynamic Client Registration, PKCE S256, and refresh token rotation.",
    href: "/docs/oauth-remote",
  },
  {
    icon: Globe,
    title: "Multi-Node Hub & Fleet Dashboard",
    description:
      "Orchestrate macOS, Windows, Linux, and Android devices behind one MCP endpoint via reverse-tunnel agents, HTTP upstreams, and SSH nodes with SIGHUP hot-reload.",
    href: "/docs/multi-node-hub",
  },
  {
    icon: Cloud,
    title: "Serverless Cloudflare Worker Hub",
    description:
      "Run a zero-VPS Hub on Cloudflare Workers + SQLite Durable Objects with WebSocket Hibernation for near-zero idle usage.",
    href: "/docs/cloudflare-worker",
  },
  {
    icon: Smartphone,
    title: "Zero-Dependency Go & Android Agent",
    description:
      "Connect rooted Android devices via a static Go reverse-tunnel agent packaged as a Magisk / KernelSU / APatch module.",
    href: "/docs/android-agent",
  },
];

export default function HomePage() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
      <div className="max-w-3xl space-y-6">
        <p className="inline-block rounded-full border border-fd-border bg-fd-secondary px-3 py-1 text-xs font-medium text-fd-secondary-foreground">
          Node.js 22+ · TypeScript ESM · MCP Streamable HTTP
        </p>
        <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
          Host REPL Bridge
        </h1>
        <p className="text-lg text-fd-muted-foreground">
          Give AI assistants an unsandboxed host shell, a persistent Node.js REPL with composable
          upstream MCP tools, and multi-device fleet orchestration — locally or across your entire
          network.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <Link
            href="/docs"
            className="rounded-lg bg-fd-primary px-5 py-2.5 text-sm font-medium text-fd-primary-foreground transition hover:opacity-90"
          >
            Get Started
          </Link>
          <Link
            href="/docs/getting-started"
            className="rounded-lg border border-fd-border px-5 py-2.5 text-sm font-medium text-fd-foreground transition hover:bg-fd-accent"
          >
            Quick Install
          </Link>
        </div>
      </div>

      <section className="mt-16 grid w-full max-w-5xl gap-4 text-left sm:grid-cols-2 lg:grid-cols-3">
        {features.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.title}
              href={item.href}
              className="group rounded-xl border border-fd-border bg-fd-card p-5 transition hover:border-fd-primary/50 hover:bg-fd-accent/40"
            >
              <Icon className="mb-3 size-5 text-fd-primary" />
              <h2 className="mb-1.5 text-base font-semibold text-fd-card-foreground">
                {item.title}
              </h2>
              <p className="text-sm text-fd-muted-foreground">{item.description}</p>
            </Link>
          );
        })}
      </section>
    </main>
  );
}
