import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: "Host REPL Bridge",
    },
    githubUrl: "https://github.com/SlopCommunistCooperative/gemini-app-host-repl-bridge",
    links: [
      {
        text: "Documentation",
        url: "/docs",
        active: "nested-url",
      },
      {
        text: "Multi-Node Hub",
        url: "/docs/multi-node-hub",
      },
      {
        text: "Cloudflare Worker",
        url: "/docs/cloudflare-worker",
      },
    ],
  };
}
