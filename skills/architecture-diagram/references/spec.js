#!/usr/bin/env node
/* architecture-diagram — static spec tool (zero dependencies, Node ≥ 18).

   node spec.js lint    architecture.html [--json]       check a generated diagram
   node spec.js extract architecture.html [--full]       print its normalized spec (JSON)
   node spec.js diff    old.html|old.json new.html|new.json [--exit-code] [--level=N]
   node spec.js export  architecture.html --mermaid [--flow=key] [--mode=key] [--raw]
                                                         one sequence diagram per flow (Markdown, or raw with --raw)
   node spec.js export  architecture.html --drawio [--mode=key] > architecture.drawio
                                                         Markdown "what changed in the architecture"

   lint exit codes: 0 = clean (info only), 2 = warnings, 1 = errors (or unreadable input).
   diff exit codes: 0 = no changes (or changes without --exit-code), 1 = changed (with --exit-code),
                    2 = a file could not be read as a diagram or spec.

   `extract` returns the same object as `window.archSpec()` in the page, so a
   diagram can be diffed and reviewed without a browser. Nothing in the file
   is executed: the flows/state/SOURCE objects are read by a strict
   plain-data parser (see parseData), so it is safe on untrusted files. */
"use strict";
const fs = require("fs");

/* ─── small helpers ─────────────────────────────────────────────────── */
/* Named entities authors actually use (HTML names are case-sensitive). */
const ENT = { amp:"&", lt:"<", gt:">", quot:'"', apos:"'", nbsp:"\u00a0", larr:"←", rarr:"→", uarr:"↑", darr:"↓", harr:"↔", lArr:"⇐", rArr:"⇒",
  ndash:"–", mdash:"—", middot:"·", hellip:"…", times:"×", divide:"÷", bull:"•", deg:"°", plusmn:"±", le:"≤", ge:"≥", ne:"≠", asymp:"≈", infin:"∞",
  lsquo:"‘", rsquo:"’", ldquo:"“", rdquo:"”", sbquo:"‚", bdquo:"„", laquo:"«", raquo:"»", lsaquo:"‹", rsaquo:"›", prime:"′", Prime:"″",
  copy:"©", reg:"®", trade:"™", sect:"§", para:"¶", euro:"€", pound:"£", yen:"¥", cent:"¢", micro:"µ", check:"✓", cross:"✗",
  thinsp:"\u2009", ensp:"\u2002", emsp:"\u2003", zwj:"\u200d", zwnj:"\u200c", shy:"\u00ad", lambda:"λ", alpha:"α", beta:"β", Delta:"Δ", sum:"∑" };
function codePoint(n){ return (!Number.isFinite(n) || n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) ? "\ufffd" : String.fromCodePoint(n); }
function decode(s){
  return String(s).replace(/&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g, (m, e)=>{
    if(e[0] === "#") return codePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return Object.prototype.hasOwnProperty.call(ENT, e) ? ENT[e] : m;
  });
}
const DEFAULT_LINK = "{repo}/blob/{commit}/{path}#L{start}-L{end}";   /* the template's SOURCE.link default (GitHub / Gitea) */
const collapse = s => String(s == null ? "" : s).replace(/[\s ]+/g, " ").trim();
const textOf = html => collapse(decode(String(html).replace(/<[^>]*>/g, "")));
function attrs(str){
  const out = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while((m = re.exec(str))) if(!Object.prototype.hasOwnProperty.call(out, m[1].toLowerCase())) out[m[1].toLowerCase()] = decode(m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : "");
  return out;
}
const hasClass = (a, c) => (a.class || "").split(/\s+/).includes(c);
/* Inner HTML of an element whose start tag ends at `from`, matching nested same-name tags. */
function innerOf(html, from, tag){
  const re = new RegExp("<(/?)" + tag + "\\b[^>]*>", "gi");
  re.lastIndex = from;
  let d = 1, m;
  while((m = re.exec(html))){ d += m[1] ? -1 : 1; if(d === 0) return html.slice(from, m.index); }
  return html.slice(from);
}
/* Hard limits: real diagrams are ~100–300 KB with ≤ 12 nodes and ≤ 6 flows; anything far
   past these is hostile or broken and is refused instead of being processed slowly. */
const LIMITS = { bytes: 5 * 1024 * 1024, flows: 200, stepsPerFlow: 1000, nodes: 500, diffCells: 1e6, findings: 500 };
/* line number of an offset: newline table built once, binary search per lookup */
function lineIndex(text){
  const nl = [];
  for(let k = text.indexOf("\n"); k >= 0; k = text.indexOf("\n", k + 1)) nl.push(k);
  return idx => { let lo = 0, hi = nl.length; while(lo < hi){ const mid = (lo + hi) >> 1; if(nl[mid] < idx) lo = mid + 1; else hi = mid; } return lo + 1; };
}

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

/* ─── reading the page script WITHOUT running it ───────────────────────
   The `flows` / `state` / `SOURCE` objects are read by a strict parser for
   plain data (objects, arrays, strings, template strings without ${…},
   numbers, true/false/null/undefined, `+` between strings, comments, trailing
   commas). Nothing from the file is ever executed, so a hostile
   architecture.html cannot run code here. Anything that isn't plain data is
   reported as AD005 instead. */

/* Same-length copy of `src` with comments, strings, templates and regex
   literals blanked out (newlines kept), so braces and declarations can be
   found by position. Also returns where `${` occurs inside templates. */
function maskScript(src){
  const out = src.split("");
  const interps = [];
  const blank = (from, to) => { for(let k = from; k < to && k < out.length; k++) if(out[k] !== "\n" && out[k] !== "\r") out[k] = " "; };
  let i = 0, prev = "", word = "";   /* prev = last significant code char, word = last identifier (regex detection) */
  const REGEX_AFTER = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "instanceof", "yield", "await"]);
  const skipStr = (q) => {           /* at opening quote → index after closing quote (or end) */
    let j = i + 1;
    while(j < src.length && src[j] !== q && src[j] !== "\n"){ j += src[j] === "\\" ? (src[j+1] === "\r" && src[j+2] === "\n" ? 3 : 2) : 1; }
    return Math.min(src.length, j + 1);
  };
  const skipTpl = (j) => {           /* j after the opening backtick → index after the closing one */
    while(j < src.length){
      const c = src[j];
      if(c === "\\"){ j += 2; continue; }
      if(c === "`") return j + 1;
      if(c === "$" && src[j+1] === "{"){
        interps.push(j);
        let d = 1; j += 2;
        while(j < src.length && d > 0){
          const ch = src[j];
          if(ch === "`"){ j = skipTpl(j + 1); continue; }
          if(ch === '"' || ch === "'"){ const save = i; i = j; j = skipStr(ch); i = save; continue; }
          if(ch === "{") d++; else if(ch === "}") d--;
          j++;
        }
        continue;
      }
      j++;
    }
    return src.length;
  };
  while(i < src.length){
    const c = src[i], n = src[i+1];
    if(c === "/" && n === "/"){ let e = src.indexOf("\n", i); if(e < 0) e = src.length; blank(i, e); i = e; continue; }
    if(c === "/" && n === "*"){ let e = src.indexOf("*/", i + 2); e = e < 0 ? src.length : e + 2; blank(i, e); i = e; continue; }
    if(c === '"' || c === "'"){ const e = skipStr(c); blank(i, e); i = e; prev = "a"; continue; }
    if(c === "`"){ const e = skipTpl(i + 1); blank(i, e); i = e; prev = "a"; continue; }
    if(c === "/" && (prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev) || (prev === "a" && REGEX_AFTER.has(word)))){   /* regex literal */
      let j = i + 1, cls = false;
      while(j < src.length && src[j] !== "\n"){
        if(src[j] === "\\"){ j += 2; continue; }
        if(src[j] === "[") cls = true; else if(src[j] === "]") cls = false;
        else if(src[j] === "/" && !cls) break;
        j++;
      }
      j++;
      while(j < src.length && /[a-z]/i.test(src[j])) j++;
      blank(i, j); i = j; prev = "a"; continue;
    }
    if(/[\w$]/.test(c)){
      let j = i; while(j < src.length && /[\w$]/.test(src[j])) j++;
      word = src.slice(i, j); prev = "a"; i = j; continue;
    }
    if(!/\s/.test(c)){ prev = /[)\]]/.test(c) ? "a" : c; word = ""; }
    i++;
  }
  return { masked: out.join(""), interps };
}

/* `const <name> = { … }` at the top level of the script (not inside a string,
   comment or function): { start, end } of the object literal, or null. */
function findDecl(masked, name){
  const re = new RegExp("\\b(?:const|let|var)\\s+" + name + "\\s*=\\s*\\{", "g");
  let m, depth = 0, at = 0;
  while((m = re.exec(masked))){
    for(; at < m.index; at++){ const c = masked[at]; if(c === "{" || c === "(" || c === "[") depth++; else if(c === "}" || c === ")" || c === "]") depth--; }
    if(depth !== 0) continue;
    const start = m.index + m[0].length - 1;
    let d = 0;
    for(let k = start; k < masked.length; k++){
      const c = masked[k];
      if(c === "{") d++;
      else if(c === "}"){ d--; if(d === 0) return { start, end: k + 1 }; }
    }
    return { start, end: -1 };
  }
  return null;
}

class DataError extends Error { constructor(msg, at){ super(msg); this.at = at; } }
const ESC = { n:"\n", t:"\t", r:"\r", b:"\b", f:"\f", v:"\v", 0:"\0" };
/* Strict plain-data parser. `onInterp(pos)` is told about `${` in templates
   (kept as literal text so the rest can still be checked). */
function parseData(src, from, to, onInterp){
  let i = from;
  const fail = (msg) => { throw new DataError(msg, i); };
  const ws = () => {
    for(;;){
      while(i < to && /\s/.test(src[i])) i++;
      if(src[i] === "/" && src[i+1] === "/"){ while(i < to && src[i] !== "\n") i++; continue; }
      if(src[i] === "/" && src[i+1] === "*"){ const e = src.indexOf("*/", i + 2); if(e < 0 || e >= to) fail("unclosed comment"); i = e + 2; continue; }
      return;
    }
  };
  const escape = (tpl) => {          /* at the backslash */
    const c = src[i+1];
    if(c === "\r" && src[i+2] === "\n"){ i += 3; return ""; }
    if(c === "\n" || c === "\r" || c === " " || c === " "){ i += 2; return ""; }
    if(c === "x"){ const h = src.slice(i + 2, i + 4); if(!/^[0-9a-f]{2}$/i.test(h)) fail("bad \\x escape"); i += 4; return String.fromCharCode(parseInt(h, 16)); }
    if(c === "u"){
      if(src[i+2] === "{"){ const e = src.indexOf("}", i + 3); const h = src.slice(i + 3, e); if(e < 0 || !/^[0-9a-f]{1,6}$/i.test(h) || parseInt(h, 16) > 0x10ffff) fail("bad \\u{} escape"); i = e + 1; return String.fromCodePoint(parseInt(h, 16)); }
      const h = src.slice(i + 2, i + 6); if(!/^[0-9a-f]{4}$/i.test(h)) fail("bad \\u escape"); i += 6; return String.fromCharCode(parseInt(h, 16));
    }
    if(/[1-9]/.test(c) || (c === "0" && /[0-9]/.test(src[i+2] || ""))) fail("octal escapes are not allowed");
    i += 2;
    return Object.prototype.hasOwnProperty.call(ESC, c) ? ESC[c] : c;
  };
  const str = () => {
    const q = src[i++]; let out = "";
    while(i < to && src[i] !== q){
      if(src[i] === "\\"){ out += escape(false); continue; }
      if(src[i] === "\n" || src[i] === "\r") fail("unterminated string");
      out += src[i++];
    }
    if(src[i] !== q) fail("unterminated string");
    i++;
    return out;
  };
  const tpl = () => {
    i++; let out = "";
    while(i < to && src[i] !== "`"){
      if(src[i] === "\\"){ out += escape(true); continue; }
      if(src[i] === "$" && src[i+1] === "{"){ if(onInterp) onInterp(i); out += "${"; i += 2; continue; }
      if(src[i] === "\r"){ out += "\n"; i += src[i+1] === "\n" ? 2 : 1; continue; }   /* JS normalizes CRLF in templates */
      out += src[i++];
    }
    if(src[i] !== "`") fail("unterminated template string");
    i++;
    return out;
  };
  const num = () => {
    const neg = src[i] === "-";
    if(neg) i++;
    const m = /^(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(src.slice(i, Math.min(to, i + 64)));
    if(!m) fail("unexpected token");
    if(/^0\d/.test(m[0])) fail("numbers with a leading zero are legacy octal — write them as strings");
    if(/[\w$]/.test(src[i + m[0].length] || "")) fail("unsupported number syntax");
    i += m[0].length;
    const n = Number(m[0]);
    return neg ? -n : n;
  };
  const ident = () => { const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, Math.min(to, i + 256))); return m ? m[0] : null; };
  const atom = () => {
    ws();
    const c = src[i];
    if(c === "{") return obj();
    if(c === "[") return arr();
    if(c === '"' || c === "'") return str();
    if(c === "`") return tpl();
    if(c === "-" || c === "." || /[0-9]/.test(c || "")) return num();
    const id = ident();
    if(id === "true" || id === "false"){ i += id.length; return id === "true"; }
    if(id === "null"){ i += 4; return null; }
    if(id === "undefined"){ i += 9; return undefined; }
    fail(id ? `"${id}" is not plain data (variables, calls and functions are not allowed here)` : `unexpected "${c === undefined ? "end" : c}"`);
  };
  const value = () => {
    let v = atom();
    for(;;){
      ws();
      if(src[i] !== "+" || src[i+1] === "+") return v;
      i++;
      const w = atom();
      if(typeof v !== "string" && typeof w !== "string") fail("only strings can be joined with +");
      v = String(v) + String(w);
    }
  };
  const obj = () => {
    i++;
    const o = Object.create(null);
    for(;;){
      ws();
      if(src[i] === "}"){ i++; return o; }
      let key;
      if(src[i] === '"' || src[i] === "'") key = str();
      else if(/[0-9]/.test(src[i] || "")) key = String(num());
      else {
        key = ident();
        if(!key) fail(`unexpected "${src[i] === undefined ? "end" : src[i]}" in an object`);
        i += key.length;
      }
      ws();
      if(src[i] !== ":") fail(`"${key}" needs a ":" value (getters, methods and shorthand are not plain data)`);
      if(key === "__proto__") fail('"__proto__" is not allowed as a key');
      i++;
      o[key] = value();
      ws();
      if(src[i] === ","){ i++; continue; }
      if(src[i] === "}"){ i++; return o; }
      fail(`expected "," or "}" after "${key}"`);
    }
  };
  const arr = () => {
    i++;
    const a = [];
    for(;;){
      ws();
      if(src[i] === "]"){ i++; return a; }
      a.push(value());
      ws();
      if(src[i] === ","){ i++; continue; }
      if(src[i] === "]"){ i++; return a; }
      fail('expected "," or "]" in an array');
    }
  };
  const v = value();
  ws();
  if(i !== to) fail("unexpected text after the object");
  /* plain prototype-free copy without undefined, so nothing hostile survives */
  return JSON.parse(JSON.stringify(v));
}

/* ─── parse a generated HTML file ───────────────────────────────────── */
/* One linear pass that splits a page the way the HTML tokenizer does: comments are
   skipped, <script>/<style> are raw text that ends at the first "</script" / "</style"
   followed by whitespace, "/" or ">" (so "</script x>" ends it too). */
function splitHtml(html){
  const lower = html.toLowerCase();
  const scripts = [], styles = [], parts = [];
  let i = 0;
  const endTag = (name, from) => {
    for(let k = lower.indexOf("</" + name, from); k >= 0; k = lower.indexOf("</" + name, k + 2)){
      const c = lower[k + name.length + 2];
      if(c === undefined || /[\s\/>]/.test(c)){ const gt = lower.indexOf(">", k); return { at: k, end: gt < 0 ? html.length : gt + 1 }; }
    }
    return null;
  };
  while(i < html.length){
    const lt = html.indexOf("<", i);
    if(lt < 0){ parts.push(html.slice(i)); break; }
    parts.push(html.slice(i, lt));
    if(html.startsWith("<!--", lt)){ const e = html.indexOf("-->", lt + 4); i = e < 0 ? html.length : e + 3; continue; }
    const m = /^<(script|style)(?=[\s\/>])/i.exec(html.slice(lt, lt + 8));
    if(m){
      const name = m[1].toLowerCase(), gt = html.indexOf(">", lt);
      if(gt < 0){ i = html.length; break; }
      const e = endTag(name, gt + 1);
      const rec = { attrs: attrs(html.slice(lt + 1 + name.length, gt)), text: html.slice(gt + 1, e ? e.at : html.length), offset: gt + 1 };
      (name === "script" ? scripts : styles).push(rec);
      i = e ? e.end : html.length;
      continue;
    }
    parts.push("<");
    i = lt + 1;
  }
  return { scripts, styleText: styles.map(x => x.text).join("\n"), markup: parts.join("") };
}

/* Data fields the tool turns into text must be strings (numbers allowed); anything else
   is reported and replaced, so later code never coerces a hostile object. */
function checkTypes(out){
  const isStr = v => typeof v === "string" || typeof v === "number";
  const fix = (o, key, where, opt) => {
    const v = o[key];
    if(v === undefined || isStr(v) || (opt === "bool" && typeof v === "boolean")) return;
    out.add("error", "AD015", `${where}: "${key}" must be a string`, "write it as text");
    o[key] = opt === "bool" ? true : JSON.stringify(v);
  };
  const refs = (o, where) => {
    const v = o.src;
    if(v === undefined || isStr(v) || (Array.isArray(v) && v.every(isStr))) return;
    out.add("error", "AD042", `${where}: "src" must be a string or an array of strings`, "e.g. src:\"api/app.py:10-20\"");
    delete o.src;
  };
  const f = out.flows;
  if(f && typeof f === "object" && !Array.isArray(f)){
    const keys = Object.keys(f);
    if(keys.length > LIMITS.flows){ out.add("error", "AD006", `${keys.length} flows (limit ${LIMITS.flows})`, "split the diagram"); out.flows = null; out.broken.push("flows"); return; }
    for(const k of keys){
      const fl = f[k];
      if(!fl || typeof fl !== "object" || Array.isArray(fl)) continue;
      ["name", "note", "onlyMode", "onlineNote"].forEach(key => fix(fl, key, `flow "${k}"`));
      if(!Array.isArray(fl.steps)) continue;
      if(fl.steps.length > LIMITS.stepsPerFlow){ out.add("error", "AD006", `flow "${k}" has ${fl.steps.length} steps (limit ${LIMITS.stepsPerFlow})`, "split the flow"); out.flows = null; out.broken.push("flows"); return; }
      fl.steps.forEach((st, i) => {
        if(!st || typeof st !== "object" || Array.isArray(st)) return;
        const at = `flow "${k}" step ${i + 1}`;
        ["from", "to", "title", "route", "color"].forEach(key => fix(st, key, at));
        fix(st, "assumed", at, "bool");
        refs(st, at);
      });
    }
  } else if(f !== null){ out.add("error", "AD005", "`flows` must be an object of flows", "flows = { key: { name, steps: [ … ] } }"); out.flows = null; out.broken.push("flows"); }
  [["state", ["mode", "flow"]], ["source", ["repo", "commit", "link"]]].forEach(([name, keys]) => {
    const o = out[name];
    if(o && typeof o === "object") keys.forEach(key => fix(o, key, name === "source" ? "SOURCE" : "state"));
  });
}

function parseHtml(html){
  const findings = [];
  const add = (severity, code, message, hint, where) => {
    if(findings.length < LIMITS.findings) findings.push(clean({ code, severity, message, where, hint }));
    else if(findings.length === LIMITS.findings) findings.push({ code: "AD007", severity: "error", message: `more than ${LIMITS.findings} findings — output truncated`, hint: "fix the first ones and run lint again" });
  };

  const { scripts, styleText, markup: markupAll } = splitHtml(html);
  const main = scripts.find(s => /\b(?:const|let|var)\s+flows\s*=/.test(s.text));
  /* Tag regexes below use [^>]*; text after the last ">" can't hold a complete tag, and
     dropping it keeps an unclosed "<div …" flood from making those scans quadratic. */
  const cut = markupAll.lastIndexOf(">") + 1;
  const markup = markupAll.slice(0, cut);
  const tailText = markupAll.slice(cut);

  if(/\(function boot\(\)|\bfunction applyStep\(|\bconst flows\s*=/.test(markup))
    add("error", "AD003", "the diagram script is cut short — its code shows up as page text", "a raw </script> inside a string ends the script early; write <\\/script>");

  const titleM = /<title>([\s\S]*?)<\/title>/i.exec(html);
  const genM = /<meta\b[^>]*name="generator"[^>]*>/i.exec(markup);
  const out = {
    title: titleM ? collapse(decode(titleM[1])) : "",
    generator: genM ? attrs(genM[0].slice(5, -1)).content : undefined,
    modes: [], tabs: [], nodes: [], flows: null, state: null, source: null, config: null, broken: [],
    cssVars: new Set(Array.from(styleText.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)).map(x=>x[1])),
    roleRules: new Set(Array.from(styleText.matchAll(/\.node\[data-role="([^"]+)"\]/g)).map(x=>x[1])),
    markupText: textOf(markup.replace(/^[\s\S]*?<body\b[^>]*>/i, "")) + " " + collapse(decode(tailText)),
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
    for(const d of block.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)){
      const a = attrs(d[2]);
      for(const cls of ["label", "tech", "port"]) if(hasClass(a, cls) && !part[cls]) part[cls] = { a, text: textOf(innerOf(block, d.index + d[0].length, d[1])) };
    }
    const style = s.a.style || "";
    /* like the browser: the last declaration of a property wins */
    const pct = k => { let v; for(const r of style.matchAll(new RegExp("(?:^|;)\\s*" + k + "\\s*:\\s*([^;]*)", "gi"))) v = r[1].trim(); const m = /^(-?[\d.]+)%$/.exec(v || ""); return m ? parseFloat(m[1]) : undefined; };
    if(out.nodes.length < LIMITS.nodes) out.nodes.push({ a: s.a, part, x: pct("left"), y: pct("top") });
  });

  /* script literals */
  if(!main){
    add("error", "AD001", "no `const flows = { … }` script found", "start from assets/template.html; a raw </script> in a payload can also cut the script short");
    return out;
  }
  if(main.text.includes("<!" + "--"))
    add("error", "AD004", "the script contains a raw \"<!--\"", "write it as <\\!-- inside strings (followed by <script it swallows the page's script)");
  let masked, interps;
  try{ ({ masked, interps } = maskScript(main.text)); }
  catch(e){ add("error", "AD001", "the script is too deeply nested to read", "simplify the page script"); return out; }
  const lit = findDecl(masked, "flows");
  if(!lit || lit.end < 0){
    add("error", "AD001", lit ? "the `flows` object literal is not closed" : "no top-level `const flows = { … }` found", "check for an unescaped </script>, an unterminated string or a missing brace");
    return out;
  }
  const lineOf = lineIndex(html);
  const where = pos => "line " + lineOf(main.offset + pos);
  const inFlows = interps.filter(p => p > lit.start && p < lit.end);
  if(inFlows.length > 20) add("error", "AD002", `${inFlows.length} backtick strings contain \`\${…}\` (first 20 listed)`, "escape every one as \\${");
  inFlows.slice(0, 20).forEach(p => add("error", "AD002", "a backtick string contains `${…}`, which runs as JavaScript",
    "escape it as \\${ (e.g. GitHub Actions \\${{ secrets.X }})", where(p)));
  for(const [name, key] of [["flows", "flows"], ["state", "state"], ["SOURCE", "source"]]){
    const l = name === "flows" ? lit : findDecl(masked, name);
    if(!l) continue;
    if(l.end < 0){ out.broken.push(name); add("error", "AD005", "`" + name + "` object is not closed", "fix the JavaScript syntax — the whole page script fails to run"); continue; }
    try{ out[key] = parseData(main.text, l.start, l.end); }
    catch(e){
      out.broken.push(name);
      add("error", "AD005", "`" + name + "` is not plain data: " + e.message,
        name === "flows" ? "keep flows to strings, numbers, arrays and objects (escape `${` in backtick strings); a syntax error here blanks the page"
                         : "fix it — the whole page script fails to run", e.at !== undefined ? where(e.at) : undefined);
    }
  }
  /* CONFIG is read for lint only (AD021). It may hold anything an author wrote,
     so a CONFIG that is not plain data gets no finding: the page reports it at runtime. */
  const cfg = findDecl(masked, "CONFIG");
  if(cfg && cfg.end > 0){
    try{ const c = parseData(main.text, cfg.start, cfg.end, () => { throw new DataError("${…} runs as code"); }); if(c && typeof c === "object" && !Array.isArray(c)) out.config = c; }
    catch(e){ /* not plain data: no finding */ }
  }
  checkTypes(out);
  return out;
}

/* ─── normalized spec (must equal window.archSpec() in the page) ────── */
function buildSpec(p, full){
  const flowsObj = p.flows || {};
  /* tab order (= FLOW_ORDER in the page), then any other keys; first occurrence wins */
  const uniq = [...new Set(p.tabs.filter(k => Object.prototype.hasOwnProperty.call(flowsObj, k) && flowsObj[k]).concat(Object.keys(flowsObj)))];
  const src = p.source || {};
  return clean({
    spec: 1,
    generator: p.generator,
    title: p.title,
    source: (src.repo || src.commit) ? { repo: src.repo || undefined, commit: src.commit || undefined, link: src.link && src.link !== DEFAULT_LINK ? src.link : undefined } : undefined,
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
      const f = (flowsObj[k] && typeof flowsObj[k] === "object") ? flowsObj[k] : {};
      return {
        key: k,
        name: f.name,
        note: f.note || undefined,
        onlyMode: f.onlyMode || undefined,
        steps: (Array.isArray(f.steps) ? f.steps : []).map(s0 => {
          const s = (s0 && typeof s0 === "object") ? s0 : {};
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
/* CONFIG.season values — the same array as SEASON_SETTINGS in assets/template.html
   (scripts/check.js keeps them equal). */
const SEASON_SETTINGS = ["auto", "off", "christmas", "halloween", "newyear"];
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
        if(!s || typeof s !== "object" || Array.isArray(s)){ add("error", "AD015", `${at} is not a step object`, "each step is { from, to, color, title, … }"); return; }
        if(Array.isArray(s.parallel)){ add("error", "AD015", `${at}: "parallel" steps are not supported by the template`, "write them as consecutive steps and say \"in parallel\" in desc"); return; }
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
          if(!s || typeof s !== "object") return;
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
  if(p.config && p.config.season !== undefined && !SEASON_SETTINGS.includes(p.config.season)){
    let shown; try{ shown = typeof p.config.season === "string" ? p.config.season : JSON.stringify(p.config.season); }catch(e){ shown = String(p.config.season); }
    add("warning", "AD021", `CONFIG.season "${shown}" is not a seasonal theme`, "use one of " + SEASON_SETTINGS.join(", "));
  }
  const rank = { error: 0, warning: 1, info: 2 };
  return p.findings.slice().sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/* ─── diff ──────────────────────────────────────────────────────────── */
function lcs(a0, b0, eq){
  /* common prefix/suffix first; the quadratic table only spans the changed middle, and is capped */
  let p = 0;
  while(p < a0.length && p < b0.length && eq(a0[p], b0[p])) p++;
  let e = 0;
  while(e < a0.length - p && e < b0.length - p && eq(a0[a0.length - 1 - e], b0[b0.length - 1 - e])) e++;
  const a = a0.slice(p, a0.length - e), b = b0.slice(p, b0.length - e);
  if((a.length + 1) * (b.length + 1) > LIMITS.diffCells) throw new Error(`a flow changed too much to diff step by step (${a.length} × ${b.length} steps)`);
  const head = Array.from({ length: p }, (_, k) => ["=", k, k]);
  const tail = Array.from({ length: e }, (_, k) => ["=", a0.length - e + k, b0.length - e + k]);
  const mid = lcsCore(a, b, eq).map(([op, i, j]) => [op, i === null ? null : i + p, j === null ? null : j + p]);
  return head.concat(mid, tail);
}
function lcsCore(a, b, eq){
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
/* After an exact (from, to, title) alignment, a removed and an added step with the
   same endpoints inside one gap are the same step edited: report them as one "=". */
function pairChanges(ops, a, b){
  const out = [];
  for(let k = 0; k < ops.length;){
    if(ops[k][0] === "="){ out.push(ops[k++]); continue; }
    const gap = [];
    while(k < ops.length && ops[k][0] !== "=") gap.push(ops[k++]);
    const used = new Set();
    const pairOf = new Map();
    gap.forEach((g, gi)=>{
      if(g[0] !== "-") return;
      const hi = gap.findIndex((h, x) => h[0] === "+" && !used.has(x) && b[h[2]].from === a[g[1]].from && b[h[2]].to === a[g[1]].to);
      if(hi >= 0){ used.add(hi); used.add(gi); pairOf.set(hi, g[1]); }
    });
    gap.forEach((g, gi)=>{
      if(pairOf.has(gi)) out.push(["=", pairOf.get(gi), g[2]]);
      else if(!used.has(gi)) out.push(g);
    });
  }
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
  const pin = s => JSON.stringify(s ? [s.repo, s.commit] : null);
  if(pin(A.source) !== pin(B.source)) lines.push(h + "Source", `- ${q(A.source && A.source.commit)} → ${q(B.source && B.source.commit)}`, "");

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
    pairChanges(lcs(o.steps, f.steps, (x, y) => x.from === y.from && x.to === y.to && x.title === y.title), o.steps, f.steps).forEach(([op, i, j])=>{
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

/* ─── export: Mermaid / draw.io ────────────────────────────────────────
   Static handoffs generated from the spec — never a replacement for the
   interactive file, a fallback for GitHub, wikis and editors. */

/* The mode a flow is shown in: its onlyMode, else the requested one, else the first. */
function modeFor(spec, flow, want){
  const keys = spec.modes.map(m => m.key);
  if(flow.onlyMode && (!keys.length || keys.includes(flow.onlyMode))) return flow.onlyMode;
  return want && keys.includes(want) ? want : (keys[0] || null);
}
const visibleIn = (n, mode) => !mode || !n.modes || n.modes.includes(mode);
/* per-mode attributes are data-<key>-<mode>, which the HTML parser lowercases */
const textIn = (n, key, mode) => {
  const m = mode && String(mode).toLowerCase(), b = n.byMode && n.byMode[key];
  return (m && b && b[m] !== undefined) ? b[m] : n[key];
};

/* Mermaid treats ";" as a statement break, "#" as an entity start and "%%" as a comment or an
   %%{init}%% directive (which could restyle the whole diagram); <, > could open HTML. */
const mmd = t => collapse(t).replace(/[#;<>"%]/g, c => "#" + c.charCodeAt(0) + ";");
/* Output ids: node ids reduced to [A-Za-z0-9_], made unique (a-b and a.b, or two non-Latin
   ids, would otherwise become one participant / one cell). Deterministic: spec node order. */
function outIds(spec){
  const map = new Map(), used = new Set();
  spec.nodes.forEach(n => {
    const base = "n_" + String(n.id).replace(/[^A-Za-z0-9_]/g, "_");
    let id = base, k = 2;
    while(used.has(id)) id = base + "_" + k++;
    used.add(id); map.set(n.id, id);
  });
  return map;
}

function toMermaid(spec, opts){
  opts = opts || {};
  const byId = new Map(spec.nodes.map(n => [n.id, n])), ids = outIds(spec);
  const blocks = [];
  spec.flows.filter(f => !opts.flow || f.key === opts.flow).forEach(f => {
    const mode = modeFor(spec, f, opts.mode);
    const shown = s => byId.has(s.from) && byId.has(s.to) && visibleIn(byId.get(s.from), mode) && visibleIn(byId.get(s.to), mode);
    const idx = f.steps.map((s, i) => shown(s) ? i : -1).filter(i => i >= 0);
    const hidden = f.steps.map((s, i) => i + 1).filter(n => !idx.includes(n - 1));
    const modeLabel = mode && spec.modes.length > 1 ? (spec.modes.find(m => m.key === mode) || {}).label || mode : "";
    if(!idx.length){ blocks.push({ key: f.key, name: f.name || f.key, mode: modeLabel, note: f.note, hidden, code: null }); return; }
    const order = [];
    idx.forEach(i => [f.steps[i].from, f.steps[i].to].forEach(id => { if(!order.includes(id)) order.push(id); }));
    const lines = ["sequenceDiagram"];
    order.forEach(id => {
      const n = byId.get(id);
      const label = textIn(n, "label", mode) || id;
      lines.push(`  participant ${ids.get(id)} as ${mmd(label + (n.assumed !== undefined ? " (assumed)" : ""))}`);
    });
    /* numbers match the page: a step hidden in this mode leaves a gap instead of renumbering */
    let next = -1;
    idx.forEach(i => {
      const s = f.steps[i];
      if(i !== next) lines.push(`  autonumber ${i + 1}`);
      next = i + 1;
      const text = mmd((s.title || "") + (s.route ? " — " + s.route : "") + (s.assumed !== undefined ? " (assumed)" : ""));
      lines.push(`  ${ids.get(s.from)}${s.assumed !== undefined ? "-->>" : "->>"}${ids.get(s.to)}: ${text || " "}`);
    });
    blocks.push({ key: f.key, name: f.name || f.key, mode: modeLabel, note: f.note, hidden, code: lines.join("\n") });
  });
  return blocks;
}

/* XML 1.0 can't carry control characters or lone surrogates at all — drop them. */
const xmlClean = t => String(t).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
const xmlAttr = t => xmlClean(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\n/g, "&#10;");
const htmlText = t => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/* The page's evidenceHref, verbatim in behaviour: SOURCE.link pattern (GitLab, …) or the
   GitHub/Gitea default; only a pinned commit and an https repo give a link. */
function evidenceLink(spec, ref){
  const src = spec.source || {};
  if(!src.commit || !refOk(ref)) return null;
  const repo = String(src.repo || "").replace(/\/+$/, "");
  if(!/^https:\/\/[^\s"'<>]+$/.test(repo)) return null;
  const m = REF_RE.exec(ref);
  const path = m[1].split("/").map(encodeURIComponent).join("/");
  let pattern = typeof src.link === "string" && src.link ? src.link : DEFAULT_LINK;
  if(!m[2]) pattern = pattern.split("#")[0];
  else if(!m[3]) pattern = pattern.replace(/-L?\{end\}/, "");
  const href = pattern.replace(/\{(repo|commit|path|start|end)\}/g, (_, k) =>
    k === "repo" ? repo : k === "commit" ? encodeURIComponent(String(src.commit)) : k === "path" ? path : k === "start" ? m[2] : (m[3] || m[2]));
  return /^https:\/\/[^\s"'<>]+$/.test(href) ? href : null;
}
const ROLE_COLOR = { user:"#46f9b8", orch:"#6aa9ff", compute:"#ff6b8a", embed:"#ffc14d", vector:"#b388ff", seed:"#ff9457", ext:"#94a3b8" };
/* Stage size the % positions are scaled to (a 1280px-laptop stage is ~730×460; this keeps the aspect, roomier). */
const STAGE = { w: 1100, h: 700 };

function toDrawio(spec, opts){
  opts = opts || {};
  const mode = opts.mode && spec.modes.some(m => m.key === opts.mode) ? opts.mode : (spec.modes[0] && spec.modes[0].key) || null;
  const cells = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'], oid = outIds(spec);
  const shown = spec.nodes.filter(n => visibleIn(n, mode));
  const ids = new Set(shown.map(n => n.id));
  shown.forEach((n, i) => {
    const color = ROLE_COLOR[n.role] || "#94a3b8";
    const lines = [`<b>${htmlText(textIn(n, "label", mode) || n.id)}</b>`];
    const tech = textIn(n, "tech", mode), port = textIn(n, "port", mode);
    if(tech) lines.push(`<font style="font-size:10px">${htmlText(tech)}</font>`);
    if(port) lines.push(`<font style="font-size:10px;color:#64748b">${htmlText(port)}</font>`);
    if(n.assumed !== undefined) lines.push(`<i style="font-size:9px">assumed${n.assumed === true ? "" : ": " + htmlText(n.assumed)}</i>`);
    const style = `rounded=1;whiteSpace=wrap;html=1;arcSize=12;fillColor=${color};fillOpacity=18;strokeColor=${color};strokeWidth=2;fontColor=#0f172a;align=left;spacingLeft=10;verticalAlign=middle;` + (n.assumed !== undefined ? "dashed=1;" : "");
    const x = Math.round(((n.x === undefined ? 2 + (i % 4) * 24 : n.x) / 100) * STAGE.w), y = Math.round(((n.y === undefined ? 8 + Math.floor(i / 4) * 30 : n.y) / 100) * STAGE.h);
    const geo = `<mxGeometry x="${x}" y="${y}" width="170" height="${70 + 14 * (lines.length - 2)}" as="geometry"/>`;
    if(n.src){
      /* evidence travels along: tooltip with every ref, link to the first one at the pinned commit */
      const href = evidenceLink(spec, n.src[0]);
      const tip = "src: " + n.src.join("; ") + (spec.source && spec.source.commit ? " @ " + spec.source.commit : "");
      cells.push(`<UserObject label="${xmlAttr(lines.join("<br>"))}" tooltip="${xmlAttr(htmlText(tip))}"${href ? ` link="${xmlAttr(href)}"` : ""} id="${xmlAttr(oid.get(n.id))}"><mxCell style="${style}" vertex="1" parent="1">${geo}</mxCell></UserObject>`);
    } else cells.push(`<mxCell id="${xmlAttr(oid.get(n.id))}" value="${xmlAttr(lines.join("<br>"))}" style="${style}" vertex="1" parent="1">${geo}</mxCell>`);
  });
  /* one edge per directed pair, labelled with the flows and step numbers that use it */
  const edges = new Map();
  spec.flows.filter(f => !mode || modeFor(spec, f, mode) === mode).forEach(f => f.steps.forEach((s, i) => {   /* flows that can play in this mode */
    if(!ids.has(s.from) || !ids.has(s.to)) return;
    const key = s.from + "\u0000" + s.to;
    if(!edges.has(key)) edges.set(key, { from: s.from, to: s.to, uses: [], assumed: true });
    const e = edges.get(key);
    e.uses.push(`${f.name || f.key} ${i + 1}`);
    if(s.assumed === undefined) e.assumed = false;
  }));
  let k = 0;
  edges.forEach(e => {
    const label = e.uses.length > 3 ? e.uses.slice(0, 3).join(", ") + ` +${e.uses.length - 3}` : e.uses.join(", ");
    const style = "edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;endArrow=block;endFill=1;strokeColor=#64748b;fontSize=9;" + (e.assumed ? "dashed=1;" : "");
    cells.push(`<mxCell id="e${k++}" value="${xmlAttr(htmlText(label))}" style="${style}" edge="1" parent="1" source="${xmlAttr(oid.get(e.from))}" target="${xmlAttr(oid.get(e.to))}"><mxGeometry relative="1" as="geometry"/></mxCell>`);
  });
  const name = (spec.title || "Architecture") + (mode && spec.modes.length > 1 ? " · " + ((spec.modes.find(m => m.key === mode) || {}).label || mode) : "");
  return `<mxfile host="architecture-diagram-skill">\n  <diagram id="architecture" name="${xmlAttr(name)}">\n    <mxGraphModel grid="1" gridSize="10" guides="1" page="0" math="0" shadow="0">\n      <root>\n        ${cells.join("\n        ")}\n      </root>\n    </mxGraphModel>\n  </diagram>\n</mxfile>\n`;
}

/* ─── CLI ───────────────────────────────────────────────────────────── */
/* UTF-8 (with or without BOM) or UTF-16 with a BOM — what Windows PowerShell 5.1 `>` writes. */
function readText(file){
  const size = fs.statSync(file).size;
  if(size > LIMITS.bytes) throw new Error(`${file} is ${(size / 1048576).toFixed(1)} MB — larger than any real diagram (limit ${LIMITS.bytes / 1048576} MB)`);
  const buf = fs.readFileSync(file);
  if(buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString("utf16le");
  if(buf[0] === 0xfe && buf[1] === 0xff){ const b = Buffer.from(buf.slice(2)); b.swap16(); return b.toString("utf16le"); }
  return buf.toString("utf8").replace(/^\ufeff/, "");
}
/* A file the tool can't read is an error, never an empty diagram (which would diff as "everything removed"). */
function loadSpec(file, full){
  const text = readText(file);
  if(/^\s*\{/.test(text)){
    const s = JSON.parse(text);
    if(!s || s.spec !== 1 || !Array.isArray(s.nodes) || !Array.isArray(s.flows)) throw new Error(`${file} is not an architecture spec (expected "spec": 1 with nodes and flows)`);
    return s;
  }
  const p = parseHtml(text);
  const fatal = p.findings.find(f => f.severity === "error" && /^AD00[1-6]$/.test(f.code));
  if(fatal) throw new Error(`${file}: ${fatal.code} ${fatal.message}${fatal.where ? " (" + fatal.where + ")" : ""}`);
  if(!p.nodes.length && !p.flows) throw new Error(`${file} is not an architecture diagram (no .node elements and no flows)`);
  return buildSpec(p, full);
}

function main(argv){
  const args = argv.filter(a => !a.startsWith("--")), flags = new Set(argv.filter(a => a.startsWith("--")));
  const [cmd, ...files] = args;
  const usage = "usage: node spec.js lint <file.html> [--json] | extract <file.html> [--full] | diff <old> <new> [--exit-code] [--full] [--level=N] | export <file> --mermaid [--flow=key] [--mode=key] [--raw] [--level=N] | export <file> --drawio [--mode=key]";
  try{
    if(cmd === "lint" && files.length === 1){
      const findings = lint(readText(files[0]));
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
    if(cmd === "export" && files.length === 1 && (flags.has("--mermaid") !== flags.has("--drawio"))){
      const known = ["--mermaid", "--drawio", "--raw", "--flow=", "--mode=", "--level="];
      const bad = argv.filter(a => a.startsWith("--") && !known.some(k => k.endsWith("=") ? a.startsWith(k) : a === k));
      if(bad.length) throw new Error(`unknown option ${bad[0]} (write values as --mode=prod)`);
      const opt = name => { const a = argv.find(x => x.startsWith("--" + name + "=")); return a === undefined ? undefined : a.slice(name.length + 3); };
      ["flow", "mode", "level"].forEach(k => { if(opt(k) === "") throw new Error(`--${k}= needs a value`); });
      const spec = loadSpec(files[0]);
      const mode = opt("mode");
      if(mode !== undefined && !spec.modes.some(m => m.key === mode)) throw new Error(`no mode "${mode}"` + (spec.modes.length ? ` — modes: ${spec.modes.map(m => m.key).join(", ")}` : " — this diagram has no modes"));
      if(flags.has("--drawio")){ process.stdout.write(toDrawio(spec, { mode })); return 0; }
      const flow = opt("flow");
      if(flow !== undefined && !spec.flows.some(f => f.key === flow)) throw new Error(`no flow "${flow}" — flows: ${spec.flows.map(f => f.key).join(", ")}`);
      const blocks = toMermaid(spec, { flow, mode });
      blocks.filter(b => b.hidden.length).forEach(b => console.error(`spec.js: flow "${b.key}"${b.mode ? " in " + b.mode : ""}: step${b.hidden.length > 1 ? "s" : ""} ${b.hidden.join(", ")} not shown (a component is hidden in this mode)`));
      const drawn = blocks.filter(b => b.code);
      if(!drawn.length) throw new Error("nothing to draw: every step is hidden in this mode");
      if(flags.has("--raw")){ process.stdout.write(drawn.map(b => b.code).join("\n\n") + "\n"); return 0; }
      const lv = parseInt(opt("level"), 10);
      if(opt("level") !== undefined && !(lv >= 1 && lv <= 6)) throw new Error("--level must be 1–6");
      const h = "#".repeat(lv || 3);
      process.stdout.write(drawn.map(b => `${h} ${collapse(b.name)}${b.mode ? " (" + collapse(b.mode) + ")" : ""}\n\n${b.note ? collapse(b.note) + "\n\n" : ""}${b.hidden.length ? `_Step${b.hidden.length > 1 ? "s" : ""} ${b.hidden.join(", ")} not shown: a component is hidden in this mode._\n\n` : ""}\`\`\`mermaid\n${b.code}\n\`\`\`\n`).join("\n"));
      return 0;
    }
    console.error(usage);
    return cmd === "diff" ? 2 : 1;
  }catch(e){
    console.error("spec.js: " + e.message);
    return cmd === "diff" ? 2 : 1;      /* diff: 1 is reserved for "changed" (like git diff --exit-code) */
  }
}

if(require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { parseHtml, buildSpec, lint, diffSpecs, parseData, maskScript, findDecl, toMermaid, toDrawio, main, SEASON_SETTINGS };
