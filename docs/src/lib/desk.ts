/**
 * The hub's design system, so that this site and the hub's own pages are one place: its colours, its
 * drawings and its toys. They live in ../src/ui and are described in DESIGN.md; nothing is copied.
 */
import { TOY_CSS } from "@hub/play-styles";
import { DEVICES, PROPS, TOKENS } from "@hub/styles";

export const DESK_CSS = TOKENS + PROPS + DEVICES + TOY_CSS;

/** The wall, for the browser's own bars. */
export const WALL = { light: "#d3e6f5", dark: "#182b3a" };
