import { Cloud, Globe, Lock, Server, Smartphone, Terminal } from "lucide-react";
import Link from "next/link";
import { CodingAgentDemo } from "@/components/coding-agent-demo";

const copy = {
  en: {
    title: "Host REPL Bridge",
    subtitle:
      "Host REPL Bridge turns Gemini app from a chat client into an all-purpose coding agent. Gemini runs real shell commands, edits codebases, executes Node.js scripts, and controls your machines.",
    primaryCta: "Read Docs",
    secondaryCta: "Install",
    features: [
      {
        icon: Terminal,
        title: "Host Shell & Node.js REPL",
        description:
          "Gemini runs builds, tests, git commands, background servers, and persistent JavaScript with inline image viewing.",
        href: "/en/docs/tools",
      },
      {
        icon: Server,
        title: "Upstream MCP in JavaScript",
        description:
          "You call external stdio or HTTP MCP servers through the global mcp object inside js_eval.",
        href: "/en/docs/upstream-mcp",
      },
      {
        icon: Lock,
        title: "Remote Access with OAuth 2.1",
        description:
          "The server protects remote MCP connections with password-gated OAuth 2.1 login.",
        href: "/en/docs/oauth-remote",
      },
      {
        icon: Globe,
        title: "Multi-Node Hub & Dashboard",
        description:
          "One MCP endpoint controls macOS, Windows, Linux, SSH, and Android devices.",
        href: "/en/docs/multi-node-hub",
      },
      {
        icon: Cloud,
        title: "Cloudflare Worker Hub",
        description:
          "You host a multi-node Hub on Cloudflare Workers without renting a VPS.",
        href: "/en/docs/cloudflare-worker",
      },
      {
        icon: Smartphone,
        title: "Android Root Agent",
        description:
          "A Magisk, KernelSU, or APatch module connects rooted Android phones to your Hub.",
        href: "/en/docs/android-agent",
      },
    ],
  },
  zh: {
    title: "Host REPL Bridge",
    subtitle:
      "Host REPL Bridge 将 Gemini app 从聊天工具变成全能 Coding Agent。Gemini 在你的真实机器上执行 Shell 命令、修改代码库、运行 Node.js 脚本并控制多台设备。",
    primaryCta: "阅读文档",
    secondaryCta: "开始安装",
    features: [
      {
        icon: Terminal,
        title: "宿主机 Shell 与 Node.js REPL",
        description:
          "Gemini 执行构建、测试、Git 命令、后台服务和持久化 JavaScript，并在单轮调用中查看图片。",
        href: "/zh/docs/tools",
      },
      {
        icon: Server,
        title: "在 JavaScript 中调用上游 MCP",
        description:
          "你通过 js_eval 内的全局 mcp 对象调用外部 stdio 或 HTTP MCP 服务。",
        href: "/zh/docs/upstream-mcp",
      },
      {
        icon: Lock,
        title: "OAuth 2.1 远程访问",
        description:
          "服务端通过带密码验证的 OAuth 2.1 流程保护远程 MCP 连接。",
        href: "/zh/docs/oauth-remote",
      },
      {
        icon: Globe,
        title: "多节点 Hub 与控制面板",
        description:
          "单个 MCP 入口统一控制 macOS、Windows、Linux、SSH 服务器和 Android 设备。",
        href: "/zh/docs/multi-node-hub",
      },
      {
        icon: Cloud,
        title: "Cloudflare Worker Hub",
        description:
          "你在 Cloudflare Workers 上托管多节点 Hub，无需自备 VPS。",
        href: "/zh/docs/cloudflare-worker",
      },
      {
        icon: Smartphone,
        title: "Android Root Agent",
        description:
          "Magisk、KernelSU 或 APatch 模块将已 Root 的 Android 手机接入你的 Hub。",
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

      <CodingAgentDemo lang={lang} />

      <section className="mt-12 grid w-full max-w-5xl gap-4 text-left sm:grid-cols-2 lg:grid-cols-3">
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
