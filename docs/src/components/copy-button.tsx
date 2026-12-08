"use client";

import { useCopyButton } from "fumadocs-ui/utils/use-copy-button";

export function CopyButton({ text, copy, copied }: { text: string; copy: string; copied: string }) {
  const [done, onClick] = useCopyButton(() => navigator.clipboard.writeText(text));
  return (
    <button type="button" className="btn fill" aria-live="polite" onClick={onClick}>
      {done ? copied : copy}
    </button>
  );
}
