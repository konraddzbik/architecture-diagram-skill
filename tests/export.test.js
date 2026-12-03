#!/usr/bin/env node
/* spec.js export: Mermaid sequence diagrams and draw.io (.drawio) files built from
   the static spec. Node only. Run: node --test "tests/*.test.js" */
"use strict";
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { buildFixture, buildGrounded, sub, REPO, COMMIT } = require("./fixture.js");
const SPEC = require("../skills/architecture-diagram/references/spec.js");

const ROOT = path.resolve(__dirname, "..");
const TOOL = path.join(ROOT, "skills/architecture-diagram/references/spec.js");
const TEMPLATE = fs.readFileSync(path.join(ROOT, "skills/architecture-diagram/assets/template.html"), "utf8");
const FIXTURE = buildFixture(TEMPLATE);
const GROUNDED = buildGrounded(FIXTURE);
const specOf = html => SPEC.buildSpec(SPEC.parseHtml(html));
const run = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8" });
function tmp(name, text){
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "arch-export-")), name);
  fs.writeFileSync(f, text);
  return f;
}

describe("spec.js export --mermaid", ()=>{
  test("one sequenceDiagram per flow, participants in order of first use", ()=>{
    const spec = specOf(FIXTURE);
    const blocks = SPEC.toMermaid(spec);
    assert.deepEqual(blocks.map(b => b.key), spec.flows.map(f => f.key));
    blocks.forEach((b, i) => {
      const lines = b.code.split("\n");
      assert.equal(lines[0], "sequenceDiagram");
      assert.equal(lines.filter(l => /^  autonumber /.test(l))[0], "  autonumber 1");
      const arrows = lines.filter(l => /->>/.test(l));
      const f = spec.flows[i];
      assert.ok(arrows.length > 0 && arrows.length <= f.steps.length, b.key);
      const first = f.steps.find(s => arrows[0].startsWith("  n_" + s.from));
      assert.ok(first, "first arrow comes from a step: " + arrows[0]);
      const parts = lines.filter(l => l.startsWith("  participant ")).map(l => l.split(" ")[3]);
      assert.equal(parts[0], "n_" + f.steps[0].from, "first participant is the first step's sender");
      assert.equal(new Set(parts).size, parts.length, "no duplicate participants");
    });
  });
  test("--flow and --mode select; per-mode labels follow the mode", ()=>{
    const spec = specOf(FIXTURE);
    const flowB = spec.flows[1].key;
    assert.deepEqual(SPEC.toMermaid(spec, { flow: flowB }).map(b => b.key), [flowB]);
    const devVector = SPEC.toMermaid(spec, { mode: "dev" }).map(b => b.code).join("\n");
    const prodVector = SPEC.toMermaid(spec, { mode: "prod" }).map(b => b.code).join("\n");
    if(/n_vector/.test(devVector)) assert.match(devVector, /as Postgres/);
    if(/n_vector/.test(prodVector)) assert.match(prodVector, /as Cloud SQL/);
    assert.equal(SPEC.toMermaid(spec, { flow: "nope" }).length, 0);
  });
  test("a step hidden in the mode leaves a numbering gap, as on the page", ()=>{
    const spec = specOf(FIXTURE);
    spec.flows[0].steps.splice(1, 0, { from: "orch", to: "seed", title: "Dev-only seed check" });   /* seed exists in dev only */
    const [prod] = SPEC.toMermaid(spec, { flow: "flow_a", mode: "prod" });
    assert.deepEqual(prod.hidden, [2]);
    assert.deepEqual(prod.code.split("\n").filter(l => /autonumber/.test(l)), ["  autonumber 1", "  autonumber 3"]);
    assert.doesNotMatch(prod.code, /n_seed/);
    const [dev] = SPEC.toMermaid(spec, { flow: "flow_a", mode: "dev" });
    assert.deepEqual(dev.hidden, []);
    assert.equal(dev.code.split("\n").filter(l => /autonumber/.test(l)).length, 1);
  });
  test("%%{init}%% in a label is text, not a directive; ids that sanitize alike stay distinct", ()=>{
    const spec = specOf(FIXTURE);
    spec.nodes.find(n => n.id === "user").label = "x %%{init: {'theme':'forest'}}%% y";
    spec.flows[0].steps[0].title = "%%{init: {'themeCSS': '.messageText{display:none}'}}%%";
    const code = SPEC.toMermaid(spec, { flow: "flow_a" })[0].code;
    assert.doesNotMatch(code, /%/);
    assert.match(code, /x #37;#37;\{init/);
    const twins = specOf(FIXTURE);
    twins.nodes.find(n => n.id === "user").id = "a-b";
    twins.nodes.find(n => n.id === "orch").id = "a.b";
    twins.flows.forEach(f => f.steps.forEach(st => ["from", "to"].forEach(k => { if(st[k] === "user") st[k] = "a-b"; if(st[k] === "orch") st[k] = "a.b"; })));
    const tw = SPEC.toMermaid(twins, { flow: "flow_a" })[0].code;
    assert.match(tw, /participant n_a_b as /);
    assert.match(tw, /participant n_a_b_2 as /);
    const xml = SPEC.toDrawio(twins);
    const ids = [...xml.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(ids).size, ids.length);
  });
  test("label text can't break the diagram: ; # < > \" become entity codes", ()=>{
    const hostile = sub(FIXTURE, "Web app", "Web; app #1 &lt;b&gt;\"x\"", true)   /* text, as the page shows it */;
    const code = SPEC.toMermaid(specOf(hostile)).map(b => b.code).join("\n");
    const line = code.split("\n").find(l => /participant n_user /.test(l));
    assert.ok(line, "user participant present");
    assert.doesNotMatch(line.replace(/#\d+;/g, ""), /[;#<>"]/);
    assert.match(line, /Web#59; app #35;1 #60;b#62;#34;x#34;/);
  });
  test("assumed steps are dashed and marked", ()=>{
    const spec = specOf(GROUNDED);
    const code = SPEC.toMermaid(spec).map(b => b.code).join("\n");
    const assumed = spec.flows.flatMap(f => f.steps).filter(s => s.assumed !== undefined);
    assert.ok(assumed.length > 0, "grounded fixture has an assumed step");
    assert.match(code, /-->>n_\w+: .*\(assumed\)/);
  });
  test("CLI: markdown with ```mermaid fences, --raw without, unknown flow exits 1", ()=>{
    const f = tmp("architecture.html", FIXTURE);
    const md = run("export", f, "--mermaid");
    assert.equal(md.status, 0, md.stderr);
    assert.match(md.stdout, /^### .+\n\n(.+\n\n)?```mermaid\nsequenceDiagram\n/);
    assert.equal((md.stdout.match(/```mermaid/g) || []).length, specOf(FIXTURE).flows.length);
    const lv = run("export", f, "--mermaid", "--level=2");
    assert.match(lv.stdout, /^## /);
    const raw = run("export", f, "--mermaid", "--raw");
    assert.equal(raw.status, 0);
    assert.doesNotMatch(raw.stdout, /```/);
    assert.match(raw.stdout, /^sequenceDiagram\n/);
    const bad = run("export", f, "--mermaid", "--flow=nope");
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /no flow "nope"/);
    assert.equal(run("export", f).status, 1, "a format flag is required");
  });
  test("CLI: bad options fail loudly instead of falling back", ()=>{
    const f = tmp("architecture.html", FIXTURE);
    const cases = [
      [["--mermaid", "--mode=nope"], /no mode "nope" — modes: dev, prod/],
      [["--drawio", "--mode=Prod"], /no mode "Prod"/],
      [["--mermaid", "--flow="], /--flow= needs a value/],
      [["--mermaid", "--level=0"], /--level must be 1–6/],
      [["--mermaid", "--mode", "prod"], /unknown option --mode|usage/],
      [["--mermaid", "--drawio"], /usage/]
    ];
    cases.forEach(([args, re]) => { const r = run("export", f, ...args); assert.equal(r.status, 1, args.join(" ")); assert.match(r.stderr, re, args.join(" ")); });
  });
  test("CLI: flow names and notes can't inject Markdown headings", ()=>{
    /* a \\n escape inside the flow's JS string: a real newline in the note */
    const h = sub(FIXTURE, "Card via Stripe", "Card via Stripe\\n# Not a heading");
    const r = run("export", tmp("architecture.html", h), "--mermaid", "--flow=flow_b");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Card via Stripe # Not a heading/);
    assert.doesNotMatch(r.stdout, /^# Not a heading/m);
  });
});

describe("spec.js export --drawio", ()=>{
  test("well-formed mxfile: every node a vertex, edges reference existing cells", ()=>{
    const spec = specOf(FIXTURE);
    const xml = SPEC.toDrawio(spec, { mode: "dev" });
    assert.match(xml, /^<mxfile host="architecture-diagram-skill">/);
    const ids = [...xml.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(ids).size, ids.length, "unique cell ids");
    const vertices = (xml.match(/vertex="1"/g) || []).length;
    const devNodes = spec.nodes.filter(n => !n.modes || n.modes.includes("dev")).length;
    assert.equal(vertices, devNodes);
    for(const m of xml.matchAll(/source="([^"]+)" target="([^"]+)"/g)){
      assert.ok(ids.includes(m[1]) && ids.includes(m[2]), "edge endpoints exist: " + m[0]);
    }
    assert.ok((xml.match(/edge="1"/g) || []).length > 0);
  });
  test("one edge per directed pair, labelled with flow + step", ()=>{
    const xml = SPEC.toDrawio(specOf(FIXTURE));
    const pairs = [...xml.matchAll(/source="([^"]+)" target="([^"]+)"/g)].map(m => m[1] + ">" + m[2]);
    assert.equal(new Set(pairs).size, pairs.length);
    assert.match(xml, /value="Place order 1/);
  });
  test("evidence: cited nodes are UserObjects with a tooltip and a commit-pinned link", ()=>{
    const xml = SPEC.toDrawio(specOf(GROUNDED));
    const uo = [...xml.matchAll(/<UserObject [^>]*>/g)].map(m => m[0]);
    assert.ok(uo.length > 0, "grounded nodes become UserObjects");
    uo.forEach(u => assert.match(u, /tooltip="src: /));
    const link = uo.map(u => (u.match(/link="([^"]+)"/) || [])[1]).find(Boolean);
    assert.ok(link && link.startsWith(`${REPO}/blob/${COMMIT}/`), "link at the pinned commit: " + link);
    assert.match(xml, /dashed=1;/, "assumed node or step is dashed");
    /* no pinned commit → tooltip only, no link */
    const unpinned = SPEC.toDrawio(Object.assign(specOf(GROUNDED), { source: { repo: REPO } }));
    assert.doesNotMatch(unpinned, / link="/);
  });
  test("evidence links follow SOURCE.link (GitLab pattern), like the page", ()=>{
    const gl = sub(sub(GROUNDED, `repo: "${REPO}"`, 'repo: "https://gitlab.com/acme/shop"'),
      'link: "{repo}/blob/{commit}/{path}#L{start}-L{end}"', 'link: "{repo}/-/blob/{commit}/{path}#L{start}-{end}"');
    const spec = specOf(gl);
    assert.equal(spec.source.link, "{repo}/-/blob/{commit}/{path}#L{start}-{end}");
    assert.match(SPEC.toDrawio(spec), /link="https:\/\/gitlab\.com\/acme\/shop\/-\/blob\/3f2c1ab9d0e4\/services\/orch\/main\.py#L1-40"/);
    assert.equal(specOf(GROUNDED).source.link, undefined, "the default pattern isn't repeated in the spec");
  });
  test("edges only from flows that can play in the mode; XML-forbidden characters are dropped", ()=>{
    const prod = SPEC.toDrawio(specOf(FIXTURE), { mode: "prod" });
    assert.doesNotMatch(prod, /Seed catalog/, "flow_c is dev-only");
    assert.match(SPEC.toDrawio(specOf(FIXTURE), { mode: "dev" }), /Seed catalog 1/);
    const spec = specOf(FIXTURE);
    spec.nodes[0].label = "Web\u0007app\uD800";
    assert.doesNotMatch(SPEC.toDrawio(spec), /[\u0007\uD800]/);
  });
  test("markup in labels is escaped twice over (HTML label inside an XML attribute)", ()=>{
    const hostile = sub(FIXTURE, "Web app", "Web &lt;img src=x onerror=alert(1)&gt; &amp; co", true);
    const xml = SPEC.toDrawio(specOf(hostile));
    assert.doesNotMatch(xml, /<img/);
    assert.match(xml, /Web &amp;lt;img src=x onerror=alert\(1\)&amp;gt; &amp;amp; co/);
  });
  test("CLI: --drawio writes the file to stdout; --mode picks the mode", ()=>{
    const f = tmp("architecture.html", FIXTURE);
    const r = run("export", f, "--drawio", "--mode=prod");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /<diagram id="architecture" name="[^"]*· Prod">/);
    assert.match(r.stdout, /Cloud SQL/);
  });
});

/* ─── real Mermaid: the exported code must parse and render (mermaid@11 in Chrome) ── */
function optional(name){
  const { createRequire } = require("node:module");
  try{ return createRequire(path.join(process.cwd(), "/")).resolve(name); }catch(e){}
  try{ return require.resolve(name); }catch(e){}
  return null;
}
const MERMAID = (() => { const p = optional("mermaid/package.json"); return p ? path.join(path.dirname(p), "dist/mermaid.min.js") : null; })();
const PPTR = optional("puppeteer-core");
const CHROME = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH ||
  ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"].find(p => fs.existsSync(p));
const RENDER_SKIP = (!MERMAID || !fs.existsSync(MERMAID) || !PPTR || !CHROME) ? "needs mermaid@11, puppeteer-core and Chrome (see tests/README.md)" : false;
if(RENDER_SKIP && process.env.CI) throw new Error("Mermaid render test " + RENDER_SKIP);

describe("spec.js export --mermaid renders in Mermaid", { skip: RENDER_SKIP }, ()=>{
  test("fixture, grounded, gapped and hostile exports all render; labels stay text", async ()=>{
    const hostile = specOf(FIXTURE);
    hostile.nodes[0].label = "end; participant x as y %%{init: {'theme':'forest'}}%% <img src=x onerror=alert(1)>";
    hostile.flows[0].steps[0].title = "->> wrap: \"quoted\" #1 & <b>b</b>";
    hostile.flows[0].steps.splice(1, 0, { from: "orch", to: "seed", title: "dev only" });
    const codes = [specOf(FIXTURE), specOf(GROUNDED), hostile]
      .flatMap(sp => ["dev", "prod"].flatMap(mode => SPEC.toMermaid(sp, { mode }).map(b => b.code).filter(Boolean)));
    const browser = await require(PPTR).launch({ executablePath: CHROME, headless: true, args: process.env.CI ? ["--no-sandbox"] : [] });
    try{
      const page = await browser.newPage();
      await page.setContent("<!DOCTYPE html><body></body>");
      await page.addScriptTag({ path: MERMAID });
      const out = await page.evaluate(async codes => {
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
        const res = [];
        for(let i = 0; i < codes.length; i++){
          try{
            const { svg } = await mermaid.render("m" + i, codes[i]);
            const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
            const els = [...doc.querySelectorAll("*")];
            res.push({ ok: true, text: doc.documentElement.textContent,
              bad: els.filter(e => /^(img|script|iframe|foreignObject)$/i.test(e.localName) || [...e.attributes].some(a => /^on/i.test(a.name))).map(e => e.localName),
              forest: /#cde498/i.test(svg) });   /* the forest theme's fill colour */
          }
          catch(e){ res.push({ ok: false, err: String(e && e.message || e) }); }
        }
        return res;
      }, codes);
      out.forEach((r, i) => assert.ok(r.ok, `block ${i} failed to render: ${r.err}\n${codes[i]}`));
      assert.deepEqual(out.flatMap(r => r.bad), [], "no active elements or handlers in the SVG");
      assert.deepEqual(out.map(r => r.forest), out.map(() => false), "no %%{init}%% directive took effect");
      assert.match(out.map(r => r.text).join(" "), /participant x as y/, "reserved words stay in the label");
      assert.match(out.map(r => r.text).join(" "), /<img src=x onerror=alert\(1\)>/, "markup is shown as text");
    }finally{ await browser.close(); }
  });
});
