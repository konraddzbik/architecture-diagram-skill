<p align="center">
  <img src="banner.svg" alt="Interactive Architecture Diagrams – animated nodes with flowing data packets" width="800" />
</p>

<h1 align="center">Interactive Architecture Diagrams</h1>

<p align="center">
  <a href="https://www.mintlify.com/blog/skill-md"><b>Agent Skill</b></a> for Claude Code · Gemini CLI · GitHub Copilot CLI · OpenCode · Cursor<br/>
  Build click-through, animated system architecture diagrams as a single HTML file.<br/>
  No build step. No dependencies. One file you can email, host, or open locally.
</p>

<p align="center">
  <a href="https://konraddzbik.github.io/architecture-diagram-skill/"><b>▶ Open the live gallery</b></a> ·
  <a href="#install"><b>Install</b></a> ·
  <a href="#try-it"><b>Try It</b></a> ·
  <a href="#example-prompts"><b>Examples</b></a> ·
  <a href="skills/architecture-diagram/SKILL.md"><b>Skill Spec</b></a>
</p>

> Build click-through, animated system architecture diagrams as a single HTML file. Drop it into a workshop, design review, or onboarding doc and let people **watch the data flow** instead of reading static boxes-and-arrows.

<p align="center">
  <a href="https://konraddzbik.github.io/architecture-diagram-skill/"><img src="docs/demo.gif" alt="One flow played: the diagram steps through each call, the active wire and its target light up and the side panel shows the payload. Recorded with references/record.js" width="800" /></a><br/>
  <sub><b><a href="https://konraddzbik.github.io/architecture-diagram-skill/">Open the live gallery →</a></b> five real diagrams (RAG, OAuth2, event-driven, CI/CD, multi-agent) you can click through before installing anything.</sub>
</p>

This is an [Agent Skill](https://www.mintlify.com/blog/skill-md) — a folder of instructions any compatible AI coding agent loads on demand. When you ask for an architecture diagram, this skill takes over and produces a self-contained `architecture.html` plus a companion `architecture.md` description. Works with Claude Code, Gemini CLI, GitHub Copilot CLI, OpenCode, Cursor, and any tool supporting the SKILL.md standard.

---

## What you get

Each generated diagram includes:

- **Named flows** — pick a scenario tab (`RAG Query`, `Login`, `Ingest`, …) and watch it play out step by step
- **Animated data packets** glowing along quadratic-curve wires between services
- **Side panel** showing the current step's payload, description, and metadata chips (latency, auth headers, ports)
- **Mode toggles** — switch between `offline/online`, `dev/prod`, `v1/v2` (any keys; colors follow button order) to swap node labels, ports, and payloads in place
- **Drag-and-drop nodes** — reposition any tile by dragging (or Shift+Arrows on a focused node); snaps to grid, wires redraw live, moved nodes saved to localStorage
- **Player controls** — play/pause/step, keyboard shortcuts, visual progress bar, screen-reader announcements
- **Dark/light theme toggle** — follows your OS preference, switch with one click or press `T` (saved in localStorage)
- **Seasonal themes** — Christmas, Halloween and New Year decorations (snow and a garland, bats and a cobweb, fireworks) appear around the diagram in their date windows, never over it; nodes, wires and the panel keep their colors. Press `S` or use the season button to cycle auto → off → Christmas → Halloween → New Year (one press turns off a season you didn't pick), link one with `#season=`, or set `CONFIG.season = "off"` for client deliverables
- **Fullscreen mode** — press `F` to expand the canvas for presentations with the controls, flow tabs and step panel still at hand (below ~1140px wide the panel gives way to a one-line step summary); `Escape` to exit
- **Grounded in your code** — when drawn from a repo, every component and step cites its `file:lines` at a pinned commit (clickable in the side panel); anything the agent only inferred is marked *assumed* (dashed node with a label, dashed wire with a `?` on its step number, and the reason in the side panel), never passed off as fact
- **Shareable views** — the URL tracks flow, mode and step (`#flow=checkout&mode=prod&step=3`, plus `&season=off` to pin the seasonal theme), so you can link a reviewer straight to one step
- **Lint, extract & diff without a browser** — `references/spec.js lint` checks a diagram (rule codes + fix hints, so the agent fixes its own output), `extract` prints it as deterministic JSON, `diff` shows what changed in the architecture between two versions as Markdown for a PR
- **Static copies** — `spec.js export` turns a diagram into Mermaid sequence diagrams (render inline on GitHub, in wikis and PRs) or a `.drawio` file for diagrams.net / Confluence, evidence links included
- **GIF of a flow** — `references/record.js` plays one flow in headless Chrome and writes a GIF for a PR, a README or Slack ([how](#record-a-flow-as-a-gif))
- **Inline in chat** — an optional zero-dependency MCP server opens the diagram interactively inside Claude Desktop, VS Code Copilot, ChatGPT, Goose or Cursor ([setup](#show-it-inline-in-chat-mcp-app))
- **Self-linting** — the page warns in the console about unknown node ids, flows without tabs, and leftover placeholders; `references/screenshot.js` prints the same list and exits non-zero on JavaScript errors (`1`) or lint warnings (`2`)

No build step. No dependencies. One HTML file you can email, host, or open locally.

**What it touches.** The skill writes two files (`architecture.html`, `architecture.md`) and reads only what you point it at. Its Node helpers have no dependencies to install, read only the file they're given and send nothing anywhere: `spec.js` and the MCP server parse a diagram without executing it, `screenshot.js` opens it in headless Chrome for a preview, `record.js` plays one flow there and writes a GIF, and the MCP view runs it in the chat host's sandboxed frame (open only diagrams you trust there, as with any HTML). The generated page makes one request, to Google Fonts (optional), and a Content Security Policy blocks everything else. Changes are in the [CHANGELOG](CHANGELOG.md).

Battle-tested on a public RAG workshop (Eskadra Bielik) and several internal design reviews.

---

## When to use this skill

| Situation | Use this? |
|---|---|
| "Show me how the auth flow works" (interactive, for a workshop) | **Yes** |
| "Design the RAG pipeline before we build it" (planning a new service) | **Yes** |
| "Build an architecture mockup we can iterate on with the team" | **Yes** |
| "Visualize our microservices and how they communicate" | **Yes** |
| "Map out the CI/CD pipeline for onboarding docs" | **Yes** |
| "Show the data flow through our ETL pipeline" | **Yes** |
| "Draw a sequence diagram for this PR" (static, lives in markdown) | No — a Mermaid sequence diagram inline is simpler |
| "I just need a static boxes-and-arrows topology" (no flows/steps) | No — a Mermaid flowchart is enough |

The differentiator is **interactivity + sequenced data flow**. If the value is "click through it and watch what happens," this skill applies.

### Use cases

- **System architecture** — map services, databases, queues, and external APIs; watch requests flow between them step by step
- **Data pipelines & ETL** — show how data moves from ingestion through transformation to storage, with payload previews at each stage
- **Agentic / RAG flows** — visualize LLM chains, tool calls, retrieval-augmented generation, and multi-agent orchestration
- **Microservices communication** — trace requests through API gateways, service mesh, event buses, and worker queues
- **CI/CD pipelines** — walk through build, test, deploy, and rollback stages with environment toggles (staging/prod)
- **Auth & security flows** — OAuth2, SAML, mTLS handshakes, token refresh cycles with the full redirect dance
- **Onboarding diagrams** — give new team members a clickable walkthrough of "how does X actually work here"
- **Design reviews** — present a proposed architecture before building it; iterate on the diagram with stakeholders
- **Workshop materials** — let attendees click through a system at their own pace instead of watching static slides

---

## Install

### Claude Code — Plugin Marketplace (recommended)

```bash
/plugin marketplace add konraddzbik/architecture-diagram-skill
/plugin install architecture-diagram
```

That's it. The skill activates automatically whenever you ask for an architecture diagram, system flow, RAG pipeline, etc.

### Claude Code — manual clone

The skill lives in `skills/architecture-diagram/` inside this repo, so clone to a temp
dir and copy that subfolder into place (Claude Code discovers `SKILL.md` exactly one
level under `skills/` — cloning the whole repo would nest it too deep).

Personal install (available in all your projects):

```bash
git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
cp -r /tmp/arch-skill/skills/architecture-diagram ~/.claude/skills/architecture-diagram
```

Project install (committed to a repo, shared with your team):

```bash
git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
cp -r /tmp/arch-skill/skills/architecture-diagram .claude/skills/architecture-diagram
```

### Gemini CLI (recommended: one command)

```bash
gemini skills install https://github.com/konraddzbik/architecture-diagram-skill
```

This installs to `~/.gemini/skills/` (user-level, all projects). To install for just the current project:

```bash
gemini skills install https://github.com/konraddzbik/architecture-diagram-skill --scope workspace
```

Verify it loaded:

```bash
gemini skills list
```

If you're already in a session, reload without restarting:

```
/skills reload
```

#### Manual install (Gemini CLI)

Personal install — available in all your projects:

```bash
git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
cp -r /tmp/arch-skill/skills/architecture-diagram ~/.gemini/skills/architecture-diagram
```

Project install — committed to a repo, shared with your team:

```bash
git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
cp -r /tmp/arch-skill/skills/architecture-diagram .gemini/skills/architecture-diagram
```

Or use the cross-tool `.agents/skills/` path (works in Gemini CLI, OpenCode, and other compatible tools):

```bash
git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
cp -r /tmp/arch-skill/skills/architecture-diagram .agents/skills/architecture-diagram
```

### GitHub Copilot CLI

Requires [GitHub CLI](https://cli.github.com/) ≥ 2.90.0:

```bash
gh skill install konraddzbik/architecture-diagram-skill architecture-diagram
```

The skill is installed to `.github/skills/` in your current project by default. To install it globally for all projects:

```bash
gh skill install konraddzbik/architecture-diagram-skill architecture-diagram --scope user
```

If you're already in a `copilot` session, reload without restarting:

```
/skills reload
```

#### Manual install (Copilot CLI)

Personal install — available in all your projects:

```bash
git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
cp -r /tmp/arch-skill/skills/architecture-diagram ~/.copilot/skills/architecture-diagram
```

Project install — committed to a repo, shared with your team:

```bash
git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
cp -r /tmp/arch-skill/skills/architecture-diagram .github/skills/architecture-diagram
```

### OpenCode

Project install — committed to a repo, shared with your team:

```bash
git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
cp -r /tmp/arch-skill/skills/architecture-diagram .opencode/skills/architecture-diagram
```

Personal install — available in all your projects:

```bash
git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
cp -r /tmp/arch-skill/skills/architecture-diagram ~/.config/opencode/skills/architecture-diagram
```

Or use the Claude-compatible path (OpenCode reads `.claude/skills/` too):

```bash
git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
cp -r /tmp/arch-skill/skills/architecture-diagram ~/.claude/skills/architecture-diagram
```

The skill activates automatically when you ask for an architecture diagram, system flow, RAG pipeline, etc.

### Claude.ai (web / desktop / mobile)

1. Build a ZIP with the skill folder at its root (`SKILL.md` must sit directly inside `architecture-diagram/`, so GitHub's **Download ZIP** of the whole repo won't work):
   ```bash
   git clone https://github.com/konraddzbik/architecture-diagram-skill /tmp/arch-skill
   cd /tmp/arch-skill/skills && zip -r ~/architecture-diagram.zip architecture-diagram
   ```
2. In Claude, go to **Settings → Capabilities → Skills → Upload skill**
3. Upload `architecture-diagram.zip`
4. Toggle the skill **on** in your skills list

### Show it inline in chat (MCP App)

`skills/architecture-diagram/mcp/server.js` is a small MCP server (Node ≥ 18, no `npm install`) with two tools:

- `show_architecture_diagram { path, flow?, mode?, step? }` opens a diagram as an interactive [MCP App](https://modelcontextprotocol.io/docs/extensions/apps) inside the conversation, optionally on a given step, and gives the model a text summary of its components and flows (the HTML goes only to the view, not into the model's context);
- `lint_architecture_diagram { path }` returns the `spec.js lint` findings, in any MCP client.

It reads only `.html` files (up to 5 MB) inside the allowed folders: those listed in `ARCH_DIAGRAM_ROOTS` (`:`-separated, `;` on Windows), the client's workspace roots when the client shares them (MCP `roots`), and the folder it was started in unless that is `/` or your home folder. Symlinks are resolved first. Claude Desktop starts servers in `/`, so set `ARCH_DIAGRAM_ROOTS` there — in `claude_desktop_config.json`:

```json
{ "mcpServers": { "architecture-diagram": {
    "command": "node",
    "args": ["/abs/path/to/architecture-diagram-skill/skills/architecture-diagram/mcp/server.js"],
    "env": { "ARCH_DIAGRAM_ROOTS": "/abs/path/to/your/projects" } } } }
```

Other clients take the same `command` + `args`. The diagram renders inline in hosts that support MCP Apps — Claude Desktop, VS Code GitHub Copilot, ChatGPT, Goose, Cursor. Claude Code, Gemini CLI and other terminal clients get the text summary and lint tool; open the HTML file in a browser there. (claude.ai custom connectors need a remote HTTP server; this one speaks stdio only.)

### Record a flow as a GIF

`skills/architecture-diagram/references/record.js` plays one flow step by step in headless Chrome and writes a short GIF — for a pull request, a README, a release note or Slack. It needs `puppeteer-core` and Chrome, like `screenshot.js`. **GIF needs nothing else** (there is a built-in encoder); **WebM and MP4 need [ffmpeg](https://ffmpeg.org/)**. GIFs use the built-in encoder (exact colours, smaller files) unless you pass `--encoder=ffmpeg`.

```bash
npm i --prefix /tmp/arch-shot puppeteer-core
NODE_PATH=/tmp/arch-shot/node_modules node skills/architecture-diagram/references/record.js architecture.html --flow=checkout -o checkout.gif
# light theme, also a WebM (needs ffmpeg):
NODE_PATH=/tmp/arch-shot/node_modules node skills/architecture-diagram/references/record.js architecture.html --flow=checkout --theme=light -o checkout.gif -o checkout.webm
```

Defaults: the diagram's start flow in its start mode, dark theme, seasonal theme off, fullscreen layout, 960 px wide, 12 fps, 1.6 s per step, at most 30 s and 8 MB. Exit codes: `0` written, `1` failed, `2` written but the diagram reported warnings, `3` still too large (lower `--fps`, `--width` or `--step-ms`). Every option is listed in [`references/validation.md`](skills/architecture-diagram/references/validation.md). The GIF at the top of this page was made this way, by `scripts/gallery-assets.js`. Ask the agent for "a GIF of the login flow for the PR" and it runs this for you.

---

## Try it

Once installed, just describe what you want. If you don't know where to start, just type:

> Prepare an architecture view of this repository.

Claude will generate an `architecture.html` and `architecture.md` in your working directory. Open the HTML in a browser to see the interactive diagram — or ask Claude to show the results right in the terminal.

The skill triggers on phrases like *architecture diagram*, *system flow*, *RAG flow*, *agentic flow*, *service map*, or the Polish equivalents (*diagram architektury*, *klikany diagram*).

### Example prompts

**OAuth2 login flow**
> Build an interactive architecture diagram for an OAuth2 login flow with PKCE. Show the redirect dance between client, authorization server, and resource API step by step. Include a dev/prod mode toggle.

**RAG pipeline design**
> I'm designing a RAG pipeline with embedding retrieval, a reranker, and an LLM. Show me a click-through diagram I can use in a design review. Toggle between offline (Docker, local Qdrant) and online (Cloud Run, BigQuery) modes.

**Event-driven microservices**
> Visualize an event-driven order system: API gateway → Kafka → three consumers (inventory, billing, notifications). Toggle between synchronous (REST fallback) and asynchronous (Kafka) modes.

**CI/CD pipeline**
> Show our CI/CD pipeline: GitHub push → GitHub Actions → build → test → deploy to staging → approval gate → deploy to prod. Toggle between staging and production environments.

**Data ingestion pipeline**
> Visualize a data pipeline: webhook events → SQS → Lambda → transform → write to Postgres + push to Elasticsearch. Show the happy path and the dead-letter-queue retry flow.

**Multi-agent system**
> Draw an agentic AI system: user query → orchestrator agent → tool-calling agent (search, calculator, code exec) → synthesis agent → response. Show how context flows between agents.

**Microservices with service mesh**
> Map our microservices: mobile app → API gateway → user service, product service, order service. Each talks to its own DB. Show the checkout flow and the search flow with an Istio service mesh.

If you upload an existing `SOLUTION.md`, OpenAPI spec, or README first, the skill will extract services, ports, and operations from it before asking clarifying questions — so the more architecture context you give it, the less it asks.

---

## What's inside

```
architecture-diagram-skill/
├── .claude-plugin/
│   ├── marketplace.json              # Plugin marketplace manifest
│   └── plugin.json                   # Plugin metadata
├── .github/workflows/ci.yml          # Runs scripts/check.js and the headless UI tests on every push / PR
├── scripts/
│   ├── check.js                      # Dependency-free integrity checks (versions, examples, template)
│   └── gallery-assets.js             # Rebuilds the gallery thumbnails and docs/demo.gif (uses record.js)
├── docs/                             # GitHub Pages: the live gallery (docs/gallery/*.html) and the demo GIF
├── tests/
│   ├── spec.test.js, export.test.js  # spec.js lint / extract / diff / export (Node only)
│   ├── mcp.test.js                   # MCP server + its view in a mock host
│   ├── record.test.js                # record.js: options, PNG decoder, GIF encoder, recordings
│   └── ui.test.js                    # Headless-Chrome UI regression tests (puppeteer-core, see tests/README.md)
├── evals/                            # Behavioral evals for `claude plugin eval` (see evals/README.md)
├── skills/
│   └── architecture-diagram/
│       ├── SKILL.md                  # Instructions Claude reads when activated
│       ├── assets/
│       │   ├── template.html         # The drop-in diagram template (CSS + JS + SVG)
│       │   └── css-tokens.css        # Standalone color/typography tokens for restyling
│       ├── examples/
│       │   ├── rag-eskadra-bielik.json   # Real RAG system, 5 flows, offline/online modes
│       │   ├── auth-oauth2.json          # OAuth2 + session flow, dev/prod modes
│       │   ├── event-driven.json         # Kafka fan-out, v1 vs v2 migration modes
│       │   ├── cicd-pipeline.json        # GitHub Actions deploy, staging/prod modes
│       │   └── agentic-tool-calling.json # Multi-agent AI with tool calls
│       ├── mcp/
│       │   ├── server.js             # Optional MCP server: show the diagram inline (MCP Apps) + lint
│       │   └── viewer.html           # The MCP Apps view that hosts the diagram
│       └── references/
│           ├── flow-design-patterns.md   # Layout heuristics, naming, sequencing
│           ├── component-library.md      # Copy-paste node snippets
│           ├── validation.md             # How to check a generated diagram (lint codes, diff, screenshots, console)
│           ├── spec.js                   # Zero-dependency lint / extract / diff / export (Mermaid, draw.io)
│           ├── screenshot.js             # Optional puppeteer-based layout spot-check (prints lint warnings)
│           └── record.js                 # Optional: record one flow as a GIF (WebM/MP4 with ffmpeg)
├── CHANGELOG.md
├── README.md
├── LICENSE
└── .gitignore
```

The HTML template is the heart of the skill — Claude copies it and edits a handful of clearly marked regions (title/header, mode-toggle labels, flow tabs, the `.node` divs, and the `flows` object in JS; the template's top `EDIT THESE THINGS` comment is the authoritative list). Everything else (player, side panel, animations, wire renderer) just works.

---
## Demo

**[Live gallery](https://konraddzbik.github.io/architecture-diagram-skill/)** — open and click through real diagrams in your browser.

Template content:
<img width="1585" height="958" alt="image" src="https://github.com/user-attachments/assets/0677c5b3-8eff-4d79-acef-2a67a757e8a7" />
Dark theme:
<img width="1585" height="958" alt="image" src="https://github.com/user-attachments/assets/4798bfff-89ac-4436-9c11-8a28aa086525" />

---

## Customizing

- **Light or dark theme:** every diagram ships with a built-in toggle (moon/sun icon, or press `T`). The preference is saved in localStorage. To make light the default, ask Claude to add `class="light"` to the `<body>` tag.
- **Rearrange nodes:** drag any node (mouse/pen) or focus it and press Shift+Arrows. Positions snap to a 48px lattice; the nodes you moved are saved to localStorage (keyed per diagram), the rest follow the file. Press `R` to reset to original positions. On touch screens nodes are tap-to-jump so the page keeps scrolling.
- **Fullscreen presentations:** press `F` to expand the canvas full-screen; the mode toggle, flow tabs and the step panel stay on screen (on screens narrower than ~1140px the panel is hidden and a one-line step summary takes its place). Press `Escape` to exit.
- **Seasonal themes:** in their date windows (Halloween 24 Oct–1 Nov, Christmas 1–26 Dec, New Year 27 Dec–2 Jan, viewer's local date) a diagram shows a few decorations around the page. Press `S` or click the season button to cycle auto → off → Christmas → Halloween → New Year (a season the viewer didn't pick, the author's or a link's, turns off with one press); a named choice lasts for the current tab and "off" is remembered (it also wins over a named season the author set). Ask Claude to set `CONFIG.season = "off"` for a formal or client deliverable (the button disappears too; only a link with `#season=…` can still show a season), or to a named season to show it whatever the date. Decorations stay still with reduced motion and are never printed.
- **Keyboard shortcuts off:** click "shortcuts on" under the flow tabs to disable the single-key shortcuts (remembered per browser).
- **Restyle to your brand:** point Claude at `assets/css-tokens.css` and ask it to swap the palette. The tokens are standalone — splice them into the template and you're done.
- **Node roles:** seven color-coded roles are built in — `user`, `orch` (API / Service), `compute`, `embed`, `vector`, `seed` and `ext` (External: Stripe, Twilio, SaaS, hosted IdPs). Roles are color groups; the legend labels say what each color means in your diagram. An eighth role needs a `--c-<role>` variable in both the dark `:root` and `body.light` blocks, a `.node[data-role="<role>"]` rule, an arrowhead (`ahMap` entry + `<marker>`) and a legend item — rarely worth it, since more colors make the legend hard to read.
- **Different output language:** the skill works in English and Polish. Ask in your preferred language and the labels, descriptions, and companion markdown will match.

---

## Keeping a diagram up to date

A diagram is only useful while it matches the code. Keep `architecture.html` and `architecture.md` in the repo next to the code (e.g. `docs/`), and refresh them when the architecture changes:

> Update docs/architecture.html to match the current code. Keep the existing node ids, flow keys and layout, cite evidence at the current commit, mark anything you can't verify as assumed, and add the architecture diff to architecture.md.

The skill reads the old file first, so the same system comes out the same way and the review shows only real changes. `spec.js diff` turns two versions into a Markdown summary (components added/removed/changed, steps per flow), ready for the PR description. `references/validation.md` has a two-line CI step that lints the diagram and posts that diff to the job summary.

---

## Known limits

- The diagram is a **single HTML file** — no live data, no real backend. It's a didactic tool, not a monitoring dashboard.
- Flows are **linear**: no branching (if/else) or parallel steps yet — fork a flow ("cache hit" / "cache miss") or describe the parallelism in the step text.
- Designed for **≤ 12 nodes per diagram**. Beyond that, wire crossings get hard to avoid even with careful layout.
- The skill produces **two artifacts** by default (`.html` and `.md`). If you only want the HTML, say so explicitly.
- **Works offline.** The only network call is to Google Fonts, loaded non-blocking with a system-font fallback — the diagram renders and is fully interactive with no connection. Delete the three font `<link>` tags at the top of the file for a 100% self-contained, air-gapped artifact.
- **Locked down by default.** A Content Security Policy in the file allows only its own inline code and Google Fonts; step descriptions are sanitized to inline formatting. If you hand-edit in an external image or script, extend the CSP `<meta>` first.

---

## Contributing

Found a bug, a layout pattern that doesn't work, or have an example system you'd like added? PRs welcome — especially new entries in `examples/` showing real-world topologies.

When proposing changes to `SKILL.md` itself, please test that the description still triggers on the original phrases (`architecture diagram`, `RAG flow`, etc.) and doesn't over-trigger on static-diagram requests.

---

## License

MIT — see [LICENSE](./LICENSE).

---

## Credits

Built by [@konraddzbik](https://github.com/konraddzbik). Inspired by the design constraints of running real workshops where attendees need to *see* a system, not just read about it.

If you publish a diagram built with this skill, a link back is appreciated but not required.
