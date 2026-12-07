# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People who install the bridge themselves so that an AI agent (Gemini, or any MCP client) can work on
their own machines: a laptop, a desktop at home, a rented server, a phone. They are comfortable with a
terminal, but they did not write this software, so a page cannot assume they know its internals.

They do not work in the web pages. They work in the agent's chat and come here for a minute, usually
for one of these reasons:

1. The agent did something, and they want to see exactly what it ran, where, and whether it worked.
2. The agent says a machine is unreachable, and they want to know which one and why.
3. An MCP client asks for access, and they have to decide whether to allow it.

## Product Purpose

One connector gives an agent a shell and a persistent Node.js REPL on every machine its owner chooses.
The web pages exist so the owner stays in charge of that: they show what was run, show which machines
can be reached, and are where access is granted.

Success is that the owner gets the answer in seconds and trusts it.

## Positioning

The agent runs on the owner's real machines, unsandboxed, through a hub the owner hosts. There is no
vendor account and no third party holding the record of what was run.

## Operating Context

- Short visits, on a laptop next to the agent's window or on a phone, at any hour.
- The consent page is reached by redirect from another product, in a popup or a new tab.
- The dashboard refreshes itself every 5 seconds.
- A fleet is typically 1 to 10 machines, and can be a hundred. The activity list holds the last 50
  records, or the last 50 of the machine that is selected.

## Capabilities and Constraints

- Pages: sign-in, dashboard, OAuth consent, OAuth error, and the result page after authorising an
  upstream MCP server.
- The same pages are served by two hosts: the Node.js hub (Hono) and the Cloudflare Worker. Both import
  the templates in `src/ui/`, which must not use Node.js APIs.
- Pages are single HTML responses with inline CSS and JavaScript: no build step for the browser, no
  external request, no web font. The hub must work on a private network with no internet access.
- Machine types: `local`, `agent` (reverse tunnel), `ssh`, `http`.
- Approving a client gives it unsandboxed shell and Node.js access. The pages must say so plainly.
- The dashboard is read-only. It cannot run, stop or undo anything.

## Brand Commitments

- Name: Host REPL.
- The pages are in English and Simplified Chinese, following the browser's language, and in a light and a
  dark theme, following the system. The reader can choose another of either.
- No "Mission Control" or other space, command-centre or fleet-admiral language.
- The pages must not look AI-generated.

## Evidence on Hand

- `nodes.example.json` has example machines. There are no customer quotes, usage figures or logos, and
  none may be invented.

## Product Principles

1. The record comes first. What ran, where, when, and whether it worked is the main content.
2. Say what is wrong and why. A failure or an unreachable machine shows its reason without a click.
3. Quiet when all is well. Normal states take little ink; problems stand out. The desk may play, but
   never at the cost of reading the record or of a click.
4. Granting access is a decision, not a step. The consent page informs before it asks.

## Accessibility & Inclusion

WCAG 2.2 AA. Status is never conveyed by colour alone. Usable by keyboard and at 320 px wide.
