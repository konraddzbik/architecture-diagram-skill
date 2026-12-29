#!/usr/bin/env node
/* Static spec tool (skills/architecture-diagram/references/spec.js): lint rule
   codes, deterministic extract, diff. Node only — no browser needed.
   Run: node --test "tests/*.test.js" */
"use strict";
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { buildFixture, buildGrounded, sub } = require("./fixture.js");
const SPEC = require("../skills/architecture-diagram/references/spec.js");

const ROOT = path.resolve(__dirname, "..");
const TOOL = path.join(ROOT, "skills/architecture-diagram/references/spec.js");
const TEMPLATE = fs.readFileSync(path.join(ROOT, "skills/architecture-diagram/assets/template.html"), "utf8");
const FIXTURE = buildFixture(TEMPLATE);
const GROUNDED = buildGrounded(FIXTURE);
const codes = (html, sev) => SPEC.lint(html).filter(f => !sev || f.severity === sev).map(f => f.code);

function tmp(name, text){
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arch-spec-"));
  const f = path.join(dir, name);
  fs.writeFileSync(f, text);
  return f;
}
const run = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8" });

describe("spec.js lint", ()=>{
  test("raw template: only placeholder errors", ()=>{
    assert.deepEqual([...new Set(codes(TEMPLATE, "error"))], ["AD020"]);
    assert.deepEqual(codes(TEMPLATE, "warning"), []);
  });
  test("filled fixture is clean (info only), grounded fixture too", ()=>{
    assert.deepEqual(codes(FIXTURE).filter(c => c !== "AD050"), []);
    assert.deepEqual(codes(GROUNDED), []);
  });
  test("an unescaped ${…} in a backtick payload is AD002 with a line number", ()=>{
    const bad = sub(FIXTURE, "Bearer \\${{", "Bearer ${{");
    const f = SPEC.lint(bad).find(x => x.code === "AD002");
    assert.ok(f && /^line \d+$/.test(f.where), JSON.stringify(f));
  });
  test("a raw </script> in a payload is AD003 (script cut short)", ()=>{
    const bad = sub(FIXTURE, "Content-Type: application/json\n", "Content-Type: application/json\n</script>\n");
    assert.ok(codes(bad, "error").includes("AD003") || codes(bad, "error").includes("AD001"));
  });
  test("unknown node id, bad color, mode-key mismatch, overlap", ()=>{
    let bad = sub(FIXTURE, 'from:"orch", to:"llm"', 'from:"orch", to:"lmm"');
    bad = sub(bad, 'color:"--c-ext"', 'color:"--c-nope"');
    bad = sub(bad, "payloadDev:\n`POST /endpoint\n", "payloadStaging:\n`POST /endpoint\n");
    bad = sub(bad, 'style="left: 52%; top: 70%;"', 'style="left: 40%; top: 38%;"');
    const c = codes(bad);
    for(const code of ["AD010", "AD015", "AD016", "AD032"]) assert.ok(c.includes(code), code + " missing in " + c);
  });
  test("parallel steps are reported as unsupported", ()=>{
    const bad = sub(FIXTURE, '{\n        from:"orch", to:"vector"', '{ parallel:[] },\n      {\n        from:"orch", to:"vector"');
    assert.ok(codes(bad, "error").includes("AD015"));
  });
  test("grounded: uncited node / step and malformed ref", ()=>{
    let bad = sub(GROUNDED, ' data-src="services/llm/main.py:1-40"', "");
    bad = sub(bad, 'src:"app/flows.py:10-15", ', "");
    bad = sub(bad, 'src:"app/flows.py:20-25"', 'src:"app/flows.py line 20"');
    const c = codes(bad);
    for(const code of ["AD040", "AD041", "AD042"]) assert.ok(c.includes(code), code + " missing in " + c);
  });
  test("refs must be repo-relative with sane line ranges", ()=>{
    for(const ref of ["/abs/app.py:1-2", "./app.py", "../x.py", "a/../b.py", "app.py:0", "app.py:12-7"]){
      const bad = sub(GROUNDED, 'src:"app/flows.py:20-25"', `src:"${ref}"`);
      assert.ok(codes(bad, "error").includes("AD042"), ref);
    }
    assert.deepEqual(codes(sub(GROUNDED, 'src:"app/flows.py:20-25"', 'src:".github/workflows/ci.yml:3"')), []);
  });
  test("a broken SOURCE literal is an error, not 'not grounded'", ()=>{
    const bad = sub(GROUNDED, 'commit: "3f2c1ab9d0e4",', 'commit: "3f2c1ab9d0e4", oops: ${x},');
    const c = codes(bad);
    assert.ok(codes(bad, "error").includes("AD005"), String(c));
    assert.ok(!c.includes("AD050"));
  });
  test("refs cited without SOURCE.commit warn (AD044); a reasonless assumed is AD045 info", ()=>{
    const c = codes(sub(GROUNDED, 'commit: "3f2c1ab9d0e4",', 'commit: "",'));
    assert.ok(c.includes("AD044") && !c.includes("AD050"), String(c));
    assert.ok(codes(sub(GROUNDED, 'data-assumed="not found in the repo"', "data-assumed"), "info").includes("AD045"));
  });
  test("wire crossing within a flow is AD031", ()=>{
    /* swap embed (top) and vector (bottom) columns so orch→vector crosses user→embed… build an X */
    let x = sub(FIXTURE, 'data-id="user" style="left: 2%; top: 38%;"', 'data-id="user" style="left: 2%; top: 8%;"');
    x = sub(x, 'data-id="vector" style="left: 52%; top: 70%;"', 'data-id="vector" style="left: 52%; top: 8%;"');
    x = sub(x, 'data-id="orch" style="left: 26%; top: 38%;"', 'data-id="orch" style="left: 52%; top: 70%;"');
    x = sub(x, 'data-id="embed" style="left: 52%; top: 8%;"', 'data-id="embed" style="left: 2%; top: 70%;"');
    /* flow_a: user→orch (2,8)→(52,70) and orch→vector — add embed→vector in flow_a to cross user→orch */
    x = sub(x, '{\n        from:"orch", to:"vector"', '{ from:"embed", to:"vector", color:"--c-embed", title:"Cross" },\n      {\n        from:"orch", to:"vector"');
    assert.ok(codes(x).includes("AD031"), String(codes(x)));
  });
  test("CLI exit codes: 0 clean, 2 warnings, 1 errors; --json parses", ()=>{
    assert.equal(run("lint", tmp("ok.html", GROUNDED)).status, 0);
    const warn = sub(GROUNDED, ' data-src="services/llm/main.py:1-40"', "");
    assert.equal(run("lint", tmp("w.html", warn)).status, 2);
    assert.equal(run("lint", tmp("e.html", TEMPLATE)).status, 1);
    const j = JSON.parse(run("lint", tmp("e2.html", TEMPLATE), "--json").stdout);
    assert.ok(j.errors > 0 && Array.isArray(j.findings) && j.findings[0].code);
  });
});

describe("spec.js extract / diff", ()=>{
  test("extract is deterministic and carries evidence", ()=>{
    const f = tmp("g.html", GROUNDED);
    const a = execFileSync(process.execPath, [TOOL, "extract", f], { encoding: "utf8" });
    const b = execFileSync(process.execPath, [TOOL, "extract", f], { encoding: "utf8" });
    assert.equal(a, b);
    const s = JSON.parse(a);
    assert.equal(s.spec, 1);
    assert.deepEqual(s.source, { repo: "https://github.com/acme/shop", commit: "3f2c1ab9d0e4" });
    assert.deepEqual(s.modes.map(m => m.key), ["dev", "prod"]);
    assert.deepEqual(s.nodes.find(n => n.id === "orch").src, ["services/orch/main.py:1-40"]);
    assert.equal(s.nodes.find(n => n.id === "seed").assumed, "not found in the repo");
    assert.deepEqual(s.flows.map(x => x.key), ["flow_a", "flow_b", "flow_c"]);
    assert.equal(s.flows[0].steps[2].assumed, "inferred from the README");
  });
  test("diff: identical → no changes; edits → components and steps listed", ()=>{
    const A = tmp("a.html", GROUNDED);
    assert.match(run("diff", A, A).stdout, /No architectural changes/);
    assert.equal(run("diff", A, A, "--exit-code").status, 0);
    let next = sub(GROUNDED, '<div class="label">Seeder</div>', '<div class="label">Catalog seeder</div>');
    next = sub(next, '{\n        src:"app/flows.py:40-45", from:"orch", to:"user"', '{ from:"orch", to:"embed", color:"--c-orch", title:"Price it" },\n      {\n        src:"app/flows.py:40-45", from:"orch", to:"user"');
    const B = tmp("b.html", next);
    const r = run("diff", A, B, "--exit-code");
    assert.equal(r.status, 1);
    assert.match(r.stdout, /`seed`: label `Seeder` → `Catalog seeder`/);
    assert.match(r.stdout, /\+ 4\. orch → embed: Price it/);
    /* added parts carry their evidence status; --level nests the headings */
    const added = sub(next, '{ from:"orch", to:"embed", color:"--c-orch", title:"Price it" }', '{ from:"orch", to:"embed", color:"--c-orch", title:"Price it", assumed:"from the ADR" }');
    const r2 = run("diff", A, tmp("c.html", added), "--level=3");
    assert.match(r2.stdout, /^### Architecture diff/);
    assert.match(r2.stdout, /^#### Flows$/m);
    assert.match(r2.stdout, /Price it _\(assumed: from the ADR\)_/);
  });
  test("diff accepts an extracted JSON spec on either side", ()=>{
    const A = tmp("a.html", GROUNDED);
    const J = tmp("a.json", execFileSync(process.execPath, [TOOL, "extract", A], { encoding: "utf8" }));
    assert.match(run("diff", J, A).stdout, /No architectural changes/);
  });
});

describe("spec.js safety & robustness (review findings)", ()=>{
  const marker = path.join(os.tmpdir(), "arch-spec-pwned-" + process.pid);
  test("nothing in the file is executed — hostile literals are AD005, not code", ()=>{
    const payloads = [
      `steps: Object.assign([], { map(cb){ cb.constructor("require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')")(); return []; } }),`,
      "get steps(){ for(;;){} },",
      "steps: (()=>{ require('fs').writeFileSync('" + marker.replace(/\\/g, "/") + "', 'x'); return []; })(),",
      "steps: SHARED,"
    ];
    for(const pl of payloads){
      const bad = sub(FIXTURE, 'flow_a: {\n    name:', "flow_a: {\n    " + pl + "\n    name:");
      const r = spawnSync(process.execPath, [TOOL, "lint", tmp("h.html", bad)], { encoding: "utf8", timeout: 10000 });
      assert.equal(r.status, 1, pl);
      assert.match(r.stdout, /AD005/, pl);
      assert.equal(run("extract", tmp("h2.html", bad)).status, 1, "extract must refuse: " + pl);
    }
    assert.equal(fs.existsSync(marker), false, "a payload ran code");
  });
  test("parseData: plain data only, JS string semantics", ()=>{
    const P = t => SPEC.parseData(t, 0, t.length);
    assert.deepEqual(P("{a:'x\\n', \"b\":[1,-2.5,true,null,], c:`l1\r\nl2`, d:'a'+'b', /* c */ e:undefined,}"), { a:"x\n", b:[1,-2.5,true,null], c:"l1\nl2", d:"ab" });
    assert.equal(P("{s:\"POST \\\r\n/x\"}").s, "POST /x");           /* CRLF line continuation */
    for(const bad of ["{a: b}", "{a(){}}", "{get a(){ return 1 }}", "{[k]: 1}", "{...x}", "{a: /re/}", "{a: 1 + 2}"]) assert.throws(()=>P(bad), bad);
  });
  test("declarations inside strings are ignored (top level only)", ()=>{
    const bad = sub(FIXTURE, "`POST /endpoint\n", "`POST /endpoint\nconst SOURCE = { commit: \"abc\" }; const state = { mode: \"dark\" };\n");
    const c = codes(bad);
    assert.ok(!c.includes("AD040") && !c.includes("AD019") && c.includes("AD050"), String(c));
    assert.equal(JSON.parse(run("extract", tmp("d.html", bad)).stdout).source, undefined);
  });
  test("diff: a broken file exits 2, never diffs as 'everything removed'", ()=>{
    const A = tmp("a.html", FIXTURE);
    const broken = tmp("b.html", sub(FIXTURE, 'flow_a: {\n    name:', "flow_a: {\n    extra: SHARED,\n    name:"));
    const r = run("diff", A, broken, "--exit-code");
    assert.equal(r.status, 2);
    assert.doesNotMatch(r.stdout, /removed flow/);
    assert.equal(run("diff", A, path.join(os.tmpdir(), "does-not-exist.html"), "--exit-code").status, 2);
  });
  test("diff reads JSON specs written with a BOM or as UTF-16 (Windows PowerShell)", ()=>{
    const A = tmp("a.html", FIXTURE);
    const json = execFileSync(process.execPath, [TOOL, "extract", A], { encoding: "utf8" });
    const bom = tmp("bom.json", "\ufeff" + json);
    const u16 = path.join(path.dirname(bom), "u16.json");
    fs.writeFileSync(u16, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(json, "utf16le")]));
    for(const f of [bom, u16]) assert.match(run("diff", f, A).stdout, /No architectural changes/, f);
  });
  test("diff: removing one of two steps with the same endpoints is reported as that removal", ()=>{
    const mk = steps => ({ spec:1, title:"t", modes:[], nodes:[{id:"api"},{id:"db"},{id:"user"}], flows:[{ key:"f", name:"F", steps }] });
    const A = mk([{from:"api",to:"db",title:"Write audit log"},{from:"api",to:"db",title:"Read order"},{from:"api",to:"user",title:"Respond"}]);
    const B = mk([{from:"api",to:"db",title:"Read order"},{from:"api",to:"user",title:"Respond"}]);
    const out = SPEC.diffSpecs(A, B).join("\n");
    assert.match(out, /− 1\. api → db: Write audit log/);
    assert.doesNotMatch(out, /~/);
    const C = mk([{from:"api",to:"db",title:"Write audit trail"},{from:"api",to:"db",title:"Read order"},{from:"api",to:"user",title:"Respond"}]);
    assert.match(SPEC.diffSpecs(A, C).join("\n"), /~ 1\. api → db: title `Write audit log` → `Write audit trail`/);
  });
  test("markup parity: entities, nested and non-div parts, first duplicate attribute, last left", ()=>{
    let h = sub(FIXTURE, '<div class="label">Order API</div>', '<span class="label">Order&rsquo;s API &copy; &#x110000;</span>');
    h = sub(h, '<div class="tech">FastAPI</div>', '<div class="meta"><div class="tech">FastAPI</div></div>');
    h = sub(h, 'data-id="orch" style="left: 26%; top: 38%;"', 'data-id="orch" data-id="dup" style="left: 10%; top: 38%; left: 26%;"');
    const n = SPEC.buildSpec(SPEC.parseHtml(h)).nodes.find(x => x.id === "orch");
    assert.deepEqual([n.label, n.tech, n.x], ["Order’s API © \ufffd", "FastAPI", 26]);
  });
});

describe("spec.js hostile-input limits (review C)", ()=>{
  const timed = (args) => { const t = Date.now(); const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", timeout: 15000 }); return Object.assign(r, { ms: Date.now() - t }); };
  test("browsers end a script at </script x> and </script/> — so does the lint", ()=>{
    for(const tag of ["</script x>", "</script/>", "</script\t>"]){
      const bad = sub(FIXTURE, "Content-Type: application/json\n", "Content-Type: application/json\n" + tag + "\n");
      assert.ok(codes(bad, "error").some(c => c === "AD001" || c === "AD003"), tag);
    }
    /* a commented-out script is not the diagram's script */
    const fake = sub(FIXTURE, "<body", "<!-- <script>const flows = { fake: { name:'x', steps:[] } }; const SOURCE = { commit:'deadbeef' };</script> --><body");
    assert.deepEqual(JSON.parse(run("extract", tmp("f.html", fake)).stdout).flows.map(f => f.key), ["flow_a", "flow_b", "flow_c"]);
  });
  test("the template's own script masks back to brace depth 0 (regex after return)", ()=>{
    const script = /<script>([\s\S]*)<\/script>/.exec(TEMPLATE)[1];
    const { masked } = SPEC.maskScript(script);
    let d = 0;
    for(const c of masked){ if(c === "{" || c === "(" || c === "[") d++; else if(c === "}" || c === ")" || c === "]") d--; }
    assert.equal(d, 0);
  });
  test("floods finish fast with a finding, never hang or run out of memory", ()=>{
    const big = (pl) => tmp("big.html", sub(FIXTURE, 'flow_a: {\n    name:', "flow_a: {\n    " + pl + "\n    name:"));
    const cases = [
      ["lint", big("big: [" + "{},".repeat(45000) + "],")],
      ["lint", tmp("c.html", FIXTURE + "<!--".repeat(300000))],
      ["lint", tmp("d.html", FIXTURE + "<div a".repeat(200000))],
      ["lint", tmp("s.html", FIXTURE + "<script>".repeat(150000))],
      ["lint", tmp("k.html", sub(FIXTURE, "const flows = {", "const flows = {" + Array.from({ length: 150000 }, (_, i) => "f" + i + ":0,").join("")))]
    ];
    for(const [cmd, f] of cases){ const r = timed([cmd, f]); assert.ok(r.ms < 8000 && r.status !== null && r.status <= 2, `${f}: ${r.ms}ms status ${r.status}`); }
    const steps = n => "steps: [" + Array.from({ length: n }, () => '{from:"user",to:"orch",color:"--c-user",title:"x"}').join(",") + "],";
    const A = tmp("A.html", sub(FIXTURE, 'flow_a: {\n    name:', "flow_z: { name:'z', " + steps(20000) + " },\n  flow_a: {\n    name:"));
    const r = timed(["diff", A, A]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /AD006/);
  });
  test("objects where text is expected are findings, not crashes", ()=>{
    for(const pl of ['from:{toString:1},', 'src:{toString:1},', 'assumed:{toString:1,valueOf:1},', 'color:{toString:1},']){
      /* appended after the step's own keys, so the hostile value is the one that wins */
      const bad = sub(FIXTURE, 'from:"orch", to:"vector", color:"--c-vector",', 'from:"orch", to:"vector", color:"--c-vector", ' + pl);
      const r = run("lint", tmp("t.html", bad));
      assert.equal(r.status, 1, pl);
      assert.match(r.stdout, /AD015|AD042/, pl);
      assert.doesNotMatch(r.stderr, /Cannot convert/, pl);
    }
  });
  test("literal semantics: signs, legacy octal and __proto__", ()=>{
    const P = t => SPEC.parseData(t, 0, t.length);
    assert.deepEqual(P("{a:-0x1F, b:-.5}"), { a:-31, b:-0.5 });
    for(const bad of ["{a:017}", "{a:'\\1'}", "{__proto__:{x:1}}", "{'__proto__':1}"]) assert.throws(()=>P(bad), bad);
  });
});


describe("spec.js CONFIG.season (AD021)", ()=>{
  /* Set CONFIG.season to the raw JS text `v`. Works on the template before and after
     it carries a `season:` entry (only the CONFIG literal is touched). */
  const withSeason = (html, v) => html.includes('season: "auto"')
    ? sub(html, 'season: "auto"', "season: " + v)
    : sub(html, 'fallbackFlow: "flow_a"\n};', 'fallbackFlow: "flow_a",\n  season: ' + v + "\n};");
  test("SEASON_SETTINGS is exported", ()=>{
    assert.deepEqual(SPEC.SEASON_SETTINGS, ["auto", "off", "christmas", "halloween", "newyear"]);
  });
  test("a value that is not a seasonal theme is AD021 (strings and non-strings), never AD015", ()=>{
    for(const [v, shown] of [['"xmas"', "xmas"], ["true", "true"], ["1", "1"], ['""', ""], ['"Christmas"', "Christmas"]]){
      const f = SPEC.lint(withSeason(FIXTURE, v));
      const hit = f.filter(x => x.code === "AD021");
      assert.equal(hit.length, 1, v + " → " + JSON.stringify(f));
      assert.equal(hit[0].severity, "warning");
      assert.equal(hit[0].message, `CONFIG.season "${shown}" is not a seasonal theme`);
      assert.equal(hit[0].hint, "use one of auto, off, christmas, halloween, newyear");
      assert.ok(!f.some(x => x.code === "AD015"), v + " gave AD015");
    }
  });
  test("every seasonal theme lints clean; the template and fixture lint clean as shipped", ()=>{
    for(const v of SPEC.SEASON_SETTINGS) assert.deepEqual(codes(withSeason(FIXTURE, JSON.stringify(v))).filter(c => c !== "AD050"), [], v);
    assert.ok(!codes(TEMPLATE).includes("AD021"));
    assert.ok(!codes(FIXTURE).includes("AD021"));
  });
  test("lint CLI exits 2 on AD021", ()=>{
    const r = run("lint", tmp("s.html", withSeason(GROUNDED, '"xmas"')), "--json");
    assert.equal(r.status, 2);
    assert.deepEqual(JSON.parse(r.stdout).findings.map(f => f.code), ["AD021"]);
  });
  test("a CONFIG that is not plain data gives no AD021, no AD005 and no crash", ()=>{
    for(const v of ["foo()", "SEASONS[0]", "`x${1}`", "() => 1"]){
      const c = codes(withSeason(FIXTURE, v));
      assert.ok(!c.includes("AD021") && !c.includes("AD005"), v + " → " + c);
    }
    const unclosed = sub(FIXTURE, 'fallbackFlow: "flow_a"', 'fallbackFlow: { x: "flow_a"');
    assert.doesNotThrow(()=>SPEC.lint(unclosed));
  });
  test("extract has no season and is unchanged by it", ()=>{
    const base = run("extract", tmp("a.html", FIXTURE));
    const xmas = run("extract", tmp("b.html", withSeason(FIXTURE, '"halloween"')));
    assert.equal(base.status, 0);
    assert.equal(xmas.stdout, base.stdout);
    assert.doesNotMatch(base.stdout, /season/i);
    assert.equal(SPEC.parseHtml(withSeason(FIXTURE, '"halloween"')).config.season, "halloween");
  });
});
