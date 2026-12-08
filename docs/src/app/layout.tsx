import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { DESK_CSS, WALL } from "@/lib/desk";
import "./global.css";

export const metadata: Metadata = {
  title: {
    default: "Host REPL Bridge",
    template: "%s | Host REPL Bridge",
  },
  description:
    "Host REPL Bridge turns Gemini app from a chat client into an all-purpose coding agent across your local and remote machines.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: WALL.light },
    { media: "(prefers-color-scheme: dark)", color: WALL.dark },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <style dangerouslySetInnerHTML={{ __html: DESK_CSS }} />
      </head>
      <body className="flex flex-col min-h-screen">{children}</body>
    </html>
  );
}
