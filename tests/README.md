# Tests

- `spec.test.js`, `export.test.js` — `references/spec.js` lint / extract / diff / export. Node only.
- `mcp.test.js` — the MCP server (`mcp/server.js`: JSON-RPC, tools, file access, stdio) with Node only; its view (`mcp/viewer.html`) inside a mock MCP Apps host needs the browser setup below.
- `ui.test.js` — the diagram page itself, headless.
- `record.test.js` — `references/record.js`. The option checks, the PNG decoder, the GIF encoder (round-tripped through a GIF reader written in the test), `resample` and `downscale` need Node only, and pass without `puppeteer-core` (options are parsed before the driver loads). The recordings need the browser setup below and skip the same way as `ui.test.js`; the WebM/MP4 case runs only when ffmpeg is found. Every browser it spawns gets `PUPPETEER_NO_SANDBOX=1`.

## UI regression tests

Headless checks of `skills/architecture-diagram/assets/template.html` (raw, plus a filled fixture built in-test). Needs Chrome and `puppeteer-core`, nothing else:

    npm i --no-save --prefix /tmp/pptr puppeteer-core@24 mermaid@11   # name both: npm prunes what it isn't told about
    NODE_PATH=/tmp/pptr/node_modules PUPPETEER_EXECUTABLE_PATH="/path/to/chrome" node --test "tests/*.test.js"

`puppeteer-core` is resolved from the current directory first, then `NODE_PATH`; Chrome from `PUPPETEER_EXECUTABLE_PATH`, `CHROME_PATH` or the usual macOS/Linux install paths. Without them the suite is skipped locally and fails on CI.

Seasonal themes default to `"auto"` (date windows), so the tests must not depend on today's date. `open()` in `ui.test.js` pins the season once per browser context (`season: "off"` by default, guarded by a sessionStorage flag so reloads keep the viewer's choice), and emulates the `Europe/Warsaw` timezone. The `auto` tests mock only no-argument `new Date()` / `Date.now()`.
