---
name: architecture-diagram
version: 1.8.0
description: "Build interactive, click-through architecture diagrams for software systems — a self-contained single HTML file with animated step-by-step flows, mode toggles (dev/prod, offline/online, v1/v2), dark/light theme, and a side panel with payload details, plus a companion markdown description. Use when the user wants to visualize or design a system: architecture diagram, service map, data flow, RAG/agentic flow, microservices topology, integration diagram, CI/CD or data/ETL pipeline, multi-agent system, or onboarding diagram — or to design a new service's flows before building. Natural-language triggers: 'I'm building X, what should the flow look like', 'pokaż jak działa system', 'diagram architektury', 'wizualizacja systemu', 'klikany diagram'. Do NOT use for static diagrams that belong inline (Mermaid/PlantUML), slide decks, or printable/PDF handouts — this produces interactive HTML for browser consumption."
license: MIT
---

# Interactive Architecture Diagrams

Build single-file, drop-in HTML pages that let workshop attendees, clients, or new team members **click through how a system works** — step by step, with animated data packets flowing between nodes, payload details on a side panel, and toggleable modes (offline/online, dev/prod, v1/v2). The aesthetic is dark and didactic-first: bounded nodes, gentle quadratic wires, packets that glow only on the active step — no rainbow gradients. Rebrand via the CSS tokens in `assets/css-tokens.css`.

---

## When to reach for this skill

| Situation | Use this skill? |
|---|---|
| "Show me how the auth flow works" (interactive, for a workshop) | **Yes** |
| "Design the RAG pipeline before we build it" (planning new service) | **Yes** |
| "Map our microservices and how they communicate" | **Yes** |
| "Visualize the CI/CD pipeline for onboarding docs" | **Yes** |
| "Show the data flow through our ETL pipeline" | **Yes** |
| "Draw an agentic multi-agent system with tool calls" | **Yes** |
| "Build me an architecture mockup we can iterate on with the team" | **Yes** |
| "Draw a sequence diagram for the PR" (static, goes in markdown) | No — a Mermaid sequence diagram inline is simpler |
| "Add a diagram to a slide deck or PDF" (static, not interactive) | No — this produces interactive HTML, not images or slides |
| "I just need a static boxes-and-arrows topology" (no flows/steps) | No — a Mermaid flowchart is enough |

The differentiator is **interactivity + sequenced data flow**: if the value is "click through it and watch what happens", use this skill; if you need a static image, a slide, or an inline diagram, use Mermaid instead. (Already have an interactive diagram and also want it static? `references/spec.js export` turns it into Mermaid or draw.io — see Step 5.)

**Scope.** The skill writes two files (`architecture.html`, `architecture.md`) and reads only what you point it at. The bundled Node tools need no `npm install`, read only the file they are given and send nothing anywhere: `references/spec.js` and `mcp/server.js` parse a diagram without executing it; `references/screenshot.js` opens it in headless Chrome for a preview, `references/record.js` plays one flow there and writes a GIF, and the MCP view runs it in the chat host's sandboxed frame. The generated page makes one network request, to Google Fonts (optional; it renders without them), and a Content Security Policy blocks everything else.

---

## The mental model

Every diagram has four things:

1. **Nodes** — services, datastores, users, queues, external systems. Each has a role (color) and metadata (tech stack, port, deployment target).
2. **Flows** — named scenarios the user can pick (e.g. `RAG Query`, `Direct Query`, `Ingest`, `Auth`). Each flow is an ordered list of **steps**.
3. **Steps** — `{from, to, color, title, route, payload, desc, chips}`. Each step lights up one wire and one target node. (`color` and `title` are required — `color` must be a CSS variable name like `--c-orch`, anything else falls back to the brand accent; a missing `title` shows "—". Color it by the non-orchestrator endpoint: `flow-design-patterns.md` → "Wire color logic".) A step with `from === to` renders as a loop on that node — above it, or below for a top-row node (internal work such as "CI → CI: build").
4. **Modes** — orthogonal toggle (offline/online, dev/prod, v1/v2). Modes can:
   - hide/show entire nodes (e.g. Seed only exists offline)
   - rename a node (Qdrant → BigQuery)
   - swap payload bodies, ports, auth headers, latency chips

Modes are NOT alternative flows. Flows describe **scenarios** ("user asks a question"); modes describe **deployment shape** ("on Docker" vs "on Cloud Run").

---

## Workflow when invoked

### Step 1 — Capture intent

If the user has uploaded a SOLUTION.md, README, OpenAPI spec, or any architecture description — or described the system in their message — **read it first**. Extract:

- Service names + tech stack + ports
- Deployment modes (if any)
- Named endpoints/operations and what they do (these become flows)
- For each operation, the chain of internal service calls (these become steps)

Then ask ONLY the gaps that can't be reasonably defaulted. If the system, its main flows and its modes (or lack of them) are known — or the user said not to ask — proceed, and list your assumptions in `architecture.md`. Defaults: audience = engineers, language = the request's.

Only for a vague request ("diagram our backend") ask briefly: what system, which main flows, any mode toggles (offline/online, dev/prod, v1/v2), who the audience is.

**Grounding protocol — when the system exists in a repo you can read.** A diagram that shows one invented component loses the viewer's trust in all of it, so draw only what you can point at:

1. Read the code before drawing: compose/k8s/IaC files for services and ports, route definitions for endpoints, the client calls between services for steps.
2. Keep an evidence list as you go: each node → the file:lines where it is defined or configured; each step → the call site that makes the request.
3. Nothing without evidence goes in silently. A component or call you only *infer* (from a README, a naming convention, an env var) gets `data-assumed="why"` / `assumed:"why"` — an assumed node renders dashed with an "assumed" label, an assumed step's wire stays dashed and its number gets a `?`, and the side panel shows the reason. Something you cannot find at all stays out, unless the user asked for it.
4. Set `SOURCE.commit` (`git rev-parse --short HEAD`) and `SOURCE.repo` (the https URL of `git remote get-url origin` — convert `git@github.com:org/repo.git` to `https://github.com/org/repo`); cite `data-src="path:start-end"` on nodes and `src:"path:start-end"` on steps. Paths are **relative to the repo root** — not the absolute paths your file tools show. Line numbers must come from that commit: if the working tree has uncommitted changes, say so in `architecture.md` (links only resolve once the commit is pushed). The side panel then shows clickable evidence and the lint flags anything uncited.

For a **design** (the system doesn't exist yet) or a description pasted into chat, leave `SOURCE.commit` empty and say in `architecture.md` that it is a proposal / based on the given doc.

**Updating an existing diagram.** Read the old `architecture.html` first (`node <skill-dir>/references/spec.js extract architecture.html` prints its nodes and flows as JSON) and keep every `data-id`, flow key, tab order and node position that still applies — the same system must come out the same way, so a reviewer sees only real changes. After regenerating, run `spec.js diff --level=3` on the old and new file and put its output in `architecture.md` under "Changes" (and in the PR description).

### Step 2 — Plan the topology on paper first

Before writing code, sketch on paper (literally in your head or a scratch file) WHICH services exist, WHERE they sit relative to each other, and WHICH flows connect WHICH nodes. **Avoid wire crossings** — this is the single biggest readability win. See `references/flow-design-patterns.md` for layout heuristics.

Quick rules:
- **Orchestrator/API gateway in the middle**, dependencies fanning out
- **User on the far left** (entry point), **datastores on the right** (exit), services in between
- **Read-only services above**, write-heavy services below (intuitive: data flows down into them)
- **Optional/one-shot services** (seed jobs, cron) tucked in a corner

### Step 3 — Build from the template

Copy `assets/template.html` to the working directory. It's a fully working drop-in: dark theme, side panel, player controls (play/pause/step), keyboard shortcuts, animated SVG packets, mode toggle. Edit only these regions (the template's top `EDIT THESE THINGS` comment is the authoritative list):

1. **`<title>` + `<h1>`** — replace `{{SYSTEM_NAME}}` and the header text. For a Polish (or other non-English) diagram also set `<html lang="pl">`.
2. **`.modepick` buttons** — mode toggle labels (or remove the whole `.modepick` if single-mode; the panel badge and `O` key adapt). Three or more modes are fine — `O` cycles through them.
3. **`.flowtabs`** — one `.flowtab` per scenario; `data-flow` must match a `flows` key. Tab order = keyboard digits `1`–`9`; nothing else to keep in sync.
4. **`.node` divs** in `.stage` — one per service: `data-id`, `data-role`, `style="left/top"`, label, tech, port. Place them on the grid in `references/flow-design-patterns.md` (`left` 2/26/52/78%, `top` 8/38/70%, ≥ 24% apart in a row) — fixed 150px tiles overlap or clip otherwise.
5. **The `flows` object in JS** — one entry per scenario, each with an ordered `steps[]` array. Keep it plain data (no variables, function calls or regexes — `spec.js` reads it without running it). Set `state.mode` / `state.flow` to the keys you want shown first (an unknown key falls back to the first button and logs a warning).
6. **`SOURCE` + evidence** (grounded diagrams, see Step 1) — `SOURCE.repo`/`commit` below `flows`, `data-src`/`data-assumed` on nodes, `src`/`assumed` on steps. Refs are `path`, `path:line` or `path:start-end`; several → `;`-separated in the attribute, an array in a step.

**Seasonal themes.** `CONFIG.season` (top of the script) defaults to `"auto"`: Halloween, Christmas and New Year decorations appear around the page in their date windows, never over the diagram. Set `"off"` when the user says the diagram is a formal or client deliverable, or that it will go into a document or a deck. Set a named season (`"christmas"`, `"halloween"`, `"newyear"`) only when asked.

Always edit the `.legend`: one item per role you use, labelled with what that color means in your system (e.g. `compute` → "Worker"); delete the rest. Recolor `:root` CSS variables only for a restyle. After editing, search the file for `{{[A-Z]` (regex) — a correctly filled file has zero matches.

Don't reinvent the CSS, the player, the SVG wire renderer, or the side panel — they all work.

### Step 4 — Validate before showing the user

After generating, do this self-check:

- [ ] Open the file mentally: does every flow's step sequence make narrative sense? (Step 1 sets up, last step delivers a result to the user.)
- [ ] Do wires cross unnecessarily? If yes, reposition nodes (try moving the late-arriving dependency away from the early ones).
- [ ] Are there flows where a single node is the `to` of two consecutive steps? That's fine if it's a loop, but check the description explains why.
- [ ] Mode swap: pick the most different node between modes (usually the database) and verify ALL its mode-dependent fields are filled in (label, tech, port, payload, chips).
- [ ] Did you generate the companion `architecture.md`? (Required — see Step 5.)

Then run every check in `references/validation.md` the environment allows. First the static lint (needs only `node`):

```bash
node <skill-dir>/references/spec.js lint architecture.html      # add --json for machine-readable findings
```

Exit `1` = errors (the page is broken or wrong — fix every one), `2` = warnings (fix them, or say in `architecture.md` why one stays — e.g. an unavoidable crossing), `0` = clean. Each finding has a rule code (`AD0xx`) and a fix hint; re-run until it passes. Then, with `puppeteer-core` + Chrome, `node <skill-dir>/references/screenshot.js architecture.html /tmp/arch-preview` from the user's project (`<skill-dir>` = this SKILL.md's folder; exit `1` = page error, `2` = lint warnings — non-zero means fix the HTML) and read the canvas PNGs for overlapping or cut-off tiles; without either, `window.archValidate()` in the browser console (`[]` = clean).

### Step 5 — Output the files

Always two files:
- `architecture.html` — the interactive diagram
- `architecture.md` — text description (components, flows step-by-step, mode differences, scenarios for the workshop). For a grounded diagram add an **Evidence** table (component → file:lines, at commit X) and an **Assumptions** list (everything marked assumed, and why). For an update, add **Changes** (the `spec.js diff` output).

Save to the current working directory. Platform-specific overrides:
- **Claude.ai** — use `/mnt/user-data/outputs/` instead
- **Claude Code / Gemini CLI / OpenCode / Copilot CLI** — save to the current working directory (default)

Both should be self-sufficient — someone can read the markdown without opening the HTML, and vice versa.

**Static fallbacks (optional).** When the `.md` will be read on GitHub, in a wiki or a PR, append a **Flows (static)** section generated from the finished HTML — every flow as a Mermaid sequence diagram, which those sites render inline:

```bash
node <skill-dir>/references/spec.js export architecture.html --mermaid --level=3 >> architecture.md
```

When the user asks for draw.io / diagrams.net (to edit by hand, or for Confluence), write `architecture.drawio` with `export architecture.html --drawio [--mode=prod] > architecture.drawio`. Both are generated from the HTML — never hand-write them, and regenerate them after every change to the diagram.

### Step 6 — Present the output

Tell the user where the files were saved and how to open them (`open architecture.html` on macOS, `xdg-open architecture.html` on Linux, or just open in browser). If `present_files` is available (Claude.ai), call it to display the HTML first, then the markdown. If the `show_architecture_diagram` tool is available (this skill's MCP server, `mcp/server.js`), call it with the file's path — in hosts that support MCP Apps (Claude Desktop, VS Code Copilot, ChatGPT, Goose, Cursor) the diagram opens interactively inside the conversation; pass `flow`, `mode` and `step` to open on the step you are talking about.

### Step 6b — Offer a GIF (only when it helps)

When the user mentions Slack, a PR, a README, a release note, a marketplace listing or "show someone", or asks for a video, demo, clip or animation, offer one GIF per key flow (needs `puppeteer-core` + Chrome, like `screenshot.js`):

```bash
node <skill-dir>/references/record.js architecture.html --flow=<key> -o <key>.gif
```

Use `--theme=light` when it goes into a light document. GIF needs nothing else; `-o <key>.webm` / `.mp4` need ffmpeg. Never record unprompted. Exit codes are as in Step 4 (`1` = failed, `2` = written but the page reported warnings), plus `3` = still over `--max-mb` (default 8) after one retry, so lower `--fps`, `--width` or `--step-ms`. All options are in `references/validation.md`.

---

## File reference

| File | When to read |
|---|---|
| `assets/template.html` | **Always.** This is the starting point you copy and modify. |
| `assets/css-tokens.css` | If user asks to restyle (e.g. light theme, different brand colors). Standalone tokens you can splice into existing CSS. |
| `references/flow-design-patterns.md` | When planning a new system from scratch. Heuristics for node placement, naming flows, sequencing steps, choosing modes. |
| `references/component-library.md` | When building the nodes list. Copy-paste node snippets for User/API/Service/DB/Queue/Cache/LLM/Cron/External/etc. with proper roles and icons. |
| `references/spec.js` | **Step 4** (`lint`), when updating a diagram (`extract`, `diff`), and for static copies (`export --mermaid` / `--drawio`, Step 5). Zero-dependency Node tool. |
| `mcp/server.js`, `mcp/viewer.html` | Not read during generation. An optional MCP server (zero dependencies) that shows a finished diagram inline in MCP Apps hosts and lints it; setup in the repo README. |
| `references/record.js` | **Step 6b**, only when the user wants a GIF/clip of a flow. Plays one flow in headless Chrome and writes a GIF (built-in encoder) or WebM/MP4 (ffmpeg). |
| `references/validation.md` | **Step 4.** `spec.js` rule codes and diffing, how to run `references/screenshot.js` (headless-Chrome previews + lint) and its exit codes, `record.js` options and exit codes, browser-console fallback. |
| `examples/rag-eskadra-bielik.json` | Reference example: a real RAG system with 5 flows and offline/online modes. Read for topology layout, offline/online mode design (per-node tech/port swapping), and flow decomposition via `step_outline`. Payload/chip conventions are in the sections below, not the examples. |
| `examples/auth-oauth2.json` | Reference example: an OAuth2 + session flow with dev/prod modes. Shows redirect flows and external IdP nodes. |
| `examples/event-driven.json` | Reference example: event-driven microservices with Kafka, showing async fan-out flows. |
| `examples/cicd-pipeline.json` | Reference example: CI/CD pipeline with GitHub Actions, staging/prod modes, rollback flow. |
| `examples/agentic-tool-calling.json` | Reference example: agentic AI system with tool calling, single-agent vs multi-agent modes. |

**The `examples/*.json` files are planning specs, not drop-in code** — JSON outlines you translate into the template's HTML nodes + inline JS `flows` object. See `references/flow-design-patterns.md` → "Example JSON → template mapping" for the field-by-field translation.

---

## Quick reference — node roles and colors

Hardcoded in CSS variables in `template.html`. Pick one per node:

| Role | Color | Use for |
|---|---|---|
| `user` | mint `#46f9b8` | Browser, mobile client, end user, CLI user |
| `orch` | sky `#6aa9ff` | API / Service: gateway, orchestrator, BFF, ordinary internal services |
| `compute` | magenta `#ff6b8a` | LLM, ML model, worker, expensive compute |
| `embed` | amber `#ffc14d` | Embedding service, transformer, preprocessor |
| `vector` | violet `#b388ff` | Database (any), vector store, cache, queue, blob storage |
| `seed` | orange `#ff9457` | Cron, one-shot job, migration, seed, scheduled task |
| `ext` | slate `#94a3b8` | External: 3rd-party / SaaS (Stripe, Twilio, Confluence, hosted IdP) |

Roles are color groups, not literal meanings; the legend labels say what each color means in your diagram. Don't invent more (Postgres + Redis are both `vector`, told apart by icon and label) — past seven the legend becomes a colorblind nightmare. An 8th role needs a `--c-<role>` in the dark `:root` and `body.light` blocks, a `.node[data-role]` rule, an `ahMap` entry + `<marker>`, and a legend item.

---

## Visual states — what the viewer sees on each step

This is the most important didactic mechanic in the diagram. Understand it before modifying the JS or CSS, or you'll break the "click a flow tab, see the whole path" intuition.

When a user picks a flow tab and lands on step N, every node and wire is classified into one of these states:

| Element | State | Looks like | When |
|---|---|---|---|
| Node | `active` | Full ring + glow + step-number badge | Target of current step (e.g. LLM when step says "Orch → LLM") |
| Node | `active-from` | Soft ring, no badge | Source of current step |
| Node | `participant` | Near-full opacity, slightly desaturated | Appears anywhere else in this flow, just not in this step |
| Node | `dimmed` | 25% opacity, washed out | Not in this flow at all (e.g. `seed` during a `login` flow) |
| Node | `hidden` | Invisible | Mode-excluded entirely (e.g. seed node in online mode) |
| Wire | `active` | Bright role color, glow, packet animating | The wire of the current step |
| Wire | `preview` | Role color at 50% opacity, dashed | Belongs to this flow but not the active step — **shows the full path ahead** |
| Wire | `muted` | ~8% opacity | Doesn't belong to this flow |

**Why `participant` matters** (and the JS/CSS implementation gotchas) is detailed in `references/flow-design-patterns.md` → "The participant state". Short version: it lets a viewer see the whole path on the first click, instead of stepping through to discover which nodes a flow uses — that's the entire point of the diagram. If you add node states, keep `applyStep` and the CSS (`.node.participant`, `.wire.preview`) consistent.

---

## Interaction model

The diagram supports seven ways to interact, in increasing order of viewer expertise:

| Interaction | What happens | Who uses it |
|---|---|---|
| Click flow tab | Jump to the first playable step of that flow, side panel updates | Everyone |
| Click Next/Prev (or →/←, Space) | Advance/rewind one step; Play at the end restarts the flow | Workshop attendees walking through |
| **Click a node** | Jump to the first step where this node appears | Curious viewers exploring |
| **Drag a node** (mouse/pen) or **Shift+Arrows** on a focused node | Reposition the node on the canvas; wires redraw live; layout saved per browser | Layout tweakers / presenters |
| **Share a view** | The URL hash tracks flow, mode and step (`#flow=ask&mode=online&step=3`; add `&season=off` or a season name to pin the seasonal theme); copy the address bar to send someone that exact step | Reviewers, async walkthroughs |
| **Seasonal theme (S / season button)** | Cycles auto → off → Christmas → Halloween → New Year; a season the viewer didn't pick (author's or a link's) turns off with one press. A named choice lasts for the current tab, "off" is remembered (and beats a named `CONFIG.season`); hidden when `CONFIG.season` is `"off"` unless a `#season=` link pins a season (`#season=off` keeps it hidden) | Viewers who want it plain (or festive) |
| **Fullscreen (F)** | Canvas fills the screen with the controls bar on top, flow tabs at the bottom, and the side panel as an overlay; Escape or the same button exits | Workshop presenters |

**Node click vs drag.** A 5px movement threshold distinguishes a click (jump to step) from a drag (reposition). On touch screens nodes are tap-to-jump only, so swiping over a node still scrolls the page.

**Node click is the easiest to miss when modifying the skill.** Three things must be in place:

1. `cursor: pointer` on `.node` (visual affordance — "this is clickable")
2. `:hover` state that reveals the role color (confirms interactivity)
3. The JS handler that does `findIndex` on the current flow's steps and jumps there

If a node isn't part of the current flow (`.dimmed` state), clicking it shakes the node instead of doing nothing. Silent ignore is bad UX — the viewer thinks the page is broken.

Keyboard accessibility: nodes have `tabIndex=0`, Enter/Space triggers the same action as click, Shift+Arrows moves the node one grid cell. Step changes are announced through a live region. Single-key shortcuts can be switched off via the "shortcuts on" link under the tabs (WCAG 2.1.4).

**Don't break this when adding features.** It's the only way for a viewer to think "wait, where is the LLM used?" and find out instantly. Without it, they'd have to step through all 8 steps just to discover one node's role.

---

## Quick reference — payload format

Payloads in the side panel are monospace + minimal syntax highlight. Keep them **realistic but trimmed** — show the shape, omit boring fields:

```js
{
  payloadOffline:
`POST /ask
{
  "query": "Ile kosztuje parking?",
  "limit": 3,
  "temperature": 0.7
}`
  // avoid: full HTTP headers, User-Agent, 50-line bodies — show only the shape
}
```

Use 4-space indent, no tabs. Use `// comments` for inline annotations.

If a step is the same in both modes, use `payload` (single key). If they differ, use `payloadOffline` + `payloadOnline` (or whatever the mode names are: `payload` + capitalized mode key, so mode `prod` → `payloadProd`). **The mode-specific key wins** when both are present — handy for "generic payload, one mode overrides it". Same rule for `chips` / `chipsOffline`. An object instead of a string is pretty-printed as JSON.

`desc` accepts inline HTML only: `<em>`, `<strong>`, `<code>`, `<kbd>`, `<br>`, `<a href="https://…">`. Everything else is stripped at render time (block tags unwrap, scripts/iframes are dropped) — keep descriptions to a sentence or three.

---

## Quick reference — chips (metadata badges)

Chips below the payload are short metadata labels. Two semantic types auto-style themselves:

- **Latency** (matches `/\d+\s*(?:ms|s|min)\b/`) — gets a stopwatch icon, e.g. `"~150ms"`, `"5-30s"`, `"timeout 120s"`
- **Size/count** (matches `/dim|×|loaded|rules|count/`) — gets a database icon, e.g. `"768 dim"`, `"38 loaded"`, `"×N"`
- **Other** — neutral, e.g. `"COSINE"`, `"baseline"`, `"idempotent"`, `"UUID5"`

Maximum 3 chips per step. They're hints, not specifications.

---

## Naming conventions

| Thing | Convention | Example |
|---|---|---|
| Flow key in JS | snake_case | `ask`, `ask_direct`, `ingest_text` |
| Flow display name | "Title Case (METHOD /route)" | `"RAG Query (POST /ask)"` |
| Node `data-id` | snake_case, short | `orch`, `vector`, `embed` |
| Mode key | snake_case, descriptive | `offline`/`online`, `dev`/`prod`, `v1`/`v2` |
| Step title | Polish or English, depending on workshop language. Consistent within one file. | `"Pytanie z UI"` or `"Question from UI"` |

---

## Common pitfalls

**Three strings kill the whole diagram.** Everything in `flows` lives inside one `<script>` block, so in any desc, title, payload or chip:
- `</script>` closes the block early — write `<\/script>` (`&lt;/script&gt;` works only in `desc`; elsewhere it shows literally).
- `<!--` with a `<script` anywhere after it keeps the real `</script>` from closing the block — write `<\!--`.
- `${…}` in a backtick payload runs as JavaScript (crash, or silently wrong text). Write `\${` (e.g. `\${{ secrets.TOKEN }}`) and `` \` `` for a backtick.

**The page lints itself** (browser console, `window.archValidate()`, or `screenshot.js`): unknown node ids, tab/flow mismatches, unknown `onlyMode` / `data-modes` values, missing `title`/`color`, leftover placeholders, and — in a grounded diagram — uncited nodes and steps. `spec.js lint` checks the same without a browser, plus layout (same-row spacing, wire crossings, node budget). A clean lint is part of "done".

**Content Security Policy.** The template ships a CSP `<meta>` that allows only inline script/style and Google Fonts. If a user asks for an external image, script, or font, extend the matching directive (or they'll see a blocked request in the console).

**Source node looks dead.** If a step's source node renders `dimmed` instead of `active-from`, you regressed the participant logic — see "Visual states".

**Wire crossings.** Caused by node placement, not code — swap node positions to fix. (Wires bend to the right of their direction of travel, so a request and its response sit on opposite sides; repeats between one pair get wider lanes. That helps but won't fix a bad layout.)

**Too many flows.** More than 6 flows clutters the tab bar. If you have 8+, group them: one diagram per group (e.g. "read flows" vs "write flows" as two separate HTML files).

**Modes that aren't really modes.** If the toggle changes the entire topology (different services, different protocols), it's not a mode — it's a second system. Build two HTML files.

**Static screenshots beat live diagrams sometimes.** If the diagram will end up in a PDF report, a slide deck, or a printed handout, this skill is the wrong choice — produce a static diagram instead. This skill is for **interactive** consumption in a browser.

**Forgetting the .md.** The HTML is the showpiece, but the .md is what people read on GitHub, paste into Slack, and grep for endpoint names. Always generate both.

**Polish vs English.** Match the workshop language. Bilingual settings typically use Polish for internal workshops and English for client deliverables. Default to the language of the request; ask only if it's genuinely ambiguous.

---

## Extending the template

If a user asks for something the template doesn't support, here's the difficulty ranking:

| Request | Difficulty | Where to edit |
|---|---|---|
| New node | trivial | Add `.node` div, position via `left/top` % |
| New flow | trivial | Add entry to `flows` object |
| Different brand colors | small | Edit CSS variables in `:root` (see `assets/css-tokens.css`) |
| Light theme | built-in | Click the moon/sun button or press `T`. To make light the default, add `class="light"` to `<body>`. |
| Drag-and-drop nodes | built-in | Already supported — drag any node (mouse/pen) or Shift+Arrow a focused one; positions snap to a 48px lattice; only moved nodes are saved in localStorage (keyed by page title + node-id set — give each diagram a unique title). |
| Fullscreen mode | built-in | Press `F` or click the expand icon. Controls bar and flow tabs stay reachable, the side panel too above ~1140px (narrower: a one-line step summary); `Escape` or the button exits. |
| Self-step (internal work) | built-in | A step with `from === to` draws a loop on the node (above it; below it on the top row). |
| Three or more modes | small | Add a button to `.modepick`; add `payload<Mode>` / `chips<Mode>` / `data-*-<mode>` fields. `O` cycles through all modes automatically. Mode colors follow button order, not keys: 1st blue, 2nd violet, 3rd+ accent. |
| Layout reset | built-in | Press `R` or click the ↻ button (appears after any drag). |
| Progress bar | built-in | Thin bar below player shows step position in current flow. |
| Flow note line | built-in | Set `note` on a flow (and `onlineNote` on an `onlyMode` flow); it renders under the player. |
| Reduced motion | built-in | Honors `prefers-reduced-motion`: the flying packet is hidden, transitions collapse, seasonal decorations stay still. |
| Seasonal themes | built-in | `CONFIG.season`: `"auto"` (date windows), `"off"`, or a named season (Step 3). Decorative only: no node, wire or panel color changes. |
| GIF of a flow | built-in tool | `references/record.js` (Step 6b). |
| Shareable link to a step | built-in | The URL hash keeps `flow`, `mode`, `step` (1-based); invalid values are ignored. |
| Evidence / provenance | built-in | `SOURCE` + `data-src` / `src` (Step 1 → grounding protocol). Assumed parts render dashed. |
| Parallel steps (two simultaneous wires) | not yet | Not supported by the player (the lint rejects `parallel`). Write consecutive steps and say "in parallel" in `desc`. |
| Branching flows (if-then-else) | hard | Currently linear. Fork into separate flows (e.g. "cache hit" / "cache miss"). |

Don't promise features the template doesn't support without flagging the work involved.

---

## Iteration tips

When the user gives feedback like "the diagram is too cramped" or "step 5 is confusing":

- **"Too cramped"** → use the whole grid (Step 3) and shorten `tech`/`port` text; never below 24% between nodes in a row. More than ~12 nodes → split the diagram.
- **"Confusing step"** → the step description is doing too much. Split into two steps OR rewrite to focus on ONE handoff (X sends Y to Z, that's it).
- **"It doesn't match how it really works"** → ask for the actual code path (or read it), fix the node/step and its evidence. Don't guess; the diagram has zero value if it lies about reality — mark what you can't verify as assumed.
- **"Make it pop more"** → resist. Didactic clarity > visual punch. Maybe one accent element (a glow on the result node when flow completes) but stop there.
- **"Add a legend"** → already there. If they want it bigger, increase the `.legend` font-size and gap.
