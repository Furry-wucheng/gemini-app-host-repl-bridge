---
name: Host REPL
description: The owner's machines, standing on a desk, with a record of what was run on them.
colors:
  wall: "#d3e6f5"
  desk: "#ffffff"
  ink: "#14202b"
  ink-2: "#4d5d6b"
  ink-wall: "#3a5165"
  line: "#dfe7ee"
  edge: "#77858f"
  field: "#eef4f9"
  accent: "#1459b8"
  warn: "#b3400c"
  warn-soft: "#fdeee4"
typography:
  display:
    fontFamily: "system-ui, sans-serif"
    fontSize: "clamp(1.75rem, 1.2rem + 2.2vw, 2.5rem)"
    fontWeight: 600
    lineHeight: 1.2
  title:
    fontFamily: "system-ui, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: "system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
  small:
    fontFamily: "system-ui, sans-serif"
    fontSize: "0.875rem"
  command:
    fontFamily: "ui-monospace, monospace"
    fontSize: "0.93em"
rounded:
  row: "0.5rem"
  field: "0.625rem"
  panel: "1rem"
  control: "1.25rem"
components:
  button:
    backgroundColor: "{colors.field}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0.375rem 1.125rem"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.desk}"
    rounded: "{rounded.control}"
  input:
    backgroundColor: "{colors.desk}"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
---

# Design System: Host REPL

The source of truth is `src/ui/styles.ts`. The tokens above are its light theme; the same names are
redefined there for the dark one. The documentation site in `docs/` is built from the same file.

## Overview

**The desk.** The owner's machines stand on a desk against a pale blue wall: a laptop, a tablet,
a phone, a server, a monitor. Each screen shows the last commands run on that machine; a machine that cannot be
reached has its screen off. Below the desk, on the same white surface, is the record of what was run.

The picture makes the page friendly and quick to recognise. It is never the only carrier of a fact:
every device has its name and its state in words under it, and is a real button.

In the dark theme it is night: the wall and desk go dark, the screens and the lamp stay lit. The pages
follow the system's theme until the reader pulls the ceiling lamp.

The desk is also a little alive. See Play.

The sign-in, consent and message pages are the same desk with one device, whose screen is the page.

## Colors

- **Wall** is the background of scenes, **desk** of everything you read. They meet in a hard
  horizontal line, the edge of the desk. There is no third background.
- **Ink** is text, the primary button, and the selected state. **Ink-2** is secondary text;
  **ink-wall** is the same thing on the wall.
- **Warn** (burnt orange) means something failed or cannot be reached, always with words. Nothing
  else is orange, so a calm page has none. **Warn-soft** is behind a warning.
- **Accent** (blue) is for focus rings, the caret and text selection, not for decoration or buttons.
- There is no green for "fine". Fine is quiet.
- Device, plant and toy colours (`--bezel`, `--screen`, `--leaf`, `--fur`, `--party-1` and so on) are for
  drawings only.
- A theme the reader chose is `data-theme` on `<html>`, written by the server from the `host_repl_theme`
  cookie, so no page flashes the other theme first. Back at the system's theme, the cookie is removed.

## Typography

System fonts: the hub must work on a network with no internet access. Monospace is for commands and
addresses, nothing else. Three sizes do most of the work: 22px titles, 15px body, 14px secondary. One
40px headline per page, which states the situation in a sentence.

## Layout

- One column, 71rem wide at most for text and activity, with gutters of 1rem to 4.5rem. On wider
  viewports the desk expands in steps (84rem at 90rem+, 96rem at 115rem+) so larger fleets use the
  available horizontal room without shrinking drawings into a single cramped row.
- The desk adapts its maximum shelf count to viewport height (2 shelves by default, 3 at 860px+, 4
  at 1180px+; capped at 2 on phones) and never scrolls sideways. Each shelf count has its own minimum
  and maximum drawing scale (`--u`) so machines wrap to the next shelf before becoming tiny.
- When a fleet still exceeds the available shelves, the desk keeps its full shelf budget with a
  cabinet in the last slot instead of collapsing back to one shelf. The machines used last stand on
  the desk; the rest are in the cabinet.
- A lamp and a plant keep a desk with three machines or fewer company.
- Below 48rem a record becomes two lines, the command first. Everything works at 320px.

## Elevation & Depth

Flat. The only shadow is under the hub menu, because it covers content.

## Shapes

Controls are pills. Fields and panels have soft corners. Drawings are flat shapes with no outlines,
gradients or highlights. Records are separated by hairlines, not boxed.

## Components

- **Device.** A toggle button: drawing, name, state. Selecting it filters the list and shows the
  machine's details. The kind of drawing comes from the machine's tags, then its platform. The
  selected one has an ink plate behind its name.
- **Cabinet.** A button that looks like a device. Under it: how many machines are inside, and how many
  of those cannot be reached. It opens the list of all machines between the desk and the record:
  unreachable first, then last used, with a search box. Choosing one closes the list, puts the machine
  on the desk and filters the record.
- **Down line.** With a cabinet, a machine that cannot be reached may be out of sight, so up to three
  are named under the headline with the reason (on a phone, the name alone), each a button.
- **Record.** A `<details>`: time, command, machine, duration. A failure says so in place of the
  duration and gives its reason underneath without a click. Opening it shows the whole command in
  place and the rest of what is known.
- **Event.** Something that happened to the hub, as a sentence in secondary ink. It does not open.
- **Screen.** On single-purpose pages, the device's screen holds the form. On phones and in short
  windows the device goes and the sheet stays.

- **Ceiling lamp.** The theme switch: a toggle button called "Dark theme" that can also be pulled. It
  hangs in a gap of the top bar, clear of the words under it, and is left out if there is no gap.

## Play

`src/ui/play-client.ts` hears one event, "desk", which says which machines have just been used and which
was used last. Without the script the dashboard still works and still says everything.

| What | When | Why it is there |
|---|---|---|
| A paper plane flies into a machine, and crashes if the command failed | A command arrives | Shows where the agent is working |
| Lightning, then a rain cloud | A machine goes down | Shows which one, across the room |
| A rainbow; confetti if it was the last one down | A machine is back | Good news |
| A cat moves to a machine and falls asleep | It is the one used last | It is warm there |
| Night spreads from the bulb | The lamp is pulled | The theme switch |
| The machines fall onto the desk | First visit of the day | A hello |
| A machine can be thrown; the cat can be startled; five clicks on the name | The reader plays | Fun |

The rules:

- **It says nothing that words do not.** A cloud has its "Connection timed out" under it, a crash has its
  record in the list. Toys are hidden from screen readers.
- **It is never in the way.** Nothing on top of the page takes a click, except the cat, and a click on the
  cat selects nothing. A throw needs 8px of movement, so that an unsteady click is still a click.
- **It is never waited for.** The record is in the list at once. Only the line on the small screen waits
  for its plane, 2 seconds at most.
- **It is rare enough to stay fun.** Three planes at a time, a loop at most every 20 seconds, confetti at
  most every 5 minutes, the fall once a day.
- **It can be stopped.** With reduced motion nothing moves: the cloud, the cat and the lamp are simply
  there. Pausing the refresh stops what would go on and on: the rain and the cat's breathing. Nothing
  starts in a hidden tab or out of view.
- **It costs nothing at rest.** What runs all the time animates only `transform` and `opacity` of whole
  elements.

## Documentation site

The site in `docs/` is the same desk. `docs/src/lib/desk.ts` takes the tokens, the devices and the toys from
`src/ui/`, so a change of colour or drawing there changes both; `docs/src/app/theme.css` fits Fumadocs to
them, and `home.css` is the home page.

- **The wall is for finding your way, the desk is for reading.** The sidebar, the bars and the top of each
  page are wall; text is on the desk. The page's title is on the wall with one thing standing on the edge
  of the desk: the same drawing as on the home page's shelves, so a reader knows which guide it is.
- **The home page is a dashboard with a made-up message on it.** Four commands run on three machines, and
  the list below the desk says in words what each one did. Its guides stand on shelves, and the last
  machine on the page is the reader's own, with the install commands on its screen.
- **What you type into a machine is on a screen; what you write in a file is on paper.** Shell blocks are
  dark in both themes, all other code is on `field`. A `bash`, `sh` or `powershell` fence is a shell block.
- Tables are ruled like the record. Notes are on `field`, without a stripe. Search and the menus have a
  shadow, because they cover content.

What plays there, by the rules above:

| What | When |
|---|---|
| The four commands, with planes, a crash, the cat and confetti | Once, when the desk is in view; then Play, Pause and Replay. A command in the list runs alone |
| The machines fall onto the desk | The first time the home page opens in a visit |
| A thing on a shelf stirs | The pointer is on it |
| Night spreads from the bulb | The ceiling lamp is pulled. The small lamp in the bar does the same, and is the one for keyboards and screen readers |
| The cat at the foot of the sidebar jumps | It is clicked. It sleeps otherwise: nothing moves beside text that is being read |
| It rains for a few seconds | There is no such page |

Wording for the home page is in `docs/src/lib/home-copy.ts`, in both languages.

## Do's and Don'ts

- Do keep what the reader is looking at still. A refresh keeps focus, open records and scroll position.
  A machine that comes out of the cabinet takes the place of the one unused longest; the others stay
  put, and nothing changes places under the pointer. The list keeps the order it opened with.
- Do keep the controls quick: under 300ms, and no motion with reduced motion. A new record is tinted for a
  moment. Longer motion belongs to the desk and follows the rules of Play; the list, the menus and the
  other pages do not play.
- Do write in both languages, in `src/ui/messages.ts`: "machine" and "hub", never "node" or "fleet".
- Don't add cards, badges, status dots, statistics tiles, gradients, glows or icons beside headings.
- Don't put a script or an outside asset on the consent page. Its security policy blocks both.
