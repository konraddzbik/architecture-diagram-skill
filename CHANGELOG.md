# Changelog

All notable changes to the **architecture-diagram** skill are documented here.
The format is loosely based on [Keep a Changelog](https://keepachangelog.com/),
and the project follows [Semantic Versioning](https://semver.org/).

## [1.8.1] — 2026-12-29

Patch release. Diagrams made with 1.8.0 work as they are; regenerate from the
updated `template.html` to get the fix.

### Fixed
- **Fullscreen could switch itself off.** Native fullscreen is asynchronous,
  so an exit the diagram had asked for could arrive after the layout had gone
  fullscreen again, and the diagram took it for the viewer leaving. In the MCP
  App this happened when a host answered "inline" and then switched to
  fullscreen. The diagram now ignores its own exits. If native fullscreen is
  granted only after the layout has left fullscreen, the diagram leaves it
  again. The bug dates from before 1.8.0; the season animation made the
  timing window wider on slow machines.

### Tests
- `ui.test.js`: a regression test for the late native exit (it fails without
  the fix). `mcp.test.js`: the display-mode checks poll instead of using a
  fixed sleep.

## [1.8.0] — 2026-12-29

Seasonal release. Diagrams pick up a little festive decoration around the
page, and any flow can now leave the browser as a GIF in one command.
Diagrams made with 1.7.0 need no regeneration. Regenerate from the updated
`template.html` to get seasonal themes; new diagrams show decorations inside
the date windows unless `CONFIG.season = "off"`.

### Added
- **Seasonal themes.** Christmas, Halloween and New Year, as a decorative
  layer over the dark/light theme, built only from inline CSS, SVG and canvas:
  - Christmas: snow and a twinkling garland. Halloween: bats, fireflies and a
    cobweb with a spider. New Year: rockets, bursts and glitter. The title
    accent and the eyebrow dot take the season's colours.
  - Decoration only. Seasons add new `--season-*` tokens and change no
    existing one, so nodes, wires, packets, the legend and the side panel keep
    their colours and contrast. Particles stay in the free space around the
    text, the controls and the panel, and never draw over the diagram. The
    season sits in `body[data-season]`; `archSpec()`, `spec.js extract`,
    `diff` and `export` don't see it.
  - `CONFIG.season` in the template: `"auto"` (the default) shows Halloween
    24 Oct–1 Nov, Christmas 1–26 Dec and New Year 27 Dec–2 Jan by the
    viewer's local date, and nothing the rest of the year. `"off"` shows no
    season and hides the button (for formal or client deliverables), unless
    a link pins a season with `#season=…`, which also shows the button
    (`#season=off`, which every capture tool loads, keeps it hidden). A named
    season shows it whatever the date, unless the viewer has turned seasons
    off (a remembered "off" wins over it). SKILL.md Step 3 says when to set
    each.
  - Viewers cycle auto → off → Christmas → Halloween → New Year with a new
    toolbar button or `S`; a season the viewer didn't pick (the author's or a
    link's) turns off with one press, so stopping the motion never runs
    through the other animations. The button's tooltip names the next
    setting. A link pins one with `#season=…`, which the shared
    view keeps until the viewer picks another. A named choice lasts for the
    current tab (a new tab or window starts without it); "off" is remembered
    on every diagram, so nobody gets
    snow in July after a December click.
  - Still frames with reduced motion. The animation pauses in a background
    tab and in fullscreen, runs at most 30 fps, and caps the canvas size.
    Decorations are hidden when printing and in forced-colours mode, and the
    canvas then stops drawing. Sprites in the still frame are placed clear of
    the text and controls (left out rather than cut when there is no room).
  - `window.archSeason({motion})` reports the current state and can freeze
    the decorations; `record.js` uses it. `archValidate()` warns about an
    unknown `CONFIG.season` value and treats it as `"auto"`.
- **Record a flow as a GIF (#31).** A new `references/record.js` plays one
  flow step by step in headless Chrome and writes a short GIF:
  - `node record.js architecture.html --flow=<key> -o <key>.gif`, with
    `--mode`, `--theme`, `--season`, `--view=fullscreen|page`, `--width`,
    `--fps`, `--step-ms`, `--hold-ms`, `--reduced-motion` and `--max-mb`.
    An unknown option or an out-of-range value is an error, never a silent
    default, and so is a season with `--view=fullscreen` (that view hides
    it). Without `--flow` it records the diagram's start flow. The default
    output name reduces the flow key to letters, digits, `-` and `_`.
  - GIF needs only `puppeteer-core` and Chrome, like `screenshot.js`: a
    built-in encoder (exact palette when the frames use ≤ 255 colours,
    median cut otherwise, delta frames) writes it, decoding each frame once
    for every output and the lower-fps retry. ffmpeg, when found
    (`FFMPEG_PATH` or `PATH`), is used for GIF only with `--encoder=ffmpeg`
    (a 128-colour dithered palette; on the bundled diagrams its GIFs are
    15–25% larger). **WebM and MP4 need ffmpeg.** Each output is written to
    a temporary file and renamed into place when complete, so a failed or
    oversize run leaves an existing file at the `-o` path untouched.
  - Steps are driven from Node, not by autoplay. The page stamps when each
    step was applied, and each stretch between stamps is mapped onto its slot,
    so every step lasts exactly its time in the GIF even when a slow host
    applies it late: 600 ms on the first step, `--step-ms` per further step,
    `--hold-ms` on the last, at most 30 s. Frames come from the CDP screencast and are
    resampled as they arrive, so memory stays bounded.
  - It works on older diagrams too. Diagrams from before 1.6.0, which ignore
    the link, are driven through their flow and mode pickers. A diagram from
    before 1.4.0 is refused with a clear message.
  - Exit codes: `0` written, `1` failed, `2` written but the page reported
    warnings, `3` still over `--max-mb` (default 8) after one retry at a
    lower fps; the GIF is then not written.
  - SKILL.md Step 6b: when the user mentions Slack, a PR, a README, a release
    note or a listing, or asks for a demo or clip, offer one GIF per key flow.
    Never record unprompted.
- **AD021.** `spec.js lint` warns when `CONFIG.season` is not one of `auto`,
  `off`, `christmas`, `halloween`, `newyear`. A `CONFIG` that isn't plain data
  gives no finding.
- **`screenshot.js --season=<setting>`.** Captures pin the seasonal theme
  (default `off`) through the link, so they don't depend on today's date.
  Diagrams from before 1.8.0 ignore it.

### Changed
- `scripts/gallery-assets.js` records the README demo with `record.js` (one
  flow, `--demo-flow=` picks it) and loads thumbnails with `#season=off`.
  ffmpeg is now optional there.
- `docs/demo.gif` was regenerated: one flow of the RAG diagram played step by
  step. The gallery thumbnails were regenerated too.

### Note
- 1.7.0 diagrams need no regeneration; they have no seasonal themes and
  `record.js` records them as they are.
- Viewer choices: a named season lasts for the current tab; "off" persists
  across sessions and diagrams, and also wins over an author's named season.
  A `#season=` link overrides both, and `CONFIG.season = "off"`.

### Tests
- `tests/ui.test.js` covers seasonal themes:
  - the date windows at their boundaries, and `auto` under a mocked clock;
  - precedence of link, session, stored "off" and author value, an
    author-"off" diagram at `#season=off` (no button), the cycle and its
    one-press off,
    storage, reloads and the `S` key with its guards;
  - the link: kept across steps, dropped on a click, `hashchange`;
  - reduced motion, pausing in a background tab, in fullscreen and with
    motion off;
  - no interference with the diagram, for every season against off: layout,
    hit targets, dragging, `archSpec()`, classes, wires, the panel
    background;
  - the contrast test for off and every season in both themes, with the
    title gradient still clipped to the text;
  - keep-out zones (no painted pixel inside text or controls, and no sprite
    sliced at a zone edge in the still frame), header decorations against the
    text and the eyebrow pill at 320 (long eyebrow)/390/768/1440 px, focus,
    the phone width, print and forced colours (layer hidden, and no canvas
    loop or drawing while hidden).
  - `open()` pins the season once per context and emulates `Europe/Warsaw`.
- New `tests/record.test.js`:
  - options, checked without the driver;
  - the PNG decoder, every filter and colour type;
  - the GIF encoder, round-tripped through a GIF reader written in the test:
    exact and median-cut palettes, merged frames, delta rectangles, delays,
    LZW clear codes, one decode per frame shared by later encodes;
  - `resample` and `downscale`;
  - recordings: size, timing, bounded memory, unknown flow, mode mismatch,
    the raw template (exit 2), an old runtime, a season, a pre-1.8.0 diagram
    asked for a season (a note, exit 0), WebM/MP4 when ffmpeg
    is found, the no-ffmpeg fallback, `--encoder=ffmpeg` without ffmpeg
    (exit 1), the built-in encoder as the GIF default, `--mode` without
    `--flow` when the first tab is limited to another mode, the start flow
    as the default, step timing, a season in the fullscreen view (exit 1),
    a sanitised default file name, the 30 s cap
    (shorter steps, dropped steps, lower fps), the over-`--max-mb` exit 3
    leaving an existing file untouched, and `screenshot.js --season`.
- `tests/spec.test.js` covers AD021, including non-plain `CONFIG` and an
  unchanged `extract`.
- `scripts/check.js` checks that the template's `SEASON_SETTINGS` equals
  `spec.js`'s and that `CONFIG.season` ships as `"auto"`.

## [1.7.0] — 2026-12-03

Reach release. A diagram can now leave its HTML file, show up inside the chat,
and be seen before anyone installs the skill. Diagrams made with 1.6.0 need no
regeneration; the template changed only in `archSpec()` (below).

### Added
- **Mermaid and draw.io export (#29).** `references/spec.js export` builds
  static copies from a finished diagram without running it:
  - `--mermaid` gives one `sequenceDiagram` per flow, as Markdown with a
    mermaid code block for each (`--level=N` sets the heading depth, `--raw`
    gives bare Mermaid). `--flow` and `--mode` pick a flow and a mode.
  - Per-mode labels follow the chosen mode. A step hidden in that mode keeps
    its number gap, so numbers match the page. Assumed steps get a dashed
    arrow and say *(assumed)*. `; # < > " %` are written as entity codes, so
    no label can break the diagram or carry a `%%{init}%%` directive. Ids
    that would sanitize alike stay distinct. An unknown `--mode`, `--flow`
    or option is an error, not a silent fallback.
  - `--drawio` writes a `.drawio` file. It contains the mode's components at
    their positions, coloured by role, with assumed ones dashed. There is one
    edge per directed pair, labelled with the flows (playable in that mode)
    and step numbers that use it. Cited components carry their evidence as a
    tooltip and as a link to the pinned commit, built with `SOURCE.link` as on
    the page (GitLab works). Characters XML can't hold are dropped.
  - SKILL.md Step 5: when `architecture.md` will be read on GitHub or in a
    wiki, append the Mermaid export as a "Flows (static)" section. Write the
    draw.io file only when asked.
- **MCP App: the diagram inline in chat (#28).** A new
  `skills/architecture-diagram/mcp/server.js`: a stdio MCP server for
  Node ≥ 18 with no dependencies.
  - `show_architecture_diagram {path, flow?, mode?, step?}` opens the diagram
    as an interactive [MCP App](https://modelcontextprotocol.io/docs/extensions/apps),
    using a `ui://` view with `text/html;profile=mcp-app` (spec 2026-01-26).
    It can open on a given step. The model gets a text summary of the
    components and flows; the page's HTML goes only to the view.
  - `lint_architecture_diagram {path}` returns `spec.js lint` findings in any
    MCP client.
  - Files: only `.html` files of up to 5 MB, inside the allowed folders:
    `ARCH_DIAGRAM_ROOTS`, the client's MCP `roots`, and the start folder
    unless it is `/` or the home folder (where Claude Desktop starts
    servers). Symlinks are resolved before the check, and the file is read
    through one descriptor. The server parses the page and never executes
    it; the view runs it in the host's sandbox, and neither tool can be
    called from the view (`visibility: ["model"]`).
  - The view hugs the diagram's height, so the frame can also shrink. It
    asks for fullscreen only when the host offers it, and follows the host's
    answer, `host-context-changed` and a view opened in fullscreen. A tool
    call that arrives before the client's roots waits for them (up to 2 s). With `openLinks`, evidence links
    open through the host.
  - Renders inline in Claude Desktop, VS Code GitHub Copilot,
    ChatGPT, Goose and Cursor. Terminal clients, Claude Code included, get
    the summary and the lint tool.
- **Live gallery (#21).** `docs/gallery/` holds five diagrams built with the
  skill from the `examples/*.json` archetypes: RAG, OAuth2, event-driven,
  CI/CD and multi-agent. GitHub Pages serves them, and the README links the
  gallery above the install steps.
- **Demo GIF and scope statement (#22).** The README opens with a recorded
  click-through. The README and SKILL.md state exactly what the skill and its
  helpers touch: two files written, nothing executed, nothing sent, and an
  optional request to Google Fonts. Marketplace listings are still open in
  #22.

### Fixed
- `window.archSpec()` and `spec.js extract` now both carry `source.link` when a
  diagram uses a non-default link pattern (GitLab, …). `diff` still compares
  only repo and commit, so 1.6.0 specs diff cleanly.

### Tests
- `tests/export.test.js` covers:
  - Mermaid: structure, mode selection, numbering gaps, escaping
    (`%%` directives included), id collisions, and a render of
    fixture, grounded and hostile exports through real mermaid@11;
  - draw.io: well-formedness, edges per mode, `SOURCE.link` links,
    double escaping, XML-illegal characters;
  - CLI option errors.
- `tests/mcp.test.js` covers:
  - the JSON-RPC methods and the MCP Apps metadata;
  - the tools, including that the summary carries no markup;
  - file access: outside the roots, `../`, symlinks, `ARCH_DIAGRAM_ROOTS`,
    size;
  - the stdio transport;
  - the view in a mock host: handshake, the requested step, size reports,
    the fullscreen request, ignoring messages that don't come from the host.
- `scripts/check.js` checks that the MCP server and view report the plugin's
  version, and lints every gallery diagram.

## [1.6.0] — 2026-12-03

Trust release, driven by the December competitive re-check (#6). Other tools now
check that an AI-drawn diagram is *well-formed*. This release makes it
*checkable against the code*. A diagram can now cite where each component and
call lives, link to a single step, and be linted and diffed without a browser.
Regenerate a diagram from the updated `template.html` to pick everything up.
Diagrams made with 1.5.0 keep working.

### Added
- **Evidence and provenance (#7).** A new optional `SOURCE` object
  (`repo`, `commit`, `link` pattern) plus evidence fields:
  - `data-src="path:start-end"` on nodes and `src` on steps.
  - The side panel shows the step's call site and its target's definition as
    links pinned to the commit. The default link style is GitHub/Gitea;
    GitLab works through `link`. Only https repos become links, and refs are
    URL-encoded.
  - `data-assumed="why"` / `assumed:"why"` marks inferred parts. Assumed nodes
    are drawn **dashed with an "assumed" label**. An assumed step's wire stays
    dashed when active and its number gets a `?`. The panel shows the reason.
  - Refs must be repo-relative (`path`, `path:line`, `path:start-end`, lines
    from 1). Absolute and `../` paths are rejected, since they would make
    broken links.
  - When `SOURCE.commit` is set, the self-check warns about every node and
    step that has neither evidence nor `assumed`.
- **Shareable views (#17).** The URL hash tracks flow, mode and step
  (`#flow=checkout&mode=prod&step=3`).
  - Opening such a link restores that view. Editing the hash navigates.
    Invalid values are ignored.
  - The hash updates with `replaceState`, so Back still leaves the page.
  - A page opened without a hash keeps a clean URL until the viewer moves.
- **`references/spec.js` (#26, #27).** A zero-dependency Node tool:
  - `lint` checks a generated diagram without a browser. Every finding has a
    stable rule code (`AD001`–`AD050`), a fix hint, and the node or flow/step
    it applies to. `--json` gives machine-readable output. Exit code `0` = clean,
    `2` = warnings, `1` = errors.
  - Beyond the in-page check, it catches `${…}` in backtick payloads (with
    the line number), a script cut short by `</script>`, nodes overlapping in
    a row or placed past the grid, wire crossings within a flow, more than 12
    visible nodes, unsupported `parallel` steps, and malformed or missing
    evidence. It also warns about refs cited while `SOURCE.commit` is empty,
    which leaves them unpinned.
  - It never executes anything from the file. `flows`, `state` and `SOURCE`
    are read by a strict plain-data parser, so the tool is safe on diagrams
    from untrusted repos. Anything that isn't plain data, such as a variable,
    a call, a getter or a regex, is reported as `AD005` with its line.
    Declarations are found only at the top level of the script, never inside
    a payload string.
  - It reads the page the way the browser's tokenizer does. Comments are
    skipped, and a script ends at any `</script` followed by whitespace, `/`
    or `>`. It works in linear time.
  - It refuses hostile or broken inputs instead of grinding on them:
    5 MB, 200 flows, 1,000 steps per flow, 500 nodes and 500 findings
    (`AD006`/`AD007`).
  - Objects where text is expected become findings, not crashes.
  - `extract` prints the diagram as normalized, deterministic JSON.
  - Three review rounds (agent UX, correctness/security, adversarial parser
    review) found 35 issues, and all are fixed with regression tests. The
    most serious: an early `vm`-based draft could run code from a crafted
    file. It never shipped; the plain-data parser replaced it.
  - `diff` compares two versions (HTML or JSON) and prints the architectural
    changes as Markdown for a PR: components, modes, source commit, and steps
    per flow. Added parts show their evidence or *(assumed: why)*.
    `--exit-code` exits `1` when anything changed and `2` when a file can't
    be read. A broken file is never diffed as "everything removed". JSON
    specs saved with a BOM or as UTF-16 (Windows PowerShell) are read
    correctly. Steps are matched on endpoints *and* title, so removing one
    of two similar calls is reported as exactly that. `--level=N` sets the
    heading depth.
- `window.archSpec()` in the page returns the same JSON as `spec.js extract`.

### Fixed
- Mode button labels with inline markup (`<b>Dev</b> env`) lost all but the
  bare text in the panel badge and announcements. The whole button text minus
  the hint pill is now used.
- A step that isn't an object (`null`) no longer makes the self-check throw.

### Skill & docs
- **Grounding protocol** in SKILL.md Step 1. When the system is in a repo:
  read the code first, keep an evidence list, mark anything inferred as
  assumed, leave out what can't be found, and set `SOURCE`. A design
  proposal leaves `commit` empty and says so.
- **Updating an existing diagram:** read the old file (`spec.js extract`),
  keep ids, flow keys and positions, then put the `spec.js diff` output in
  `architecture.md` → "Changes".
- Step 4 now runs `spec.js lint` first. `validation.md` documents every rule
  code, diffing, and a CI step that lints the diagram and posts the diff
  against the base branch to the job summary. The inline static-check script it replaces
  accepted `{parallel: […]}` steps the template cannot play; the new lint
  rejects them, and the docs no longer promise them.
- README: "Keeping a diagram up to date" (commit next to the code, a
  regenerate prompt, diff in PRs) (#10), and linear flows listed under
  known limits.

### Tests
- `tests/spec.test.js` (27 tests, Node only) covers the rule codes, exit
  codes, deterministic `extract`, and `diff`.
- `tests/ui.test.js` has 8 new headless tests:
  - hash restore, rewrite and fallback; a clean URL on resize;
  - evidence links and the assumed styling;
  - uncited-evidence warnings;
  - `archSpec()` equal to `spec.js extract` after a drag and a mode switch,
    and without `SOURCE`;
  - a hash change rendering once.
- The contrast test now also measures the evidence rows.
- The fixtures moved to `tests/fixture.js`, which adds a grounded variant.
- `scripts/check.js` checks that `spec.js` lints the raw template with
  placeholder errors only.

## [1.5.0] — 2026-10-22

Usability and polish release: a second full review (runtime, visual UI, UX/a11y,
agent usability, docs, security) with every finding reproduced in headless
Chrome and independently re-verified after the fix. Plus the project's first
**evals** and a committed **UI regression suite**. Regenerate a diagram from
the updated `template.html` to pick everything up.

### Fixed — layout & rendering
- **Phones no longer scroll sideways.** A long payload line widened the
  single-column grid past the viewport, pushing the canvas, player and side
  panel off-screen (`grid-template-columns: minmax(0,1fr)`).
- **No more overlapping or clipped nodes at laptop widths (1180–1366px) and on
  tablets.** The stage keeps a 680px floor and scrolls inside the canvas when
  narrower; phones use slightly slimmer tiles. At ≥1440px nothing changes.
- **Stray packet dot gone.** After every load, resize, fullscreen toggle, drag
  or layout reset the active packet sat glowing in the stage's top-left corner,
  and the first step's flight was cut short at boot. The packet now rests on
  its wire's target end, and size-neutral ResizeObserver callbacks are ignored.
- Self-step loops on a top-row node were clipped by the SVG; they now flip below
  the node when there is no room above.
- Wire number labels between close nodes no longer sit on the arrowheads, and
  are drawn above the packet.
- Long unbroken tokens (topics, ARNs, image tags) wrap inside the tile instead of
  spilling into the neighbour.
- **Fullscreen below ~1280px**: the top bar stays one row (theme/exit always
  visible), flow tabs no longer wrap over the canvas; below ~1140px the side
  panel and legend give way to the one-line step summary.
- Theme / reset / fullscreen buttons stay together at the right end of the
  controls bar instead of being flung to opposite edges when it wraps.

### Fixed — runtime
- **Saved layouts no longer override the author.** Only the nodes a viewer
  actually moved are stored, each with the position it was moved from; if the
  author has moved that node since, the author wins. *One-time effect:* layouts
  saved by v1.4.0 and earlier (a full snapshot of every node) are discarded.
- Mode-specific node text was path-dependent with 3+ modes and partial
  `data-label-*` overrides; a mode without an override now shows the authored text.
- **Mode colors follow button order**, not the literal keys `offline`/`online`,
  so dev/prod, v1/v2, staging/prod get the same two-tone pill and panel badge.
- Drag no longer gets stuck after a chorded mouse release (node following the
  cursor with no button held); capture loss ends the drag.
- Shift+Arrow nudges no longer drift upward; nudging back onto the authored spot
  clears the saved position. Drag snapping now lines up with the visible grid.
- A node that appears only in mode-hidden steps is dimmed (it used to look
  clickable, then shake). The progress bar reaches 100% on the last *playable*
  step. Saved positions can no longer park a tile mostly off-canvas.
- Flow-tab number badges are rendered from tab order, so authors never renumber them.

### Accessibility
- Step announcements keep working in fullscreen on narrow screens (the live
  region moved out of the side panel) and now include the flow name and mode
  switches; re-renders (resize, drag) no longer repeat them.
- AA contrast: participant node text, light-theme ports, active wire numbers,
  step badges, focus rings, inactive tab/mode chips.
- Focus is no longer dropped to `<body>` when Next/Prev becomes disabled at the
  end/start of a flow.
- Nodes activate through a real `click`, so `element.click()`, voice control and
  other assistive tech work; dimmed nodes no longer claim "jump to its step";
  the current step's node carries `aria-current="step"`.
- Play / fullscreen / shortcuts toggles keep a constant name with `aria-pressed`
  (no more contradictory "Pause, pressed").
- The payload panel is focusable and Left/Right scroll it instead of changing step.
- Controls and shortcut note sit in labelled landmarks; on touch devices the
  keyboard-shortcut paragraph is replaced with a one-line tap hint.

### Security / robustness
- The `desc` sanitizer drops SVG/MathML subtrees whole (their children were
  being unwrapped into the panel).
- The self-lint now also catches: undefined step color variables, roles without
  a color rule, duplicate flow tabs, leftover per-mode keys from renamed modes
  (`payloadOnline` in a dev/prod diagram), steps that can never play, and a raw
  `<!--` in the script (which, followed by `<script`, silently kills the page).

### Skill & docs
- **New `ext` role** (slate, "External") for third-party / SaaS systems —
  Stripe, Twilio, hosted IdPs no longer have to borrow `seed` or `compute`. The
  `orch` legend label is now "API / Service" and covers ordinary services.
- Step 1 no longer forces clarifying questions when the request or a design doc
  already specifies the system — the agent proceeds and lists its assumptions.
- New `references/validation.md`: a static check that needs only `node`, the
  screenshot run, and a browser-console fallback.
- Pitfalls rewritten around the three strings that kill a diagram: `</script>`,
  `<!--` + `<script`, and **`${…}` in backtick payloads** (e.g. GitHub Actions
  `${{ secrets.X }}` ran as JavaScript and blanked the page — write `\${`).
- Layout guidance replaced with a grid that is proven not to overlap at 1280px;
  component snippets no longer place nodes off the bottom of the stage.
- Examples: roles aligned with the role table, `event-driven.json` reworked so
  every mode's outline maps onto the template, stale wire-curving and
  `onlyMode` descriptions corrected, fullscreen panel behavior documented.
- Searching a filled diagram for `{{[A-Z]` now finds only real leftovers (the
  template's own comments and lint messages no longer contain placeholder text).

### Tooling
- **`references/screenshot.js`** resolves `puppeteer-core` from the current
  directory first (the documented workflow used to fail when run from the
  installed skill), builds proper `file://` URLs (paths with `#`, `?`, `%`),
  takes full-page captures (plus a scrolled phone capture), and has explicit
  exit codes. **Changed:** `1` = page error or the script never ran, `2` = lint
  warnings (was: `2` on a page error, `0` on warnings).
- **Evals** (`evals/`, run with `claude plugin eval`): 8 cases — core
  dev/prod request, grounding from a SOLUTION.md (no invented infrastructure),
  Polish trigger, self-steps + `${{ }}` escaping, mode-exclusive flow,
  `</script>` in a payload, and two negative triggers.
- **UI regression suite** (`tests/ui.test.js`, 19 headless-Chrome tests) now
  runs in CI next to `scripts/check.js`.
- `scripts/check.js` additionally checks roles, duplicate ids, `->` typos and
  undefined color variables in the examples, raw `<!--` in the template script,
  and that `assets/css-tokens.css` matches the template's tokens.
- The marketplace entry now points at the repo root, so `plugin.json`
  (version, license, homepage) ships with the plugin.

## [1.4.0] — 2026-10-10

Full system review (security, architecture, data integrity, UI/UX, a11y).
Every finding was reproduced in headless Chrome before being fixed, and the
fixes are covered by the same harness. No breaking changes — regenerate your
diagram from the updated `template.html` to pick everything up.

### Fixed — rendering
- **Request/response wires no longer overlap.** The curve-side math cancelled
  out for an A→B step followed by B→A, so both wires and their number labels
  were painted on top of each other (visible in the template's own flows).
  Wires now bend to the right of their direction of travel; repeated
  same-direction wires between one pair get progressively wider lanes.
- **Self-steps (`from === to`, e.g. "CI → CI: lint, test, build") render as a
  loop** above the node instead of a zero-length wire.
- **Wire number labels sit on the curve** (its midpoint) instead of floating at
  the Bézier control point.
- **Fullscreen actually works.** The fixed canvas was trapped under the page
  header by `main`'s stacking context, the side panel was hidden, and the exit
  button was unreachable (a trap on touch devices). Fullscreen now hides only
  the header, pins the controls bar to the top and the flow tabs to the bottom,
  keeps the side panel as an overlay, locks body scroll, uses the native
  Fullscreen API when allowed, and restores focus on exit.
- **Phone widths no longer clip the right-most node** or overlap the first two:
  the stage keeps a 640px minimum and scrolls sideways inside the canvas. The
  mode picker wraps; the side panel loses its desktop min-height.
- The drag style was being overridden by `:hover`; dragging now shows the lift.
- Dragging / nudging clamps to the node's own size so tiles can't be parked
  half outside the stage.

### Fixed — runtime correctness
- **A wrong `state.flow` / `state.mode` key no longer throws at boot** and
  blanks the diagram; the runtime falls back to the first tab/button and logs a
  warning. All code paths go through a safe `currentFlow()`.
- **Payload and chips use the same precedence rule** — the mode-specific key
  (`payloadOnline`, `chipsOnline`) wins over the generic one. Previously
  payload and chips had opposite rules.
- A step without `desc` rendered the literal text "undefined". Missing fields
  now render empty; an object payload is pretty-printed as JSON.
- **Play at the last step restarts the flow** instead of flipping the icon.
- **Dead steps** (an endpoint hidden in the current mode) are handled
  everywhere: tab/mode switches land on the first playable step, Prev/Next are
  disabled by "is there a playable step in that direction", and a step that is
  unavailable in the current mode says so instead of half-lighting one node.
- Pointer handling: `pointerup` is gated on button 0 and on the pointer that
  started the drag, so middle-click, a stray release, or a second finger can
  no longer trigger a jump; a second pointer during a drag is ignored.
- The packet animation no longer restarts on resize, drag end, or fullscreen
  toggle (only when the step actually changes).
- Wires redraw on any stage size change (ResizeObserver), not just window resize.

### Security / data integrity
- **Content Security Policy** meta tag: nothing loads from the network except
  Google Fonts; no fetch/frames/forms. Defense in depth for hosted copies.
- **`desc` is sanitized at render time** to inline formatting (`em`, `strong`,
  `code`, `kbd`, `br`, `a[href=https|mailto|#]`, …). Block tags unwrap,
  `script`/`style`/`iframe` are dropped, attributes are stripped.
- **Step `color` is validated** as a CSS custom-property name before being
  interpolated into styles; anything else falls back to the brand accent.
- **Saved layouts are validated** when read back from localStorage (plain
  percentages inside the stage only), so a bad value can't move nodes off-canvas.
- **Built-in integrity lint** at boot (`window.archValidate()`): duplicate or
  missing node ids, steps referencing unknown nodes, flow tabs without flows
  and vice versa, unknown `onlyMode`/`data-modes`, missing `title`/`color`,
  and leftover `{{PLACEHOLDERS}}`. Warnings go to the console and are printed
  by `references/screenshot.js`.

### Accessibility
- Live region announces step changes (and "not part of this flow" on a
  dimmed-node click, which previously only shook — invisible under reduced
  motion).
- Theme and fullscreen buttons expose `aria-pressed`; hidden nodes get
  `aria-hidden`; node labels include the tech line; the panel title is an `h2`.
- **Keyboard alternative to dragging:** focus a node and press Shift+Arrows to
  move it one grid cell (WCAG 2.5.7).
- **Touch:** nodes are tap-to-jump; swiping over a node scrolls the page again
  (`touch-action` was blocking it). Drag stays on mouse/pen.
- **Single-key shortcuts can be switched off** (link in the shortcut note,
  remembered per browser) — WCAG 2.1.4.
- Contrast: `--dim` raised to ≥ 4.5:1 in both themes; the light-theme "online"
  pill (`#d9a6ff`, 1.8:1) and mint-as-text usages (play icon, arrows, focus
  rings, h1 gradient, payload tokens) now use dedicated `--accent-fg` /
  `--mode-*-fg` tokens that pass AA. `color-scheme` is declared so native
  scrollbars match the theme.
- Theme honours `prefers-color-scheme` when nothing is saved and the author
  didn't set a default.

### Changed
- Keyboard digit order and the `O` mode cycle are derived from the
  `.flowtabs` / `.modepick` buttons — the old `CONFIG.keyboardFlowOrder` and
  `CONFIG.toggleModes` are gone, and three or more modes cycle correctly.
- The mode badge in the panel shows the mode button's label instead of the
  raw key.
- On stacked (single-column) layouts the canvas echoes the current step title
  under the progress bar, since the side panel is below the fold.
- An empty payload no longer renders an empty box; `<noscript>` message added.
- `references/screenshot.js`: finds Chrome on macOS/Windows/Linux (or
  `PUPPETEER_EXECUTABLE_PATH`), prints integrity warnings and page errors,
  exits non-zero on JavaScript errors, adds a phone-width capture, closes the
  browser on failure, and only passes `--no-sandbox` when running as root or
  explicitly asked.
- Examples: `auth-oauth2.json` step count matched its outline; `event-driven.json`
  gained the Stripe node its billing flow referenced; model names updated.
- `plugin.json` carries `homepage`, `repository`, `license`, `keywords`.

### Added
- `scripts/check.js` (no dependencies) + GitHub Actions CI: validates example
  JSON specs (mode keys, node references, step counts), SKILL.md frontmatter
  limits, template script syntax, and version consistency across manifests.

## [1.3.0] — 2026-08-04

Full code & architecture review pass. No breaking changes — regenerate your
diagram from the updated `template.html` to pick up the fixes.

### Fixed
- **Keyboard shortcuts no longer hijack browser/OS combos.** `Cmd/Ctrl/Alt`
  chords are ignored, so `Cmd+R` (reload), `Cmd+T` (new tab), and `Alt+←/→`
  (history) work normally instead of resetting the layout or toggling the theme.
- **Space on a focused node/button no longer double-fires.** Node `keydown`
  stops propagation and the global handler defers to focused controls, so a
  single Space does one thing.
- **Empty or missing flows no longer blank the whole diagram.** `applyStep`
  guards against a missing flow key or an empty `steps[]` and clamps the step
  index — a hand-edit mistake degrades gracefully instead of throwing at boot.
- **Stepping/autoplay skips "dead" steps** whose endpoints are hidden in the
  current mode (or reference a nonexistent node), so you never land on a frame
  with nothing lit.
- **Switching flow or mode stops autoplay,** preventing a stale timer from
  resuming playback on the new selection.
- **`note` / `onlineNote` flow fields now actually render** (a flow-level line
  under the player). They were documented but previously dead.
- **Consistent HTML escaping** for step `route` and `chips` (previously raw).

### Changed
- Theme toggle no longer rebuilds the SVG — wire/packet colors resolve from live
  CSS variables, so switching themes is cheaper and doesn't restart animations.
- Removed a dead layout read in `startDrag`.

### Added
- **`prefers-reduced-motion` support** — the flying packet is hidden and
  transitions collapse for users who ask for reduced motion.
- **Node button semantics** — nodes expose `role="button"` + a per-mode
  `aria-label`, and clicking a node now focuses it for keyboard follow-up.
- This `CHANGELOG.md`.

### Docs
- Fixed the Claude Code / OpenCode **manual-clone** install commands: they cloned
  the whole repo into the skills dir, nesting `SKILL.md` one level too deep so it
  was never discovered. They now clone to a temp dir and copy the skill folder.

## [1.2.0] — 2025

- Drag performance, correctness fixes, slimmer docs, consistency pass.

[1.5.0]: https://github.com/konraddzbik/architecture-diagram-skill/releases/tag/v1.5.0
[1.4.0]: https://github.com/konraddzbik/architecture-diagram-skill/releases/tag/v1.4.0
[1.3.0]: https://github.com/konraddzbik/architecture-diagram-skill/releases/tag/v1.3.0
[1.2.0]: https://github.com/konraddzbik/architecture-diagram-skill/commit/5ae0f77
