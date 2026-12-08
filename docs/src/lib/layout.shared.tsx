import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { NightSwitch } from "@/components/night";

export const REPOSITORY = "https://github.com/SlopCommunistCooperative/gemini-app-host-repl-bridge";

export function baseOptions(locale = "en"): BaseLayoutProps {
  return {
    nav: {
      title: "Host REPL Bridge",
      url: `/${locale}`,
    },
    githubUrl: REPOSITORY,
    slots: { themeSwitch: NightSwitch },
  };
}
