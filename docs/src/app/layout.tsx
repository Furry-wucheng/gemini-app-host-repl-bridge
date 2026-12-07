import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./global.css";

export const metadata: Metadata = {
  title: {
    default: "Host REPL Bridge",
    template: "%s | Host REPL Bridge",
  },
  description:
    "Host REPL Bridge turns Gemini app from a chat client into an all-purpose coding agent across your local and remote machines.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="flex flex-col min-h-screen">{children}</body>
    </html>
  );
}
