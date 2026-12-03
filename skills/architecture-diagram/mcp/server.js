#!/usr/bin/env node
/* architecture-diagram — MCP server (stdio, zero dependencies, Node ≥ 18).

   Shows a generated architecture.html inline in MCP Apps hosts (Claude web /
   Desktop, VS Code Copilot, ChatGPT, Goose, Cursor, …) and lints it in any host.

     tools      show_architecture_diagram { path, flow?, mode?, step? }
                lint_architecture_diagram { path }
     resource   ui://architecture-diagram/viewer.html  (text/html;profile=mcp-app)

   Files: only *.html files (≤ 5 MB) inside the allowed roots are read:
     - the directories in ARCH_DIAGRAM_ROOTS (platform path delimiter, ":" or ";");
     - the client's MCP roots (roots/list), when the client offers them;
     - the working directory, unless it is "/" or the home directory (Claude
       Desktop starts servers in "/", which would allow the whole disk).
   With none of these, every call is refused with a hint. Symlinks are
   resolved before the check and the file is read through one descriptor.
   A file must also parse as a diagram (references/spec.js; nothing in it is
   executed here — the view runs it in the host's sandboxed frame).

   Claude Desktop (claude_desktop_config.json):
     { "mcpServers": { "architecture-diagram": {
         "command": "node",
         "args": ["/abs/path/to/skills/architecture-diagram/mcp/server.js"],
         "env": { "ARCH_DIAGRAM_ROOTS": "/abs/path/to/your/projects" } } } } */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fileURLToPath } = require("url");
const SPEC = require("../references/spec.js");

const VERSION = "1.7.0";
const VIEW_URI = "ui://architecture-diagram/viewer.html";
const MIME = "text/html;profile=mcp-app";
const UI_EXT = "io.modelcontextprotocol/ui";
const VIEWER = path.join(__dirname, "viewer.html");
const MAX_BYTES = 5 * 1024 * 1024;
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/* what the client told us at initialize, and the roots it lists */
const client = { capabilities: null, roots: [] };

/* ─── allowed roots ─────────────────────────────────────────────────── */
const real = r => { try{ return fs.realpathSync(path.resolve(r)); }catch(e){ return null; } };
function roots(){
  const list = String(process.env.ARCH_DIAGRAM_ROOTS || "").split(path.delimiter).map(r => r.trim()).filter(Boolean).map(real);
  client.roots.forEach(r => list.push(real(r)));
  const cwd = real(process.cwd()), broad = [real("/"), real(os.homedir()), path.parse(process.cwd()).root].filter(Boolean);
  if(cwd && !broad.includes(cwd)) list.push(cwd);
  return [...new Set(list.filter(Boolean))];
}
function inside(file, root){ const rel = path.relative(root, file); return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel)); }
/* Resolve a user-given path to a readable diagram file, or throw a message for the model. */
function resolveDiagram(p){
  if(typeof p !== "string" || !p.trim()) throw new Error("path is required (e.g. \"architecture.html\" or \"docs/architecture.html\")");
  const rs = roots();
  if(!rs.length && rootsPending) throw new Error("The client's workspace folders haven't arrived yet — try again in a moment.");
  if(!rs.length) throw new Error("No folder is allowed yet: set ARCH_DIAGRAM_ROOTS in this server's MCP config to the folder(s) holding your diagrams (the server was started in " + process.cwd() + ", which is too broad to allow).");
  const tries = path.isAbsolute(p) ? [p] : rs.map(r => path.join(r, p));
  for(const t of tries){
    let rp;
    try{ rp = fs.realpathSync(t); }catch(e){ continue; }
    if(!rs.some(r => inside(rp, r))) throw new Error(`${p} is outside the allowed folders (${rs.join(", ")}). Add its folder to ARCH_DIAGRAM_ROOTS.`);
    if(!/\.html?$/i.test(rp)) throw new Error(`${p} is not an .html file`);
    const st = fs.statSync(rp);
    if(!st.isFile()) throw new Error(`${p} is not a file`);
    if(st.size > MAX_BYTES) throw new Error(`${p} is larger than ${MAX_BYTES / 1048576} MB`);
    return rp;
  }
  throw new Error(`${p} was not found in ${rs.join(", ")}`);
}

/* Read the resolved file through one descriptor: no symlink may replace it after the check
   (O_NOFOLLOW where the platform has it), and never more than MAX_BYTES. */
function readDiagram(p){
  const file = resolveDiagram(p);
  let fd;
  try{
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const st = fs.fstatSync(fd);
    if(!st.isFile()) throw new Error(`${p} is not a file`);
    if(st.size > MAX_BYTES) throw new Error(`${p} is larger than ${MAX_BYTES / 1048576} MB`);
    const buf = Buffer.alloc(st.size);
    let n = 0, r;
    while(n < st.size && (r = fs.readSync(fd, buf, n, st.size - n, n)) > 0) n += r;
    return { file, html: buf.slice(0, n).toString("utf8").replace(/^\ufeff/, "") };
  }catch(e){
    if(e.code && typeof e.code === "string") throw new Error(`${p} can't be read (${e.code})`);
    throw e;
  }finally{ if(fd !== undefined) fs.closeSync(fd); }
}

/* ─── tools ─────────────────────────────────────────────────────────── */
const TOOLS = [
  {
    name: "show_architecture_diagram",
    title: "Show architecture diagram",
    description: "Open an interactive architecture diagram (an architecture.html made by the architecture-diagram skill) inline, optionally at a given flow, mode and step. Returns a text summary of its components and flows.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to the diagram, relative to the project root or absolute, e.g. \"architecture.html\"" },
        flow: { type: "string", description: "Flow key to open (see the summary), optional" },
        mode: { type: "string", description: "Mode key to open, e.g. \"prod\", optional" },
        step: { type: "integer", minimum: 1, description: "1-based step to open, optional" }
      },
      required: ["path"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    /* visibility: only the model calls it — the diagram running in the view can't */
    _meta: { ui: { resourceUri: VIEW_URI, visibility: ["model"] }, "ui/resourceUri": VIEW_URI }
  },
  {
    name: "lint_architecture_diagram",
    title: "Lint architecture diagram",
    description: "Check an architecture.html made by the architecture-diagram skill: broken script, unknown node ids, layout overlaps and crossings, missing evidence in grounded diagrams. Returns findings with rule codes and fix hints.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Path to the diagram, e.g. \"architecture.html\"" } },
      required: ["path"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ["model"] } }
  }
];

function summary(spec, file){
  const modes = spec.modes.map(m => `${m.key} (${m.label})`).join(", ");
  const lines = [
    `${spec.title || path.basename(file)} — ${spec.nodes.length} components, ${spec.flows.length} flows${modes ? ", modes: " + modes : ""}.`,
    spec.source && spec.source.commit ? `Grounded in ${spec.source.repo || "the repo"} @ ${spec.source.commit}.` : "Not grounded in a pinned commit.",
    "Components: " + spec.nodes.map(n => `${n.id} = ${n.label || n.id}${n.assumed !== undefined ? " (assumed)" : ""}`).join("; ") + ".",
    "Flows:"
  ];
  spec.flows.forEach(f => lines.push(`- ${f.key}: ${f.name || f.key} — ` + f.steps.map((s, i) => `${i + 1}. ${s.from}→${s.to} ${s.title || ""}`.trim()).join(" · ")));
  return lines.join("\n");
}

/* Hosts that declared the MCP Apps extension without our MIME type can't show the view:
   don't send them the page. A host that declared nothing still gets it (older hosts). */
function hostShowsViews(){
  const ext = client.capabilities && client.capabilities.extensions && client.capabilities.extensions[UI_EXT];
  if(!client.capabilities || !client.capabilities.extensions) return true;
  return !!ext && (!Array.isArray(ext.mimeTypes) || ext.mimeTypes.includes(MIME));
}
function callTool(name, args){
  if(!TOOLS.some(t => t.name === name)){ const e = new Error(`unknown tool: ${name}`); e.code = -32602; throw e; }
  args = args && typeof args === "object" ? args : {};
  const { file, html } = readDiagram(args.path);
  if(name === "lint_architecture_diagram"){
    const findings = SPEC.lint(html);
    const errors = findings.filter(f => f.severity === "error").length, warnings = findings.filter(f => f.severity === "warning").length;
    const text = findings.length
      ? findings.map(f => `${f.severity.toUpperCase()} ${f.code} ${f.message}${f.where ? " (" + f.where + ")" : ""} → ${f.hint}`).join("\n") + `\n${errors} error(s), ${warnings} warning(s)`
      : "lint OK";
    return { content: [{ type: "text", text }], structuredContent: { errors, warnings, findings } };
  }
  if(name === "show_architecture_diagram"){
    const p = SPEC.parseHtml(html);
    const fatal = p.findings.find(f => f.severity === "error" && /^AD00[1-6]$/.test(f.code));
    if(fatal) throw new Error(`${args.path} can't be shown: ${fatal.code} ${fatal.message}`);
    const spec = SPEC.buildSpec(p);
    if(!spec.nodes.length) throw new Error(`${args.path} is not an architecture diagram (no components)`);
    const view = {};
    if(typeof args.flow === "string" && spec.flows.some(f => f.key === args.flow)) view.flow = args.flow;
    if(typeof args.mode === "string" && spec.modes.some(m => m.key === args.mode)) view.mode = args.mode;
    if(Number.isInteger(args.step) && args.step >= 1) view.step = args.step;
    return {
      content: [{ type: "text", text: summary(spec, file) }],
      structuredContent: { title: spec.title, components: spec.nodes.length, flows: spec.flows.map(f => ({ key: f.key, name: f.name, steps: f.steps.length })), view },
      /* for the view only — keeps ~100–300 KB of HTML out of the model's context */
      _meta: hostShowsViews() ? { "architecture-diagram/html": html, "architecture-diagram/view": view } : undefined
    };
  }
}

/* ─── JSON-RPC over stdio (newline-delimited) ───────────────────────── */
function viewerResource(){
  return {
    uri: VIEW_URI, mimeType: MIME, text: fs.readFileSync(VIEWER, "utf8"),
    _meta: { ui: { prefersBorder: true, csp: { resourceDomains: ["https://fonts.googleapis.com", "https://fonts.gstatic.com"] } } }
  };
}
function handle(msg){
  const { method, params } = msg;
  switch(method){
    case "initialize":
      client.capabilities = (params && params.capabilities) || {};
      return {
        protocolVersion: PROTOCOLS.includes(params && params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: {}, resources: {}, extensions: { [UI_EXT]: {} } },
        serverInfo: { name: "architecture-diagram", title: "Architecture diagram", version: VERSION },
        instructions: "Use show_architecture_diagram to open an architecture.html made by the architecture-diagram skill (renders inline in hosts with MCP Apps), and lint_architecture_diagram to check one."
      };
    case "ping": return {};
    case "tools/list": return { tools: TOOLS };
    case "resources/list": return { resources: [{ uri: VIEW_URI, name: "architecture-diagram-viewer", title: "Architecture diagram viewer", mimeType: MIME }] };
    case "resources/templates/list": return { resourceTemplates: [] };
    case "resources/read":
      if(!params || params.uri !== VIEW_URI){ const e = new Error("unknown resource"); e.code = -32002; throw e; }
      return { contents: [viewerResource()] };
    case "tools/call":
      try{ return callTool(params && params.name, params && params.arguments); }
      catch(e){
        if(Number.isInteger(e.code)) throw e;          /* JSON-RPC errors; fs errors become tool errors */
        return { content: [{ type: "text", text: e.message }], isError: true };
      }
    default: { const e = new Error(`method not found: ${method}`); e.code = -32601; throw e; }
  }
}
function write(obj){ process.stdout.write(JSON.stringify(obj) + "\n"); }
/* server → client: ask for the client's roots (file:// URIs) when it offers them */
let nextId = 1, rootsPending = null;
const waiting = new Map();
/* Ask for the client's roots; tool calls wait for the answer (at most 2 s), so a call that
   races the reply isn't refused for lack of folders. */
function askRoots(){
  if(!(client.capabilities && client.capabilities.roots)) return;
  const id = "roots-" + nextId++;
  let done;
  const p = new Promise(r => { done = r; });
  const finish = () => { waiting.delete(id); if(rootsPending === p) rootsPending = null; done(); };
  rootsPending = p;
  waiting.set(id, res => {
    if(res) client.roots = ((res && res.roots) || []).map(r => { try{ return /^file:/i.test(r.uri) ? fileURLToPath(r.uri) : null; }catch(e){ return null; } }).filter(Boolean);
    finish();
  });
  setTimeout(finish, 2000).unref();
  write({ jsonrpc: "2.0", id, method: "roots/list" });
}
function onLine(line){
  if(!line.trim()) return;
  let msg;
  try{ msg = JSON.parse(line); }catch(e){ write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); return; }
  if(!msg || typeof msg !== "object") return;
  if(msg.method === undefined){                          /* a response to one of our requests */
    const done = waiting.get(msg.id);
    if(done) done(msg.result || null);       /* an error answer still ends the wait */
    return;
  }
  if(msg.method === "notifications/initialized" || msg.method === "notifications/roots/list_changed"){ askRoots(); return; }
  if(msg.method === "tools/call" && rootsPending){ rootsPending.then(() => respond(msg)); return; }
  respond(msg);
}
function respond(msg){
  const isRequest = msg.id !== undefined && msg.id !== null;
  try{
    const result = handle(msg);
    if(isRequest) write({ jsonrpc: "2.0", id: msg.id, result });
  }catch(e){
    if(isRequest) write({ jsonrpc: "2.0", id: msg.id, error: { code: Number.isInteger(e.code) ? e.code : -32603, message: e.message } });
  }
}

if(require.main === module){
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => {
    buf += chunk;
    if(buf.length > 16 * 1024 * 1024){ buf = ""; return; }   /* a runaway line is dropped, not buffered forever */
    let nl;
    while((nl = buf.indexOf("\n")) >= 0){ const line = buf.slice(0, nl); buf = buf.slice(nl + 1); onLine(line); }
  });
  process.stdin.on("end", () => { if(buf.trim()) onLine(buf); });
}
module.exports = { handle, onLine, resolveDiagram, readDiagram, TOOLS, VIEW_URI, MIME, _client: client };
