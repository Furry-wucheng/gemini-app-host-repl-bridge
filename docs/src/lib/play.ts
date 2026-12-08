/**
 * What moves on the desk: the paper plane, the cat, machines that can be thrown. The hub's own script
 * (../src/ui/play-client.ts) is the model, and "Play" in DESIGN.md has the rules both keep.
 *
 * Browser only. Everything here is decoration: the pages say it all in words too.
 */
import { CAT, PLANE } from "@hub/props";

const RISE = "cubic-bezier(.2,.7,.4,1)";
const FALL = "cubic-bezier(.6,0,.8,.4)";

export function still(): boolean {
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Nothing moves for a reader who asked for less motion, nor where nobody can see it. */
export function lively(n: Element): boolean {
  const r = n.getBoundingClientRect();
  return !still() && !document.hidden && r.width > 0 && r.bottom > 0 && r.top < innerHeight;
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (x: number, least: number, most: number) => Math.max(least, Math.min(most, x));
const at = (x: number, y: number) => `translate(${x}px,${y}px) `;
const turn = (deg: number) => `rotate(${deg}deg) `;
const size = (x: number, y: number) => `scale(${x},${y})`;

/** Where something is on the page, not in the window. */
function box(n: Element) {
  const r = n.getBoundingClientRect();
  const x = r.left + scrollX;
  const y = r.top + scrollY;
  return { x, y, w: r.width, h: r.height, cx: x + r.width / 2, cy: y + r.height / 2, r: x + r.width, b: y + r.height };
}

/** The layer on top of the page that the toys move in. It never takes a click. */
function layer(): HTMLElement {
  const there = document.getElementById("fx");
  if (there) return there;
  const n = document.createElement("div");
  n.id = "fx";
  n.setAttribute("aria-hidden", "true");
  return document.body.appendChild(n);
}

/** Nothing that was in the air follows the reader to another page. */
export function sweep() {
  document.getElementById("fx")?.remove();
}

function bit(cls: string): HTMLElement {
  const n = document.createElement("i");
  n.className = cls;
  return layer().appendChild(n);
}

function thenGone(n: Element, animation: Animation) {
  animation.onfinish = () => n.remove();
}

/* ---------- how things bounce ---------- */

function puff(x: number, y: number, n: number, kind: string, wide: number, high: number) {
  for (let i = 0; i < n; i++) {
    const p = bit(`dust ${kind}`);
    const side = i % 2 ? 1 : -1;
    thenGone(
      p,
      p.animate(
        [
          { transform: at(x, y) + size(0.4, 0.4), opacity: 0.95 },
          { transform: at(x + side * rnd(wide * 0.3, wide), y - rnd(2, high)) + size(1.3, 1.3), opacity: 0 },
        ],
        { duration: rnd(380, 680), easing: "cubic-bezier(.1,.8,.3,1)" },
      ),
    );
  }
}

function squash(n: Element, k: number) {
  n.animate(
    [{ transform: size(1 + k, 1 - k) }, { transform: size(1 - k / 2, 1 + k / 2) }, { transform: "none" }],
    { duration: 340, easing: "ease-out" },
  );
}

function shake(n: Element) {
  n.animate(
    [0, -5, 4, -3, 2, 0].map((d) => ({ transform: turn(d) })),
    { duration: 520, easing: "ease-out" },
  );
}

export function confetti(room: Element, n: number) {
  if (!lively(room)) return;
  const r = box(room);
  for (let i = 0; i < n; i++) {
    const c = bit(`scrap p${1 + (i % 5)}`);
    const x = rnd(r.x, r.r);
    const x2 = x + rnd(-40, 40);
    const y = rnd(r.y + r.h * 0.4, r.b - 20);
    const spin = "rotate3d(1,.4,.6,";
    thenGone(
      c,
      c.animate(
        [
          { transform: `${at(x, scrollY - 30)}${spin}0deg)`, opacity: 1 },
          { transform: `${at(x2, y)}${spin}${rnd(500, 1300)}deg)`, opacity: 1, offset: 0.85 },
          { transform: `${at(x2, y)}${spin}1300deg)`, opacity: 0 },
        ],
        { duration: rnd(1500, 2600), delay: rnd(0, 500), fill: "backwards", easing: "cubic-bezier(.3,.3,.6,1)" },
      ),
    );
  }
}

/* ---------- a paper plane brings each command ---------- */

/**
 * Flies a plane from the chat to a machine and resolves when it is there, at once if there is nothing
 * to see. The machine shakes; after a command that failed, the plane crashes.
 */
export function fly(from: Element, art: Element, bad: boolean, signal: AbortSignal): Promise<void> {
  if (!lively(art)) return Promise.resolve();
  const a = box(from);
  const to = box(art.querySelector(".scr, .rack") ?? art);
  const way = to.cx < a.cx ? -1 : 1;
  const x0 = way < 0 ? a.x + 24 : a.r - 24;
  const y0 = a.b - 10;
  const R = innerWidth < 640 ? 22 : 40;
  const mx = (x0 + to.cx) / 2;
  const my = Math.max(y0, Math.min(to.y - 10, y0 + 60));
  const loop = Math.abs(to.cx - x0) > 260;
  const arc = ["A", R, R, 0, 0, way > 0 ? 0 : 1, mx, ""].join(" ");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute(
    "d",
    ["M", x0, y0, "C", x0 + way * 60, y0 - 30, mx - way * 90, my, mx, my].join(" ") +
      (loop ? `${arc}${my - 2 * R}${arc}${my}` : "") +
      ["C", mx + way * 90, my, to.cx - way * 50, to.y - 70, to.cx, to.cy].join(" "),
  );
  const total = line.getTotalLength();
  const ms = loop ? 1300 : 900;

  const holder = document.createElement("div");
  holder.innerHTML = PLANE;
  const plane = layer().appendChild(holder.firstElementChild as SVGElement);
  const start = performance.now();
  let trail = 0;
  let landed = () => {};

  function step(now: number) {
    if (signal.aborted) {
      plane.remove();
      landed();
      return;
    }
    const t = clamp((now - start) / ms, 0, 1);
    const gone = total * (0.45 * t + 0.55 * t * t * (3 - 2 * t));
    const p = line.getPointAtLength(gone);
    const p1 = line.getPointAtLength(gone - 1);
    const p2 = line.getPointAtLength(gone + 1);
    plane.style.transform = `${at(p.x - 23, p.y - 17)}rotate(${Math.atan2(p2.y - p1.y, p2.x - p1.x)}rad) scaleY(${way})`;
    for (; trail < gone; trail += 12) {
      const q = line.getPointAtLength(trail);
      const dot = bit("dot");
      dot.style.transform = at(q.x, q.y);
      thenGone(dot, dot.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 1100, easing: "ease-in" }));
    }
    if (t < 1) {
      requestAnimationFrame(step);
      return;
    }
    shake(art);
    if (bad) crash(plane, to, way, box(art).b - 14);
    else {
      plane.remove();
      puff(to.cx, to.cy, 8, "spark", 70, 60);
    }
    landed();
  }
  requestAnimationFrame(step);
  return new Promise((resolve) => {
    landed = resolve;
  });
}

function crash(plane: SVGElement, to: ReturnType<typeof box>, way: number, floor: number) {
  const x = clamp(to.cx - way * 120, 30, document.documentElement.clientWidth - 30) - 23;
  for (let i = 0; i < 5; i++) setTimeout(() => puff(to.cx + rnd(-14, 14), to.y + 6, 3, "smoke", 20, 80), i * 160);
  plane.style.transform = "";
  plane.animate(
    [
      { transform: at(to.cx - 23, to.cy - 17), easing: RISE },
      { transform: at((to.cx - 23 + x) / 2, to.y - 70) + turn(-way * 380), offset: 0.45, easing: FALL },
      { transform: at(x, floor - 17) + turn(-way * 745), offset: 0.9 },
      { transform: at(x, floor - 12) + turn(-way * 732) + size(1, 0.7) },
    ],
    { duration: 950, fill: "forwards" },
  ).onfinish = () => {
    puff(x + 23, floor, 6, "", 50, 16);
    thenGone(plane, plane.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, delay: 1300, fill: "forwards" }));
  };
}

/* ---------- the cat ---------- */

type Pose = "sit" | "nap" | "fly";

export interface Cat {
  /** Goes to another place to sleep. Places are empty elements that cover what the cat lies on. */
  goTo(perch: HTMLElement): void;
  remove(): void;
}

/** A cat asleep on `perch`. Click it and it wakes; given other places, it leaps to one of them. */
export function cat(perch: HTMLElement, elsewhere: () => HTMLElement[] = () => []): Cat {
  const el = document.createElement("span");
  el.innerHTML = CAT;
  let place = perch;
  let leaping = false;
  let gone = false;
  let napTimer = 0;
  let next: HTMLElement | undefined;

  function pose(name: Pose) {
    el.className = `cat ${name}`;
  }
  function sitOn(where: HTMLElement) {
    place = where;
    el.style.width = "";
    where.appendChild(el);
    clearTimeout(napTimer);
    napTimer = window.setTimeout(() => !leaping && pose("nap"), 5000);
  }
  function arrive(where: HTMLElement) {
    leaping = false;
    if (gone || !where.isConnected) {
      el.remove();
      return;
    }
    pose("sit");
    sitOn(where);
    squash(where.parentElement ?? where, 0.07);
    squash(el, 0.2);
    if (next && next !== where) leap(next);
    next = undefined;
  }
  function leap(where: HTMLElement) {
    if (leaping) {
      next = where;
      return;
    }
    if (where === place && el.isConnected) return;
    if (!lively(where)) {
      pose("sit");
      sitOn(where);
      return;
    }
    const to = box(where);
    const b = box(el);
    const wide = parseFloat(getComputedStyle(where).fontSize) * 8;
    const x0 = b.cx;
    const y0 = b.b - b.h * 0.07;
    const way = to.cx < x0 ? -1 : 1;
    const far = Math.abs(to.cx - x0);
    const top = 2 * (Math.min(y0, to.y) - rnd(50, 90)) - (y0 + to.y) / 2;
    const frames: Keyframe[] = [];
    for (let i = 0; i <= 24; i++) {
      const u = i / 24;
      const v = 1 - u;
      const dy = 2 * v * (top - y0) + 2 * u * (to.y - top);
      frames.push({
        transform:
          at(v * x0 + u * to.cx, v * v * y0 + 2 * u * v * top + u * u * to.y) +
          `scaleX(${way}) ` +
          turn((Math.atan2(dy, Math.max(60, far)) * 35)) +
          at(-wide / 2, -wide * 0.8),
      });
    }
    leaping = true;
    layer().appendChild(el);
    el.style.width = `${wide}px`;
    pose("fly");
    el.animate(frames, { duration: 480 + Math.hypot(far, to.y - y0) * 0.45 }).onfinish = () => arrive(where);
  }
  function startle(e: Event) {
    e.stopPropagation();
    e.preventDefault();
    if (leaping) return;
    const others = elsewhere().filter((p) => p !== place && p.getClientRects().length);
    const to = others[Math.floor(Math.random() * others.length)];
    if (still()) {
      pose("sit");
      sitOn(to ?? place);
      return;
    }
    leaping = true;
    pose("fly");
    el.animate(
      [
        { transform: "none", easing: RISE },
        { transform: at(0, -44) + turn(-20), easing: FALL },
        { transform: "none" },
      ],
      { duration: 460 },
    ).onfinish = () => {
      leaping = false;
      pose("sit");
      if (to) leap(to);
      else sitOn(place);
    };
  }
  let looking = 0;
  function look(e: PointerEvent) {
    if (looking || !el.classList.contains("sit") || !lively(el)) return;
    looking = requestAnimationFrame(() => {
      looking = 0;
      const b = el.getBoundingClientRect();
      const dx = e.clientX - b.left - b.width / 2;
      const dy = e.clientY - b.top;
      const far = Math.hypot(dx, dy) || 1;
      const eyes = el.querySelector<SVGElement>(".look");
      if (eyes) eyes.style.transform = at((dx / far) * 2.4, (dy / far) * 1.4);
    });
  }

  el.addEventListener("pointerdown", (e) => e.stopPropagation());
  el.addEventListener("click", startle);
  addEventListener("pointermove", look);
  pose("nap");
  sitOn(perch);

  return {
    goTo: leap,
    remove() {
      gone = true;
      clearTimeout(napTimer);
      removeEventListener("pointermove", look);
      el.remove();
    },
  };
}

/* ---------- pick a machine up and throw it ---------- */

/** Lets a mouse throw the drawing about. It always comes back to where it stood. */
export function throwable(art: HTMLElement, lifted: () => void): () => void {
  const root = document.documentElement;
  const h = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, flat: 0, vflat: 0, held: false, moving: false };

  function step(last: number) {
    return (now: number) => {
      const dt = clamp((now - last) / 1000, 0.001, 0.032);
      let lean = 0;
      if (h.held) {
        const { x, y } = h;
        const k = 1 - Math.exp(-dt * 24);
        h.x += (h.tx - h.x) * k;
        h.y += (h.ty - h.y) * k;
        h.vx = h.vx * 0.6 + ((h.x - x) / dt) * 0.4;
        h.vy = h.vy * 0.6 + ((h.y - y) / dt) * 0.4;
        lean = clamp(h.vx * 0.03, -32, 32);
      } else {
        h.vy += 3400 * dt;
        h.y += h.vy * dt;
        h.vx += (-h.x * 46 - h.vx * 5) * dt;
        h.x += h.vx * dt;
        if (h.y >= 0) {
          const hit = h.vy;
          h.y = 0;
          h.vy = hit > 160 ? -hit * 0.4 : 0;
          if (hit > 160) {
            h.vflat += hit * 0.0042;
            const b = box(art);
            for (const x of [b.x + 5, b.r - 5]) puff(x, b.b - 4, 5, "", 50, 22);
          }
        }
      }
      h.vflat += (-h.flat * 520 - h.vflat * 16) * dt;
      h.flat += h.vflat * dt;
      art.style.transform = at(h.x, h.y) + turn(lean) + size(1 + h.flat * 0.5, 1 - h.flat);
      const resting = !h.held && h.y === 0 && Math.abs(h.x) < 0.4 && Math.abs(h.vx) < 6 && h.vy === 0 && Math.abs(h.flat) < 0.004;
      if (!resting && art.isConnected) {
        requestAnimationFrame(step(now));
        return;
      }
      Object.assign(h, { x: 0, y: 0, vx: 0, vy: 0, flat: 0, vflat: 0, moving: false });
      art.style.transform = "";
      art.style.zIndex = "";
    };
  }

  function down(e: PointerEvent) {
    if (e.button || e.pointerType !== "mouse" || still()) return;
    const dx = e.pageX - h.x;
    const dy = e.pageY - h.y;
    const over = new AbortController();
    const until = { signal: over.signal };
    Object.assign(h, { held: true, tx: h.x, ty: h.y });
    e.preventDefault();
    addEventListener(
      "pointermove",
      (m) => {
        const x = m.pageX - dx;
        const y = m.pageY - dy;
        if (!h.moving && Math.hypot(x, y) < 8) return;
        h.tx = x;
        h.ty = y > 0 ? y * 0.12 : y;
        if (h.moving) return;
        h.moving = true;
        art.style.zIndex = "5";
        root.classList.add("holding");
        lifted();
        requestAnimationFrame(step(performance.now()));
      },
      until,
    );
    const drop = () => {
      over.abort();
      h.held = false;
      root.classList.remove("holding");
    };
    addEventListener("pointerup", drop, until);
    addEventListener("pointercancel", drop, until);
  }
  art.addEventListener("pointerdown", down);
  return () => art.removeEventListener("pointerdown", down);
}
