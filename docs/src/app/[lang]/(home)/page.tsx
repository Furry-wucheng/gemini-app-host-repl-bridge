import { Cloud, Globe, Lock, Server, Smartphone, Terminal } from "lucide-react";
import Link from "next/link";

const copy = {
  en: {
    badge: "Node.js 22+ · TypeScript ESM · MCP Streamable HTTP",
    title: "Host REPL Bridge",
    subtitle:
      "Give AI assistants an unsandboxed host shell, a persistent Node.js REPL with composable upstream MCP tools, and multi-device fleet orchestration — locally or across your entire network.",
    primaryCta: "Get Started",
    secondaryCta: "Quick Install",
    features: [
      {
        icon: Terminal,
        title: "Unsandboxed Shell & Persistent JS REPL",
        description:
          "Stateful shell sessions, background jobs, and a persistent Node.js vm.Context REPL with interactive login shell env inheritance and Windows PowerShell UTF-8 support.",
        href: "/en/docs/tools",
      },
      {
        icon: Server,
        title: "Upstream MCP Tools in js_eval",
        description:
          "Compose any stdio or Streamable HTTP MCP server inside JavaScript via the global mcp object with lazy connect, disk tool caching, and built-in OAuth 2.1 client.",
        href: "/en/docs/upstream-mcp",
      },
      {
        icon: Lock,
        title: "Built-in OAuth 2.1 Server",
        description:
          "Expose your bridge securely to remote MCP clients with RFC 9728 / 8414 discovery, RFC 7591 Dynamic Client Registration, PKCE S256, and refresh token rotation.",
        href: "/en/docs/oauth-remote",
      },
      {
        icon: Globe,
        title: "Multi-Node Hub & Fleet Dashboard",
        description:
          "Orchestrate macOS, Windows, Linux, and Android devices behind one MCP endpoint via reverse-tunnel agents, HTTP upstreams, and SSH nodes with SIGHUP hot-reload.",
        href: "/en/docs/multi-node-hub",
      },
      {
        icon: Cloud,
        title: "Serverless Cloudflare Worker Hub",
        description:
          "Run a zero-VPS Hub on Cloudflare Workers + SQLite Durable Objects with WebSocket Hibernation for near-zero idle usage.",
        href: "/en/docs/cloudflare-worker",
      },
      {
        icon: Smartphone,
        title: "Zero-Dependency Go & Android Agent",
        description:
          "Connect rooted Android devices via a static Go reverse-tunnel agent packaged as a Magisk / KernelSU / APatch module.",
        href: "/en/docs/android-agent",
      },
    ],
  },
  zh: {
    badge: "Node.js 22+ · TypeScript ESM · MCP Streamable HTTP",
    title: "Host REPL Bridge",
    subtitle:
      "为 AI 助手提供非沙盒的宿主机 Shell、支持组合上游 MCP 工具的持久化 Node.js REPL，以及覆盖本地与跨网络的多设备集群编排能力。",
    primaryCta: "开始阅读",
    secondaryCta: "快速安装",
    features: [
      {
        icon: Terminal,
        title: "非沙盒 Shell 与持久化 JS REPL",
        description:
          "支持有状态 Shell 会话、后台任务管理与持久化 Node.js vm.Context REPL，自动继承交互式登录 Shell 环境变量，并内置 Windows PowerShell UTF-8 支持。",
        href: "/zh/docs/tools",
      },
      {
        icon: Server,
        title: "在 js_eval 中组合上游 MCP 工具",
        description:
          "通过全局 mcp 对象在 JavaScript 中调用任意 stdio 或 Streamable HTTP MCP 服务，支持按需懒连接、磁盘工具缓存与内置 OAuth 2.1 客户端。",
        href: "/zh/docs/upstream-mcp",
      },
      {
        icon: Lock,
        title: "内置 OAuth 2.1 服务端",
        description:
          "支持 RFC 9728 / 8414 自动发现、RFC 7591 动态客户端注册、PKCE S256 与 Refresh Token 轮换，安全暴露给远程 MCP 客户端。",
        href: "/zh/docs/oauth-remote",
      },
      {
        icon: Globe,
        title: "多节点 Hub 与 Fleet 控制面板",
        description:
          "通过反向隧道 Agent、HTTP 上游与免安装 SSH 节点，在单一 MCP 入口下统一编排 macOS、Windows、Linux 与 Android 设备，支持 SIGHUP 热重载。",
        href: "/zh/docs/multi-node-hub",
      },
      {
        icon: Cloud,
        title: "Serverless Cloudflare Worker Hub",
        description:
          "基于 Cloudflare Workers + SQLite Durable Objects 零服务器部署，利用 WebSocket Hibernation 将空闲资源占用降至趋近于零。",
        href: "/zh/docs/cloudflare-worker",
      },
      {
        icon: Smartphone,
        title: "零依赖 Go 与 Android Agent",
        description:
          "通过静态编译的 Go 反向隧道 Agent 及 Magisk / KernelSU / APatch 模块，让已 Root 的 Android 设备直接接入集群。",
        href: "/zh/docs/android-agent",
      },
    ],
  },
} as const;

export default async function HomePage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  const t = lang === "zh" ? copy.zh : copy.en;
  const docsBase = `/${lang}/docs`;

  return (
    <main className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
      <div className="max-w-3xl space-y-6">
        <p className="inline-block rounded-full border border-fd-border bg-fd-secondary px-3 py-1 text-xs font-medium text-fd-secondary-foreground">
          {t.badge}
        </p>
        <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">{t.title}</h1>
        <p className="text-lg text-fd-muted-foreground">{t.subtitle}</p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <Link
            href={docsBase}
            className="rounded-lg bg-fd-primary px-5 py-2.5 text-sm font-medium text-fd-primary-foreground transition hover:opacity-90"
          >
            {t.primaryCta}
          </Link>
          <Link
            href={`${docsBase}/getting-started`}
            className="rounded-lg border border-fd-border px-5 py-2.5 text-sm font-medium text-fd-foreground transition hover:bg-fd-accent"
          >
            {t.secondaryCta}
          </Link>
        </div>
      </div>

      <section className="mt-16 grid w-full max-w-5xl gap-4 text-left sm:grid-cols-2 lg:grid-cols-3">
        {t.features.map((item) => {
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
