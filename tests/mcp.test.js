#!/usr/bin/env node
/* MCP server (skills/architecture-diagram/mcp/server.js) and its MCP Apps view
   (mcp/viewer.html). The JSON-RPC, path-security and stdio tests need Node
   only; the view test drives viewer.html inside a mock host page with
   puppeteer-core + Chrome (skipped locally without them, required in CI).
   Run: node --test "tests/*.test.js" */
"use strict";
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createRequire } = require("node:module");
const { buildFixture, buildGrounded } = require("./fixture.js");

const ROOT = path.resolve(__dirname, "..");
const SERVER_JS = path.join(ROOT, "skills/architecture-diagram/mcp/server.js");
const TEMPLATE = fs.readFileSync(path.join(ROOT, "skills/architecture-diagram/assets/template.html"), "utf8");
const FIXTURE = buildFixture(TEMPLATE);
const GROUNDED = buildGrounded(FIXTURE);

/* A project folder (the allowed root) and an outside folder, both real paths. */
const PROJECT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "arch-mcp-proj-")));
const OUTSIDE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "arch-mcp-out-")));
fs.mkdirSync(path.join(PROJECT, "docs"));
fs.writeFileSync(path.join(PROJECT, "architecture.html"), GROUNDED);
fs.writeFileSync(path.join(PROJECT, "docs", "broken.html"), FIXTURE.replace("const flows", "const flows = ;"));
fs.writeFileSync(path.join(PROJECT, "notes.txt"), "not a diagram");
fs.writeFileSync(path.join(PROJECT, "page.html"), "<!DOCTYPE html><title>x</title><p>hello</p>");
fs.writeFileSync(path.join(OUTSIDE, "secret.html"), FIXTURE);
let symlinked = false;
try{ fs.symlinkSync(path.join(OUTSIDE, "secret.html"), path.join(PROJECT, "link.html")); symlinked = true; }catch(e){}

/* The server reads its roots from cwd + ARCH_DIAGRAM_ROOTS at call time. */
process.chdir(PROJECT);
delete process.env.ARCH_DIAGRAM_ROOTS;
const SERVER = require(SERVER_JS);
const call = (name, args) => SERVER.handle({ method: "tools/call", params: { name, arguments: args } });
const text = r => r.content.map(c => c.text).join("\n");

describe("MCP server: protocol", ()=>{
  test("initialize advertises tools, resources and the MCP Apps extension", ()=>{
    const r = SERVER.handle({ method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {} } });
    assert.equal(r.protocolVersion, "2025-11-25");
    assert.deepEqual(r.capabilities.extensions, { "io.modelcontextprotocol/ui": {} });
    assert.ok(r.capabilities.tools && r.capabilities.resources);
    assert.equal(r.serverInfo.name, "architecture-diagram");
    assert.match(r.serverInfo.version, /^\d+\.\d+\.\d+$/);
  });
  test("the show tool links the ui:// view; the lint tool has no UI", ()=>{
    const { tools } = SERVER.handle({ method: "tools/list" });
    const show = tools.find(t => t.name === "show_architecture_diagram");
    const lint = tools.find(t => t.name === "lint_architecture_diagram");
    assert.equal(show._meta.ui.resourceUri, "ui://architecture-diagram/viewer.html");
    assert.equal(show._meta["ui/resourceUri"], show._meta.ui.resourceUri, "legacy key kept for older hosts");
    assert.equal(lint._meta.ui.resourceUri, undefined);
    tools.forEach(t => {
      assert.equal(t.annotations.readOnlyHint, true);
      assert.deepEqual(t.inputSchema.required, ["path"]);
      assert.deepEqual(t._meta.ui.visibility, ["model"], "the diagram in the view can't call tools");
    });
  });
  test("resources: the viewer is text/html;profile=mcp-app and only that URI is readable", ()=>{
    const { resources } = SERVER.handle({ method: "resources/list" });
    assert.deepEqual(resources.map(r => [r.uri, r.mimeType]), [[SERVER.VIEW_URI, "text/html;profile=mcp-app"]]);
    const c = SERVER.handle({ method: "resources/read", params: { uri: SERVER.VIEW_URI } }).contents[0];
    assert.equal(c.mimeType, "text/html;profile=mcp-app");
    assert.match(c.text, /^<!DOCTYPE html>/);
    assert.match(c.text, /ui\/initialize/);
    assert.ok(c._meta.ui.csp.resourceDomains.includes("https://fonts.gstatic.com"));
    assert.throws(() => SERVER.handle({ method: "resources/read", params: { uri: "ui://other" } }), e => e.code === -32002);
    assert.throws(() => SERVER.handle({ method: "resources/read", params: { uri: "file:///etc/passwd" } }), e => e.code === -32002);
  });
  test("unknown method and unknown tool are JSON-RPC errors (tool name checked before any file access)", ()=>{
    assert.throws(() => SERVER.handle({ method: "nope" }), e => e.code === -32601);
    assert.throws(() => call("rm_rf", { path: "architecture.html" }), e => e.code === -32602);
    assert.throws(() => SERVER.handle({ method: "tools/call" }), e => e.code === -32602);
  });
  test("an unknown protocol version is answered with a supported one", ()=>{
    assert.equal(SERVER.handle({ method: "initialize", params: { protocolVersion: "1999-01-01", capabilities: {} } }).protocolVersion, "2025-11-25");
    assert.equal(SERVER.handle({ method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } }).protocolVersion, "2025-06-18");
  });
  test("a host that declared MCP Apps without our MIME type gets no page in _meta", ()=>{
    try{
      SERVER.handle({ method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/x-other"] } } } } });
      assert.equal(call("show_architecture_diagram", { path: "architecture.html" })._meta, undefined);
      SERVER.handle({ method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } } });
      assert.equal(typeof call("show_architecture_diagram", { path: "architecture.html" })._meta["architecture-diagram/html"], "string");
    }finally{ SERVER._client.capabilities = null; }
  });
});

describe("MCP server: tools", ()=>{
  test("show: summary for the model, HTML only in _meta for the view", ()=>{
    const r = call("show_architecture_diagram", { path: "architecture.html", flow: "flow_b", mode: "prod", step: 3 });
    assert.ok(!r.isError, text(r));
    assert.match(text(r), /components, \d+ flows/);
    assert.match(text(r), /Grounded in https:\/\/github\.com\/acme\/shop @ 3f2c1ab9d0e4/);
    assert.match(text(r), /seed = Seeder \(assumed\)/);
    assert.doesNotMatch(text(r), /<html|<script/i, "no page markup in the model's context");
    assert.equal(r._meta["architecture-diagram/html"], GROUNDED);
    assert.deepEqual(r._meta["architecture-diagram/view"], { flow: "flow_b", mode: "prod", step: 3 });
    assert.deepEqual(r.structuredContent.view, { flow: "flow_b", mode: "prod", step: 3 });
  });
  test("show: unknown flow / mode and bad step are dropped, not passed to the page", ()=>{
    const r = call("show_architecture_diagram", { path: "architecture.html", flow: "x\"><script>", mode: "staging", step: 0 });
    assert.deepEqual(r._meta["architecture-diagram/view"], {});
  });
  test("show: a broken diagram or a non-diagram page is a tool error with the reason", ()=>{
    const b = call("show_architecture_diagram", { path: "docs/broken.html" });
    assert.equal(b.isError, true);
    assert.match(text(b), /can't be shown: AD00\d/);
    const p = call("show_architecture_diagram", { path: "page.html" });
    assert.equal(p.isError, true);
    assert.match(text(p), /AD001|not an architecture diagram/);
  });
  test("lint: findings with codes, structured counts", ()=>{
    const ok = call("lint_architecture_diagram", { path: "architecture.html" });
    assert.equal(text(ok), "lint OK");
    assert.equal(ok.structuredContent.errors, 0);
    const bad = call("lint_architecture_diagram", { path: path.join(PROJECT, "docs", "broken.html") });
    assert.match(text(bad), /^ERROR AD00\d /m);
    assert.ok(bad.structuredContent.errors >= 1);
  });
});

describe("MCP server: file access", ()=>{
  const err = (p) => { const r = call("lint_architecture_diagram", { path: p }); assert.equal(r.isError, true, "expected refusal for " + p); return text(r); };
  test("missing path, missing file, non-html", ()=>{
    assert.match(err(""), /path is required/);
    assert.match(err("nope.html"), /was not found/);
    assert.match(err("notes.txt"), /not an \.html file/);
    assert.match(err("docs"), /not an \.html file|not a file/);
  });
  test("outside the allowed roots: absolute path, ../ traversal", ()=>{
    assert.match(err(path.join(OUTSIDE, "secret.html")), /outside the allowed folders/);
    assert.match(err(path.join("..", path.basename(OUTSIDE), "secret.html")), /outside the allowed folders/);
  });
  test("a symlink inside the project that points outside is refused", { skip: !symlinked && "symlinks not permitted here" }, ()=>{
    assert.match(err("link.html"), /outside the allowed folders/);
  });
  test("ARCH_DIAGRAM_ROOTS adds folders (platform delimiter)", ()=>{
    process.env.ARCH_DIAGRAM_ROOTS = ["/nonexistent-root", OUTSIDE].join(path.delimiter);
    try{
      const r = call("lint_architecture_diagram", { path: path.join(OUTSIDE, "secret.html") });
      assert.ok(!r.isError, text(r));
      assert.equal(SERVER.resolveDiagram(path.join(OUTSIDE, "secret.html")), path.join(OUTSIDE, "secret.html"));
    }finally{ delete process.env.ARCH_DIAGRAM_ROOTS; }
  });
  test("an unreadable file is a tool error, never a JSON-RPC error with a string code", { skip: process.getuid && process.getuid() === 0 && "root reads everything" }, ()=>{
    const locked = path.join(PROJECT, "locked.html");
    fs.writeFileSync(locked, GROUNDED); fs.chmodSync(locked, 0o000);
    try{ assert.match(err("locked.html"), /can't be read \(EACCES\)/); }finally{ fs.chmodSync(locked, 0o644); fs.unlinkSync(locked); }
  });
  test("started in / or the home folder, the working directory is not a root", ()=>{
    const cwd = process.cwd();
    try{
      process.chdir("/");
      assert.match(err(path.join(PROJECT, "architecture.html")), /No folder is allowed yet: set ARCH_DIAGRAM_ROOTS/);
      process.chdir(os.homedir());
      assert.match(err(path.join(PROJECT, "architecture.html")), /No folder is allowed yet|outside the allowed folders/);
    }finally{ process.chdir(cwd); }
  });
  test("the client's MCP roots (roots/list) are allowed folders", ()=>{
    const cwd = process.cwd(), out = [];
    const orig = process.stdout.write;
    try{
      process.chdir("/");
      SERVER.handle({ method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: { roots: { listChanged: true } } } });
      process.stdout.write = (chunk) => { out.push(JSON.parse(chunk)); return true; };
      SERVER.onLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
      process.stdout.write = orig;
      assert.equal(out.length, 1); assert.equal(out[0].method, "roots/list");
      SERVER.onLine(JSON.stringify({ jsonrpc: "2.0", id: out[0].id, result: { roots: [{ uri: require("node:url").pathToFileURL(OUTSIDE).href, name: "out" }] } }));
      const r = call("lint_architecture_diagram", { path: path.join(OUTSIDE, "secret.html") });
      assert.ok(!r.isError, text(r));
      assert.match(err(path.join(PROJECT, "architecture.html")), /outside the allowed folders/);
    }finally{ process.stdout.write = orig; process.chdir(cwd); SERVER._client.roots = []; SERVER._client.capabilities = null; }
  });
  test("a file whose name starts with .. inside a root is not 'outside'", ()=>{
    const f = path.join(PROJECT, "..top.html");
    fs.writeFileSync(f, GROUNDED);
    try{ assert.ok(!call("lint_architecture_diagram", { path: "..top.html" }).isError); }finally{ fs.unlinkSync(f); }
  });
  test("files over 5 MB are refused before reading", ()=>{
    const big = path.join(PROJECT, "big.html");
    fs.writeFileSync(big, "<!DOCTYPE html>" + " ".repeat(5 * 1024 * 1024 + 1));
    try{ assert.match(err("big.html"), /larger than 5 MB/); }finally{ fs.unlinkSync(big); }
  });
});

describe("MCP server: stdio transport", ()=>{
  test("started in /, a tool call that races the client's roots waits for them", async ()=>{
    const child = spawn(process.execPath, [SERVER_JS], { cwd: "/", env: Object.assign({}, process.env, { ARCH_DIAGRAM_ROOTS: "" }), stdio: ["pipe", "pipe", "inherit"] });
    const lines = [];
    let buf = "";
    child.stdout.on("data", d => { buf += d; let i; while((i = buf.indexOf("\n")) >= 0){ lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    const send = o => child.stdin.write(JSON.stringify(o) + "\n");
    const until = async (fn, ms = 4000) => { const t = Date.now() + ms; while(!fn() && Date.now() < t) await new Promise(r => setTimeout(r, 20)); };
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: { roots: { listChanged: true } }, clientInfo: { name: "t", version: "1" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "lint_architecture_diagram", arguments: { path: path.join(PROJECT, "architecture.html") } } });
    await until(() => lines.some(l => l.method === "roots/list"));
    const ask = lines.find(l => l.method === "roots/list");
    assert.ok(ask, "server asked for roots");
    assert.ok(!lines.some(l => l.id === 2), "the call waits for the roots");
    send({ jsonrpc: "2.0", id: ask.id, result: { roots: [{ uri: require("node:url").pathToFileURL(PROJECT).href }] } });
    await until(() => lines.some(l => l.id === 2));
    child.stdin.end();
    await new Promise(r => child.on("close", r));
    const r = lines.find(l => l.id === 2);
    assert.equal(r.result.content[0].text, "lint OK");
  });
  test("newline-delimited JSON-RPC; notifications get no reply; bad JSON is a parse error", async ()=>{
    const child = spawn(process.execPath, [SERVER_JS], { cwd: PROJECT, stdio: ["pipe", "pipe", "inherit"] });
    const lines = [];
    let buf = "";
    child.stdout.on("data", d => { buf += d; let i; while((i = buf.indexOf("\n")) >= 0){ lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    const send = o => child.stdin.write((typeof o === "string" ? o : JSON.stringify(o)) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send("{not json");
    send({ jsonrpc: "2.0", id: "b", method: "tools/call", params: { name: "show_architecture_diagram", arguments: { path: "architecture.html" } } });
    send({ jsonrpc: "2.0", id: 3, method: "bogus" });
    const deadline = Date.now() + 5000;
    while(lines.length < 4 && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
    child.stdin.end();
    await new Promise(r => child.on("close", r));
    assert.equal(lines.length, 4, JSON.stringify(lines).slice(0, 400));
    assert.equal(lines[0].id, 1);
    assert.equal(lines[0].result.serverInfo.name, "architecture-diagram");
    assert.equal(lines[1].error.code, -32700);
    assert.equal(lines[2].id, "b");
    assert.equal(lines[2].result._meta["architecture-diagram/html"].length, GROUNDED.length);
    assert.deepEqual([lines[3].id, lines[3].error.code], [3, -32601]);
  });
});

/* ─── the MCP Apps view inside a mock host ──────────────────────────── */
function loadPuppeteer(){
  try{ return createRequire(path.join(process.cwd(), "/"))("puppeteer-core"); }catch(e){}
  try{ return require("puppeteer-core"); }catch(e){}
  return null;
}
function findChrome(){
  const env = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH;
  if(env) return env;
  return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(p => fs.existsSync(p)) || null;
}
const puppeteer = loadPuppeteer();
const CHROME = findChrome();
const SKIP = (!puppeteer || !CHROME) ? "needs puppeteer-core and Chrome (see tests/README.md)" : false;
if(SKIP && process.env.CI) throw new Error("MCP view test " + SKIP);

/* Host page: a sandboxed iframe (srcdoc, like most hosts) answering the view's
   ui/initialize, then sending the tool result; it logs what the view sends. */
/* poll the view's fullscreen class (slow CI runners need more than a fixed sleep) */
async function fsSettles(frame, want, ms = 3000){
  const t0 = Date.now();
  let v;
  while((v = await frame.evaluate(() => document.body.classList.contains("is-fullscreen"))) !== want && Date.now() - t0 < ms)
    await new Promise(r => setTimeout(r, 50));
  return v;
}
async function hostWith(browser, viewerHtml, toolResult, opts){
  opts = Object.assign({ modes: ["inline", "fullscreen"], grant: null, startMode: "inline" }, opts);
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 1000 });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.setContent("<!DOCTYPE html><body style='margin:0'><iframe id=f sandbox='allow-scripts allow-same-origin' style='width:1300px;height:640px;border:0'></iframe></body>");
  await page.evaluate((html, result, opts) => {
    window.log = [];
    const f = document.getElementById("f");
    const reply = (id, res) => f.contentWindow.postMessage({ jsonrpc: "2.0", id, result: res }, "*");
    window.addEventListener("message", ev => {
      const m = ev.data;
      if(ev.source !== f.contentWindow || !m || m.jsonrpc !== "2.0") return;
      window.log.push(m);
      if(m.method === "ui/initialize") reply(m.id, { protocolVersion: "2026-01-26", hostInfo: { name: "mock", version: "1" }, hostCapabilities: {}, hostContext: { theme: "dark", displayMode: opts.startMode, availableDisplayModes: opts.modes } });
      if(m.method === "ui/notifications/size-changed") f.style.height = m.params.height + "px";   /* a host that applies the size */
      if(m.method === "ui/notifications/initialized") setTimeout(() => f.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: result }, "*"), 30);
      if(m.method === "ui/request-display-mode") reply(m.id, { mode: opts.grant || m.params.mode });
    });
    f.srcdoc = html;
  }, viewerHtml, toolResult, opts);
  const frame = async () => {
    const deadline = Date.now() + 5000;
    while(Date.now() < deadline){
      const fr = page.frames().find(x => x !== page.mainFrame());
      if(fr){ try{ if(await fr.evaluate(() => typeof archValidate === "function" && !!document.querySelector("#wires .wire"))) return fr; }catch(e){} }
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error("diagram did not render in the view");
  };
  return { page, errors, frame, log: () => page.evaluate(() => window.log) };
}

describe("MCP Apps view (viewer.html) in a mock host", { skip: SKIP }, ()=>{
  let browser;
  const viewer = SERVER.handle({ method: "resources/read", params: { uri: SERVER.VIEW_URI } }).contents[0].text;
  before(async () => { browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: process.env.CI ? ["--no-sandbox"] : [] }); });
  after(async () => { if(browser) await browser.close(); });

  test("handshake, render on the requested view, size reports, fullscreen asks the host", async ()=>{
    const result = call("show_architecture_diagram", { path: "architecture.html", flow: "flow_b", mode: "prod", step: 3 });
    const h = await hostWith(browser, viewer, result);
    const fr = await h.frame();
    await new Promise(r => setTimeout(r, 250));     /* the view is applied after the diagram's boot frames */
    const inner = await fr.evaluate(() => ({ lint: archValidate(), view: [state.flow, state.mode, state.step], wires: document.querySelectorAll("#wires .wire").length }));
    assert.deepEqual(inner.lint, []);
    assert.deepEqual(inner.view, ["flow_b", "prod", 2]);
    assert.ok(inner.wires > 0);
    await fr.evaluate(() => toggleFullscreen(true));
    await new Promise(r => setTimeout(r, 200));
    const log = await h.log();
    const methods = log.map(m => m.method);
    assert.equal(methods[0], "ui/initialize");
    assert.equal(log[0].params.protocolVersion, "2026-01-26");
    assert.ok(methods.includes("ui/notifications/initialized"));
    const size = log.filter(m => m.method === "ui/notifications/size-changed").pop();
    assert.ok(size && size.params.height > 300, "reports its height: " + JSON.stringify(size));
    const dm = log.find(m => m.method === "ui/request-display-mode");
    assert.deepEqual(dm && dm.params, { mode: "fullscreen" });
    assert.deepEqual(h.errors, []);
    await h.page.close();
  });
  test("the frame can shrink again: height follows the content, not the viewport", async ()=>{
    const h = await hostWith(browser, viewer, call("show_architecture_diagram", { path: "architecture.html" }));
    const fr = await h.frame();
    const sizes = async () => (await h.log()).filter(m => m.method === "ui/notifications/size-changed").map(m => m.params.height);
    /* wait until the reported height settles (fonts / late reflow on slow CI runners) before taking the baseline */
    let natural, stable = 0;
    for(let i = 0; i < 50 && stable < 3; i++){
      await new Promise(r => setTimeout(r, 200));
      const last = (await sizes()).pop();
      stable = (last !== undefined && last === natural) ? stable + 1 : 0;
      natural = last;
    }
    await h.page.evaluate(() => { document.getElementById("f").style.height = "2400px"; });   /* e.g. host went fullscreen and back */
    await new Promise(r => setTimeout(r, 300));
    await h.page.evaluate(h0 => { document.getElementById("f").style.height = h0 + "px"; }, natural);
    await new Promise(r => setTimeout(r, 300));
    const all = await sizes();
    assert.ok(all.every(x => x < 2400), "never reports the frame's own height: " + all.join(","));
    assert.ok(Math.abs(all[all.length - 1] - natural) <= 4, `${all.join(",")} vs ${natural}`);
    assert.ok(await fr.evaluate(() => document.body.getBoundingClientRect().height < 2000));
    await h.page.close();
  });
  test("a host without fullscreen: F keeps the inline layout and asks nothing", async ()=>{
    const h = await hostWith(browser, viewer, call("show_architecture_diagram", { path: "architecture.html" }), { modes: ["inline"] });
    const fr = await h.frame();
    await fr.evaluate(() => toggleFullscreen(true));
    await new Promise(r => setTimeout(r, 200));
    assert.equal(await fr.evaluate(() => document.body.classList.contains("is-fullscreen")), false);
    assert.equal((await h.log()).filter(m => m.method === "ui/request-display-mode").length, 0);
    await h.page.close();
  });
  test("the host's answer and host-context-changed decide the layout; unknown requests get -32601", async ()=>{
    const h = await hostWith(browser, viewer, call("show_architecture_diagram", { path: "architecture.html" }), { grant: "inline" });
    const fr = await h.frame();
    await fr.evaluate(() => toggleFullscreen(true));                     /* host answers "inline" */
    await new Promise(r => setTimeout(r, 200));
    assert.equal(await fr.evaluate(() => document.body.classList.contains("is-fullscreen")), false);
    /* the host switches to fullscreen itself, then back (its own button) */
    const post = msg => h.page.evaluate(m => document.getElementById("f").contentWindow.postMessage(m, "*"), msg);
    await post({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: "fullscreen" } });
    await new Promise(r => setTimeout(r, 150));
    assert.equal(await fsSettles(fr, true), true);
    await post({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: "inline" } });
    await new Promise(r => setTimeout(r, 150));
    assert.equal(await fsSettles(fr, false), false);
    await post({ jsonrpc: "2.0", id: 97, method: "ui/some-future-request", params: {} });
    await new Promise(r => setTimeout(r, 150));
    const resp = (await h.log()).find(m => m.id === 97);
    assert.equal(resp && resp.error && resp.error.code, -32601);
    await h.page.close();
  });
  test("host-chosen modes: pip is not overridden, a view opened in fullscreen lays out fullscreen", async ()=>{
    const h = await hostWith(browser, viewer, call("show_architecture_diagram", { path: "architecture.html" }));
    const fr = await h.frame();
    await fr.evaluate(() => toggleFullscreen(true));
    await new Promise(r => setTimeout(r, 150));
    await h.page.evaluate(() => document.getElementById("f").contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: "pip" } }, "*"));
    await new Promise(r => setTimeout(r, 200));
    const reqs = (await h.log()).filter(m => m.method === "ui/request-display-mode").map(m => m.params.mode);
    assert.deepEqual(reqs, ["fullscreen"], "no request after the host's own switch to pip");
    await h.page.close();
    const h2 = await hostWith(browser, viewer, call("show_architecture_diagram", { path: "architecture.html" }), { startMode: "fullscreen" });
    const fr2 = await h2.frame();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(await fsSettles(fr2, true), true);
    assert.deepEqual((await h2.log()).filter(m => m.method === "ui/request-display-mode"), []);
    await h2.page.close();
  });
  test("a tool error is shown as text, and messages from other windows are ignored", async ()=>{
    const result = call("show_architecture_diagram", { path: "page.html" });
    const h = await hostWith(browser, viewer, result);
    await new Promise(r => setTimeout(r, 400));
    const fr = h.page.frames().find(x => x !== h.page.mainFrame());
    assert.match(await fr.evaluate(() => document.getElementById("wait").textContent), /AD001|not an architecture diagram/);
    /* a message posted by the view to itself (not the host) must not render anything */
    await fr.evaluate(html => window.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { "architecture-diagram/html": html } } }, "*"),
      call("show_architecture_diagram", { path: "architecture.html" })._meta["architecture-diagram/html"]);
    await new Promise(r => setTimeout(r, 200));
    assert.equal(await fr.evaluate(() => typeof archValidate), "undefined");
    await h.page.close();
  });
});
