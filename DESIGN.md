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
redefined there for the dark one.

## Overview

**The desk.** The owner's machines stand on a desk against a pale blue wall: a laptop, a phone, a
server, a monitor. Each screen shows the last commands run on that machine; a machine that cannot be
reached has its screen off. Below the desk, on the same white surface, is the record of what was run.

The picture makes the page friendly and quick to recognise. It is never the only carrier of a fact:
every device has its name and its state in words under it, and is a real button.

In the dark theme it is night: the wall and desk go dark, the screens and the lamp stay lit.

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
- Device and plant colours (`--bezel`, `--screen`, `--rack`, `--leaf` and so on) are for drawings only.

## Typography

System fonts: the hub must work on a network with no internet access. Monospace is for commands and
addresses, nothing else. Three sizes do most of the work: 22px titles, 15px body, 14px secondary. One
40px headline per page, which states the situation in a sentence.

## Layout

- One column, 71rem wide at most, with gutters of 1rem to 4.5rem.
- The desk is an index and the activity list is the content, so the desk takes two shelves at most and
  never scrolls sideways. The script scales the drawings (`--u`) to take as few as possible.
- Machines that need more than two shelves get one (two on a phone), with a cabinet at its end. The
  machines used last stand on the desk; the rest are in the cabinet. How many fit depends on the width,
  not on a fixed number: on a 1280px window the cabinet appears at the fifteenth machine.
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

## Do's and Don'ts

- Do keep what the reader is looking at still. A refresh keeps focus, open records and scroll position.
  A machine that comes out of the cabinet takes the place of the one unused longest; the others stay
  put, and nothing changes places under the pointer. The list keeps the order it opened with.
- Do move things only to show that something happened: a new command types itself onto its screen and
  its record is tinted for a moment. Under 300ms otherwise, and never with reduced motion.
- Do write in both languages, in `src/ui/messages.ts`: "machine" and "hub", never "node" or "fleet".
- Don't add cards, badges, status dots, statistics tiles, gradients, glows or icons beside headings.
- Don't put a script or an outside asset on the consent page. Its security policy blocks both.
