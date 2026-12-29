#!/usr/bin/env node
/* Headless UI regression suite for skills/architecture-diagram/assets/template.html.
   Run: node --test "tests/*.test.js"   (needs puppeteer-core + Chrome; see tests/README.md)
   Loads the raw template and a filled fixture built from it in-test (dev/prod
   modes, an `ext` node, a self-step on a top-row node, a 200-char payload line,
   a literal ${{ secrets.X }} payload) and checks the v1.5.0 review regressions. */
"use strict";
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");

const ROOT = path.resolve(__dirname, "..");
const TEMPLATE = path.join(ROOT, "skills/architecture-diagram/assets/template.html");

/* puppeteer-core: current working directory first, then normal resolution (NODE_PATH). */
function loadPuppeteer(){
  try{ return createRequire(path.join(process.cwd(), "/"))("puppeteer-core"); }catch(e){}
  try{ return require("puppeteer-core"); }catch(e){}
  return null;
}
function findChrome(){
  const env = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH;
  if(env) return env;
  return [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium", "/usr/bin/chromium-browser"
  ].find(p=>fs.existsSync(p)) || null;
}
const puppeteer = loadPuppeteer();
const CHROME = findChrome();
const SKIP = (!puppeteer || !CHROME)
  ? `needs puppeteer-core (npm i --no-save puppeteer-core@24, or NODE_PATH) and Chrome (PUPPETEER_EXECUTABLE_PATH)`
  : false;
if(SKIP && process.env.CI) throw new Error("UI tests " + SKIP);

const { LONG_LINE, SECRET, buildFixture, buildGrounded, REPO, COMMIT, sub } = require("./fixture.js");
const SPEC = require("../skills/architecture-diagram/references/spec.js");

/* ─── browser helpers ───────────────────────────────────────────────── */
let browser, tmpDir, FIXTURE, GROUNDED;
const sleep = ms=>new Promise(r=>setTimeout(r, ms));

/* Seasonal themes default to "auto" (date windows), so every test pins the season:
   `season` = "off" (default) stores the viewer's "off", a named season / "auto" is the
   tab's session choice, null leaves storage clean. Seeded once per browser context
   (a reload keeps what the page stored). `date` = [y, m0, d] fixes new Date() / Date.now(). */
async function open(file, { w = 1440, h = 900, theme = "dark", touch = false, season = "off", reduced = false, date = null, hash = "", noFonts = false } = {}){
  const ctx = await browser.createBrowserContext();   /* fresh localStorage per test */
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e=>errors.push("pageerror: " + e.message));
  page.on("console", m=>{ if(m.type() === "error") errors.push("console: " + m.text()); });
  await page.emulateTimezone("Europe/Warsaw");
  if(noFonts){   /* system fonts only: a web font landing mid-test would shift the layout by a pixel */
    await page.setRequestInterception(true);
    page.on("request", r=>{ if(/^https?:/.test(r.url())) r.abort(); else r.continue(); });
  }
  if(season !== null) await page.evaluateOnNewDocument(s=>{
    try{
      if(!sessionStorage.__seasonSeeded){
        if(s === "off") localStorage.setItem("arch-season", "off"); else sessionStorage.setItem("arch-season", s);
        sessionStorage.__seasonSeeded = "1";
      }
    }catch(e){}
  }, season);
  if(date) await page.evaluateOnNewDocument(([y, m, d])=>{
    const RealDate = Date, fixed = new RealDate(y, m, d, 12).getTime();
    function MockDate(...a){
      if(!new.target) return RealDate();
      return a.length ? new RealDate(...a) : new RealDate(fixed);
    }
    MockDate.prototype = RealDate.prototype;
    MockDate.now = ()=>fixed; MockDate.UTC = RealDate.UTC; MockDate.parse = RealDate.parse;
    window.Date = MockDate;
  }, date);
  await page.emulateMediaFeatures([{ name:"prefers-color-scheme", value: theme }, { name:"prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }]);
  await page.setViewport({ width:w, height:h, isMobile:touch, hasTouch:touch });
  await page.goto(pathToFileURL(file).href + hash);
  await page.waitForFunction(()=>typeof window.archValidate === "function" && document.querySelector("#wires .wire"), { timeout:5000 });
  await sleep(150);
  return { page, errors, close: ()=>ctx.close() };
}
const stepNo = page=>page.evaluate(()=>state.step);

/* Pairwise overlap of visible nodes (layout boxes, ignoring hover transforms) + tiles leaving the stage. */
function layoutProblems(){
  const st = document.getElementById("stage");
  const ns = [...st.querySelectorAll(".node")].filter(n=>!n.classList.contains("hidden"))
    .map(n=>({ id:n.dataset.id, l:n.offsetLeft, t:n.offsetTop, r:n.offsetLeft + n.offsetWidth, b:n.offsetTop + n.offsetHeight }));
  const out = [];
  for(let i=0;i<ns.length;i++) for(let j=i+1;j<ns.length;j++){
    const a = ns[i], c = ns[j];
    if(a.l < c.r && c.l < a.r && a.t < c.b && c.t < a.b) out.push(`overlap ${a.id}/${c.id}`);
  }
  ns.forEach(n=>{ if(n.l < 0 || n.t < 0 || n.r > st.clientWidth + 1 || n.b > st.clientHeight + 1) out.push(`clipped ${n.id} [${n.l},${n.t},${n.r},${n.b}] in ${st.clientWidth}x${st.clientHeight}`); });
  return out;
}

before(async ()=>{
  if(SKIP) return;
  browser = await puppeteer.launch({ executablePath:CHROME, headless:"new", args:["--no-sandbox","--allow-file-access-from-files"] });
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arch-ui-"));
  FIXTURE = path.join(tmpDir, "fixture.html");
  fs.writeFileSync(FIXTURE, buildFixture(fs.readFileSync(TEMPLATE, "utf8")));
  GROUNDED = path.join(tmpDir, "grounded.html");
  fs.writeFileSync(GROUNDED, buildGrounded(fs.readFileSync(FIXTURE, "utf8")));
});
after(async ()=>{
  if(browser) await browser.close();
  if(tmpDir) fs.rmSync(tmpDir, { recursive:true, force:true });
});

describe("architecture-diagram template (headless)", { skip: SKIP }, ()=>{

  test("raw template: no page errors, only placeholder warnings", async ()=>{
    const { page, errors, close } = await open(TEMPLATE);
    const w = await page.evaluate(()=>window.archValidate());
    await close();
    assert.deepEqual(errors, []);
    assert.ok(w.length > 0, "expected placeholder warnings on the unfilled template");
    for(const m of w) assert.match(m, /double-brace placeholder/, m);
    /* D5: lint text itself must not contain a literal placeholder */
    for(const m of w) assert.doesNotMatch(m, /\{\{[A-Z0-9_]+\}\}/);
  });

  test("fixture: no page errors, archValidate() is clean, ${{ }} shown verbatim", async ()=>{
    const { page, errors, close } = await open(FIXTURE);
    const w = await page.evaluate(()=>window.archValidate());
    const r = await page.evaluate(()=>{
      pickFlow("flow_b");
      const legend = [...document.querySelectorAll(".legend .item")].map(i=>i.textContent.trim());
      const wire = document.querySelector('#wires .wire[data-step="1"]');
      return { payload: document.getElementById("panelPayload").textContent, legend, marker: wire && wire.getAttribute("marker-end"),
               extColor: getComputedStyle(document.querySelector('[data-id="llm"]')).getPropertyValue("--c").trim() };
    });
    await close();
    assert.deepEqual(errors, []);
    assert.deepEqual(w, []);
    assert.ok(r.payload.includes("Bearer ${{ secrets.DEPLOY_TOKEN }}"), r.payload);
    assert.ok(r.legend.includes("External") && r.legend.includes("API / Service"), r.legend.join(","));
    assert.equal(r.marker, "url(#ah-slate)");
    assert.notEqual(r.extColor, "");
  });

  for(const [w, h] of [[390,844],[768,1024]]) test(`${w}x${h}: a 200-char payload line does not widen the page`, async ()=>{
    const { page, close } = await open(FIXTURE, { w, h, touch: w < 500 });
    const r = await page.evaluate(()=>{
      const pre = document.getElementById("panelPayload");
      return { doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, vw: innerWidth,
               hasLong: pre.textContent.includes("Cookie: session="), preScrolls: pre.scrollWidth > pre.clientWidth };
    });
    await close();
    assert.ok(r.hasLong, "fixture step 1 should show the long line");
    assert.ok(r.doc <= r.vw && r.body <= r.vw, `page is ${r.doc}px wide at ${r.vw}px`);
    assert.ok(r.preScrolls, "the payload box should scroll inside itself");
  });

  test("no stray packet at the stage origin after boot and resize", async ()=>{
    const { page, close } = await open(FIXTURE, { w:1440, h:900 });
    const probe = ()=>page.evaluate(()=>{
      const p = document.querySelector(".packet.run");
      if(!p) return null;
      const s = document.getElementById("wires").getBoundingClientRect();
      const r = p.getBoundingClientRect();
      const w = document.querySelector(`#wires .wire[data-step="${p.dataset.step}"]`);
      const end = w.getPointAtLength(w.getTotalLength());
      const x = r.left + r.width/2 - s.left, y = r.top + r.height/2 - s.top;
      return { x, y, dEnd: Math.hypot(x - end.x, y - end.y), count: document.querySelectorAll(".packet.run").length };
    });
    await sleep(1800);                                  /* boot flight is 1.5s */
    const boot = await probe();
    await page.setViewport({ width:1300, height:880 });
    await sleep(500);
    const resized = await probe();
    await close();
    for(const [name, r] of [["boot", boot], ["resize", resized]]){
      assert.ok(r, `${name}: no running packet`);
      assert.equal(r.count, 1, `${name}: exactly one active packet`);
      assert.ok(Math.hypot(r.x, r.y) > 20, `${name}: packet at stage origin (${r.x},${r.y})`);
      assert.ok(r.dEnd < 6, `${name}: packet ${r.dEnd.toFixed(1)}px from its wire end`);
    }
  });

  for(const [w, h] of [[1280,720],[1024,768],[768,1024]]){
    test(`no node overlap or clipping at ${w}x${h} (both modes)`, async ()=>{
      const { page, close } = await open(FIXTURE, { w, h });
      const a = await page.evaluate(layoutProblems);
      await page.evaluate(()=>pickMode("prod"));
      await sleep(100);
      const b = await page.evaluate(layoutProblems);
      /* the documented maximum: 4 columns × 3 rows, ~20 characters per line */
      const grid = await page.evaluate(()=>{
        const st = document.getElementById("stage"), proto = st.querySelector('.node[data-id="orch"]');
        st.querySelectorAll(".node").forEach(n=>n.remove());
        [2, 26, 52, 78].forEach((l, i)=>[8, 38, 70].forEach((t, j)=>{
          const n = proto.cloneNode(true);
          n.dataset.id = `n${i}${j}`; n.style.left = l + "%"; n.style.top = t + "%";
          n.querySelector(".label").textContent = "Notification Worker";
          n.querySelector(".tech").textContent = "Node 22 · BullMQ v5";
          n.querySelector(".port").textContent = ":8443 /v1/notify";
          st.appendChild(n);
        }));
        return null;
      }).then(()=>page.evaluate(layoutProblems));
      const doc = await page.evaluate(()=>document.documentElement.scrollWidth - innerWidth);
      await close();
      assert.deepEqual(a, [], "dev mode");
      assert.deepEqual(b, [], "prod mode");
      assert.deepEqual(grid, [], "4x3 grid of 20-character tiles");
      assert.ok(doc <= 0, `page scrolls sideways by ${doc}px`);
    });
  }

  test("self-step on a top-row node stays inside the stage", async ()=>{
    const { page, close } = await open(FIXTURE, { w:1280, h:720 });
    const r = await page.evaluate(()=>{
      pickFlow("flow_c");
      const w = document.querySelector('#wires .wire[data-step="0"]');
      const bb = w.getBBox(), lab = document.querySelector('#wires .wire-label[data-step="0"]').getBBox();
      const st = document.getElementById("stage");
      return { top: Math.min(bb.y, lab.y), bottom: Math.max(bb.y + bb.height, lab.y + lab.height), h: st.clientHeight, step: state.step };
    });
    await close();
    assert.equal(r.step, 0);
    assert.ok(r.top >= 0 && r.bottom <= r.h, `loop spans ${r.top.toFixed(1)}..${r.bottom.toFixed(1)} of ${r.h}`);
  });

  test("fullscreen at 1024x768: controls and tabs do not overlap the canvas", async ()=>{
    const { page, close } = await open(FIXTURE, { w:1024, h:768 });
    await page.click("#btnFullscreen");
    await sleep(300);
    const r = await page.evaluate(()=>{
      const box = el=>{ const q = el.getBoundingClientRect(); return { l:q.left, t:q.top, r:q.right, b:q.bottom }; };
      const hit = (a, c)=>a.l < c.r - .5 && c.l < a.r - .5 && a.t < c.b - .5 && c.t < a.b - .5;
      const cv = box(document.querySelector(".canvas"));
      const parts = [".controls", ".flowtabs"].map(s=>[s, box(document.querySelector(s))]);
      const fb = box(document.getElementById("btnFullscreen"));
      return { fs: document.body.classList.contains("is-fullscreen"), hits: parts.filter(([, b])=>hit(b, cv)).map(([s])=>s),
               exitVisible: fb.l >= 0 && fb.r <= innerWidth };
    });
    r.problems = await page.evaluate(layoutProblems);
    await close();
    assert.ok(r.fs, "fullscreen layout not applied");
    assert.deepEqual(r.hits, []);
    assert.ok(r.exitVisible, "exit-fullscreen button off screen");
    assert.deepEqual(r.problems, []);
  });

  test("native fullscreen is async: our own late exit does not undo a re-entered layout", async ()=>{
    const { page, close } = await open(FIXTURE);
    const r = await page.evaluate(async ()=>{
      const wait = ms=>new Promise(res=>setTimeout(res, ms));
      toggleFullscreen(true);                          /* evaluate carries a user gesture: native fullscreen is granted */
      for(let i = 0; i < 40 && !document.fullscreenElement; i++) await wait(25);
      const native = !!document.fullscreenElement;
      toggleFullscreen(false); toggleFullscreen(true);  /* e.g. a host answers inline, then switches to fullscreen */
      await wait(400);
      const back = document.body.classList.contains("is-fullscreen");
      return { native, back };
    });
    /* a fresh gesture: get native fullscreen again, then the viewer presses Esc (the browser exits) */
    const u = await page.evaluate(async ()=>{
      const wait = ms=>new Promise(res=>setTimeout(res, ms));
      toggleFullscreen(false); await wait(400); toggleFullscreen(true);
      for(let i = 0; i < 40 && !document.fullscreenElement; i++) await wait(25);
      const native = !!document.fullscreenElement;
      await document.exitFullscreen();
      await wait(300);
      return { native, after: document.body.classList.contains("is-fullscreen") };
    });
    await close();
    assert.ok(r.native, "native fullscreen was not granted, so the race was not exercised");
    assert.equal(r.back, true, "the late exit event turned the re-entered layout off");
    assert.ok(u.native, "native fullscreen was not granted the second time");
    assert.equal(u.after, false, "a real exit (Esc) no longer leaves the layout: the flag stayed stuck");
  });

  test("focus is not dropped to <body> at the last step", async ()=>{
    const { page, close } = await open(FIXTURE);
    for(const id of ["btnNext", "btnNext2"]){
      await page.evaluate(()=>{ state.step = 0; applyStep(); });
      await page.focus("#" + id);
      const n = await page.evaluate(()=>currentFlow().steps.length - 1);
      for(let i=0;i<n;i++) await page.keyboard.press("Enter");
      const r = await page.evaluate(()=>({ tag: document.activeElement.tagName, id: document.activeElement.id, last: state.step === currentFlow().steps.length - 1 }));
      assert.ok(r.last, "did not reach the last step");
      assert.notEqual(r.tag, "BODY", `${id}: focus fell to body`);
      assert.ok(r.id !== "btnNext" && r.id !== "btnNext2", `${id}: focus stayed on a disabled button`);
    }
    await close();
  });

  test("arrow keys inside the payload box do not change the step", async ()=>{
    const { page, close } = await open(FIXTURE);
    await page.focus("#panelPayload");
    const s0 = await stepNo(page);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    assert.equal(await stepNo(page), s0);
    await page.focus("#btnPlay");
    await page.keyboard.press("ArrowRight");
    assert.equal(await stepNo(page), s0 + 1, "arrow keys elsewhere still step");
    await close();
  });

  test("element.click() on a node jumps to its step", async ()=>{
    const { page, close } = await open(FIXTURE);
    const r = await page.evaluate(()=>{
      document.querySelector('.node[data-id="vector"]').click();
      const v = state.step;
      document.querySelector('.node[data-id="user"]').click();
      return { v, u: state.step, current: document.querySelector('[aria-current="step"]').dataset.id };
    });
    await close();
    assert.equal(r.v, 1, "vector → step 2 (orch → vector)");
    assert.equal(r.u, 0, "user → step 1");
    assert.equal(r.current, "orch");
  });

  test("mode pill and badge colors differ for dev/prod and match offline/online", async ()=>{
    const colors = async (file, second)=>{
      const { page, close } = await open(file);
      const read = ()=>page.evaluate(()=>{
        const pill = document.querySelector('.modepick button[aria-pressed="true"] .pill');
        return getComputedStyle(pill).backgroundColor + " | " + getComputedStyle(document.getElementById("panelMode")).color;
      });
      const a = await read();
      await page.click(`.modepick button[data-mode="${second}"]`);
      const b = await read();
      await close();
      return [a, b];
    };
    const [dev, prod] = await colors(FIXTURE, "prod");
    const [off, on] = await colors(TEMPLATE, "online");
    assert.notEqual(dev, prod);
    assert.equal(dev, off);
    assert.equal(prod, on);
  });

  test("saved layout stores only moved nodes; v1 snapshot is discarded", async ()=>{
    const { page, close } = await open(FIXTURE);
    await page.focus('.node[data-id="vector"]');
    await page.keyboard.down("Shift"); await page.keyboard.press("ArrowRight"); await page.keyboard.up("Shift");
    const b = await (await page.$('.node[data-id="embed"]')).boundingBox();
    await page.mouse.move(b.x + 20, b.y + 20);
    await page.mouse.down();
    await page.mouse.move(b.x + 120, b.y + 60, { steps:6 });
    await page.mouse.up();
    const saved = await page.evaluate(()=>{
      const keys = Object.keys(localStorage).filter(k=>k.startsWith("arch-layout"));
      return { keys, data: keys.length === 1 ? JSON.parse(localStorage.getItem(keys[0])) : null };
    });
    assert.equal(saved.keys.length, 1, saved.keys.join(","));
    assert.match(saved.keys[0], /^arch-layout-v2-/);
    assert.deepEqual(Object.keys(saved.data).sort(), ["embed", "vector"]);
    /* a leftover v1 full snapshot is removed on the next load */
    const v1 = saved.keys[0].replace("arch-layout-v2-", "arch-layout-");
    await page.evaluate(k=>localStorage.setItem(k, '{"user":{"left":"50%","top":"50%"}}'), v1);
    await page.reload();
    await page.waitForFunction(()=>typeof window.archValidate === "function");
    const after = await page.evaluate(k=>({ v1: localStorage.getItem(k), user: document.querySelector('[data-id="user"]').style.left,
      vector: document.querySelector('[data-id="vector"]').style.left }), v1);
    await close();
    assert.equal(after.v1, null);
    assert.equal(after.user, "2%");
    assert.notEqual(after.vector, "52%", "moved node keeps the viewer's position");
  });

  test("a chorded left+right release ends the drag", async ()=>{
    const { page, close } = await open(FIXTURE);
    const pos = ()=>page.evaluate(()=>{ const n = document.querySelector('[data-id="embed"]'); return n.style.left + " " + n.style.top; });
    const b = await (await page.$('.node[data-id="embed"]')).boundingBox();
    await page.mouse.move(b.x + 20, b.y + 20);
    await page.mouse.down({ button:"left" });
    await page.mouse.move(b.x + 120, b.y + 60, { steps:5 });
    await page.mouse.down({ button:"right" });
    await page.mouse.up({ button:"left" });
    await page.mouse.up({ button:"right" });
    const end = await pos();
    const st = await page.evaluate(()=>({ drag: !!dragState, cls: document.querySelector('[data-id="embed"]').classList.contains("dragging") }));
    await page.mouse.move(b.x + 400, b.y + 300, { steps:5 });
    const later = await pos();
    await close();
    assert.equal(st.drag, false, "dragState still set");
    assert.equal(st.cls, false, "node still .dragging");
    assert.equal(later, end, "node keeps following the pointer");
  });

  test("sanitizer: fuzz vectors never execute, only allowlisted markup survives", async ()=>{
    const vectors = [
      `<a href="javascript:window.__pwned=1">x</a>`,
      `<a href="jav&#x09;ascript:window.__pwned=1">x</a>`,
      `<a href=" &#14;javascript:window.__pwned=1">x</a>`,
      `<a href="data:text/html,<script>alert(1)</script>">x</a>`,
      `<a href="https://x" onclick="window.__pwned=1">x</a>`,
      `<img src=x onerror="window.__pwned=1">`,
      `<svg><script>window.__pwned=1</script></svg>`,
      `<svg onload="window.__pwned=1"></svg>`,
      `<svg><a href="javascript:window.__pwned=1"><text>x</text></a></svg>`,
      `<math><mtext><table><mglyph><style><img src=x onerror="window.__pwned=1">`,
      `<math><mi><mglyph><svg><mtext><textarea><path id="</textarea><img onerror=window.__pwned=1 src=1>">`,
      `<noscript><p title="</noscript><img src=x onerror=window.__pwned=1>">`,
      `<xmp><img src=x onerror=window.__pwned=1></xmp>`,
      `<template><img src=x onerror=window.__pwned=1></template>`,
      `<form><math><mtext></form><form><mglyph><style></math><img src onerror=window.__pwned=1>`,
      `<span><svg><foreignObject><img src=x onerror=window.__pwned=1></foreignObject></svg></span>`,
      `<a href="#" style="position:fixed;inset:0;background:red">overlay</a>`,
      `<details open ontoggle=window.__pwned=1>`,
      `<iframe srcdoc="<script>parent.__pwned=1</script>">`,
      `<mark><select><style><img src=x onerror=window.__pwned=1></style></select></mark>`,
      `<SCRIPT>window.__pwned=1</SCRIPT>`,
      `<scr<script>ipt>window.__pwned=1</script>`
    ];
    const { page, errors, close } = await open(FIXTURE);
    const res = await page.evaluate(async (vs)=>{
      const ok = new Set(["EM","STRONG","B","I","CODE","KBD","BR","U","S","SMALL","SUP","SUB","MARK","SPAN","A"]);
      const out = [];
      for(const v of vs){
        /* through the real render path (step desc → side panel) */
        currentFlow().steps[state.step].desc = v;
        applyStep({ replay:false });
        await new Promise(r=>setTimeout(r, 30));
        const bad = [...document.getElementById("panelDesc").querySelectorAll("*")].filter(e=>
          !ok.has(e.tagName) || e.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
          [...e.attributes].some(a=>!(e.tagName === "A" && ["href","rel","target"].includes(a.name))) ||
          (e.hasAttribute("href") && !/^(https?:|mailto:|#)/i.test(e.getAttribute("href"))));
        out.push({ v, pwned: !!window.__pwned, bad: bad.map(e=>e.outerHTML) });
        window.__pwned = 0;
      }
      /* foreign content (SVG/MathML) is dropped whole, not unwrapped into visible text */
      const foreign = ["<svg><script>window.__pwned=1<\/script></svg>", "<math><mi>x</mi></math>", "<svg><a href=\"#\"><text>x</text></a></svg>"].map(sanitizeHtml);
      return { out, foreign };
    }, vectors);
    await sleep(100);
    const late = await page.evaluate(()=>!!window.__pwned);
    await close();
    for(const r of res.out){
      assert.equal(r.pwned, false, `executed: ${r.v}`);
      assert.deepEqual(r.bad, [], `survived: ${r.v}`);
    }
    assert.equal(late, false);
    assert.deepEqual(res.foreign, ["", "", ""]);
    assert.deepEqual(errors.filter(e=>e.startsWith("pageerror")), []);
  });

  for(const season of ["off", "christmas", "halloween", "newyear"]) for(const theme of ["dark", "light"]){
    test(`text contrast >= 4.5:1 (${theme} theme, season ${season})`, async ()=>{
      const { page, close } = await open(GROUNDED, { theme, season });   /* grounded: evidence rows are measured too */
      const r = await page.evaluate(async ()=>{
        go(+1);                                         /* active, active-from, participant and preview labels */
        await new Promise(r=>setTimeout(r, 400));
        /* any CSS color (rgb, color(srgb …), color-mix results) → [r,g,b,a] via a 1px canvas */
        const cx = document.createElement("canvas").getContext("2d", { willReadFrequently:true });
        const parse = s=>{
          if(!s || s === "none") return null;
          cx.clearRect(0, 0, 1, 1); cx.fillStyle = "rgba(0,0,0,0)"; cx.fillStyle = s; cx.fillRect(0, 0, 1, 1);
          const d = cx.getImageData(0, 0, 1, 1).data;
          return [d[0], d[1], d[2], d[3] / 255];
        };
        const over = (f, b)=>[0,1,2].map(i=>f[i]*f[3] + b[i]*(1-f[3])).concat(1);
        const lum = c=>{ const f = v=>{ v/=255; return v <= .03928 ? v/12.92 : Math.pow((v+.055)/1.055, 2.4); }; return .2126*f(c[0]) + .7152*f(c[1]) + .0722*f(c[2]); };
        const ratio = (a, b)=>{ const x = lum(a), y = lum(b); return (Math.max(x,y)+.05)/(Math.min(x,y)+.05); };
        const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
        const paint = el=>{
          if(!el || el === document.documentElement) return bodyBg;
          const cs = getComputedStyle(el);
          let bg = parse(cs.backgroundColor) || [0,0,0,0];
          if(bg[3] === 0 && cs.backgroundImage.includes("gradient")){ const g = cs.backgroundImage.match(/rgba?\([^)]+\)|color\([^)]+\)/); if(g){ const c = parse(g[0]); if(c && c[3] > .9) bg = c; } }
          return bg[3] >= 1 ? bg : over(bg, paint(el.parentElement));
        };
        const opacity = el=>{ let o = 1; for(let a = el; a && a !== document.documentElement; a = a.parentElement) o *= parseFloat(getComputedStyle(a).opacity); return o; };
        const KEY = ".node .label, .node .tech, .node .port, .panel-title, .panel-desc, .panel-step, .panel-mode, .panel-route, .panel-payload, .chip, .legend .item, .flowtab, .modepick button, .canvas-title, .stepidx, .flow-note, .scenario-note, .sub, .panel-src a, .panel-src .src-k, .panel-src code, .panel-src .src-assumed";
        const fails = [];
        document.querySelectorAll(KEY).forEach(el=>{
          if(!el.textContent.trim() || !el.getClientRects().length || el.closest(".dimmed,.hidden,button:disabled")) return;
          const cs = getComputedStyle(el), bg = paint(el);
          const fg = over(parse(cs.color), bg), o = opacity(el);
          const r = ratio(over([...fg.slice(0,3), o], bg), bg);
          if(r < 4.5) fails.push(`${el.className || el.tagName} "${el.textContent.trim().slice(0,20)}" ${r.toFixed(2)}`);
        });
        document.querySelectorAll("#wires .wire-label.active, #wires .wire-label.preview").forEach(t=>{
          const cs = getComputedStyle(t);
          const halo = over(parse(cs.stroke) || [0,0,0,0], bodyBg);
          const fg = over([...over(parse(cs.fill), halo).slice(0,3), parseFloat(cs.opacity)], halo);
          const r = ratio(fg, halo);
          if(r < 4.5) fails.push(`${t.getAttribute("class")} "${t.textContent}" ${r.toFixed(2)}`);
        });
        /* seasonal title accent: every gradient stop >= 3:1 on --bg, still clipped to the text */
        const acc = document.querySelector("h1 .accent"), acs = getComputedStyle(acc);
        const stops = (acs.backgroundImage.match(/rgba?\([^)]+\)|color\([^)]+\)/g) || []).map(c=>ratio(over(parse(c), bodyBg), bodyBg));
        return { light: document.body.classList.contains("light"), fails, season: document.body.dataset.season || "off",
                 stops, clip: acs.backgroundClip || acs.webkitBackgroundClip, wclip: acs.webkitBackgroundClip };
      });
      await close();
      assert.equal(r.light, theme === "light");
      assert.equal(r.season, season);
      assert.deepEqual(r.fails, []);
      assert.ok(r.clip === "text" || r.wclip === "text", `accent background-clip is ${r.clip}`);
      if(season !== "off"){
        assert.equal(r.stops.length, 3, "three seasonal gradient stops");
        for(const x of r.stops) assert.ok(x >= 3, `accent stop ${x.toFixed(2)}:1 on --bg`);
      }
    });
  }
  /* ─── v1.6.0: shareable view state, evidence, archSpec ─────────────── */
  test("URL hash restores flow, mode and step; navigation rewrites it", async ()=>{
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    await page.setViewport({ width:1440, height:900 });
    await page.goto(pathToFileURL(FIXTURE).href + "#flow=flow_b&mode=prod&step=3");
    await page.waitForFunction(()=>typeof window.archValidate === "function" && document.querySelector("#wires .wire"), { timeout:5000 });
    await sleep(200);
    const r = await page.evaluate(()=>({ flow: state.flow, mode: state.mode, step: state.step, hash: location.hash,
      pressed: document.querySelector('.flowtab[aria-pressed="true"]').dataset.flow }));
    assert.deepEqual(r, { flow:"flow_b", mode:"prod", step:2, hash:"#flow=flow_b&mode=prod&step=3", pressed:"flow_b" });
    await page.evaluate(()=>go(-1));
    assert.equal(await page.evaluate(()=>location.hash), "#flow=flow_b&mode=prod&step=2");
    await page.evaluate(()=>{ location.hash = "#flow=flow_a&mode=dev&step=2"; });
    await sleep(150);
    assert.deepEqual(await page.evaluate(()=>[state.flow, state.mode, state.step]), ["flow_a", "dev", 1]);
    /* an onlyMode flow wins over a conflicting mode; junk values are ignored */
    await page.evaluate(()=>{ location.hash = "#flow=flow_c&mode=prod&step=99"; });
    await sleep(150);
    assert.deepEqual(await page.evaluate(()=>[state.flow, state.mode]), ["flow_c", "dev"]);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test("a page opened without a hash keeps a clean URL until the viewer navigates", async ()=>{
    const { page, close } = await open(FIXTURE);
    await page.setViewport({ width:1200, height:900 });   /* resize → re-render must not add a hash */
    await sleep(250);
    assert.equal(await page.evaluate(()=>location.hash), "");
    await page.keyboard.press("ArrowRight");
    assert.match(await page.evaluate(()=>location.hash), /^#flow=flow_a&mode=dev&step=2$/);
    await close();
  });

  test("bad hash on load falls back to the authored start view", async ()=>{
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    await page.goto(pathToFileURL(FIXTURE).href + "#flow=__proto__&mode=nope&step=-4");
    await page.waitForFunction(()=>typeof window.archValidate === "function" && document.querySelector("#wires .wire"), { timeout:5000 });
    assert.deepEqual(await page.evaluate(()=>[state.flow, state.mode, state.step]), ["flow_a", "dev", 0]);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test("grounded: panel shows clickable evidence at the commit, assumed nodes are dashed", async ()=>{
    const { page, errors, close } = await open(GROUNDED);
    assert.deepEqual(await page.evaluate(()=>window.archValidate()), []);
    await page.evaluate(()=>go(+1));
    const r = await page.evaluate(()=>{
      const box = document.getElementById("panelSrc");
      return { hidden: box.hidden, text: box.textContent, hrefs: [...box.querySelectorAll("a")].map(a=>[a.getAttribute("href"), a.rel, a.target]) };
    });
    assert.equal(r.hidden, false);
    assert.match(r.text, /Evidence @ 3f2c1ab9d0e4/);
    assert.deepEqual(r.hrefs[0], [`${REPO}/blob/${COMMIT}/app/flows.py#L20-L25`, "noopener noreferrer", "_blank"]);
    assert.deepEqual(r.hrefs[1][0], `${REPO}/blob/${COMMIT}/services/vector/main.py#L1-L40`);
    await page.evaluate(()=>go(+1));
    assert.match(await page.evaluate(()=>document.getElementById("panelSrc").textContent), /Assumed — inferred from the README/);
    /* the assumed step's wire stays dashed when active and its number carries a "?" */
    const wire = await page.evaluate(()=>{
      const w = document.querySelector('#wires .wire.active'), l = document.querySelector('#wires .wire-label.active');
      return [w.classList.contains("assumed"), getComputedStyle(w).strokeDasharray !== "none" && getComputedStyle(w).strokeDasharray !== "0px", l.textContent];
    });
    assert.deepEqual(wire, [true, true, "3?"]);
    const seed = await page.evaluate(()=>{
      const n = document.querySelector('.node[data-id="seed"]');
      return [getComputedStyle(n).borderTopStyle, getComputedStyle(n, "::after").content];
    });
    assert.deepEqual(seed, ["dashed", '"assumed"']);
    assert.deepEqual(errors, []);
    await close();
  });

  test("evidence links: only https repos, refs are encoded, ungrounded diagrams show no panel", async ()=>{
    const { page, close } = await open(GROUNDED);
    const r = await page.evaluate(()=>{
      const out = [evidenceHref("src/a b#c.py:5"), evidenceHref("lib/x.ts:7"), evidenceHref("README.md")];
      SOURCE.repo = "javascript:alert(1)//";
      out.push(evidenceHref("lib/x.ts:7"));
      return out;
    });
    assert.deepEqual(r, [null, `${REPO}/blob/${COMMIT}/lib/x.ts#L7`, `${REPO}/blob/${COMMIT}/README.md`, null]);
    await close();
    const plain = await open(FIXTURE);
    await plain.page.evaluate(()=>go(+1));
    assert.equal(await plain.page.evaluate(()=>document.getElementById("panelSrc").hidden), true);
    await plain.close();
  });

  test("grounded: an uncited node or step is an integrity warning", async ()=>{
    const f = path.join(tmpDir, "uncited.html");
    fs.writeFileSync(f, fs.readFileSync(GROUNDED, "utf8").replace(' data-src="services/llm/main.py:1-40"', "").replace('src:"app/flows.py:10-15", ', ""));
    const { page, close } = await open(f);
    const w = await page.evaluate(()=>window.archValidate());
    assert.deepEqual(w, ['node "llm" has no evidence (data-src or data-assumed)', 'flow "flow_a" step 1: no evidence (src or assumed)']);
    await close();
  });

  test("window.archSpec() equals `spec.js extract` (fixture, grounded, GitLab link), even after a drag and a mode switch", async ()=>{
    const gitlab = path.join(tmpDir, "gitlab.html");
    fs.writeFileSync(gitlab, fs.readFileSync(GROUNDED, "utf8").replace('link: "{repo}/blob/{commit}/{path}#L{start}-L{end}"', ()=>'link: "{repo}/-/blob/{commit}/{path}#L{start}-{end}"'));
    assert.match(fs.readFileSync(gitlab, "utf8"), /-\/blob\/\{commit\}/);
    for(const file of [FIXTURE, GROUNDED, gitlab]){
      const { page, close } = await open(file);
      await page.evaluate(()=>{ nudgeNode(document.querySelector('.node[data-id="orch"]'), 1, 0); pickMode("prod"); });
      const live = await page.evaluate(()=>window.archSpec());
      await close();
      assert.deepEqual(live, SPEC.buildSpec(SPEC.parseHtml(fs.readFileSync(file, "utf8"))));
    }
  });

  test("hash change renders once; archSpec works without SOURCE; mode label keeps inline markup", async ()=>{
    const f = path.join(tmpDir, "nosource.html");
    let h = fs.readFileSync(FIXTURE, "utf8");
    h = h.replace(/const SOURCE = \{[\s\S]*?\n\};\n/, "");
    h = h.replace('<button data-mode="dev"  aria-pressed="false">', '<button data-mode="dev"  aria-pressed="false">').replace(/(<button data-mode="dev"[^>]*>)Dev /, "$1<b>Dev</b> env ");
    fs.writeFileSync(f, h);
    const { page, errors, close } = await open(f);
    const r = await page.evaluate(async ()=>{
      let n = 0;
      const spy = new MutationObserver(()=>n++); spy.observe(document.getElementById("panelTitle"), { childList:true, characterData:true, subtree:true });
      location.hash = "#flow=flow_b&mode=prod&step=3";
      await new Promise(r=>setTimeout(r, 200));
      spy.disconnect();
      return { view:[state.flow, state.mode, state.step], titleWrites:n, spec: window.archSpec(), validate: window.archValidate() };
    });
    assert.deepEqual(r.view, ["flow_b", "prod", 2]);
    assert.equal(r.titleWrites, 1);
    assert.equal(r.spec.source, undefined);
    assert.equal(r.spec.modes.find(m=>m.key === "dev").label, "Dev env");
    assert.deepEqual(r.spec, SPEC.buildSpec(SPEC.parseHtml(h)));
    assert.deepEqual(r.validate, []);
    assert.deepEqual(errors, []);
    await close();
  });

  /* ─── v1.8.0: seasonal themes ───────────────────────────────────────── */
  const SEASON_NAMES = ["christmas", "halloween", "newyear"];
  const frames = page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  /* painted (non-transparent) pixels of the season canvas */
  const painted = page=>page.evaluate(()=>{
    const c = document.getElementById("seasonCanvas");
    if(!c.width || !c.height) return 0;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for(let i = 3; i < d.length; i += 4) if(d[i] > 0) n++;
    return n;
  });
  const seasonVariant = (name, from, to)=>{
    const f = path.join(tmpDir, name);
    if(!fs.existsSync(f)) fs.writeFileSync(f, sub(fs.readFileSync(FIXTURE, "utf8"), from, to));
    return f;
  };

  test("season: seasonForDate() date windows (local date, inclusive)", async ()=>{
    const { page, close } = await open(FIXTURE);
    const r = await page.evaluate(()=>[
      [9,23],[9,24],[9,31],[10,1],[10,2],[10,30],[11,1],[11,26],[11,27],[11,31],[0,1],[0,2],[0,3],[6,15]
    ].map(([m, d])=>seasonForDate(new Date(2026, m, d, 12))));
    await close();
    assert.deepEqual(r, [null,"halloween","halloween","halloween",null,null,"christmas","christmas","newyear","newyear","newyear","newyear",null,null]);
  });

  test("season: auto follows a mocked clock", async ()=>{
    const xmas = await open(FIXTURE, { season:null, date:[2026, 11, 24] });
    const a = await xmas.page.evaluate(()=>({ ds: document.body.dataset.season, title: document.getElementById("btnSeason").title, s: archSeason() }));
    await xmas.close();
    assert.equal(a.ds, "christmas");
    assert.equal(a.title, "Seasonal theme: Auto — Christmas (S) · next: Off (no decorations)");
    assert.deepEqual([a.s.setting, a.s.active, a.s.source], ["auto", "christmas", "author"]);
    const july = await open(FIXTURE, { season:null, date:[2026, 6, 15] });
    const b = await july.page.evaluate(()=>({ ds: document.body.hasAttribute("data-season"), layer: document.getElementById("seasonLayer").hidden,
      title: document.getElementById("btnSeason").title, s: archSeason(), deco: !!document.querySelector(".season-deco") }));
    await july.close();
    assert.equal(b.ds, false);
    assert.equal(b.layer, true);
    assert.equal(b.s.running, false);
    assert.equal(b.deco, false);
    assert.equal(b.title, "Seasonal theme: Auto — none today (S) · next: Off (no decorations)");
  });

  test("season: precedence — hash, session, stored off, author", async ()=>{
    const read = page=>page.evaluate(()=>{ const s = archSeason(); return [s.setting, s.active, s.source]; });
    let o = await open(FIXTURE, { season:"newyear", hash:"#season=halloween", date:[2026, 6, 15] });
    assert.deepEqual(await read(o.page), ["halloween", "halloween", "hash"]);
    await o.close();
    o = await open(FIXTURE, { season:"newyear", hash:"#season=xmas", date:[2026, 6, 15] });
    assert.deepEqual(await read(o.page), ["newyear", "newyear", "viewer"]);
    await o.close();
    o = await open(FIXTURE, { season:"off", date:[2026, 11, 24] });
    assert.deepEqual(await read(o.page), ["off", null, "viewer"]);
    await o.close();
    /* author "off": hidden button and hint, S does nothing, stored choices ignored, a link pin still applies */
    const authorOff = seasonVariant("author-off.html", 'season: "auto"', 'season: "off"');
    o = await open(authorOff, { season:"christmas", date:[2026, 11, 24] });
    const r1 = await o.page.evaluate(()=>({ btn: document.getElementById("btnSeason").hidden, kbd: document.querySelector(".kbd-season").hidden,
      shown: document.getElementById("btnSeason").getClientRects().length, ds: document.body.hasAttribute("data-season") }));
    assert.deepEqual(r1, { btn:true, kbd:true, shown:0, ds:false });
    await o.page.keyboard.press("s");
    assert.deepEqual(await read(o.page), ["off", null, "author"]);
    await o.page.evaluate(()=>{ location.hash = "#season=christmas"; });
    await sleep(150);
    assert.deepEqual(await read(o.page), ["christmas", "christmas", "hash"]);
    assert.equal(await o.page.evaluate(()=>document.getElementById("btnSeason").hidden || document.querySelector(".kbd-season").hidden), false);
    assert.deepEqual(o.errors, []);
    await o.close();
    /* author "off" opened at #season=off (every capture tool's default): still no button, hint or S */
    o = await open(authorOff, { season:null, hash:"#season=off", date:[2026, 11, 29] });
    const r2 = await o.page.evaluate(()=>({ btn: document.getElementById("btnSeason").hidden, kbd: document.querySelector(".kbd-season").hidden,
      shown: document.getElementById("btnSeason").getClientRects().length }));
    assert.deepEqual(r2, { btn:true, kbd:true, shown:0 });
    await o.page.keyboard.press("s");
    assert.deepEqual(await o.page.evaluate(()=>[archSeason().setting, archSeason().active, archSeason().running, document.body.hasAttribute("data-season")]), ["off", null, false, false]);
    assert.deepEqual(o.errors, []);
    await o.close();
    /* default auto in its window: the first press turns the decorations off */
    o = await open(FIXTURE, { season:null, date:[2026, 11, 29] });
    assert.deepEqual(await read(o.page), ["auto", "newyear", "author"]);
    assert.match(await o.page.evaluate(()=>document.getElementById("btnSeason").title), /next: Off \(no decorations\)$/);
    await o.page.click("#btnSeason");
    assert.deepEqual(await o.page.evaluate(()=>[archSeason().setting, archSeason().active, archSeason().running]), ["off", null, false]);
    await o.close();
    /* an invalid author value warns and behaves as auto */
    const bad = seasonVariant("author-xmas.html", 'season: "auto"', 'season: "xmas"');
    o = await open(bad, { season:null, date:[2026, 11, 24] });
    const w = await o.page.evaluate(()=>window.archValidate());
    assert.deepEqual(await read(o.page), ["auto", "christmas", "author"]);
    await o.close();
    assert.deepEqual(w, ['CONFIG.season "xmas" is not one of auto, off, christmas, halloween, newyear; using "auto"']);
  });

  test("season: button cycles auto → off → christmas → halloween → newyear → auto, storage and reload", async ()=>{
    const { page, errors, close } = await open(FIXTURE, { season:null, date:[2026, 6, 15] });
    const snap = ()=>page.evaluate(()=>{
      const b = document.getElementById("btnSeason");
      return { setting: archSeason().setting, session: sessionStorage.getItem("arch-season"), local: localStorage.getItem("arch-season"),
               label: b.getAttribute("aria-label"), title: b.title, live: document.getElementById("liveRegion").textContent, icon: b.dataset.icon };
    });
    assert.equal((await snap()).setting, "auto");
    const seen = [];
    for(let i = 0; i < 5; i++){ await page.click("#btnSeason"); seen.push(await snap()); }
    assert.deepEqual(seen.map(x=>x.setting), ["off", "christmas", "halloween", "newyear", "auto"]);
    assert.deepEqual(seen.map(x=>[x.session, x.local]), [[null, "off"], ["christmas", "off"], ["halloween", "off"], ["newyear", "off"], [null, null]]);
    const names = { christmas:"Christmas", halloween:"Halloween", newyear:"New Year", off:"Off", auto:"Auto — none today" };
    const nextName = { auto:"Off (no decorations)", off:"Christmas", christmas:"Halloween", halloween:"New Year", newyear:"Auto" };
    for(const x of seen){
      assert.equal(x.label, "Seasonal theme");
      assert.equal(x.title, `Seasonal theme: ${names[x.setting]} (S) · next: ${nextName[x.setting]}`);
      assert.equal(x.live, `Seasonal theme: ${names[x.setting]}`);
    }
    assert.deepEqual(seen.map(x=>x.icon), ["off", "christmas", "halloween", "newyear", "auto"]);
    /* a named season survives a reload (session), and so does off (local) */
    await page.click("#btnSeason"); await page.click("#btnSeason");
    await page.reload(); await page.waitForFunction(()=>typeof window.archSeason === "function" && archSeason().setting !== undefined && document.querySelector("#wires .wire"));
    await frames(page);
    assert.deepEqual(await page.evaluate(()=>[archSeason().setting, document.body.dataset.season]), ["christmas", "christmas"]);
    await page.evaluate(()=>setSeason("off", { source:"viewer" }));
    await page.reload(); await page.waitForFunction(()=>document.querySelector("#wires .wire"));
    await frames(page);
    assert.deepEqual(await page.evaluate(()=>[archSeason().setting, document.body.hasAttribute("data-season")]), ["off", false]);
    assert.deepEqual(errors, []);
    await close();
  });

  test("season: S key cycles, except with shortcuts off, a modifier held, or focus in an input", async ()=>{
    const { page, close } = await open(FIXTURE, { season:null, date:[2026, 6, 15] });
    const setting = ()=>page.evaluate(()=>archSeason().setting);
    await page.keyboard.press("s");
    assert.equal(await setting(), "off");
    await page.keyboard.press("S");
    assert.equal(await setting(), "christmas");
    await page.keyboard.press("s");
    assert.equal(await setting(), "halloween");
    await page.evaluate(()=>setShortcuts(false));
    await page.keyboard.press("s");
    assert.equal(await setting(), "halloween", "shortcuts off");
    await page.evaluate(()=>setShortcuts(true));
    for(const mod of ["Control", "Meta", "Alt"]){
      await page.keyboard.down(mod); await page.keyboard.press("s"); await page.keyboard.up(mod);
      assert.equal(await setting(), "halloween", mod + " held");
    }
    await page.evaluate(()=>{ const i = document.createElement("input"); i.id = "probe"; document.body.appendChild(i); i.focus(); });
    await page.keyboard.press("s");
    assert.equal(await setting(), "halloween", "focus in an input");
    await close();
  });

  test("season: #season= pin is kept in the shared hash; a click or a new hash replaces it", async ()=>{
    const { page, errors, close } = await open(FIXTURE, { season:null, hash:"#flow=flow_a&mode=dev&step=1&season=christmas" });
    assert.deepEqual(await page.evaluate(()=>[archSeason().setting, archSeason().source]), ["christmas", "hash"]);
    await page.evaluate(()=>go(1));
    assert.equal(await page.evaluate(()=>location.hash), "#flow=flow_a&mode=dev&step=2&season=christmas");
    await page.click("#btnSeason");
    assert.equal(await page.evaluate(()=>location.hash), "#flow=flow_a&mode=dev&step=2");
    /* a season the viewer did not pick turns off with one press */
    assert.deepEqual(await page.evaluate(()=>[archSeason().setting, archSeason().source]), ["off", "viewer"]);
    await page.evaluate(()=>{ location.hash = "#flow=flow_a&mode=dev&step=2&season=off"; });
    await sleep(150);
    assert.deepEqual(await page.evaluate(()=>[archSeason().setting, archSeason().active, document.body.hasAttribute("data-season")]), ["off", null, false]);
    /* the MCP viewer re-applies a hash without a season after replaceState */
    const r = await page.evaluate(()=>{ history.replaceState(null, "", "#flow=flow_b&mode=dev&step=1"); applyHash(); return [seasonPin, archSeason().source, state.flow]; });
    assert.deepEqual(r, [null, "viewer", "flow_b"]);
    assert.deepEqual(errors, []);
    await close();
  });

  test("season: reduced motion paints one static frame, no loop, no ornament animation", async ()=>{
    const { page, close } = await open(FIXTURE, { season:"christmas", reduced:true });
    await frames(page);
    const r = await page.evaluate(()=>({ s: archSeason(), anim: [...document.querySelectorAll(".season-deco .bulb")].map(b=>getComputedStyle(b).animationName) }));
    const px = await painted(page);
    await close();
    assert.equal(r.s.active, "christmas");
    assert.equal(r.s.reduced, true);
    assert.equal(r.s.running, false);
    assert.ok(px > 0, "static frame has painted pixels");
    assert.ok(r.anim.length > 0, "garland bulbs exist");
    assert.ok(r.anim.every(a=>a === "none"), r.anim.join(","));
  });

  test("season: loop pauses for a hidden tab, fullscreen and motion off", async ()=>{
    const { page, close } = await open(FIXTURE, { season:"christmas" });
    const running = ()=>page.evaluate(()=>archSeason().running);
    assert.equal(await running(), true);
    await page.evaluate(()=>{ Object.defineProperty(document, "hidden", { configurable:true, get:()=>true }); document.dispatchEvent(new Event("visibilitychange")); });
    assert.equal(await running(), false, "hidden tab");
    await page.evaluate(()=>{ delete document.hidden; document.dispatchEvent(new Event("visibilitychange")); });
    assert.equal(await running(), true, "visible again");
    await page.evaluate(()=>toggleFullscreen(true));
    assert.equal(await running(), false, "fullscreen");
    await page.evaluate(()=>toggleFullscreen(false));
    assert.equal(await running(), true, "left fullscreen");
    const s = await page.evaluate(()=>archSeason({ motion:false }));
    await frames(page);
    assert.equal(s.running, false);
    assert.equal(s.motion, false);
    assert.equal(await running(), false);
    assert.ok(await painted(page) > 0, "motion off keeps a static frame");
    await close();
  });

  test("season: does not change layout, hit targets, drag, spec, classes, wires or the panel", async ()=>{
    const { page, errors, close } = await open(FIXTURE, { season:"off", noFonts:true });
    const measure = ()=>page.evaluate(()=>{
      const box = el=>{ const q = el.getBoundingClientRect(); return [q.left, q.top, q.width, q.height].map(v=>Math.round(v * 10) / 10); };
      const rects = {};
      /* nodes: layout boxes, so a hover / active lift mid-transition does not count */
      document.querySelectorAll(".node").forEach(n=>{ rects["node:" + n.dataset.id] = [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]; });
      ["header", ".controls", ".flowtabs", "main", "aside"].forEach(s=>{ rects[s] = box(document.querySelector(s)); });
      const hits = [...document.querySelectorAll(".node:not(.hidden) .label"), document.querySelector(".panel-title")].map(el=>{
        const q = el.getBoundingClientRect(), h = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
        return !!h && (h === el || el.contains(h));
      });
      const asideBg = ()=>{ const cs = getComputedStyle(document.querySelector("aside")); return cs.backgroundColor + "|" + cs.backgroundImage; };
      const bgNormal = asideBg();
      document.body.classList.add("is-fullscreen");
      const bgFs = asideBg();
      document.body.classList.remove("is-fullscreen");
      return { rects, hits, cls: document.body.className, wires: document.getElementById("wires").children.length,
               spec: window.archSpec(), validate: window.archValidate(), bgNormal, bgFs };
    });
    const drag = async ()=>{
      const before = await page.evaluate(()=>document.querySelector('[data-id="embed"]').style.left);
      const b = await (await page.$('.node[data-id="embed"]')).boundingBox();
      await page.mouse.move(b.x + 20, b.y + 20); await page.mouse.down();
      await page.mouse.move(b.x + 140, b.y + 70, { steps:6 }); await page.mouse.up();
      const after = await page.evaluate(()=>document.querySelector('[data-id="embed"]').style.left);
      await page.evaluate(()=>resetLayout());
      await page.mouse.move(2, 2);          /* leave the node: no hover lift in the next measure */
      await sleep(450);
      return before !== after;
    };
    const base = await measure();
    assert.ok(base.hits.every(Boolean), "off: hit targets");
    assert.ok(await drag(), "off: drag moves the node");
    for(const s of SEASON_NAMES){
      await page.evaluate(v=>setSeason(v, { source:"viewer" }), s);
      await sleep(120);
      const m = await measure();
      assert.equal(await page.evaluate(()=>document.body.dataset.season), s);
      assert.deepEqual(m.rects, base.rects, `${s}: layout`);
      assert.deepEqual(m.hits, base.hits, `${s}: elementFromPoint`);
      assert.deepEqual(m.spec, base.spec, `${s}: archSpec`);
      assert.equal(m.cls, base.cls, `${s}: body className`);
      assert.equal(m.wires, base.wires, `${s}: #wires children`);
      assert.deepEqual(m.validate, [], `${s}: archValidate`);
      assert.equal(m.bgNormal, base.bgNormal, `${s}: aside background`);
      assert.equal(m.bgFs, base.bgFs, `${s}: fullscreen aside background`);
      assert.ok(await drag(), `${s}: drag moves the node`);
    }
    assert.deepEqual(errors.filter(e=>e.startsWith("pageerror")), []);   /* blocked font requests log console errors */
    await close();
  });

  test("season: theme flip re-reads the season colors", async ()=>{
    const { page, close } = await open(FIXTURE, { season:"christmas" });
    const dark = await page.evaluate(()=>archSeason().colors);
    await page.evaluate(()=>toggleTheme());
    const light = await page.evaluate(()=>archSeason().colors);
    await close();
    assert.equal(dark.length, 4);
    assert.notDeepEqual(dark, light);
  });

  for(const s of SEASON_NAMES) test(`season: ${s} static frame paints only outside the keep-out zones (1440x900)`, async ()=>{
    const { page, close } = await open(FIXTURE, { season:s, reduced:true });
    await frames(page);
    const r = await page.evaluate(()=>{
      const c = document.getElementById("seasonCanvas"), k = c.width / c.clientWidth;
      const keep = [];
      document.querySelectorAll("header .eyebrow, header h1, header .sub, .scenario-note").forEach(el=>{
        const rg = document.createRange(); rg.selectNodeContents(el); keep.push(...rg.getClientRects());
      });
      document.querySelectorAll(".legend .item, .modepick, .ctl-actions, .flowtab, aside, .season-deco").forEach(el=>keep.push(el.getBoundingClientRect()));
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let n = 0; const bad = [];
      for(let y = 0; y < c.height; y++) for(let x = 0; x < c.width; x++){
        if(!d[(y * c.width + x) * 4 + 3]) continue;
        n++;
        const px = (x + .5) / k, py = (y + .5) / k;
        if(bad.length < 5 && keep.some(q=>q.width && q.height && px >= q.left && px <= q.right && py >= q.top && py <= q.bottom)) bad.push([px, py]);
      }
      return { n, bad };
    });
    await close();
    assert.ok(r.n >= 200, `only ${r.n} painted pixels`);
    assert.deepEqual(r.bad, []);
  });

  test("season: header ornament never touches header text or the eyebrow pill (320 long eyebrow, 390, 768, 1440)", async ()=>{
    const longEyebrow = seasonVariant("long-eyebrow.html", "> Platform team</span>", "> Platform team · Payments guild</span>");
    for(const [w, file] of [[320, longEyebrow], [390, FIXTURE], [768, FIXTURE], [1440, FIXTURE]]){
      const { page, close } = await open(file, { w, h: w < 500 ? 844 : 900, touch: w < 500, season:"christmas", theme:"dark" });
      for(const s of SEASON_NAMES){
        await page.evaluate(v=>setSeason(v, { source:"viewer" }), s);
        await frames(page);
        const r = await page.evaluate(()=>{
          const lines = [];
          document.querySelectorAll("header h1, header .sub, header .eyebrow").forEach(el=>{ const rg = document.createRange(); rg.selectNodeContents(el); lines.push(...[...rg.getClientRects()].filter(q=>q.width && q.height)); });
          /* the pill's whole box (padding, border); the web's box already spans the spider's bob */
          document.querySelectorAll("header .eyebrow").forEach(el=>lines.push(el.getBoundingClientRect()));
          const deco = document.querySelector("header > .season-deco");
          const pieces = deco ? [...deco.children] : [];
          const hits = pieces.filter(el=>getComputedStyle(el).display !== "none").filter(el=>{
            const q = el.getBoundingClientRect();
            return lines.some(l=>q.left < l.right && l.left < q.right && q.top < l.bottom && l.top < q.bottom);
          }).map(el=>el.getAttribute("class"));
          return { deco: !!deco, pieces: pieces.length, hits };
        });
        assert.ok(r.deco && r.pieces > 0, `${s} @${w}: no ornament`);
        assert.deepEqual(r.hits, [], `${s} @${w}`);
      }
      await close();
    }
  });

  test("season: focus stays on the button through a full cycle (author off + link pin)", async ()=>{
    const authorOff = seasonVariant("author-off.html", 'season: "auto"', 'season: "off"');
    const { page, close } = await open(authorOff, { season:null, hash:"#season=christmas" });
    await page.focus("#btnSeason");
    const seen = [];
    for(let i = 0; i < 5; i++){
      await page.keyboard.press("Enter");
      seen.push(await page.evaluate(()=>[document.activeElement.id, document.getElementById("btnSeason").hidden, archSeason().setting]));
    }
    await close();
    assert.deepEqual(seen, [["btnSeason", false, "off"], ["btnSeason", false, "christmas"], ["btnSeason", false, "halloween"], ["btnSeason", false, "newyear"], ["btnSeason", false, "auto"]]);
  });

  test("season: phone at 390 — button visible, no sideways scroll", async ()=>{
    const { page, close } = await open(FIXTURE, { w:390, h:844, touch:true, season:"halloween" });
    const r = await page.evaluate(()=>{
      const b = document.getElementById("btnSeason").getBoundingClientRect();
      return { ds: document.body.dataset.season, visible: b.width > 0 && b.left >= 0 && b.right <= innerWidth, sw: document.documentElement.scrollWidth, vw: innerWidth };
    });
    await close();
    assert.equal(r.ds, "halloween");
    assert.ok(r.visible, "season button off screen");
    assert.ok(r.sw <= r.vw + 1, `page is ${r.sw}px wide at ${r.vw}px`);
  });

  test("season: print and forced colors hide the layer and the ornament", async ()=>{
    const { page, close } = await open(FIXTURE, { season:"newyear" });
    const disp = ()=>page.evaluate(()=>[getComputedStyle(document.getElementById("seasonLayer")).display, getComputedStyle(document.querySelector(".season-deco")).display]);
    assert.deepEqual(await disp(), ["block", "block"]);
    await page.emulateMediaType("print");
    assert.deepEqual(await disp(), ["none", "none"], "print");
    await page.emulateMediaType("screen");
    const cdp = await page.createCDPSession();   /* puppeteer's helper does not accept forced-colors */
    await cdp.send("Emulation.setEmulatedMedia", { features:[{ name:"forced-colors", value:"active" }] });
    assert.deepEqual(await disp(), ["none", "none"], "forced colors");
    await close();
  });

  test("season: no canvas loop or drawing while forced colors or print hide the layer", async ()=>{
    const { page, close, errors } = await open(FIXTURE, { season:"christmas" });
    const st = ()=>page.evaluate(()=>{ const c = document.getElementById("seasonCanvas"); return { running: archSeason().running, t: season.t, size: [c.width, c.height] }; });
    const running = v=>page.waitForFunction(x=>archSeason().running === x, { timeout:5000 }, v);
    await running(true);
    const cdp = await page.createCDPSession();
    await cdp.send("Emulation.setEmulatedMedia", { features:[{ name:"forced-colors", value:"active" }] });
    await running(false);
    const a = await st();
    await sleep(400);
    const b = await st();
    assert.equal(a.running, false, "loop stopped in forced colors");
    assert.equal(b.t, a.t, "no frames while hidden");
    assert.deepEqual(b.size, [1, 1], "backing store released");
    await page.evaluate(()=>{ window.dispatchEvent(new Event("resize")); });
    await sleep(150);
    assert.deepEqual((await st()).size, [1, 1], "a resize does not repaint the hidden canvas");
    await cdp.send("Emulation.setEmulatedMedia", { features:[{ name:"forced-colors", value:"none" }] });
    await running(true);
    await page.waitForFunction(()=>document.getElementById("seasonCanvas").width > 1, { timeout:5000 });
    const c = await st();
    assert.equal(c.running, true, "loop resumes");
    assert.ok(c.size[0] > 1, "canvas re-sized");
    await page.evaluate(()=>window.dispatchEvent(new Event("beforeprint")));
    assert.equal((await st()).running, false, "stopped for print");
    await page.evaluate(()=>window.dispatchEvent(new Event("afterprint")));
    assert.equal((await st()).running, true, "resumes after print");
    assert.deepEqual(errors, []);
    await close();
  });

  /* The static frame keeps sprites whole: a sprite that met a keep-out zone would be
     sliced by its clearRect, leaving paint right against the zone's edge. */
  for(const [w, h, theme] of [[390, 844, "light"], [1440, 900, "dark"]]) test(`season: static frame never slices a sprite at a zone edge (${w}, ${theme})`, async ()=>{
    for(const s of SEASON_NAMES){
      const { page, close } = await open(FIXTURE, { w, h, touch: w < 500, theme, season:s, reduced:true });
      await frames(page); await sleep(100); await frames(page);
      const r = await page.evaluate(()=>{
        const c = document.getElementById("seasonCanvas"), k = c.width / c.clientWidth;
        const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
        const rings = season.rects;
        let n = 0; const bad = [];
        for(let y = 0; y < c.height; y++) for(let x = 0; x < c.width; x++){
          if(!d[(y * c.width + x) * 4 + 3]) continue;
          n++;
          const px = (x + .5) / k, py = (y + .5) / k;
          /* within 1.5px outside a zone */
          if(bad.length < 5 && rings.some(q=>px > q[0] - 1.5 && px < q[0] + q[2] + 1.5 && py > q[1] - 1.5 && py < q[1] + q[3] + 1.5)) bad.push([Math.round(px), Math.round(py)]);
        }
        return { n, bad };
      });
      await close();
      assert.ok(r.n >= 100, `${s}: only ${r.n} painted pixels`);
      assert.deepEqual(r.bad, [], `${s} @${w} ${theme}: paint against a zone edge`);
    }
  });
});
