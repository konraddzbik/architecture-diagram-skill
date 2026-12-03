# Validating a generated diagram

Three checks, from cheapest to most thorough. Run every one your environment allows; a diagram that fails any of them is not done.

`<skill-dir>` below is the folder that holds this skill's `SKILL.md`. Run the commands from the user's project (where `architecture.html` is), not from the skill folder.

---

## 1. `spec.js lint` — needs only `node`

```bash
node <skill-dir>/references/spec.js lint architecture.html          # human-readable
node <skill-dir>/references/spec.js lint architecture.html --json   # for a fix-and-re-run loop
```

| Exit | Meaning |
|---|---|
| `0` | Clean (`info` findings only) |
| `2` | Warnings — fix them, or say in `architecture.md` why one stays |
| `1` | Errors — the page is blank, broken or wrong; fix every one |

Every finding carries a rule code, a fix hint, and where it applies (the node id, or the flow and step; `AD002` also gives the file line):

| Code | Severity | What it catches |
|---|---|---|
| `AD001`–`AD005` | error | The script can't run: no/unclosed `flows` object, `${…}` in a backtick string (with its line), a raw `</script>` cutting the script short, a raw `<!--`, a syntax error in `flows`, `state` or `SOURCE` |
| `AD006`, `AD007` | error | Past the hard limits (5 MB file, 200 flows, 1,000 steps per flow, 500 nodes) / more than 500 findings — refused instead of processed slowly |
| `AD010` | error | A step's `from`/`to` is not a node id |
| `AD011`, `AD012` | error | Missing/duplicate node id; missing role or a role without a color rule |
| `AD014` | error / warning | Tab without a flow / flow without a tab, duplicate tabs |
| `AD015` | error | Flow without steps; step that isn't an object; step without `title`/`color`, undefined color variable, a text field that isn't text, unsupported `parallel` |
| `AD016`–`AD019` | warning | Per-mode keys or `data-*-<mode>` that match no mode, unknown `data-modes`/`onlyMode`, a step that can never play, bad `state.mode`/`state.flow` |
| `AD020` | error | Leftover `{{PLACEHOLDER}}` |
| `AD030` | warning | More than 12 nodes visible at once |
| `AD031` | warning | Two wires of one flow cross (straight-line estimate on the authored grid) |
| `AD032` | warning | Nodes < 24% apart in a row, or past `left` 78% / `top` 70% — they overlap or clip at 1280px |
| `AD040`, `AD041` | warning | Grounded diagram (`SOURCE.commit` set): a node or step with neither evidence nor `assumed` |
| `AD042` | error | A malformed evidence ref — must be repo-relative `path`, `path:line` or `path:start-end` (no absolute or `../` paths, lines from 1, start ≤ end) |
| `AD043` | warning | `SOURCE.repo` is not an https URL (evidence shows as plain text) |
| `AD044` | warning | Nodes or steps cite evidence but `SOURCE.commit` is empty — the refs aren't pinned, linked or checked |
| `AD045` | info | Something is `assumed` without a reason — write `assumed:"why"` so the Assumptions list can say why |
| `AD050` | info | Not grounded — fine for a design, wrong if you read a real repo |

The tool never executes anything from the file: it reads the `flows` / `state` / `SOURCE` objects with a strict parser for plain data (strings, numbers, `true`/`false`/`null`, arrays, objects, `+` between strings, comments). A variable, function call, getter or regex in them is reported as `AD005` — keep these objects plain data. That makes it safe to run on diagrams from repos you don't trust: it reads the page the way a browser tokenizes it (comments skipped, a script ends at any `</script` + whitespace, `/` or `>`), works in linear time, and refuses inputs past its hard limits (`AD006`) instead of slowing down.

### Diffing two versions

```bash
node <skill-dir>/references/spec.js extract architecture.html > architecture.spec.json   # normalized, deterministic
node <skill-dir>/references/spec.js diff old/architecture.html architecture.html          # Markdown, ready for a PR
```

`diff` accepts HTML or an extracted JSON spec on either side and lists added/removed/changed components, modes, the source commit, and per-flow step changes (`+` / `−` / `~`); added components and steps show their evidence (`src …`) or _(assumed: why)_. `--exit-code` exits `1` when anything changed (exit `2` means a file could not be read as a diagram or spec — a broken file is never diffed as "everything removed"); `--level=3` starts at `###` so the output nests under a heading in `architecture.md`. `window.archSpec()` in the page returns the same JSON as `extract`.

To check a diagram on every pull request, steps like these do it (the skill folder must be in the repo or on the runner; the diff step is skipped when the base branch has no diagram yet):

```yaml
- run: node path/to/architecture-diagram/references/spec.js lint docs/architecture.html
- if: github.event_name == 'pull_request'
  env:
    BASE: ${{ github.base_ref }}
  run: |
    git fetch --depth=1 origin "$BASE"
    if git show "origin/$BASE:docs/architecture.html" > "$RUNNER_TEMP/base.html" 2>/dev/null; then
      node path/to/architecture-diagram/references/spec.js diff "$RUNNER_TEMP/base.html" docs/architecture.html >> "$GITHUB_STEP_SUMMARY"
    fi
```

---

### Exporting static copies

```bash
node <skill-dir>/references/spec.js export architecture.html --mermaid [--flow=key] [--mode=key] [--level=3]   # Markdown, one mermaid code block per flow
node <skill-dir>/references/spec.js export architecture.html --mermaid --raw                                 # bare Mermaid, no Markdown
node <skill-dir>/references/spec.js export architecture.html --drawio [--mode=key] > architecture.drawio     # draw.io / diagrams.net
```

- **Mermaid:** each flow becomes a `sequenceDiagram` (participants in order of first use, numbered steps, `step title — route` as the message). A flow is drawn in its `onlyMode`, else in `--mode`, else in the first mode; per-mode labels follow that mode. A step whose component is hidden in that mode is left out and its number skipped, so numbers match the page (the Markdown and stderr name the skipped steps). Assumed steps use a dashed arrow and say *(assumed)*. Characters Mermaid would read as syntax (`; # < > " %`) are written as entity codes, so no label can end a statement, open HTML or carry a `%%{init}%%` directive. An unknown `--mode` or `--flow` is an error that lists the valid keys.
- **draw.io:** one page with every component of the chosen mode at its position in the HTML, coloured by role (assumed ones dashed), and one edge per directed pair labelled with the flows (those that can play in that mode) and step numbers that use it. Components with evidence carry a tooltip of their refs and, with `SOURCE.commit` + an https `SOURCE.repo`, a link to the first ref at that commit, built with `SOURCE.link` exactly as the page builds it.
- Both are snapshots generated from the HTML: payloads, chips and the step player stay in the interactive file. Regenerate them after every change.

---

## 2. `screenshot.js` — needs `puppeteer-core` and a Chrome/Chromium binary

```bash
node <skill-dir>/references/screenshot.js architecture.html /tmp/arch-preview
```

It renders the page in headless Chrome, prints the page's own integrity warnings and any JavaScript errors, and saves full-page captures (desktop per mode/flow, a mid-flow step, phone width) to the output directory. Leave the second argument out to write the PNGs next to the HTML.

| Exit | Meaning | What to do |
|---|---|---|
| `0` | Rendered cleanly, no warnings | Look at the captures (below) |
| `1` | The page threw, the diagram script never ran (`window.archValidate` missing and no wires drawn — an unescaped `</script>`, or `<!--` before a `<script` inside a JS string), or the run failed (no driver, browser or file) | Fix the HTML, or install what's missing |
| `2` | Rendered, but the integrity check reported warnings | Fix each printed warning |

`puppeteer-core` is looked up in the current directory first, then next to the script and on `NODE_PATH`. To keep the user's project clean, install it in a temp dir and point `NODE_PATH` there:

```bash
npm i --prefix /tmp/arch-shot puppeteer-core
NODE_PATH=/tmp/arch-shot/node_modules node <skill-dir>/references/screenshot.js architecture.html /tmp/arch-preview
```

Set `PUPPETEER_EXECUTABLE_PATH=/path/to/chrome` if the browser isn't found automatically.

**Look at the canvas captures** (read the PNGs) — exit 0 doesn't prove the layout:
- No two tiles overlap, and no tile is cut off at the right or bottom edge of the canvas.
- Wires between neighbors are long enough to see, and their step-number labels don't pile up.
- Every flow's path reads left to right, without needless crossings.

If tiles overlap or clip, re-place them on the grid in `flow-design-patterns.md` → "The four-column canvas".

---

## 3. No Node, no Chrome — the browser console

Open `architecture.html` in any browser and open the developer console. The page lints itself at boot and logs every problem it finds; `window.archValidate()` returns the same list (an empty array means clean). If `archValidate` is undefined, the diagram script never ran — look for an unescaped `</script>`, a `<!--` in a string, or a `${…}` in a backtick payload.

When none of this is possible (e.g. no tool execution at all), say so when you present the files, and at least re-read the `flows` object against the node ids and tabs by hand.
