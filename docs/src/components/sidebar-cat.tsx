"use client";

import { useEffect, useRef } from "react";
import { Thing } from "@/components/things";
import { cat } from "@/lib/play";

/** Keeps the reader company at the foot of the sidebar. The cat sleeps until it is clicked. */
export function SidebarCat() {
  const desk = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const perch = desk.current?.querySelector<HTMLElement>(".perch");
    return perch ? cat(perch).remove : undefined;
  }, []);
  return (
    <div className="corner paused" ref={desk}>
      <Thing kind="books" />
      <Thing kind="plant" />
    </div>
  );
}
