#!/usr/bin/env node
/* references/record.js — flow recorder (and screenshot.js --season).
   Node-only part: option parsing (before the driver loads), the PNG decoder,
   the GIF encoder (round-tripped through a small GIF/LZW decoder written here),
   the timeline resampler and the area-average downscaler.
   Browser part (skips like ui.test.js without puppeteer-core / Chrome, fails
   under CI): real recordings of a filled fixture; the ffmpeg cases run only
   when ffmpeg is found. Browser spawns set PUPPETEER_NO_SANDBOX=1. */
"use strict";
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { spawnSync, execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");

const ROOT = path.resolve(__dirname, "..");
const REC = path.join(ROOT, "skills/architecture-diagram/references/record.js");
const SHOT = path.join(ROOT, "skills/architecture-diagram/references/screenshot.js");
const TEMPLATE = path.join(ROOT, "skills/architecture-diagram/assets/template.html");
const R = require(REC);
const { buildFixture, sub } = require("./fixture.js");

/* ─── helpers: PNG writer with chosen filters, GIF decoder ───────────── */
const CRC = (()=>{ const t = new Uint32Array(256); for(let n = 0; n < 256; n++){ let c = n; for(let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b=>{ let c = 0xffffffff; for(const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, body){
  const l = Buffer.alloc(4); l.writeUInt32BE(body.length);
  const tb = Buffer.concat([Buffer.from(type, "latin1"), body]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc32(tb));
  return Buffer.concat([l, tb, c]);
}
/* pixels: RGBA bytes; ctype 2 drops alpha; filters: per-row filter types (cycled). */
function makePng(w, h, rgba, { ctype = 6, filters = [0], depth = 8, interlace = 0 } = {}){
  const bpp = ctype === 6 ? 4 : 3, stride = w * bpp;
  const rows = [];
  for(let y = 0; y < h; y++){
    const r = Buffer.alloc(stride);
    for(let x = 0; x < w; x++) for(let c = 0; c < bpp; c++) r[x * bpp + c] = rgba[(y * w + x) * 4 + c];
    rows.push(r);
  }
  const out = [];
  for(let y = 0; y < h; y++){
    const f = filters[y % filters.length], cur = rows[y], prev = y ? rows[y - 1] : Buffer.alloc(stride);
    const line = Buffer.alloc(stride + 1); line[0] = f;
    for(let x = 0; x < stride; x++){
      const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let p = 0;
      if(f === 1) p = a; else if(f === 2) p = b; else if(f === 3) p = (a + b) >> 1;
      else if(f === 4){ const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[x + 1] = (cur[x] - p) & 255;
    }
    out.push(line);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = ctype; ihdr[12] = interlace;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(out))), chunk("IEND", Buffer.alloc(0))]);
}

function lzwDecode(data, minSize, count){
  const clear = 1 << minSize, eoi = clear + 1, out = new Uint8Array(count);
  let size = minSize + 1, next = eoi + 1, dict = [], prev = null, pos = 0, bit = 0, n = 0;
  const reset = ()=>{ dict = []; for(let i = 0; i < clear; i++) dict[i] = [i]; size = minSize + 1; next = eoi + 1; prev = null; };
  reset();
  while(true){
    let code = 0;
    for(let i = 0; i < size; i++){ if(pos >= data.length) return out; code |= ((data[pos] >> bit) & 1) << i; if(++bit === 8){ bit = 0; pos++; } }
    if(code === clear){ reset(); continue; }
    if(code === eoi) break;
    let entry;
    if(code < next && dict[code]) entry = dict[code];
    else if(code === next && prev) entry = prev.concat([prev[0]]);
    else throw new Error(`bad LZW code ${code} (next ${next})`);
    for(const v of entry) out[n++] = v;
    if(prev && next < 4096){ dict[next++] = prev.concat([entry[0]]); if(next === (1 << size) && size < 12) size++; }
    prev = entry;
  }
  assert.equal(n, count, "LZW pixel count");
  return out;
}
/* → { width, height, loop, frames:[{rgba, delay, rect, transparent}] } composited with disposal 1. */
function decodeGif(buf){
  assert.equal(buf.toString("latin1", 0, 6), "GIF89a");
  const width = buf.readUInt16LE(6), height = buf.readUInt16LE(8), packed = buf[10];
  let p = 13, gct = null;
  if(packed & 0x80){ const n = 2 << (packed & 7); gct = buf.subarray(p, p + n * 3); p += n * 3; }
  const canvas = new Uint8Array(width * height * 4);
  const frames = []; let gce = null, loop = null;
  const blocks = ()=>{ const parts = []; while(buf[p]){ parts.push(buf.subarray(p + 1, p + 1 + buf[p])); p += buf[p] + 1; } p++; return Buffer.concat(parts); };
  while(p < buf.length){
    const b = buf[p++];
    if(b === 0x3b) break;
    if(b === 0x21){
      const label = buf[p++];
      if(label === 0xf9){ const d = blocks(); gce = { disposal: (d[0] >> 2) & 7, transparent: d[0] & 1 ? d[3] : null, delay: d.readUInt16LE(1) }; }
      else if(label === 0xff){ const app = buf.toString("latin1", p + 1, p + 12); const d = blocks(); if(app === "NETSCAPE2.0") loop = d.readUInt16LE(12); }
      else blocks();
    } else if(b === 0x2c){
      const x = buf.readUInt16LE(p), y = buf.readUInt16LE(p + 2), w = buf.readUInt16LE(p + 4), h = buf.readUInt16LE(p + 6), pk = buf[p + 8]; p += 9;
      assert.equal(pk & 0x80, 0, "no local colour tables expected");
      const min = buf[p++];
      const idx = lzwDecode(blocks(), min, w * h);
      const t = gce ? gce.transparent : null;
      for(let j = 0; j < h; j++) for(let i = 0; i < w; i++){
        const v = idx[j * w + i]; if(v === t) continue;
        const d = ((y + j) * width + x + i) * 4;
        canvas[d] = gct[v * 3]; canvas[d + 1] = gct[v * 3 + 1]; canvas[d + 2] = gct[v * 3 + 2]; canvas[d + 3] = 255;
      }
      frames.push({ rgba: Uint8Array.from(canvas), delay: gce ? gce.delay : 0, rect: { x, y, w, h }, transparent: t, disposal: gce && gce.disposal });
      gce = null;
    } else throw new Error(`bad GIF block 0x${b.toString(16)} at ${p - 1}`);
  }
  return { width, height, loop, frames };
}

/* 64×40 test frames */
const W = 64, H = 40;
function frame(fn){ const b = Buffer.alloc(W * H * 4); for(let y = 0; y < H; y++) for(let x = 0; x < W; x++){ const [r, g, bl] = fn(x, y); const i = (y * W + x) * 4; b[i] = r; b[i + 1] = g; b[i + 2] = bl; b[i + 3] = 255; } return b; }
const BG = [13, 17, 23], SQ = [61, 220, 132], ACC = [201, 77, 199];
const solid = frame(()=>BG);
const square = ox=>frame((x, y)=>x >= ox && x < ox + 10 && y >= 12 && y < 22 ? SQ : (y === 35 && x < 50 ? ACC : BG));

/* ─── Node only ──────────────────────────────────────────────────────── */
describe("record.js — options (no driver needed)", ()=>{
  const env = { ...process.env }; delete env.NODE_PATH;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "arch-rec-opt-"));
  after(()=>fs.rmSync(cwd, { recursive: true, force: true }));
  const html = path.join(cwd, "a.html");
  fs.writeFileSync(html, "<!doctype html>");
  const run = args=>spawnSync(process.execPath, [REC, ...args], { cwd, env, encoding: "utf8", timeout: 20000 });
  for(const [args, re] of [
    [[html, "--bogus"], /unknown option --bogus/],
    [[html, "--fps=0"], /--fps must be between 1 and 20/],
    [[html, "--fps=99"], /--fps must be between 1 and 20/],
    [[html, "--width=100"], /--width must be between 480 and 1600/],
    [[html, "--season=xmas"], /--season must be one of off, auto, christmas, halloween, newyear/],
    [[html, "--season=christmas", "--view=fullscreen"], /--season=christmas is not shown in the fullscreen view.*--view=page/],
    [[html, "--season=auto", "--season-motion", "--view=fullscreen"], /--season=auto is not shown in the fullscreen view/],
    [[html, "--theme=blue"], /--theme must be one of dark, light/],
    [[html, "-o", "out.avi"], /\.gif, \.webm or \.mp4/],
    [[html, "--viewport=800x600"], /viewport width must be between 1140 and 1920/],
    [[html, "--step-ms=abc"], /whole number/],
    [[], /missing <architecture\.html>/],
    [[path.join(cwd, "missing.html")], /File not found/]
  ]){
    test(`exit 1: ${args.slice(1).join(" ") || args.join(" ") || "(no args)"}`, ()=>{
      const r = run(args);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, re);
      assert.doesNotMatch(r.stderr, /puppeteer-core not found/, "options must be checked before the driver loads");
    });
  }
  test("--help exits 0 with usage", ()=>{
    const r = run(["--help"]);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Usage: node record\.js/);
  });
  test("parseArgs: defaults and repeatable -o", ()=>{
    const o = R.parseArgs(["x.html", "-o", "a.gif", "--out=b.webm", "--season=christmas"]);
    assert.equal(o.width, 960); assert.equal(o.fps, 12); assert.equal(o.stepMs, 1600); assert.equal(o.holdMs, 1200);
    assert.equal(o.theme, "dark"); assert.equal(o.view, "page", "season on → page view by default");
    assert.deepEqual(o.out.map(x=>x.format), ["gif", "webm"]);
    assert.equal(R.parseArgs(["x.html"]).view, "fullscreen");
    assert.throws(()=>R.parseArgs(["x.html", "--max-mb=60"]), e=>e instanceof R.RecordError && e.exitCode === 1);
    assert.equal(R.parseArgs(["x.html", "--season=off", "--view=fullscreen"]).view, "fullscreen");
    assert.throws(()=>R.parseArgs(["x.html", "--season=halloween", "--view=fullscreen"]), e=>e instanceof R.RecordError && e.exitCode === 1);
  });
  test("defaultOut: the flow key becomes a safe file-name part next to the HTML", ()=>{
    const html = path.join(cwd, "arch.html");
    const cases = { flow_a: "arch-flow_a.gif", "auth/login": "arch-auth_login.gif", "/../../x": "arch-x.gif", "..": "arch-flow.gif",
                    'a:b?c*d"e': "arch-a_b_c_d_e.gif", "Ünïcode key": "arch-n_code_key.gif", "back\\slash": "arch-back_slash.gif" };
    for(const [flow, name] of Object.entries(cases)){
      const f = R.defaultOut(html, flow);
      assert.equal(f, path.join(cwd, name), flow);
      assert.equal(path.dirname(f), cwd, `${flow} stays next to the HTML`);
    }
  });
});

describe("record.js — decodePng", ()=>{
  const w = 7, h = 5;
  const px = Buffer.alloc(w * h * 4);
  for(let i = 0; i < w * h; i++){ px[i * 4] = (i * 37) & 255; px[i * 4 + 1] = (i * 91 + 13) & 255; px[i * 4 + 2] = (255 - i * 11) & 255; px[i * 4 + 3] = (i * 53 + 7) & 255; }
  for(const ctype of [2, 6]){
    for(const filters of [[0], [1], [2], [3], [4], [0, 1, 2, 3, 4]]){
      test(`colour type ${ctype}, filters ${filters.join(",")}: exact pixels`, ()=>{
        const d = R.decodePng(makePng(w, h, px, { ctype, filters }));
        assert.equal(d.width, w); assert.equal(d.height, h);
        for(let i = 0; i < w * h; i++){
          assert.deepEqual([...d.data.subarray(i * 4, i * 4 + 3)], [...px.subarray(i * 4, i * 4 + 3)], `pixel ${i}`);
          assert.equal(d.data[i * 4 + 3], ctype === 6 ? px[i * 4 + 3] : 255);
        }
      });
    }
  }
  test("interlaced and 16-bit PNGs throw a clear error", ()=>{
    assert.throws(()=>R.decodePng(makePng(w, h, px, { interlace: 1 })), /interlaced/);
    const p16 = makePng(w, h, px); p16[24] = 16;   /* IHDR bit depth byte (CRC is not checked) */
    assert.throws(()=>R.decodePng(p16), /bit depth 16/);
    assert.throws(()=>R.decodePng(Buffer.from("nope")), /not a PNG/);
  });
});

describe("record.js — encodeGif round trip", ()=>{
  test("exact palette, merged repeats, delta rectangles, delays", ()=>{
    /* arbitrary colours, not on 5-bit boundaries */
    const frames = [
      { buf: solid, ms: 400 },
      { buf: square(4), ms: 250 },
      { buf: square(4), ms: 250 },        /* identical → merged into the previous one */
      { buf: makePng(W, H, square(20)), ms: 333 },   /* PNG input too */
      { buf: square(36), ms: 1000 }
    ];
    const g = R.encodeGif(frames, { width: W, height: H });
    assert.equal(g.exact, true);
    const d = decodeGif(g.buffer);
    assert.equal(d.width, W); assert.equal(d.height, H);
    assert.equal(d.loop, 0, "NETSCAPE2.0 loop forever");
    assert.ok(g.buffer.includes(Buffer.from("NETSCAPE2.0")));
    assert.equal(d.frames.length, 4, "repeated frame merged");
    const expect = [solid, square(4), square(20), square(36)];
    d.frames.forEach((f, i)=>{
      for(let j = 0; j < W * H; j++) assert.deepEqual([...f.rgba.subarray(j * 4, j * 4 + 3)], [...expect[i].subarray(j * 4, j * 4 + 3)], `frame ${i} pixel ${j}`);
    });
    assert.deepEqual(d.frames[0].rect, { x: 0, y: 0, w: W, h: H });
    for(const f of d.frames.slice(1)){
      assert.ok(f.rect.w < W && f.rect.h < H, `delta frame is a sub-rectangle: ${JSON.stringify(f.rect)}`);
      assert.equal(f.transparent, 255); assert.equal(f.disposal, 1);
    }
    assert.deepEqual(d.frames.map(f=>f.delay), [40, 50, 33, 100]);
    const total = frames.reduce((s, f)=>s + f.ms, 0);
    assert.ok(Math.abs(d.frames.reduce((s, f)=>s + f.delay, 0) - total / 10) <= 1);
  });
  test("median cut above 255 colours stays close", ()=>{
    const grad = frame((x, y)=>[x * 4, y * 6, (x * 3 + y * 5) & 255]);       /* 2560 colours */
    const grad2 = frame((x, y)=>[(x * 4 + 9) & 255, y * 6, 200 - y]);
    const g = R.encodeGif([{ buf: grad, ms: 100 }, { buf: grad2, ms: 100 }], { width: W, height: H });
    assert.equal(g.exact, false);
    assert.ok(g.colors <= 255);
    const d = decodeGif(g.buffer);
    [grad, grad2].forEach((src, i)=>{
      let worst = 0;
      for(let j = 0; j < W * H * 4; j++){ if(j % 4 === 3) continue; worst = Math.max(worst, Math.abs(d.frames[i].rgba[j] - src[j])); }
      assert.ok(worst <= 24, `frame ${i}: worst channel error ${worst}`);
    });
  });
  test("prepareGif: frames are decoded once; a prep serves later encodes of any subset", ()=>{
    const pngs = [solid, square(4), square(20), square(36)].map(f=>makePng(W, H, f));
    const expect = [solid, square(4), square(20), square(36)];
    const prep = R.prepareGif(pngs, W, H);
    assert.equal(prep.exact, true);
    /* the encoder must never read a frame again: wipe the PNG bytes after preparing */
    pngs.forEach(p=>p.fill(0));
    for(const pick of [[0, 1, 2, 3], [0, 2], [1, 3]]){
      const d = decodeGif(R.encodeGif(pick.map(i=>({ buf: pngs[i], ms: 100 })), { prep }).buffer);
      assert.equal(d.frames.length, pick.length);
      d.frames.forEach((f, k)=>{
        for(let j = 0; j < W * H; j++) assert.deepEqual([...f.rgba.subarray(j * 4, j * 4 + 3)], [...expect[pick[k]].subarray(j * 4, j * 4 + 3)], `pick ${pick} frame ${k} pixel ${j}`);
      });
    }
    assert.throws(()=>R.encodeGif([{ buf: makePng(W, H, solid), ms: 100 }], { prep }), /not prepared/);
  });
  test("prepareGif: overflow on a later frame switches every frame to the median-cut palette", ()=>{
    const grad = frame((x, y)=>[x * 4, y * 6, (x * 3 + y * 5) & 255]);
    const g = R.encodeGif([{ buf: square(4), ms: 100 }, { buf: grad, ms: 100 }], { width: W, height: H });
    assert.equal(g.exact, false);
    const d = decodeGif(g.buffer);
    [square(4), grad].forEach((src, i)=>{
      let worst = 0;
      for(let j = 0; j < W * H * 4; j++){ if(j % 4 === 3) continue; worst = Math.max(worst, Math.abs(d.frames[i].rgba[j] - src[j])); }
      assert.ok(worst <= 24, `frame ${i}: worst channel error ${worst}`);
    });
  });
  test("large frames survive LZW clear codes", ()=>{
    const w = 300, h = 200, noisy = Buffer.alloc(w * h * 4);
    let s = 7; for(let i = 0; i < w * h; i++){ s = (s * 1103515245 + 12345) >>> 0; const v = (s >>> 16) % 200; noisy[i * 4] = v; noisy[i * 4 + 1] = (v * 3) & 255; noisy[i * 4 + 2] = 50; noisy[i * 4 + 3] = 255; }
    const d = decodeGif(R.encodeGif([{ buf: noisy, ms: 100 }], { width: w, height: h }).buffer);
    for(let j = 0; j < w * h * 4; j++) if(j % 4 !== 3) assert.equal(d.frames[0].rgba[j], noisy[j], `byte ${j}`);
  });
});

describe("record.js — resample / downscale", ()=>{
  test("resample: fps grid, latest frame at or before each tick, merge, endTs", ()=>{
    const A = Buffer.from("a"), B = Buffer.from("b"), C = Buffer.from("c"), D = Buffer.from("d");
    /* fps 10 → ticks at 0,100,200,… */
    const out = R.resample([{ ts: 0, buf: A }, { ts: 130, buf: B }, { ts: 160, buf: C }, { ts: 410, buf: D }], 10, 1000);
    assert.deepEqual(out.map(e=>[e.buf.toString(), Math.round(e.ms)]), [["a", 200], ["c", 300], ["d", 500]]);
    assert.equal(out.reduce((s, e)=>s + e.ms, 0), 1000);
    const one = R.resample([{ ts: 50, buf: A }], 12, 2050);
    assert.equal(one.length, 1); assert.equal(Math.round(one[0].ms), 2000);
  });
  test("downscale: area average of known blocks", ()=>{
    const src = Buffer.alloc(4 * 4 * 4);
    const val = (x, y)=>[x < 2 ? (y < 2 ? 0 : 100) : (y < 2 ? 200 : 40), 10 * x, 10 * y, 255];
    for(let y = 0; y < 4; y++) for(let x = 0; x < 4; x++) src.set(val(x, y), (y * 4 + x) * 4);
    const d = R.downscale(src, 4, 4, 2, 2);
    assert.deepEqual([...d], [0, 5, 5, 255, 200, 25, 5, 255, 100, 5, 25, 255, 40, 25, 25, 255]);
    const third = R.downscale(Buffer.from([0, 0, 0, 255, 90, 90, 90, 255, 30, 30, 30, 255]), 3, 1, 1, 1);
    assert.deepEqual([...third], [40, 40, 40, 255]);
  });
});

/* ─── browser ────────────────────────────────────────────────────────── */
function loadPuppeteer(){
  try{ return createRequire(path.join(process.cwd(), "/"))("puppeteer-core"); }catch(e){}
  try{ return require("puppeteer-core"); }catch(e){}
  return null;
}
function findChrome(){
  const env = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH;
  if(env) return env;
  return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(p=>fs.existsSync(p)) || null;
}
const CHROME = findChrome();
const SKIP = (!loadPuppeteer() || !CHROME)
  ? "needs puppeteer-core (npm i --no-save puppeteer-core@24, or NODE_PATH) and Chrome (PUPPETEER_EXECUTABLE_PATH)"
  : false;
if(SKIP && process.env.CI) throw new Error("record tests " + SKIP);
function hasFfmpeg(){
  if(process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) return true;
  try{ execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; }catch(e){ return false; }
}

describe("record.js — recordings (headless)", { skip: SKIP }, ()=>{
  let dir, FIX, OLD;
  const SMALL = ["--width=480", "--fps=8", "--step-ms=400"];
  const benv = extra=>({ ...process.env, PUPPETEER_NO_SANDBOX: "1", PUPPETEER_EXECUTABLE_PATH: CHROME, ...extra });
  const run = (script, args, env)=>spawnSync(process.execPath, [script, ...args], { cwd: dir, env: env || benv(), encoding: "utf8", timeout: 120000 });
  before(()=>{
    process.env.PUPPETEER_NO_SANDBOX = "1";
    process.env.PUPPETEER_EXECUTABLE_PATH = CHROME;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "arch-rec-"));
    const fixture = buildFixture(fs.readFileSync(TEMPLATE, "utf8"));
    FIX = path.join(dir, "fixture.html");
    fs.writeFileSync(FIX, fixture);
    /* pre-1.6.0 runtime: the hash is ignored, so the recorder must switch with pickFlow */
    OLD = path.join(dir, "old.html");
    fs.writeFileSync(OLD, sub(fixture, "function readHash(){", "function readHash(){ return {};"));
  });
  after(()=>{ if(dir) fs.rmSync(dir, { recursive: true, force: true }); });

  test("flow_b → 480×300 GIF, every step, timed, small, bounded memory", async ()=>{
    const out = path.join(dir, "main.gif");
    const r = await R.record({ html: FIX, flow: "flow_b", width: 480, fps: 8, stepMs: 400, holdMs: 1200, encoder: "js", out: [out], quiet: true });
    assert.deepEqual(r.warnings, [], "clean fixture → exit 0");
    assert.equal(r.season, "off");
    assert.ok(r.retainedMax > 0 && r.retainedMax <= 600, `retainedMax ${r.retainedMax}`);
    const buf = fs.readFileSync(out);
    assert.ok(buf.length < 8 * 1048576);
    const g = decodeGif(buf);
    assert.equal(g.width, 480); assert.equal(g.height, 300);
    assert.ok(g.frames.length >= r.steps, `${g.frames.length} frames for ${r.steps} steps`);
    const expected = 600 + (r.steps - 1) * 400 + 1200;
    const total = g.frames.reduce((s, f)=>s + f.delay * 10, 0);
    assert.ok(Math.abs(total - expected) <= expected * 0.15, `duration ${total} ms vs ${expected} ms`);
  });

  test("no --flow: the diagram's start flow (state.flow), not the first tab; the default name is sanitised", ()=>{
    const f = path.join(dir, "startb.html");
    let h = fs.readFileSync(FIX, "utf8");
    h = sub(h, 'flow: "flow_a",    //', 'flow: "auth/b",    //');
    /* a flow key with a slash in it (any object key is allowed) */
    h = sub(sub(h, "  flow_b: {", '  "auth/b": {'), 'data-flow="flow_b"', 'data-flow="auth/b"');
    fs.writeFileSync(f, h);
    const r = run(REC, [f, ...SMALL, "--hold-ms=0", "--encoder=js"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const out = path.join(dir, "startb-auth_b.gif");
    assert.ok(fs.existsSync(out), "recorded the start flow auth/b, next to the HTML: " + r.stdout);
    assert.equal(fs.existsSync(path.join(dir, "startb-flow_a.gif")), false, "not the first tab");
    assert.equal(fs.existsSync(path.join(dir, "startb-auth")), false, "no subfolder from the flow key");
  });

  test("timing: step changes within a frame of their time, total exact", async ()=>{
    const out = path.join(dir, "timing.gif");
    const fps = 10, I = 1000 / fps;
    const r = await R.record({ html: FIX, flow: "flow_b", width: 480, fps, stepMs: 800, holdMs: 1000, reducedMotion: true, encoder: "js", out: [out], quiet: true });
    const g = decodeGif(fs.readFileSync(out));
    const starts = []; let t = 0;
    for(const f of g.frames){ starts.push(t); t += f.delay * 10; }
    const expected = Array.from({ length: r.steps - 1 }, (_, i)=>600 + i * 800);
    const total = 600 + (r.steps - 1) * 800 + 1000;
    assert.ok(Math.abs(t - total) <= 30, `GIF lasts ${t} ms, expected ${total}`);
    assert.equal(Math.abs(r.durationMs - total) <= 30, true, `durationMs ${r.durationMs}`);
    for(const e of expected){
      const hit = starts.find(s=>s >= e - 30 && s <= e + I + 120);
      assert.ok(hit !== undefined, `a step change near ${e} ms (frame starts: ${starts.join(",")})`);
    }
    const lastHold = t - starts[starts.length - 1];
    assert.ok(lastHold >= 1000 - 30, `last step held ${lastHold} ms`);
  });

  test("--flow=nope exits 1 and lists the flows", ()=>{
    const r = run(REC, [FIX, "--flow=nope", ...SMALL, "-o", "x.gif"]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /unknown flow "nope" \(flows: flow_a, flow_b, flow_c\)/);
  });

  test("--mode=prod with the dev-only flow_c exits 1", ()=>{
    const r = run(REC, [FIX, "--flow=flow_c", "--mode=prod", ...SMALL, "-o", "x.gif"]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /only plays in mode dev/);
  });

  test("raw template: GIF written, exit 2 (placeholder warnings)", ()=>{
    const out = path.join(dir, "raw.gif");
    const r = run(REC, [TEMPLATE, ...SMALL, "--hold-ms=0", "--encoder=js", "-o", out]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.ok(fs.statSync(out).size > 0);
    assert.match(r.stdout, /integrity warnings/);
  });

  test("old runtime that ignores the hash still records flow_b", ()=>{
    const out = path.join(dir, "old.gif");
    const r = run(REC, [OLD, "--flow=flow_b", ...SMALL, "--hold-ms=0", "--encoder=js", "-o", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(decodeGif(fs.readFileSync(out)).width, 480);
  });

  test("--season=christmas --view=page", ()=>{
    const out = path.join(dir, "season.gif");
    const r = run(REC, [FIX, "--season=christmas", "--view=page", ...SMALL, "--hold-ms=0", "--encoder=js", "-o", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /season: christmas/);
    assert.doesNotMatch(r.stdout, /pre-1\.8\.0 diagram/);
    const g = decodeGif(fs.readFileSync(out));
    assert.equal(g.width, 480);
    assert.ok(g.height >= 225 && g.height <= 525, `page view height ${g.height}`);
  });

  test("pre-1.8.0 diagram with --season: a note, exit 0, season off", ()=>{
    const pre = path.join(dir, "pre18.html");
    fs.writeFileSync(pre, sub(sub(fs.readFileSync(FIX, "utf8"), "function archSeason(opts){", "function noSeason(opts){"), "window.archSeason = archSeason;", ""));
    const out = path.join(dir, "pre18.gif");
    const r = run(REC, [pre, "--season=christmas", "--view=page", ...SMALL, "--hold-ms=0", "--encoder=js", "-o", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /pre-1\.8\.0 diagram: no seasonal themes/);
    assert.match(r.stdout, /season: off/);
    assert.ok(fs.statSync(out).size > 0);
  });

  test("ffmpeg: WebM and MP4 at an odd width", { skip: hasFfmpeg() ? false : "ffmpeg not found" }, ()=>{
    const webm = path.join(dir, "v.webm"), mp4 = path.join(dir, "v.mp4");
    const r = run(REC, [FIX, "--flow=flow_b", "--width=481", "--fps=8", "--step-ms=400", "--hold-ms=0", "-o", webm, "-o", mp4]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(webm).subarray(0, 4).toString("hex"), "1a45dfa3");
    assert.equal(fs.readFileSync(mp4).toString("latin1", 4, 8), "ftyp");
  });

  test("no ffmpeg: WebM exits 1, GIF falls back to the built-in encoder", ()=>{
    const empty = fs.mkdtempSync(path.join(dir, "empty-"));
    const env = benv({ PATH: empty }); delete env.FFMPEG_PATH;
    const v = run(REC, [FIX, ...SMALL, "-o", path.join(dir, "x.webm")], env);
    assert.equal(v.status, 1, v.stdout + v.stderr);
    assert.match(v.stderr, /needs ffmpeg/);
    const gif = path.join(dir, "noff.gif");
    const g = run(REC, [FIX, "--flow=flow_b", ...SMALL, "--hold-ms=0", "-o", gif], env);
    assert.equal(g.status, 0, g.stdout + g.stderr);
    assert.match(g.stdout, /noff\.gif\s+480x300\s+\d+ frames.*\bjs$/m);
    assert.equal(decodeGif(fs.readFileSync(gif)).width, 480);
  });

  test("--encoder=ffmpeg without ffmpeg exits 1 (before any browser starts)", ()=>{
    const empty = fs.mkdtempSync(path.join(dir, "empty-"));
    const env = benv({ PATH: empty }); delete env.FFMPEG_PATH;
    const out = path.join(dir, "ff.gif");
    const r = run(REC, [FIX, ...SMALL, "--encoder=ffmpeg", "-o", out], env);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /--encoder=ffmpeg needs ffmpeg/);
    assert.equal(fs.existsSync(out), false);
  });

  test("GIF default is the built-in encoder even when ffmpeg is installed", { skip: hasFfmpeg() ? false : "ffmpeg not found" }, ()=>{
    const out = path.join(dir, "auto.gif");
    const r = run(REC, [FIX, "--flow=flow_b", ...SMALL, "--hold-ms=0", "-o", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /auto\.gif\s+480x300\s+\d+ frames.*\bjs$/m);
  });

  test("--mode without --flow skips a first tab limited to another mode", ()=>{
    /* flow_c (dev only) becomes the first tab */
    const f = path.join(dir, "dev-first.html");
    let h = fs.readFileSync(FIX, "utf8");
    const tabC = h.match(/  <button class="flowtab" data-flow="flow_c"[^\n]*\n/)[0];
    h = sub(h, tabC, "");
    h = sub(h, '  <button class="flowtab" data-flow="flow_a"', tabC + '  <button class="flowtab" data-flow="flow_a"');
    fs.writeFileSync(f, h);
    const out = path.join(dir, "dev-first.gif");
    const r = run(REC, [f, "--mode=prod", ...SMALL, "--hold-ms=0", "--encoder=js", "-o", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stderr, /only plays in mode/);
    assert.ok(fs.statSync(out).size > 0);
    /* an explicit --flow still gets the error */
    const e = run(REC, [f, "--flow=flow_c", "--mode=prod", ...SMALL, "-o", path.join(dir, "x.gif")]);
    assert.equal(e.status, 1);
    assert.match(e.stderr, /flow flow_c only plays in mode dev/);
  });

  /* flow_b repeated to n steps (inserted before FLOW_ORDER, so the runtime sees them) */
  const manySteps = (name, n)=>{
    const f = path.join(dir, name);
    fs.writeFileSync(f, sub(fs.readFileSync(FIX, "utf8"), "const FLOW_ORDER = ",
      `flows.flow_b.steps = Array.from({ length: ${n} }, (_, i)=>flows.flow_b.steps[i % flows.flow_b.steps.length]);\nconst FLOW_ORDER = `));
    return f;
  };

  test("30 s cap: a long step time is shortened and the GIF stays within 30 s", async ()=>{
    const out = path.join(dir, "cap.gif");
    const r = await R.record({ html: manySteps("eight.html", 8), flow: "flow_b", width: 480, fps: 2, stepMs: 5000, holdMs: 0, encoder: "js", out: [out], quiet: true });
    assert.equal(r.steps, 8);
    assert.equal(r.stepMs, Math.floor((30000 - 600) / 7));
    assert.ok(r.notes.some(m=>/step time shortened to 4200 ms to stay within 30 s/.test(m)), r.notes.join("; "));
    const total = decodeGif(fs.readFileSync(out)).frames.reduce((t, f)=>t + f.delay * 10, 0);
    assert.ok(total <= 30100 && total >= 27000, `GIF lasts ${total} ms`);   /* the fps grid can add a tick's rounding */
  });

  test("30 s cap: later steps are dropped and the fps is lowered to stay within 600 frames", async ()=>{
    const out = path.join(dir, "drop.gif");
    const r = await R.record({ html: manySteps("many.html", 80), flow: "flow_b", width: 480, fps: 20, stepMs: 400, holdMs: 5000, encoder: "js", out: [out], quiet: true });
    assert.equal(r.steps, 62);
    assert.equal(r.fps, 19);
    assert.ok(r.notes.some(m=>/flow has 80 steps — recorded the first 62 to stay within 30 s/.test(m)), r.notes.join("; "));
    assert.ok(r.notes.some(m=>/fps lowered to 19 to stay within 600 frames/.test(m)), r.notes.join("; "));
    const g = decodeGif(fs.readFileSync(out));
    assert.ok(g.frames.length <= 600, `${g.frames.length} frames`);
    const total = g.frames.reduce((t, f)=>t + f.delay * 10, 0);
    assert.ok(total <= 30100 && total >= 27000, `GIF lasts ${total} ms`);
  });

  test("exit 3 over --max-mb after the retry: nothing written, an existing file left untouched", ()=>{
    const out = path.join(dir, "keep.gif");
    fs.writeFileSync(out, "precious");
    const before = fs.readdirSync(dir).sort();
    const t = Date.now();
    const r = spawnSync(process.execPath, [REC, FIX, "--flow=flow_b", "--width=1600", "--fps=20", "--hold-ms=3000",
      "--season=christmas", "--season-motion", "--encoder=js", "--max-mb=1", "-o", out], { cwd: dir, env: benv(), encoding: "utf8", timeout: 240000 });
    assert.ok(r.error === undefined, `spawn: ${r.error} after ${Date.now() - t} ms`);
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stdout, /note: keep\.gif was [\d.]+ MB — re-encoded at 13 fps/);
    assert.match(r.stderr, /keep\.gif would be [\d.]+ MB, over --max-mb=1 — not written/);
    assert.equal(fs.readFileSync(out, "utf8"), "precious", "the existing file is untouched");
    assert.deepEqual(fs.readdirSync(dir).sort(), before, "no temporary file left");
  });

  test("screenshot.js --season", ()=>{
    const bad = run(SHOT, [FIX, dir, "--season=xmas"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /--season must be one of/);
    const shots = fs.mkdtempSync(path.join(dir, "shots-"));
    const ok = run(SHOT, [FIX, shots, "--season=christmas"]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.ok(fs.readdirSync(shots).some(f=>f.endsWith(".png")));
  });
});
