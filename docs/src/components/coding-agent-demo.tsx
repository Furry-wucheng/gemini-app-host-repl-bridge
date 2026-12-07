"use client";

import {
  CheckCircle2,
  GitPullRequest,
  Image as ImageIcon,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Terminal,
} from "lucide-react";
import { useEffect, useState } from "react";

type Locale = "en" | "zh";

interface StepConfig {
  id: string;
  label: string;
  tool: string;
  node: string;
  summary: string;
  code: string;
  output: string[];
  showImageCard?: boolean;
  showPrBadge?: boolean;
}

const demoCopy: Record<
  Locale,
  {
    windowTitle: string;
    hostTitle: string;
    userLabel: string;
    userPrompt: string;
    assistantLabel: string;
    assistantDone: string;
    pause: string;
    play: string;
    replay: string;
    imageCaption: string;
    prCaption: string;
    steps: StepConfig[];
  }
> = {
  en: {
    windowTitle: "Gemini App",
    hostTitle: "Your Mac · Host REPL Bridge",
    userLabel: "You",
    userPrompt: "Fix the failing test, verify the screenshot, and open a PR.",
    assistantLabel: "Gemini",
    assistantDone: "Gemini fixed the test, verified the screenshot, and opened PR #19.",
    pause: "Pause",
    play: "Play",
    replay: "Replay",
    imageCaption: "Inline image returned by emitImage()",
    prCaption: "PR #19 · Ready to merge",
    steps: [
      {
        id: "test",
        label: "1. Run Tests",
        tool: "shell_exec",
        node: "mac",
        summary: "Gemini runs the local test suite on your machine.",
        code: "npm test",
        output: [
          "RUN v3.2.7 /workspace/app",
          "✓ test/oauth-server.test.ts (3)",
          "✗ test/js-repl-image.test.ts — expected 2 blocks, got 1",
        ],
      },
      {
        id: "fix",
        label: "2. Edit & Verify",
        tool: "js_eval",
        node: "mac",
        summary: "Gemini patches the file in Node.js and re-runs the tests.",
        code: 'patch("src/mcp/server.ts", ...); // +12 -2',
        output: [
          "✓ src/mcp/server.ts updated",
          "✓ npm test -> 9 files, 33 passed (33)",
          "✓ tsc --noEmit -> 0 errors",
        ],
      },
      {
        id: "image",
        label: "3. MCP & Image",
        tool: "js_eval",
        node: "mac",
        summary: "Gemini calls an upstream MCP tool and inspects the image in one turn.",
        code: 'const r = await mcp.cua.screenshot(); emitImage(r.images[0]);',
        output: [
          "saved -> ~/.local/share/host-repl-mcp/tmp/images/shot.png",
          "emitImage() -> attached image/png (48 KB)",
        ],
        showImageCard: true,
      },
      {
        id: "pr",
        label: "4. Push & PR",
        tool: "shell_exec",
        node: "mac",
        summary: "Gemini commits the fix, pushes the branch, and creates the PR.",
        code: "git push -u origin fix/image-blocks && gh pr create",
        output: [
          "Branch fix/image-blocks pushed to origin",
          "https://github.com/org/repo/pull/19",
        ],
        showPrBadge: true,
      },
    ],
  },
  zh: {
    windowTitle: "Gemini App",
    hostTitle: "你的 Mac · Host REPL Bridge",
    userLabel: "你",
    userPrompt: "修复失败的测试，检查截图，并创建一个 PR。",
    assistantLabel: "Gemini",
    assistantDone: "Gemini 已修复测试、检查截图并创建 PR #19。",
    pause: "暂停",
    play: "播放",
    replay: "重播",
    imageCaption: "emitImage() 单轮返回的内联截图",
    prCaption: "PR #19 · 可合并",
    steps: [
      {
        id: "test",
        label: "1. 运行测试",
        tool: "shell_exec",
        node: "mac",
        summary: "Gemini 在你的本机上运行本地测试套件。",
        code: "npm test",
        output: [
          "RUN v3.2.7 /workspace/app",
          "✓ test/oauth-server.test.ts (3)",
          "✗ test/js-repl-image.test.ts — expected 2 blocks, got 1",
        ],
      },
      {
        id: "fix",
        label: "2. 修改并验证",
        tool: "js_eval",
        node: "mac",
        summary: "Gemini 在 Node.js 中修改源码并重新运行测试。",
        code: 'patch("src/mcp/server.ts", ...); // +12 -2',
        output: [
          "✓ src/mcp/server.ts 已更新",
          "✓ npm test -> 9 files, 33 passed (33)",
          "✓ tsc --noEmit -> 0 errors",
        ],
      },
      {
        id: "image",
        label: "3. MCP 与看图",
        tool: "js_eval",
        node: "mac",
        summary: "Gemini 调用上游 MCP 工具并在同一轮中查看图片。",
        code: 'const r = await mcp.cua.screenshot(); emitImage(r.images[0]);',
        output: [
          "saved -> ~/.local/share/host-repl-mcp/tmp/images/shot.png",
          "emitImage() -> attached image/png (48 KB)",
        ],
        showImageCard: true,
      },
      {
        id: "pr",
        label: "4. 推送并提 PR",
        tool: "shell_exec",
        node: "mac",
        summary: "Gemini 提交改动、推送分支并创建 PR。",
        code: "git push -u origin fix/image-blocks && gh pr create",
        output: [
          "Branch fix/image-blocks pushed to origin",
          "https://github.com/org/repo/pull/19",
        ],
        showPrBadge: true,
      },
    ],
  },
};

const STEP_DURATION_MS = 3200;

export function CodingAgentDemo({ lang }: { lang: string }) {
  const locale: Locale = lang === "zh" ? "zh" : "en";
  const t = demoCopy[locale];
  const [activeIndex, setActiveIndex] = useState(0);
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % t.steps.length);
    }, STEP_DURATION_MS);
    return () => clearInterval(timer);
  }, [playing, t.steps.length]);

  const currentStep = t.steps[activeIndex] ?? t.steps[0];
  const isFinalStep = activeIndex === t.steps.length - 1;

  return (
    <section className="mt-10 w-full max-w-5xl text-left">
      <div className="overflow-hidden rounded-2xl border border-fd-border bg-fd-card shadow-sm">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-fd-border bg-fd-secondary/50 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <span className="size-2.5 rounded-full bg-red-400/80" />
            <span className="size-2.5 rounded-full bg-amber-400/80" />
            <span className="size-2.5 rounded-full bg-emerald-400/80" />
            <span className="ml-2 text-xs font-medium text-fd-muted-foreground">
              {t.windowTitle} → {t.hostTitle}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              className="inline-flex items-center gap-1 rounded-md border border-fd-border bg-fd-background px-2.5 py-1 text-xs font-medium text-fd-foreground transition hover:bg-fd-accent"
            >
              {playing ? <Pause className="size-3" /> : <Play className="size-3" />}
              {playing ? t.pause : t.play}
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveIndex(0);
                setPlaying(true);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-fd-border bg-fd-background px-2.5 py-1 text-xs font-medium text-fd-foreground transition hover:bg-fd-accent"
            >
              <RotateCcw className="size-3" />
              {t.replay}
            </button>
          </div>
        </div>

        {/* Step selector pills */}
        <div className="grid grid-cols-2 border-b border-fd-border bg-fd-background/60 sm:grid-cols-4">
          {t.steps.map((step, idx) => {
            const isActive = idx === activeIndex;
            const isDone = idx < activeIndex;
            return (
              <button
                key={step.id}
                type="button"
                onClick={() => {
                  setActiveIndex(idx);
                  setPlaying(false);
                }}
                className={`relative flex items-center gap-2 px-3.5 py-2.5 text-left text-xs font-medium transition ${
                  isActive
                    ? "bg-fd-accent/60 text-fd-foreground"
                    : "text-fd-muted-foreground hover:bg-fd-accent/30 hover:text-fd-foreground"
                }`}
              >
                {isDone ? (
                  <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
                ) : isActive ? (
                  <Loader2 className="size-3.5 shrink-0 animate-spin text-fd-primary" />
                ) : (
                  <span className="size-3.5 shrink-0 rounded-full border border-fd-border" />
                )}
                <span className="truncate">{step.label}</span>
                {isActive && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-fd-primary" />
                )}
              </button>
            );
          })}
        </div>

        {/* Main dual-pane body */}
        <div className="grid divide-y divide-fd-border md:grid-cols-2 md:divide-x md:divide-y-0">
          {/* Left pane: Gemini chat & tool timeline */}
          <div className="flex flex-col justify-between gap-4 p-5">
            <div className="space-y-3">
              <div className="rounded-xl border border-fd-border bg-fd-secondary/50 p-3">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-fd-muted-foreground">
                  {t.userLabel}
                </div>
                <p className="text-sm text-fd-foreground">{t.userPrompt}</p>
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-fd-muted-foreground">
                  <Sparkles className="size-3.5 text-fd-primary" />
                  {t.assistantLabel}
                </div>

                {t.steps.map((step, idx) => {
                  const visible = idx <= activeIndex;
                  const isCurrent = idx === activeIndex;
                  return (
                    <div
                      key={step.id}
                      className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 text-xs transition-all duration-300 ${
                        !visible
                          ? "border-transparent opacity-30"
                          : isCurrent
                            ? "border-fd-primary/50 bg-fd-primary/5 opacity-100"
                            : "border-fd-border bg-fd-background/50 opacity-90"
                      }`}
                    >
                      {idx < activeIndex || (isFinalStep && isCurrent) ? (
                        <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                      ) : isCurrent ? (
                        <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-fd-primary" />
                      ) : (
                        <span className="mt-1 size-2 shrink-0 rounded-full bg-fd-border" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <code className="rounded bg-fd-secondary px-1.5 py-0.5 font-mono text-[11px] text-fd-foreground">
                            {step.tool}
                          </code>
                          <span className="text-[11px] text-fd-muted-foreground">
                            @{step.node}
                          </span>
                        </div>
                        <p className="mt-1 text-fd-muted-foreground">{step.summary}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {isFinalStep && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                {t.assistantDone}
              </div>
            )}
          </div>

          {/* Right pane: Live host terminal & inline visual output */}
          <div className="flex flex-col justify-between bg-zinc-950 p-5 font-mono text-xs text-zinc-100">
            <div className="space-y-3">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <Terminal className="size-3.5 text-emerald-400" />
                  {currentStep.tool} · node:{currentStep.node}
                </span>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                  127.0.0.1:18766
                </span>
              </div>

              <div className="rounded-lg border border-zinc-800 bg-zinc-900/90 p-3">
                <div className="flex items-center gap-2 text-emerald-400">
                  <span>$</span>
                  <span className="break-all text-zinc-100">{currentStep.code}</span>
                  <span className="inline-block h-3.5 w-1.5 animate-pulse bg-emerald-400" />
                </div>
              </div>

              <div className="space-y-1.5 pl-1">
                {currentStep.output.map((line) => {
                  const isErr = line.startsWith("✗");
                  const isOk = line.startsWith("✓") || line.startsWith("https://");
                  return (
                    <div
                      key={line}
                      className={`break-all ${
                        isErr
                          ? "text-rose-400"
                          : isOk
                            ? "text-emerald-400"
                            : "text-zinc-300"
                      }`}
                    >
                      {line}
                    </div>
                  );
                })}
              </div>

              {currentStep.showImageCard && (
                <div className="mt-3 rounded-lg border border-zinc-800 bg-zinc-900 p-3">
                  <div className="mb-2 flex items-center gap-1.5 text-[11px] text-sky-400">
                    <ImageIcon className="size-3.5" />
                    {t.imageCaption}
                  </div>
                  <svg
                    viewBox="0 0 320 96"
                    className="h-24 w-full rounded border border-zinc-800 bg-zinc-950"
                    role="img"
                    aria-label={t.imageCaption}
                  >
                    <rect x="12" y="12" width="120" height="10" rx="3" fill="#3f3f46" />
                    <rect x="12" y="30" width="296" height="1" fill="#27272a" />
                    <rect x="16" y="42" width="60" height="40" rx="4" fill="#18181b" stroke="#27272a" />
                    <rect x="26" y="64" width="10" height="12" rx="1" fill="#38bdf8" />
                    <rect x="40" y="54" width="10" height="22" rx="1" fill="#34d399" />
                    <rect x="54" y="48" width="10" height="28" rx="1" fill="#a78bfa" />
                    <rect x="88" y="42" width="216" height="14" rx="3" fill="#18181b" stroke="#27272a" />
                    <rect x="96" y="47" width="90" height="4" rx="2" fill="#34d399" />
                    <rect x="88" y="64" width="216" height="18" rx="3" fill="#18181b" stroke="#27272a" />
                    <rect x="96" y="71" width="150" height="4" rx="2" fill="#71717a" />
                  </svg>
                </div>
              )}

              {currentStep.showPrBadge && (
                <div className="mt-3 inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs text-emerald-300">
                  <GitPullRequest className="size-4" />
                  <span>{t.prCaption}</span>
                </div>
              )}
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-zinc-800 pt-2.5 text-[11px] text-zinc-500">
              <span>Host REPL Bridge</span>
              <span>
                {activeIndex + 1} / {t.steps.length}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
