#!/usr/bin/env node
/* architecture-diagram — static spec tool (zero dependencies, Node ≥ 18).

   node spec.js lint    architecture.html [--json]       check a generated diagram
   node spec.js extract architecture.html [--full]       print its normalized spec (JSON)
   node spec.js diff    old.html|old.json new.html|new.json [--exit-code] [--level=N]
                                                         Markdown "what changed in the architecture"

   lint exit codes: 0 = clean (info only), 2 = warnings, 1 = errors (or unreadable input).
   diff exit codes: 0, or with --exit-code 1 when the architecture changed.

   `extract` returns the same object as `window.archSpec()` in the page, so a
   diagram can be diffed and reviewed without a browser. The flows/state/SOURCE
   object literals are evaluated in an empty `vm` context — the same code the
   browser runs when the file is opened; use it on files you would open anyway. */
"use strict";
const fs = require("fs");
const vm = require("vm");

/* ─── small helpers ─────────────────────────────────────────────────── */
const ENT = { amp:"&", lt:"<", gt:">", quot:'"', apos:"'", nbsp:" ", larr:"←", rarr:"→", uarr:"↑", darr:"↓", ndash:"–", mdash:"—", middot:"·", hellip:"…", times:"×" };
function decode(s){
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e)=>{
    if(e[0] === "#") return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return Object.prototype.hasOwnProperty.call(ENT, e.toLowerCase()) ? ENT[e.toLowerCase()] : m;
  });
}
const collapse = s => String(s == null ? "" : s).replace(/[\s ]+/g, " ").trim();
const textOf = html => collapse(decode(String(html).replace(/<[^>]*>/g, "")));
function attrs(str){
  const out = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while((m = re.exec(str))) out[m[1].toLowerCase()] = decode(m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : "");
  return out;
}
const hasClass = (a, c) => (a.class || "").split(/\s+/).includes(c);
const lineAt = (text, idx) => text.slice(0, idx).split("\n").length;

/* Evidence refs: repo-relative "path", "path:12" or "path:12-40"; several separated by ";" (attribute) or an array (step). */
const REF_RE = /^([^\s:;#?]+)(?::(\d+)(?:-(\d+))?)?$/;
function refOk(r){
  const m = REF_RE.exec(r);
  if(!m || /^(\/|\.\.?\/)/.test(m[1]) || /(^|\/)\.\.(\/|$)/.test(m[1])) return false;   /* absolute, ./ or ../ */
  if(m[2] === undefined) return true;
  const a = +m[2], b = m[3] === undefined ? a : +m[3];
  return a >= 1 && b >= a;
}
const REF_MSG = 'is not a repo-relative "path", "path:line" or "path:start-end" (lines from 1, start ≤ end)';
function normRefs(v){
  const a = Array.isArray(v) ? v : (v == null || v === "" ? [] : String(v).split(";"));
  const r = a.map(x=>String(x).trim()).filter(Boolean);
  return r.length ? r : undefined;
}
function normAssumed(v){
  if(v == null || v === false) return undefined;
  return (v === true || v === "") ? true : String(v);
}
/* Same key order everywhere and no undefined values: byte-identical JSON for the same input. */
const clean = o => JSON.parse(JSON.stringify(o));

/* ─── JS literal extraction (strings, template literals, comments aware) ─── */
function skipString(src, i, q){            /* i at the opening quote; returns index after the closing one */
  i++;
  while(i < src.length && src[i] !== q){
    if(src[i] === "\\") i++;
    else if(src[i] === "\n") return -1;
    i++;
  }
  return i < src.length ? i + 1 : -1;
}
function skipTemplate(src, i, interps){    /* i after the opening backtick */
  while(i < src.length){
    const c = src[i];
    if(c === "\\"){ i += 2; continue; }
    if(c === "`") return i + 1;
    if(c === "$" && src[i+1] === "{"){
      interps.push(i);
      i += 2;
      let d = 1;
      while(i < src.length && d > 0){
        const ch = src[i];
        if(ch === "`"){ i = skipTemplate(src, i + 1, interps); if(i < 0) return -1; continue; }
        if(ch === '"' || ch === "'"){ i = skipString(src, i, ch); if(i < 0) return -1; continue; }
        if(ch === "{") d++;
        else if(ch === "}") d--;
        i++;
      }
      continue;
    }
    i++;
  }
  return -1;
}
/* Returns { text, start, interps } for `const <name> = { … }` or null. */
function extractLiteral(src, name){
  const re = new RegExp("\\b(?:const|let|var)\\s+" + name + "\\s*=\\s*\\{");
  const m = re.exec(src);
  if(!m) return null;
  const start = m.index + m[0].length - 1;
  const interps = [];
  let i = start, depth = 0;
  while(i < src.length){
    const c = src[i], n = src[i+1];
    if(c === "/" && n === "/"){ const e = src.indexOf("\n", i); if(e < 0) return null; i = e; continue; }
    if(c === "/" && n === "*"){ const e = src.indexOf("*/", i + 2); if(e < 0) return null; i = e + 2; continue; }
    if(c === '"' || c === "'"){ i = skipString(src, i, c); if(i < 0) return null; continue; }
    if(c === "`"){ i = skipTemplate(src, i + 1, interps); if(i < 0) return null; continue; }
    if(c === "{") depth++;
    else if(c === "}"){ depth--; if(depth === 0) return { text: src.slice(start, i + 1), start, interps }; }
    i++;
  }
  return null;
}
function evalLiteral(text){
  return vm.runInNewContext("(" + text + ")", Object.create(null), { timeout: 1000 });
}

/* ─── parse a generated HTML file ───────────────────────────────────── */
function parseHtml(html){
  const findings = [];
  const add = (severity, code, message, hint, where) => findings.push(clean({ code, severity, message, where, hint }));

  /* scripts: the HTML parser ends a script at the first "</script" — so do we */
  const scripts = [];
  const sre = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let m;
  while((m = sre.exec(html))) scripts.push({ attrs: attrs(m[1]), text: m[2], offset: m.index + m[0].indexOf(">") + 1 });
  const main = scripts.find(s => /\b(?:const|let|var)\s+flows\s*=/.test(s.text));

  /* markup without scripts, styles and comments */
  const styleText = Array.from(html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)).map(x=>x[1]).join("\n");
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "").replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "").replace(/<!--[\s\S]*?-->/g, "");

  if(/\(function boot\(\)|\bfunction applyStep\(|\bconst flows\s*=/.test(markup))
    add("error", "AD003", "the diagram script is cut short — its code shows up as page text", "a raw </script> inside a string ends the script early; write <\\/script>");

  const titleM = /<title>([\s\S]*?)<\/title>/i.exec(html);
  const genM = /<meta\b[^>]*name="generator"[^>]*>/i.exec(html);
  const out = {
    title: titleM ? collapse(decode(titleM[1])) : "",
    generator: genM ? attrs(genM[0].slice(5, -1)).content : undefined,
    modes: [], tabs: [], nodes: [], flows: null, state: null, source: null, broken: [],
    cssVars: new Set(Array.from(styleText.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)).map(x=>x[1])),
    roleRules: new Set(Array.from(styleText.matchAll(/\.node\[data-role="([^"]+)"\]/g)).map(x=>x[1])),
    markupText: textOf(markup.replace(/^[\s\S]*?<body\b[^>]*>/i, "")),
    findings, add
  };

  /* mode buttons + flow tabs */
  const pick = /<div\b[^>]*class="[^"]*\bmodepick\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(markup);
  if(pick) for(const b of pick[1].matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)){
    const a = attrs(b[1]);
    if(a["data-mode"]) out.modes.push({ key: a["data-mode"], label: textOf(b[2].replace(/<span\b[^>]*class="[^"]*\bpill\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi, "")) });
  }
  for(const b of markup.matchAll(/<button\b([^>]*)>/gi)){
    const a = attrs(b[1]);
    if(hasClass(a, "flowtab") && a["data-flow"] !== undefined) out.tabs.push(a["data-flow"]);
  }

  /* nodes: each block runs to the next node or the wires svg */
  const starts = [];
  for(const d of markup.matchAll(/<div\b([^>]*)>/gi)){
    const a = attrs(d[1]);
    if(hasClass(a, "node")) starts.push({ a, at: d.index, end: d.index + d[0].length });
  }
  const wiresAt = markup.search(/<svg\b[^>]*class="[^"]*\bwires\b/i);
  starts.forEach((s, i)=>{
    const stop = i + 1 < starts.length ? starts[i+1].at : (wiresAt > s.end ? wiresAt : markup.length);
    const block = markup.slice(s.end, stop);
    const part = {};
    for(const d of block.matchAll(/<div\b([^>]*)>([\s\S]*?)<\/div>/gi)){
      const a = attrs(d[1]);
      for(const cls of ["label", "tech", "port"]) if(hasClass(a, cls) && !part[cls]) part[cls] = { a, text: textOf(d[2]) };
    }
    const style = s.a.style || "";
    const pct = k => { const r = new RegExp("(?:^|;)\\s*" + k + "\\s*:\\s*(-?[\\d.]+)%").exec(style); return r ? parseFloat(r[1]) : undefined; };
    out.nodes.push({ a: s.a, part, x: pct("left"), y: pct("top") });
  });

  /* script literals */
  if(!main){
    add("error", "AD001", "no `const flows = { … }` script found", "start from assets/template.html; a raw </script> in a payload can also cut the script short");
    return out;
  }
  if(main.text.includes("<!" + "--"))
    add("error", "AD004", "the script contains a raw \"<!--\"", "write it as <\\!-- inside strings (followed by <script it swallows the page's script)");
  const lit = extractLiteral(main.text, "flows");
  if(!lit){
    add("error", "AD001", "the `flows` object literal is not closed", "check for an unescaped </script>, an unterminated string or a missing brace");
    return out;
  }
  lit.interps.forEach(p => add("error", "AD002", "a backtick string contains `${…}`, which runs as JavaScript",
    "escape it as \\${ (e.g. GitHub Actions \\${{ secrets.X }})", "line " + lineAt(html, main.offset + p)));
  try{ out.flows = evalLiteral(lit.text); }
  catch(e){ add("error", "AD005", "the `flows` object does not evaluate: " + e.message, "fix the JavaScript syntax (or escape `${` in backtick strings)"); }
  for(const [name, key] of [["state", "state"], ["SOURCE", "source"]]){
    const l = extractLiteral(main.text, name);
    if(!l) continue;
    try{ out[key] = evalLiteral(l.text); }
    catch(e){ out.broken.push(name); add("error", "AD005", "`" + name + "` does not evaluate: " + e.message, "fix the JavaScript syntax — the whole page script fails to run"); }
  }
  return out;
}

/* ─── normalized spec (must equal window.archSpec() in the page) ────── */
function buildSpec(p, full){
  const flowsObj = p.flows || {};
  const order = p.tabs.filter(k => Object.prototype.hasOwnProperty.call(flowsObj, k));
  Object.keys(flowsObj).forEach(k => { if(!order.includes(k)) order.push(k); });
  const uniq = [];
  order.forEach(k => { if(!uniq.includes(k)) uniq.push(k); });
  const src = p.source || {};
  return clean({
    spec: 1,
    generator: p.generator,
    title: p.title,
    source: (src.repo || src.commit) ? { repo: src.repo || undefined, commit: src.commit || undefined } : undefined,
    modes: p.modes.map(m => ({ key: m.key, label: m.label })),
    nodes: p.nodes.map(n => {
      const alt = {};
      for(const cls of ["label", "tech", "port"]){
        const part = n.part[cls];
        if(!part) continue;
        const keys = Object.keys(part.a).filter(k => k.startsWith("data-" + cls + "-")).sort();
        if(keys.length){ alt[cls] = {}; keys.forEach(k => { alt[cls][k.slice(cls.length + 6)] = part.a[k]; }); }
      }
      return {
        id: n.a["data-id"],
        role: n.a["data-role"],
        label: n.part.label ? n.part.label.text : undefined,
        tech: n.part.tech ? n.part.tech.text : undefined,
        port: n.part.port ? n.part.port.text : undefined,
        modes: n.a["data-modes"] ? n.a["data-modes"].split(",").map(x=>x.trim()).filter(Boolean) : undefined,
        x: n.x, y: n.y,
        byMode: Object.keys(alt).length ? alt : undefined,
        src: normRefs(n.a["data-src"]),
        assumed: n.a["data-assumed"] !== undefined ? normAssumed(n.a["data-assumed"]) : undefined
      };
    }),
    flows: uniq.map(k => {
      const f = flowsObj[k] || {};
      return {
        key: k,
        name: f.name,
        note: f.note || undefined,
        onlyMode: f.onlyMode || undefined,
        steps: (Array.isArray(f.steps) ? f.steps : []).map(s => {
          const st = {
            from: s.from, to: s.to, title: s.title, route: s.route || undefined,
            src: normRefs(s.src), assumed: normAssumed(s.assumed)
          };
          if(full) Object.keys(s).sort().forEach(key => { if(/^(payload|chips)/.test(key)) st[key] = s[key]; });
          return st;
        })
      };
    })
  });
}

/* ─── lint ──────────────────────────────────────────────────────────── */
const KNOWN_ROLES = ["user", "orch", "compute", "embed", "vector", "seed", "ext"];
const PLACEHOLDER = /\{\{[A-Z][A-Z0-9_]*\}\}/;
/* Nominal tile size in % of a 1280px-laptop stage (150×~122px on ~730×460px). */
const TILE_W = 20, TILE_H = 26;

function segCross(a, b, c, d){
  const o = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

function lint(html){
  const p = parseHtml(html);
  const { add } = p;
  const spec = buildSpec(p);
  const modes = p.modes.map(m => m.key);
  const ids = spec.nodes.map(n => n.id);
  const byId = new Map(spec.nodes.map(n => [n.id, n]));
  const flows = p.flows;

  if(PLACEHOLDER.test(p.title) || PLACEHOLDER.test(p.markupText))
    add("error", "AD020", "unfilled {{PLACEHOLDER}} text is still in the page", "search the file for {{[A-Z] and fill every match");
  try{ if(flows && PLACEHOLDER.test(JSON.stringify(flows))) add("error", "AD020", "unfilled {{PLACEHOLDER}} inside the flows data", "search the flows object for {{[A-Z]"); }catch(e){}

  /* nodes */
  spec.nodes.forEach((n, i)=>{
    const who = n.id ? `node "${n.id}"` : `node #${i + 1}`;
    if(!n.id) add("error", "AD011", `${who} has no data-id`, "give every .node a unique snake_case data-id");
    else if(ids.indexOf(n.id) !== i) add("error", "AD011", `duplicate node id "${n.id}"`, "node ids must be unique");
    if(!n.role) add("error", "AD012", `${who} has no data-role`, "use one of " + KNOWN_ROLES.join(" / "));
    else if(!p.roleRules.has(n.role)) add("error", "AD012", `${who} role "${n.role}" has no .node[data-role] color rule`, "use a built-in role or add --c-<role> + a .node[data-role] rule (SKILL.md → roles)");
    if(n.modes && modes.length) n.modes.forEach(m => { if(!modes.includes(m)) add("warning", "AD017", `${who} data-modes names unknown mode "${m}"`, "use a data-mode value of a .modepick button"); });
    if(n.byMode && modes.length) Object.values(n.byMode).forEach(map => Object.keys(map).forEach(m => {
      if(!modes.map(x=>x.toLowerCase()).includes(m)) add("warning", "AD016", `${who} has a data-*-${m} override but there is no "${m}" mode`, "rename the attribute to match a mode key");
    }));
    if(n.x === undefined || n.y === undefined) add("warning", "AD032", `${who} has no left/top % position`, "set style=\"left: NN%; top: NN%;\" on the grid in flow-design-patterns.md");
    else if(n.x > 78 || n.y > 70) add("warning", "AD032", `${who} at left ${n.x}% / top ${n.y}% is past the grid (left ≤ 78%, top ≤ 70%) and clips at 1280px`, "move it onto the four-column grid");
    n.src && n.src.forEach(r => { if(!refOk(r)) add("error", "AD042", `${who} data-src "${r}" ${REF_MSG}`, "use the path from the repo root (not an absolute path); separate several refs with ;"); });
  });
  /* same-row spacing (overlap at 1280px) */
  for(let i = 0; i < spec.nodes.length; i++) for(let j = i + 1; j < spec.nodes.length; j++){
    const a = spec.nodes[i], b = spec.nodes[j];
    if(a.x === undefined || b.x === undefined || a.y === undefined || b.y === undefined) continue;
    const together = !a.modes || !b.modes || a.modes.some(m => b.modes.includes(m));
    if(together && Math.abs(a.y - b.y) < TILE_H && Math.abs(a.x - b.x) < 24)
      add("warning", "AD032", `nodes "${a.id}" and "${b.id}" are less than 24% apart in the same row and overlap at 1280px`, "keep ≥ 24% between nodes in a row, or put them in different rows");
  }
  const visibleIn = m => spec.nodes.filter(n => !n.modes || !m || n.modes.includes(m)).length;
  const budget = Math.max(...(modes.length ? modes : [null]).map(visibleIn));
  if(budget > 12) add("warning", "AD030", `${budget} nodes visible at once (practical maximum: 12)`, "split into one diagram per concern, or group related services");

  /* tabs ↔ flows */
  if(flows){
    p.tabs.forEach((k, i)=>{
      if(!Object.prototype.hasOwnProperty.call(flows, k)) add("error", "AD014", `flow tab "${k}" has no entry in flows`, "add the flow or remove the tab");
      else if(p.tabs.indexOf(k) !== i) add("warning", "AD014", `duplicate flow tab "${k}"`, "remove the duplicate button");
    });
    const capModes = modes.map(m => m.charAt(0).toUpperCase() + m.slice(1));
    const grounded = !!(p.source && p.source.commit);
    Object.keys(flows).forEach(k=>{
      const f = flows[k];
      if(!p.tabs.includes(k)) add("warning", "AD014", `flow "${k}" has no .flowtab button`, "add <button class=\"flowtab\" data-flow=\"" + k + "\">");
      if(!f || !Array.isArray(f.steps) || f.steps.length === 0){ add("error", "AD015", `flow "${k}" has no steps`, "add steps or remove the flow"); return; }
      if(f.onlyMode && modes.length && !modes.includes(f.onlyMode)) add("warning", "AD017", `flow "${k}" onlyMode "${f.onlyMode}" is not a mode button`, "use a data-mode value");
      f.steps.forEach((s, i)=>{
        const at = `flow "${k}" step ${i + 1}`;
        if(s && Array.isArray(s.parallel)){ add("error", "AD015", `${at}: "parallel" steps are not supported by the template`, "write them as consecutive steps and say \"in parallel\" in desc"); return; }
        ["from", "to"].forEach(side => { if(!byId.has(s[side])) add("error", "AD010", `${at}: ${side} "${s[side]}" is not a node id`, "use a data-id of a .node (known: " + ids.join(", ") + ")"); });
        if(!s.title) add("error", "AD015", `${at}: missing title`, "every step needs a title");
        if(!s.color) add("error", "AD015", `${at}: missing color`, "e.g. color:\"--c-orch\"");
        else if(!/^--[A-Za-z0-9_-]{1,64}$/.test(s.color)) add("error", "AD015", `${at}: color "${s.color}" is not a CSS variable name`, "e.g. --c-orch");
        else if(!p.cssVars.has(s.color)) add("error", "AD015", `${at}: color "${s.color}" is not defined in the stylesheet`, "use one of the --c-* role colors");
        if(modes.length) Object.keys(s).forEach(key=>{
          const mm = /^(payload|chips)(.+)$/.exec(key);
          if(mm && !capModes.includes(mm[2])) add("warning", "AD016", `${at}: "${key}" does not match any mode`, `expected ${capModes.map(c => mm[1] + c).join(" / ")}`);
        });
        const refs = normRefs(s.src);
        refs && refs.forEach(r => { if(!refOk(r)) add("error", "AD042", `${at}: src "${r}" ${REF_MSG}`, "use the path from the repo root (not an absolute path); for several refs use an array"); });
        if(grounded && !refs && !normAssumed(s.assumed)) add("warning", "AD041", `${at} (${s.from} → ${s.to}) has no evidence`, "add src:\"path:line\" for the call site, or assumed:\"why\" if it is inferred");
        const a = byId.get(s.from), b = byId.get(s.to);
        if(a && b){
          const shown = (n, m) => !n.modes || n.modes.includes(m);
          const cands = f.onlyMode ? [f.onlyMode] : (modes.length ? modes : [null]);
          if(!cands.some(m => m === null || (shown(a, m) && shown(b, m)))) add("warning", "AD018", `${at}: "${s.from}" and "${s.to}" are never visible in the same mode — the step can never play`, "fix data-modes or onlyMode");
        }
      });
      /* wire crossings among the wires this flow draws, per mode */
      const cands = f.onlyMode ? [f.onlyMode] : (modes.length ? modes : [null]);
      const seen = new Set();
      cands.forEach(m=>{
        const segs = [];
        f.steps.forEach(s=>{
          const a = byId.get(s.from), b = byId.get(s.to);
          if(!a || !b || a === b || a.x === undefined || b.x === undefined) return;
          if(m && ((a.modes && !a.modes.includes(m)) || (b.modes && !b.modes.includes(m)))) return;
          const key = [a.id, b.id].sort().join("|");
          if(segs.some(g => g.key === key)) return;
          segs.push({ key, a, b, p: { x: a.x + TILE_W / 2, y: a.y + TILE_H / 2 }, q: { x: b.x + TILE_W / 2, y: b.y + TILE_H / 2 } });
        });
        for(let i = 0; i < segs.length; i++) for(let j = i + 1; j < segs.length; j++){
          const g = segs[i], h = segs[j];
          if([g.a, g.b].some(n => n === h.a || n === h.b)) continue;
          const pair = [g.key, h.key].sort().join(" × ");
          if(seen.has(pair) || !segCross(g.p, g.q, h.p, h.q)) continue;
          seen.add(pair);
          add("warning", "AD031", `flow "${k}": wire ${g.a.id}–${g.b.id} crosses ${h.a.id}–${h.b.id}`, "move one node so the flow reads left to right (flow-design-patterns.md → crossings)");
        }
      });
    });
    /* grounding */
    if(grounded){
      spec.nodes.forEach(n => { if(!n.src && n.assumed === undefined) add("warning", "AD040", `node "${n.id}" has no evidence`, "add data-src=\"path:line\" where it is defined/configured, or data-assumed=\"why\""); });
      if(p.source.repo && !/^https:\/\/[^\s"'<>]+$/.test(p.source.repo)) add("warning", "AD043", `SOURCE.repo "${p.source.repo}" is not an https URL — evidence is shown as plain text`, "use the repository's https URL, or leave repo empty on purpose");
    } else if(!p.broken.includes("SOURCE")){
      const cites = spec.nodes.some(n => n.src) || spec.flows.some(f => f.steps.some(s => s.src));
      if(cites) add("warning", "AD044", "nodes or steps cite evidence but SOURCE.commit is empty — the refs are not pinned, not linked and not checked", "set SOURCE.commit (git rev-parse --short HEAD) and SOURCE.repo");
      else add("info", "AD050", "diagram is not grounded (SOURCE.commit is empty): no evidence is required or shown as verified", "when you read a real repo, set SOURCE.commit and cite data-src / src");
    }
    spec.nodes.forEach(n => { if(n.assumed === true) add("info", "AD045", `node "${n.id}" is assumed without a reason`, "write data-assumed=\"why\" — the reason goes into architecture.md → Assumptions"); });
    spec.flows.forEach(f => f.steps.forEach((s, i) => { if(s.assumed === true) add("info", "AD045", `flow "${f.key}" step ${i + 1} is assumed without a reason`, "write assumed:\"why\""); }));
  }
  if(p.state){
    if(modes.length && p.state.mode !== undefined && !modes.includes(p.state.mode)) add("warning", "AD019", `state.mode "${p.state.mode}" is not a mode button`, `use one of ${modes.join(", ")}`);
    if(flows && p.state.flow !== undefined && !Object.prototype.hasOwnProperty.call(flows, p.state.flow)) add("warning", "AD019", `state.flow "${p.state.flow}" is not a flow key`, "use the key of the first flow tab");
  }
  const rank = { error: 0, warning: 1, info: 2 };
  return p.findings.slice().sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/* ─── diff ──────────────────────────────────────────────────────────── */
function lcs(a, b, eq){
  const n = a.length, m = b.length, t = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for(let i = n - 1; i >= 0; i--) for(let j = m - 1; j >= 0; j--) t[i][j] = eq(a[i], b[j]) ? t[i+1][j+1] + 1 : Math.max(t[i+1][j], t[i][j+1]);
  const out = [];
  let i = 0, j = 0;
  while(i < n && j < m){
    if(eq(a[i], b[j])){ out.push(["=", i, j]); i++; j++; }
    else if(t[i+1][j] >= t[i][j+1]) out.push(["-", i++, null]);
    else out.push(["+", null, j++]);
  }
  while(i < n) out.push(["-", i++, null]);
  while(j < m) out.push(["+", null, j++]);
  return out;
}
const q = v => v === undefined ? "—" : "`" + (Array.isArray(v) ? v.join("; ") : String(v)).replace(/`/g, "'") + "`";
/* Evidence status, so a reviewer sees whether an added part is verified. */
const proof = x => x.assumed !== undefined ? ` _(assumed${x.assumed === true ? "" : ": " + x.assumed})_` : x.src ? ` · src ${q(x.src)}` : "";
const stepLine = (s, n) => `${n}. ${s.from} → ${s.to}: ${s.title || "(untitled)"}${s.route ? " — `" + s.route + "`" : ""}${proof(s)}`;

function diffSpecs(A, B, level){
  const h = "#".repeat(Math.min(6, (level || 2) + 1)) + " ";
  const lines = [];
  const nodesA = new Map(A.nodes.map(n => [n.id, n])), nodesB = new Map(B.nodes.map(n => [n.id, n]));
  const added = B.nodes.filter(n => !nodesA.has(n.id)), removed = A.nodes.filter(n => !nodesB.has(n.id));
  const changed = [];
  B.nodes.forEach(n=>{
    const o = nodesA.get(n.id);
    if(!o) return;
    const d = [];
    ["label", "role", "tech", "port", "modes", "src", "assumed"].forEach(k => { if(JSON.stringify(o[k]) !== JSON.stringify(n[k])) d.push(`${k} ${q(o[k])} → ${q(n[k])}`); });
    if(JSON.stringify(o.byMode) !== JSON.stringify(n.byMode)) d.push("per-mode text changed");
    if(Math.abs((o.x || 0) - (n.x || 0)) > 0.5 || Math.abs((o.y || 0) - (n.y || 0)) > 0.5) d.push(`moved (${o.x}%, ${o.y}%) → (${n.x}%, ${n.y}%)`);
    if(d.length) changed.push(`- \`${n.id}\`: ${d.join("; ")}`);
  });
  if(added.length || removed.length || changed.length){
    lines.push(h + "Components");
    added.forEach(n => lines.push(`- **added** \`${n.id}\` — ${n.label || ""}${n.tech ? " (" + n.tech + ")" : ""}, role \`${n.role}\`${proof(n)}`));
    removed.forEach(n => lines.push(`- **removed** \`${n.id}\` — ${n.label || ""}`));
    changed.forEach(l => lines.push(l));
    lines.push("");
  }
  const modeKeys = x => x.modes.map(m => m.key).join(", ");
  if(modeKeys(A) !== modeKeys(B)) lines.push(h + "Modes", `- ${q(modeKeys(A) || undefined)} → ${q(modeKeys(B) || undefined)}`, "");
  if(JSON.stringify(A.source) !== JSON.stringify(B.source)) lines.push(h + "Source", `- ${q(A.source && A.source.commit)} → ${q(B.source && B.source.commit)}`, "");

  const flowsA = new Map(A.flows.map(f => [f.key, f])), flowsB = new Map(B.flows.map(f => [f.key, f]));
  const fl = [];
  B.flows.forEach(f => { if(!flowsA.has(f.key)) fl.push(`- **added flow** \`${f.key}\` — ${f.name || ""} (${f.steps.length} steps)`); });
  A.flows.forEach(f => { if(!flowsB.has(f.key)) fl.push(`- **removed flow** \`${f.key}\` — ${f.name || ""}`); });
  B.flows.forEach(f=>{
    const o = flowsA.get(f.key);
    if(!o) return;
    const d = [];
    if(o.name !== f.name) d.push(`  - renamed ${q(o.name)} → ${q(f.name)}`);
    if(o.onlyMode !== f.onlyMode) d.push(`  - onlyMode ${q(o.onlyMode)} → ${q(f.onlyMode)}`);
    lcs(o.steps, f.steps, (x, y) => x.from === y.from && x.to === y.to).forEach(([op, i, j])=>{
      if(op === "-") d.push(`  - − ${stepLine(o.steps[i], i + 1)}`);
      else if(op === "+") d.push(`  - + ${stepLine(f.steps[j], j + 1)}`);
      else {
        const x = o.steps[i], y = f.steps[j], c = [];
        ["title", "route", "src", "assumed"].forEach(k => { if(JSON.stringify(x[k]) !== JSON.stringify(y[k])) c.push(`${k} ${q(x[k])} → ${q(y[k])}`); });
        Object.keys(Object.assign({}, x, y)).filter(k => /^(payload|chips)/.test(k)).forEach(k => { if(JSON.stringify(x[k]) !== JSON.stringify(y[k])) c.push(`${k} changed`); });
        if(c.length) d.push(`  - ~ ${j + 1}. ${y.from} → ${y.to}: ${c.join("; ")}`);
      }
    });
    if(d.length) fl.push(`- flow \`${f.key}\` — ${f.name || ""}`, ...d);
  });
  if(fl.length) lines.push(h + "Flows", ...fl, "");
  return lines;
}

/* ─── CLI ───────────────────────────────────────────────────────────── */
function loadSpec(file, full){
  const text = fs.readFileSync(file, "utf8");
  if(/^\s*\{/.test(text)){
    const s = JSON.parse(text);
    if(!s || s.spec !== 1 || !Array.isArray(s.nodes) || !Array.isArray(s.flows)) throw new Error(`${file} is not an architecture spec (expected "spec": 1 with nodes and flows)`);
    return s;
  }
  return buildSpec(parseHtml(text), full);
}

function main(argv){
  const args = argv.filter(a => !a.startsWith("--")), flags = new Set(argv.filter(a => a.startsWith("--")));
  const [cmd, ...files] = args;
  const usage = "usage: node spec.js lint <file.html> [--json] | extract <file.html> [--full] | diff <old> <new> [--exit-code] [--full] [--level=N]";
  try{
    if(cmd === "lint" && files.length === 1){
      const findings = lint(fs.readFileSync(files[0], "utf8"));
      const errors = findings.filter(f => f.severity === "error").length, warnings = findings.filter(f => f.severity === "warning").length;
      if(flags.has("--json")) process.stdout.write(JSON.stringify({ file: files[0], errors, warnings, findings }, null, 2) + "\n");
      else {
        findings.forEach(f => console.log(`${f.severity.toUpperCase().padEnd(7)} ${f.code} ${f.message}${f.where ? " (" + f.where + ")" : ""}\n        → ${f.hint}`));
        console.log(errors || warnings ? `${errors} error(s), ${warnings} warning(s)` : "lint OK");
      }
      return errors ? 1 : warnings ? 2 : 0;
    }
    if(cmd === "extract" && files.length === 1){
      process.stdout.write(JSON.stringify(loadSpec(files[0], flags.has("--full")), null, 2) + "\n");
      return 0;
    }
    if(cmd === "diff" && files.length === 2){
      const full = flags.has("--full");
      const A = loadSpec(files[0], full), B = loadSpec(files[1], full);
      const lv = argv.find(a => a.startsWith("--level="));
      const level = lv ? Math.max(1, Math.min(5, parseInt(lv.slice(8), 10) || 2)) : 2;
      const body = diffSpecs(A, B, level);
      const head = `${"#".repeat(level)} Architecture diff — ${B.title || files[1]}`;
      console.log(body.length ? [head, "", ...body].join("\n").trimEnd() : head + "\n\nNo architectural changes.");
      return flags.has("--exit-code") && body.length ? 1 : 0;
    }
    console.error(usage);
    return 1;
  }catch(e){
    console.error("spec.js: " + e.message);
    return 1;
  }
}

if(require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { parseHtml, buildSpec, lint, diffSpecs, extractLiteral, main };
