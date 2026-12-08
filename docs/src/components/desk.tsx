"use client";

import { CAT } from "@hub/props";
import { useEffect, useRef, useState } from "react";
import { CeilingLamp } from "@/components/night";
import { Thing } from "@/components/things";
import type { HomeCopy } from "@/lib/home-copy";
import { cat, type Cat, confetti, fly, lively, still, sweep, throwable } from "@/lib/play";

type Machine = "laptop" | "phone" | "server";

interface Step {
  machine: Machine;
  command: string;
  /** What the laptop's screen shows of the answer. */
  out?: string;
  said: "step1" | "step2" | "step3" | "step4";
  took?: string;
}

/** What one message leads to. A made-up example, with commands that would work. */
const STEPS: Step[] = [
  { machine: "laptop", command: "npm test", out: "1 failed, 32 passed", said: "step1" },
  { machine: "laptop", command: "git apply fix.patch && npm test", out: "33 passed", said: "step2", took: "8.2 s" },
  { machine: "phone", command: "screencap -p /sdcard/app.png", said: "step3", took: "0.4 s" },
  { machine: "server", command: "git pull && npm run deploy", said: "step4", took: "12 s" },
];
const DONE = STEPS.length;

/** The app on the phone. It is about cats. */
const APP = `<span class="cat sit">${CAT}</span>`;

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

export function Desk({ t, intro }: { t: HomeCopy; intro: React.ReactNode }) {
  /* How many commands have run, and which one the plane is bringing or has just brought. */
  const [ran, setRan] = useState(0);
  const [now, setNow] = useState(-1);
  const [fresh, setFresh] = useState<Machine>();
  const [playing, setPlaying] = useState(false);

  const room = useRef<HTMLDivElement>(null);
  const chat = useRef<HTMLDivElement>(null);
  const tom = useRef<Cat>(null);
  const run = useRef<AbortController>(null);

  const art = (m: string) => room.current?.querySelector<HTMLElement>(`.spot.${m} > .art`);
  const perch = (m: string) => room.current?.querySelector<HTMLElement>(`.spot.${m} .perch`);

  async function play(from: number, to = DONE) {
    run.current?.abort();
    const mine = new AbortController();
    const { signal } = mine;
    run.current = mine;
    setPlaying(true);
    for (let i = from; i < to; i++) {
      const step = STEPS[i];
      const target = art(step.machine);
      setRan(i);
      setNow(i);
      setFresh(undefined);
      if (target && chat.current) await fly(chat.current, target, !step.took, signal);
      if (signal.aborted) return;
      setRan(i + 1);
      setFresh(step.machine);
      const place = perch(step.machine);
      if (place) tom.current?.goTo(place);
      await wait(i === DONE - 1 ? 1200 : 2600, signal);
      if (signal.aborted) return;
    }
    if (to === DONE && from < DONE && room.current) confetti(room.current, 70);
    setPlaying(false);
  }
  function pause() {
    run.current?.abort();
    setPlaying(false);
  }

  /* The cat, and machines that can be thrown. */
  useEffect(() => {
    const stage = room.current;
    if (!stage) return;
    const perches = () => Array.from(stage.querySelectorAll<HTMLElement>(".perch"));
    const visible = (p: HTMLElement) => p.getClientRects().length > 0;
    const first = [".spot.desktop .perch", ".spot.laptop .perch"]
      .map((s) => stage.querySelector<HTMLElement>(s))
      .find((p) => p && visible(p));
    tom.current = first ? cat(first, perches) : null;
    const off = Array.from(stage.querySelectorAll<HTMLElement>(".spot > .art")).map((n) =>
      throwable(n, () => {
        const other = perches().find((p) => visible(p) && !n.contains(p));
        if (n.querySelector(".cat") && other) tom.current?.goTo(other);
      }),
    );
    return () => {
      tom.current?.remove();
      for (const undo of off) undo();
      sweep();
    };
  }, []);

  /* Machines drop onto the desk once, not each time the reader comes back to this page. */
  useEffect(() => {
    const timer = setTimeout(() => document.documentElement.setAttribute("data-met", ""), 2000);
    return () => clearTimeout(timer);
  }, []);

  /* It plays once by itself, for whoever is looking and has not asked for less motion. */
  const start = useRef(play);
  useEffect(() => {
    start.current = play;
  });
  useEffect(() => {
    const stage = room.current;
    if (!stage || still()) return;
    let timer = 0;
    const seen = new IntersectionObserver(
      ([entry]) => {
        clearTimeout(timer);
        if (!entry.isIntersecting) return;
        timer = window.setTimeout(() => {
          if (!lively(stage) || run.current) return;
          seen.disconnect();
          start.current(0);
        }, 2200);
      },
      { threshold: 0.6 },
    );
    seen.observe(stage);
    return () => {
      clearTimeout(timer);
      seen.disconnect();
      run.current?.abort();
      run.current = null;
    };
  }, []);

  const laptop = STEPS.slice(0, ran).filter((s) => s.machine === "laptop");
  const onPhone = ran > 2;
  const done = ran === DONE;

  return (
    <>
      <section className={`scene hero${playing ? "" : " paused"}`}>
        <CeilingLamp />
        <div className="page-wrap intro">
          {intro}
          <div className="chat" ref={chat}>
            <p className="says">
              <span>{t.you}</span>
              {t.prompt}
            </p>
            <p className={`says gemini${done ? " said" : now >= 0 ? " busy" : ""}`}>
              <span>{t.gemini}</span>
              <span className="text">{t.reply}</span>
            </p>
          </div>
        </div>
        <div className="room" ref={room}>
          <ul className="stand page-wrap">
            <li className="spot laptop">
              <Thing kind="laptop" className={fresh === "laptop" ? "ping" : ""}>
                {laptop.flatMap((s, i) => [
                  <i key={s.command} className={i === laptop.length - 1 ? "now" : ""}>
                    $ {s.command}
                  </i>,
                  <i key={s.out} className={s.took ? "out" : "out bad"}>
                    {s.out}
                  </i>,
                ])}
                <i className="cur">$ </i>
              </Thing>
              <b>{t.laptop}</b>
            </li>
            <li className="spot desktop">
              <Thing kind="monitor">
                <i className="cur">&gt; </i>
              </Thing>
              <b>{t.desktop}</b>
            </li>
            <li className="spot phone">
              <Thing kind="phone" className={fresh === "phone" ? "ping" : ""}>
                {onPhone ? <i className="now">$ screencap</i> : <i className="cur">$ </i>}
                <span className={onPhone ? "app on" : "app"} dangerouslySetInnerHTML={{ __html: APP }} />
              </Thing>
              <b>{t.phone}</b>
            </li>
            <li className="spot server">
              <Thing kind="server" className={fresh === "server" ? "ping" : ""} />
              <b>{t.server}</b>
            </li>
          </ul>
        </div>
      </section>

      <section className="page-wrap steps" aria-labelledby="steps">
        <div className="steps-head">
          <h2 id="steps">{t.steps_title}</h2>
          <button type="button" className="btn" onClick={() => (playing ? pause() : play(done ? 0 : ran))}>
            {playing ? t.pause : done ? t.replay : t.play}
          </button>
        </div>
        <ol>
          {STEPS.map((s, i) => (
            <li key={s.command}>
              <button type="button" aria-current={i === now ? "step" : undefined} onClick={() => play(i, i + 1)}>
                <code>{s.command}</code>
                <span className="where">{t[s.machine]}</span>
                <span className={s.took ? "took" : "took bad"}>{s.took ?? t.failed}</span>
                <span className="said">{t[s.said]}</span>
              </button>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
