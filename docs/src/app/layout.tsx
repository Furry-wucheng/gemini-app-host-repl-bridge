import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Provider } from "@/components/provider";
import "./global.css";

export const metadata: Metadata = {
  title: {
    default: "Host REPL Bridge",
    template: "%s | Host REPL Bridge",
  },
  description:
    "Cross-platform MCP bridge for unsandboxed host shell, persistent Node.js REPL with upstream MCP tools, OAuth 2.1, and multi-node Hub orchestration.",
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="flex flex-col min-h-screen">
        <Provider>{children}</Provider>
      </body>
    </html>
  );
}
