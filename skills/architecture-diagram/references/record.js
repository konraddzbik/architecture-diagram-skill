#!/usr/bin/env node
/*
 * record.js — record one played flow of an architecture.html as a short GIF
 * (or WebM / MP4 when ffmpeg is installed).
 *
 * Usage:
 *   node <skill-dir>/references/record.js <architecture.html> [options]
 *     --flow=<key>          flow to play (default: the diagram's start flow if it plays in
 *                           the mode, else the first flow tab that does)
 *     --mode=<key>          mode to play it in (default: the diagram's start mode)
 *     --theme=dark|light    default dark
 *     --season=off|auto|christmas|halloween|newyear   default off
 *     --season-motion       animate the seasonal theme (default: its static frame, smaller GIFs)
 *     --view=fullscreen|page  default fullscreen when --season=off, page otherwise
 *                           (a season with --view=fullscreen exits 1: fullscreen hides it)
 *     --width=<px>          output width, 480–1600 (default 960)
 *     --viewport=WxH        CSS viewport, W 1140–1920, H 600–1400 (default 1280x800;
 *                           page view: 1280 x the height of the page down to the diagram)
 *     --fps=<n>             1–20 (default 12)
 *     --step-ms=<ms>        time per step, 400–5000 (default 1600)
 *     --hold-ms=<ms>        hold on the last step, 0–5000 (default 1200)
 *     --reduced-motion      emulate prefers-reduced-motion: reduce
 *     --encoder=auto|js|ffmpeg   GIF only; auto = the built-in encoder (exact colours up to 255,
 *                           smaller files); ffmpeg = a 128-colour dithered palette
 *     --max-mb=<n>          size cap for GIFs, 1–50 (default 8)
 *     -o <file> | --out=<file>   repeatable; .gif, .webm or .mp4
 *                           (default <html dir>/<html name>-<flow>.gif, the flow key
 *                           reduced to letters, digits, - and _)
 *     -q, --quiet   -h, --help
 *
 * Needs puppeteer-core (resolved from the current directory, then next to this
 * script, then NODE_PATH) and Chrome/Chromium, like screenshot.js. GIF needs
 * nothing else: there is a built-in encoder. WebM and MP4 need ffmpeg
 * (FFMPEG_PATH, or `ffmpeg` on PATH). GIFs use the built-in encoder unless
 * --encoder=ffmpeg is given: on the bundled diagrams its files are 15-25% smaller
 * than ffmpeg's and keep exact colours (ffmpeg dithers to 128 colours).
 *
 * Every output is encoded to a temporary file next to it and renamed into place
 * only when it is complete (and, for a GIF, under --max-mb), so a failed or
 * oversize run never touches a file already at the -o path.
 *
 * The flow is driven step by step from Node (not autoplay): 600 ms on the first
 * step, --step-ms per further step, then --hold-ms on the last. Recordings are
 * capped at 30 s (the step time shrinks first, then later steps are dropped).
 *
 * Exit codes:
 *   0  written, clean
 *   1  failed: bad options, no driver/browser/file, the diagram script did not
 *      run, a page error, unknown flow or mode, a mode-exclusive flow asked for
 *      in another mode, a diagram too old to drive (pre-1.4 runtime), WebM/MP4
 *      without ffmpeg, ffmpeg failed, or a season asked for in the fullscreen view
 *   2  written, but the diagram's integrity check (archValidate) reported warnings
 *   3  a GIF stayed over --max-mb after one retry at a lower fps; it is not
 *      written (a file already at that path is left as it was)
 *
 * As a module: require("./record.js").record(opts) resolves to
 *   { outputs:[{file,format,bytes}], frames, durationMs, warnings, notes, season, retainedMax }
 * and throws RecordError (with .exitCode) instead of exiting.
 */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { execFileSync } = require("child_process");
const { createRequire } = require("module");
const { pathToFileURL } = require("url");

class RecordError extends Error {
  constructor(message, exitCode = 1){ super(message); this.name = "RecordError"; this.exitCode = exitCode; }
}

const LIMITS = {
  width: [480, 1600], viewportW: [1140, 1920], viewportH: [600, 1400], fps: [1, 20],
  stepMs: [400, 5000], holdMs: [0, 5000], maxMb: [1, 50],
  maxDurationMs: 30000, leadMs: 600, maxFrames: 600
};
const THEMES = ["dark", "light"];
const SEASONS = ["off", "auto", "christmas", "halloween", "newyear"];
const VIEWS = ["fullscreen", "page"];
const ENCODERS = ["auto", "js", "ffmpeg"];
const FORMATS = { ".gif": "gif", ".webm": "webm", ".mp4": "mp4" };

const USAGE = `Usage: node record.js <architecture.html> [options]
  --flow=<key>  --mode=<key>  --theme=dark|light  --season=off|auto|christmas|halloween|newyear
  --season-motion  --view=fullscreen|page  --width=480-1600  --viewport=WxH
  --fps=1-20  --step-ms=400-5000  --hold-ms=0-5000  --reduced-motion
  --encoder=auto|js|ffmpeg  --max-mb=1-50  -o <file.gif|.webm|.mp4> (repeatable)  -q  -h`;

/* ─── options ─────────────────────────────────────────────────────────── */
function int(name, v, [lo, hi]){
  if(!/^\d+$/.test(String(v))) throw new RecordError(`--${name} must be a whole number (${lo}–${hi}), got "${v}"`);
  const n = Number(v);
  if(n < lo || n > hi) throw new RecordError(`--${name} must be between ${lo} and ${hi}, got ${n}`);
  return n;
}
function oneOf(name, v, list){
  if(!list.includes(v)) throw new RecordError(`--${name} must be one of ${list.join(", ")}, got "${v}"`);
  return v;
}
function formatOf(file){
  const f = FORMATS[path.extname(String(file)).toLowerCase()];
  if(!f) throw new RecordError(`output "${file}": use a .gif, .webm or .mp4 file name`);
  return f;
}

/* Validates and fills defaults; shared by the CLI and record(). */
function normalize(o){
  const r = {
    html: o.html, flow: o.flow || null, mode: o.mode || null,
    theme: o.theme === undefined ? "dark" : oneOf("theme", o.theme, THEMES),
    season: o.season === undefined ? "off" : oneOf("season", o.season, SEASONS),
    seasonMotion: !!o.seasonMotion,
    width: o.width === undefined ? 960 : int("width", o.width, LIMITS.width),
    fps: o.fps === undefined ? 12 : int("fps", o.fps, LIMITS.fps),
    stepMs: o.stepMs === undefined ? 1600 : int("step-ms", o.stepMs, LIMITS.stepMs),
    holdMs: o.holdMs === undefined ? 1200 : int("hold-ms", o.holdMs, LIMITS.holdMs),
    reducedMotion: !!o.reducedMotion,
    encoder: o.encoder === undefined ? "auto" : oneOf("encoder", o.encoder, ENCODERS),
    quiet: !!o.quiet, log: o.log
  };
  if(!r.html) throw new RecordError("missing <architecture.html>\n" + USAGE);
  r.view = o.view === undefined || o.view === null ? (r.season === "off" ? "fullscreen" : "page") : oneOf("view", o.view, VIEWS);
  /* the runtime pauses the seasonal layer in fullscreen and the diagram covers it */
  if(r.view === "fullscreen" && r.season !== "off") throw new RecordError(`--season=${r.season} is not shown in the fullscreen view (the diagram covers the page); use --view=page or leave --view out`);
  if(o.maxMb === undefined) r.maxMb = 8;
  else {
    const n = Number(o.maxMb);
    if(!/^\d+(\.\d+)?$/.test(String(o.maxMb)) || n < LIMITS.maxMb[0] || n > LIMITS.maxMb[1]) throw new RecordError(`--max-mb must be between 1 and 50, got "${o.maxMb}"`);
    r.maxMb = n;
  }
  r.viewport = null;
  if(o.viewport !== undefined && o.viewport !== null){
    let w, h;
    if(typeof o.viewport === "string"){
      const m = /^(\d+)x(\d+)$/i.exec(o.viewport);
      if(!m) throw new RecordError(`--viewport must look like 1280x800, got "${o.viewport}"`);
      [w, h] = [m[1], m[2]];
    } else ({ width: w, height: h } = o.viewport);
    r.viewport = { width: int("viewport width", w, LIMITS.viewportW), height: int("viewport height", h, LIMITS.viewportH) };
  }
  const outs = o.out === undefined || o.out === null ? [] : [].concat(o.out);
  r.out = outs.map(f=>{ f = f && typeof f === "object" ? f.file : f; return { file: path.resolve(String(f)), format: formatOf(f) }; });
  if(o.flow !== undefined && o.flow !== null && typeof o.flow !== "string") throw new RecordError("--flow must be a flow key");
  if(o.mode !== undefined && o.mode !== null && typeof o.mode !== "string") throw new RecordError("--mode must be a mode key");
  return r;
}

const FLAG_MAP = {
  flow: "flow", mode: "mode", theme: "theme", season: "season", view: "view", width: "width",
  viewport: "viewport", fps: "fps", "step-ms": "stepMs", "hold-ms": "holdMs", encoder: "encoder",
  "max-mb": "maxMb", out: "out"
};
const BOOL_FLAGS = { "season-motion": "seasonMotion", "reduced-motion": "reducedMotion", quiet: "quiet", help: "help" };

/* CLI argv (without node + script) → normalized options. Throws RecordError(1). */
function parseArgs(argv){
  const o = { out: [] };
  const pos = [];
  for(let i = 0; i < argv.length; i++){
    const a = argv[i];
    if(a === "-h" || a === "--help") return { help: true };
    if(a === "-q"){ o.quiet = true; continue; }
    if(a === "-o"){
      if(i + 1 >= argv.length || argv[i + 1].startsWith("-")) throw new RecordError("-o needs a file name");
      o.out.push(argv[++i]); continue;
    }
    if(a.startsWith("--")){
      const eq = a.indexOf("=");
      const key = eq < 0 ? a.slice(2) : a.slice(2, eq);
      if(eq < 0){
        if(BOOL_FLAGS[key]){ o[BOOL_FLAGS[key]] = true; continue; }
        if(FLAG_MAP[key]) throw new RecordError(`--${key} needs a value: --${key}=…`);
        throw new RecordError(`unknown option ${a}\n${USAGE}`);
      }
      const val = a.slice(eq + 1);
      if(!FLAG_MAP[key]) throw new RecordError(`unknown option ${a}\n${USAGE}`);
      if(key === "out") o.out.push(val);
      else if(val === "") throw new RecordError(`--${key} needs a value`);
      else o[FLAG_MAP[key]] = val;
      continue;
    }
    if(a.startsWith("-") && a !== "-") throw new RecordError(`unknown option ${a}\n${USAGE}`);
    pos.push(a);
  }
  if(pos.length !== 1) throw new RecordError((pos.length ? "expected one HTML file, got: " + pos.join(" ") : "missing <architecture.html>") + "\n" + USAGE);
  o.html = pos[0];
  return normalize(o);
}

/* ─── driver, browser, ffmpeg ─────────────────────────────────────────── */
function loadDriver(){
  try{ return createRequire(path.join(process.cwd(), "/"))("puppeteer-core"); }catch(e){}
  try{ return require("puppeteer-core"); }catch(e){}
  throw new RecordError("puppeteer-core not found (searched the current directory, this script's directory and NODE_PATH).\n" +
    "Run `npm i --no-save puppeteer-core` in the current directory, or set NODE_PATH=<dir>/node_modules.");
}

function findChrome(){
  const fromEnv = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH;
  if(fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const home = os.homedir();
  const candidates = [];
  if(process.platform === "darwin"){
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    );
  } else if(process.platform === "win32"){
    const roots = [process.env["PROGRAMFILES"], process.env["PROGRAMFILES(X86)"], process.env["LOCALAPPDATA"]].filter(Boolean);
    for(const r of roots){
      candidates.push(
        path.join(r, "Google/Chrome/Application/chrome.exe"),
        path.join(r, "Chromium/Application/chrome.exe"),
        path.join(r, "Microsoft/Edge/Application/msedge.exe"),
      );
    }
  } else {
    candidates.push("/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable", "/snap/bin/chromium");
  }
  const cacheDir = path.join(home, ".cache/puppeteer/chrome");
  if(fs.existsSync(cacheDir)){
    for(const v of fs.readdirSync(cacheDir)){
      for(const rel of ["chrome-linux64/chrome", "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
                        "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing", "chrome-win64/chrome.exe"]){
        const p = path.join(cacheDir, v, rel);
        if(fs.existsSync(p)) candidates.unshift(p);
      }
    }
  }
  return candidates.find(p=>fs.existsSync(p));
}

/* --no-sandbox only for root (containers) or an explicit PUPPETEER_NO_SANDBOX=1. */
function launchArgs(){
  const args = ["--disable-dev-shm-usage", "--font-render-hinting=none"];
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  if(isRoot || process.env.PUPPETEER_NO_SANDBOX === "1") args.push("--no-sandbox", "--disable-setuid-sandbox");
  return args;
}

/* FFMPEG_PATH when set and executable, else `ffmpeg` on PATH, else null. */
function findFfmpeg(){
  const env = process.env.FFMPEG_PATH;
  if(env){ try{ fs.accessSync(env, fs.constants.X_OK); if(fs.statSync(env).isFile()) return env; }catch(e){} }
  try{ execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 10000 }); return "ffmpeg"; }catch(e){}
  return null;
}

/* ─── PNG ─────────────────────────────────────────────────────────────── */
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const isPng = b=>Buffer.isBuffer(b) && b.length > 8 && b.subarray(0, 8).equals(PNG_SIG);

/* PNG → { width, height, data: RGBA Buffer }. 8-bit RGB / RGBA, non-interlaced only. */
function decodePng(buf){
  if(!isPng(buf)) throw new Error("decodePng: not a PNG");
  let pos = 8, width = 0, height = 0, depth = 0, ctype = 0, interlace = 0;
  const idat = [];
  while(pos + 8 <= buf.length){
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if(type === "IHDR"){
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      depth = body[8]; ctype = body[9]; interlace = body[12];
    } else if(type === "IDAT") idat.push(body);
    else if(type === "IEND") break;
    pos += 12 + len;
  }
  if(!width || !height) throw new Error("decodePng: missing IHDR");
  if(depth !== 8) throw new Error(`decodePng: unsupported bit depth ${depth} (only 8-bit PNGs)`);
  if(ctype !== 2 && ctype !== 6) throw new Error(`decodePng: unsupported colour type ${ctype} (only RGB and RGBA)`);
  if(interlace !== 0) throw new Error("decodePng: interlaced PNGs are not supported");
  const bpp = ctype === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if(raw.length < (stride + 1) * height) throw new Error("decodePng: truncated image data");
  const cur = Buffer.alloc(stride), prev = Buffer.alloc(stride);
  const out = Buffer.alloc(width * height * 4);
  for(let y = 0; y < height; y++){
    const off = y * (stride + 1) + 1;
    const f = raw[off - 1];
    /* one loop per filter type (the per-byte switch made decoding the slowest part of encoding) */
    if(f === 0) raw.copy(cur, 0, off, off + stride);
    else if(f === 1){
      for(let x = 0; x < bpp; x++) cur[x] = raw[off + x];
      for(let x = bpp; x < stride; x++) cur[x] = (raw[off + x] + cur[x - bpp]) & 255;
    } else if(f === 2){
      for(let x = 0; x < stride; x++) cur[x] = (raw[off + x] + prev[x]) & 255;
    } else if(f === 3){
      for(let x = 0; x < bpp; x++) cur[x] = (raw[off + x] + (prev[x] >> 1)) & 255;
      for(let x = bpp; x < stride; x++) cur[x] = (raw[off + x] + ((cur[x - bpp] + prev[x]) >> 1)) & 255;
    } else if(f === 4){
      for(let x = 0; x < bpp; x++) cur[x] = (raw[off + x] + prev[x]) & 255;   /* a = c = 0: the predictor is b */
      for(let x = bpp; x < stride; x++){
        const a = cur[x - bpp], b = prev[x], c = prev[x - bpp];
        const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        cur[x] = (raw[off + x] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
    } else throw new Error(`decodePng: bad filter type ${f} on row ${y}`);
    const o = y * width * 4;
    if(bpp === 4) cur.copy(out, o);
    else for(let x = 0, s = 0, d = o; x < width; x++, s += 3, d += 4){ out[d] = cur[s]; out[d + 1] = cur[s + 1]; out[d + 2] = cur[s + 2]; out[d + 3] = 255; }
    cur.copy(prev);
  }
  return { width, height, data: out };
}

const CRC_TABLE = (()=>{
  const t = new Uint32Array(256);
  for(let n = 0; n < 256; n++){ let c = n; for(let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf){ let c = 0xffffffff; for(let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function pngChunk(type, body){
  const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
  const tb = Buffer.concat([Buffer.from(type, "latin1"), body]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(tb));
  return Buffer.concat([len, tb, crc]);
}
/* RGBA → PNG (filter 0); used for frames handed to ffmpeg after a resize. */
function encodePng(rgba, width, height){
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for(let y = 0; y < height; y++) rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw, { level: 3 })), pngChunk("IEND", Buffer.alloc(0))]);
}

/* ─── resize: area average (box filter), separable ────────────────────── */
function spans(src, dst){
  const scale = src / dst, out = [];
  for(let d = 0; d < dst; d++){
    const a = d * scale, b = (d + 1) * scale, idx = [], w = [];
    for(let s = Math.floor(a); s < Math.min(src, Math.ceil(b)); s++){
      const cover = Math.min(b, s + 1) - Math.max(a, s);
      if(cover > 1e-9){ idx.push(s); w.push(cover / scale); }
    }
    out.push({ idx, w });
  }
  return out;
}
/* RGBA (sw×sh) → RGBA (dw×dh) Buffer; each output pixel is the area-weighted mean of what it covers. */
function downscale(rgba, sw, sh, dw, dh){
  if(sw === dw && sh === dh) return Buffer.from(rgba);
  const hs = spans(sw, dw), vs = spans(sh, dh);
  const tmp = new Float32Array(dw * sh * 4);
  for(let y = 0; y < sh; y++){
    for(let x = 0; x < dw; x++){
      const { idx, w } = hs[x];
      let r = 0, g = 0, b = 0, a = 0;
      for(let k = 0; k < idx.length; k++){ const s = (y * sw + idx[k]) * 4, q = w[k]; r += rgba[s] * q; g += rgba[s + 1] * q; b += rgba[s + 2] * q; a += rgba[s + 3] * q; }
      const d = (y * dw + x) * 4; tmp[d] = r; tmp[d + 1] = g; tmp[d + 2] = b; tmp[d + 3] = a;
    }
  }
  const out = Buffer.alloc(dw * dh * 4);
  for(let y = 0; y < dh; y++){
    const { idx, w } = vs[y];
    for(let x = 0; x < dw; x++){
      let r = 0, g = 0, b = 0, a = 0;
      for(let k = 0; k < idx.length; k++){ const s = (idx[k] * dw + x) * 4, q = w[k]; r += tmp[s] * q; g += tmp[s + 1] * q; b += tmp[s + 2] * q; a += tmp[s + 3] * q; }
      const d = (y * dw + x) * 4;
      out[d] = Math.min(255, Math.round(r)); out[d + 1] = Math.min(255, Math.round(g)); out[d + 2] = Math.min(255, Math.round(b)); out[d + 3] = Math.min(255, Math.round(a));
    }
  }
  return out;
}

/* Frame buffer (PNG or raw RGBA of width×height) → RGBA at exactly width×height. */
function frameRgba(buf, width, height){
  if(isPng(buf)){
    const img = decodePng(buf);
    return img.width === width && img.height === height ? img.data : downscale(img.data, img.width, img.height, width, height);
  }
  if(buf && buf.length === width * height * 4) return buf;
  throw new Error(`frame is neither a PNG nor ${width}x${height} RGBA`);
}

/* ─── timeline ────────────────────────────────────────────────────────── */
/* frames: [{ts, buf}] in time order (ts in ms). Ticks every 1000/fps ms from the
   first timestamp up to endTs; each tick shows the latest frame at or before it.
   Runs of the same frame merge into { buf, ms }; the last entry runs to endTs. */
function resample(frames, fps, endTs){
  if(!frames.length) return [];
  const I = 1000 / fps, t0 = frames[0].ts;
  const end = Math.max(endTs === undefined ? frames[frames.length - 1].ts : endTs, t0);
  const out = [];
  let j = 0;
  for(let k = 0; ; k++){
    const t = t0 + k * I;
    if(k > 0 && t >= end - 1e-6) break;
    while(j + 1 < frames.length && frames[j + 1].ts <= t + 1e-6) j++;
    const f = frames[j];
    if(out.length && out[out.length - 1].buf === f.buf) continue;
    out.push({ buf: f.buf, start: t - t0 });
  }
  const total = end - t0;
  for(let i = 0; i < out.length; i++){
    out[i].ms = (i + 1 < out.length ? out[i + 1].start : total) - out[i].start;
    if(out.length === 1 && out[i].ms <= 0) out[i].ms = I;
    delete out[i].start;
  }
  return out;
}

/* ─── GIF encoder ─────────────────────────────────────────────────────── */
const TRANSPARENT = 255;

function medianCut(count, sums, maxColors){
  const bins = [];
  for(let i = 0; i < count.length; i++) if(count[i]) bins.push(i);
  const ch = (bin, c)=>c === 0 ? bin >> 10 : c === 1 ? (bin >> 5) & 31 : bin & 31;
  const makeBox = list=>{
    const lo = [31, 31, 31], hi = [0, 0, 0]; let n = 0;
    for(const b of list){ n += count[b]; for(let c = 0; c < 3; c++){ const v = ch(b, c); if(v < lo[c]) lo[c] = v; if(v > hi[c]) hi[c] = v; } }
    return { list, n, lo, hi };
  };
  const boxes = [makeBox(bins)];
  while(boxes.length < maxColors){
    let best = -1, score = -1;
    for(let i = 0; i < boxes.length; i++){
      const b = boxes[i];
      if(b.list.length < 2) continue;
      const range = Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]);
      const s = range * Math.sqrt(b.n);
      if(s > score){ score = s; best = i; }
    }
    if(best < 0) break;
    const b = boxes[best];
    const r = [0, 1, 2].map(c=>b.hi[c] - b.lo[c]);
    const c = r[0] >= r[1] && r[0] >= r[2] ? 0 : r[1] >= r[2] ? 1 : 2;
    const sorted = b.list.slice().sort((x, y)=>ch(x, c) - ch(y, c));
    let acc = 0, cut = 1;
    for(let i = 0; i < sorted.length - 1; i++){ acc += count[sorted[i]]; if(acc >= b.n / 2){ cut = i + 1; break; } cut = i + 1; }
    boxes.splice(best, 1, makeBox(sorted.slice(0, cut)), makeBox(sorted.slice(cut)));
  }
  return boxes.map(b=>{
    let r = 0, g = 0, bl = 0, n = 0;
    for(const bin of b.list){ r += sums[bin * 3]; g += sums[bin * 3 + 1]; bl += sums[bin * 3 + 2]; n += count[bin]; }
    return [Math.round(r / n), Math.round(g / n), Math.round(bl / n)];
  });
}

/* GIF LZW (min code size 8, variable width, clear at 4096), packed in sub-blocks. */
const LZW_CODES = new Int16Array(4096 * 256);
const LZW_STAMP = new Uint32Array(4096 * 256);
let lzwGen = 0;
function lzwEncode(px){
  const CLEAR = 256, EOI = 257;
  const bytes = [];
  let acc = 0, nbits = 0, size = 9, next = 258;
  const emit = code=>{ acc |= code << nbits; nbits += size; while(nbits >= 8){ bytes.push(acc & 255); acc >>>= 8; nbits -= 8; } };
  const reset = ()=>{ lzwGen = (lzwGen + 1) >>> 0; if(lzwGen === 0){ LZW_STAMP.fill(0); lzwGen = 1; } next = 258; };
  reset();
  emit(CLEAR);
  let prefix = px[0];
  for(let i = 1; i < px.length; i++){
    const k = px[i], key = (prefix << 8) | k;
    if(LZW_STAMP[key] === lzwGen){ prefix = LZW_CODES[key]; continue; }
    emit(prefix);
    if(next === 4096){ emit(CLEAR); reset(); size = 9; }
    else { if(next >= (1 << size)) size++; LZW_CODES[key] = next++; LZW_STAMP[key] = lzwGen; }
    prefix = k;
  }
  emit(prefix);
  emit(EOI);
  if(nbits > 0) bytes.push(acc & 255);
  const out = [8];
  for(let i = 0; i < bytes.length; i += 255){
    const n = Math.min(255, bytes.length - i);
    out.push(n);
    for(let j = 0; j < n; j++) out.push(bytes[i + j]);
  }
  out.push(0);
  return Buffer.from(out);
}

const u16 = n=>[n & 255, (n >> 8) & 255];

/* Decodes each distinct frame buffer once: builds the global palette (exact when
   ≤ 255 colours, median cut otherwise) and keeps every frame's palette indices,
   deflated, so encodeGif() never decodes a PNG again. One prep serves every
   encode of the same frames (a lower-fps retry picks a subset of them).
   Returns { width, height, palette, exact, indices(buf) → Uint8Array }. */
function prepareGif(bufs, width, height){
  const N = width * height;
  const exact = new Map();
  let overflow = false;
  const count = new Uint32Array(32768), sums = new Float64Array(32768 * 3);
  const store = new Map();   /* buf → { ex: deflated exact indices (until overflow), bins: deflated 15-bit bins } */
  const exIdx = new Uint8Array(N), bins = new Uint16Array(N);
  const pack = a=>zlib.deflateSync(Buffer.from(a.buffer, a.byteOffset, a.byteLength), { level: 1 });
  for(const buf of bufs){
    if(store.has(buf)) continue;
    const px = frameRgba(buf, width, height);
    let last = -1, lastIdx = 0, lastBin = 0;
    for(let i = 0, p = 0; i < N; i++, p += 4){
      const r = px[p], g = px[p + 1], b = px[p + 2];
      const key = (r << 16) | (g << 8) | b;
      if(key !== last){
        last = key;
        lastBin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        if(!overflow){
          let e = exact.get(key);
          if(e === undefined){ if(exact.size >= 255) overflow = true; else { e = exact.size; exact.set(key, e); } }
          lastIdx = e;
        }
      }
      count[lastBin]++; sums[lastBin * 3] += r; sums[lastBin * 3 + 1] += g; sums[lastBin * 3 + 2] += b;
      bins[i] = lastBin;
      if(!overflow) exIdx[i] = lastIdx;
    }
    store.set(buf, { ex: overflow ? null : pack(exIdx), bins: pack(bins) });
  }
  if(overflow) for(const e of store.values()) e.ex = null;
  let palette, indices;
  if(!overflow){
    palette = [...exact.keys()].map(k=>[k >> 16, (k >> 8) & 255, k & 255]);
    for(const e of store.values()) e.bins = null;
    indices = buf=>{ const e = store.get(buf); if(!e) throw new Error("prepareGif: frame not prepared"); return new Uint8Array(zlib.inflateSync(e.ex)); };
  } else {
    palette = medianCut(count, sums, 255);
    const cache = new Int16Array(32768).fill(-1);
    const nearest = bin=>{
      const n = count[bin] || 1;
      const cr = sums[bin * 3] / n, cg = sums[bin * 3 + 1] / n, cb = sums[bin * 3 + 2] / n;
      let best = 0, bd = Infinity;
      for(let i = 0; i < palette.length; i++){
        const dr = palette[i][0] - cr, dg = palette[i][1] - cg, db = palette[i][2] - cb, d = dr * dr + dg * dg + db * db;
        if(d < bd){ bd = d; best = i; }
      }
      return best;
    };
    indices = buf=>{
      const e = store.get(buf);
      if(!e) throw new Error("prepareGif: frame not prepared");
      const raw = zlib.inflateSync(e.bins), b16 = new Uint16Array(raw.buffer, raw.byteOffset, N), idx = new Uint8Array(N);
      for(let i = 0; i < N; i++){ const bin = b16[i]; let v = cache[bin]; if(v < 0) v = cache[bin] = nearest(bin); idx[i] = v; }
      return idx;
    };
  }
  return { width, height, palette, exact: !overflow, indices };
}

/* frames: [{buf, ms}] where buf is a PNG or width×height RGBA Buffer.
   Returns { buffer, frames, colors, exact }. Global palette (exact when ≤ 255
   colours, median cut otherwise), delta sub-rectangles with a transparent index,
   identical frames merged, delays from the cumulative timeline. Pass prep (from
   prepareGif over these frames or a superset) to reuse decoded frames. */
function encodeGif(frames, { width, height, prep } = {}){
  if(!frames || !frames.length) throw new Error("encodeGif: no frames");
  if(prep){ width = prep.width; height = prep.height; }
  if(!width || !height){
    if(isPng(frames[0].buf)){ const d = decodePng(frames[0].buf); width = d.width; height = d.height; }
    else throw new Error("encodeGif: width and height are required for RGBA frames");
  }
  if(!prep) prep = prepareGif(frames.map(f=>f.buf), width, height);
  const palette = prep.palette;
  const head = [...Buffer.from("GIF89a", "latin1"), ...u16(width), ...u16(height), 0xf7, 0, 0];
  const pal = Buffer.alloc(256 * 3);
  palette.forEach(([r, g, b], i)=>{ pal[i * 3] = r; pal[i * 3 + 1] = g; pal[i * 3 + 2] = b; });
  const parts = [Buffer.from(head), pal,
    Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0", "latin1"), 0x03, 0x01, 0, 0, 0])];

  /* pass 2: index buffers, merge identical frames, delta rectangles */
  let prev = null, pending = null, written = 0;
  let tStart = 0, t = 0;
  const flush = endT=>{
    if(!pending) return;
    const delay = Math.max(2, Math.round(endT / 10) - Math.round(tStart / 10));
    const gce = Buffer.from([0x21, 0xf9, 0x04, pending.transparent ? 0x05 : 0x04, ...u16(delay), TRANSPARENT, 0]);
    const desc = Buffer.from([0x2c, ...u16(pending.x), ...u16(pending.y), ...u16(pending.w), ...u16(pending.h), 0]);
    parts.push(gce, desc, pending.data);
    written++;
    pending = null;
  };
  let prevBuf = null;
  for(const f of frames){
    if(prev && f.buf === prevBuf){ t += Math.max(0, Number(f.ms) || 0); continue; }   /* same buffer: extend */
    const idx = prep.indices(f.buf);
    prevBuf = f.buf;
    const ms = Math.max(0, Number(f.ms) || 0);
    if(!prev){
      pending = { x: 0, y: 0, w: width, h: height, transparent: false, data: lzwEncode(idx) };
      prev = idx; tStart = 0; t = ms;
      continue;
    }
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for(let y = 0; y < height; y++){
      const row = y * width;
      for(let x = 0; x < width; x++){
        if(idx[row + x] !== prev[row + x]){ if(x < x0) x0 = x; if(x > x1) x1 = x; if(y < y0) y0 = y; y1 = y; }
      }
    }
    if(x1 < 0){ t += ms; continue; }                    /* identical: extend the pending frame */
    flush(t);
    tStart = t;
    const w = x1 - x0 + 1, h = y1 - y0 + 1, sub = new Uint8Array(w * h);
    for(let y = 0; y < h; y++){
      for(let x = 0; x < w; x++){
        const s = (y0 + y) * width + x0 + x;
        sub[y * w + x] = idx[s] === prev[s] ? TRANSPARENT : idx[s];
      }
    }
    pending = { x: x0, y: y0, w, h, transparent: true, data: lzwEncode(sub) };
    prev = idx; t += ms;
  }
  flush(t);
  parts.push(Buffer.from([0x3b]));
  return { buffer: Buffer.concat(parts), frames: written, colors: palette.length, exact: prep.exact };
}

/* ─── ffmpeg ──────────────────────────────────────────────────────────── */
/* Writes the timeline onto the fps grid (held frames duplicated) and runs ffmpeg. */
function encodeFfmpeg(ffmpeg, timeline, { width, height, fps, format, file }){
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arch-record-"));
  try{
    const I = 1000 / fps;
    let n = 0, t = 0;
    for(const e of timeline){
      const until = Math.round((t + e.ms) / I);
      const copies = Math.max(n === 0 ? 1 : 0, until - n);
      if(copies > 0){
        let png = e.buf;
        if(!isPng(png) || (()=>{ const d = png.readUInt32BE(16), h = png.readUInt32BE(20); return d !== width || h !== height; })()) png = encodePng(frameRgba(e.buf, width, height), width, height);
        for(let c = 0; c < copies; c++) fs.writeFileSync(path.join(dir, String(n++).padStart(5, "0") + ".png"), png);
      }
      t += e.ms;
    }
    const input = ["-y", "-loglevel", "error", "-framerate", String(fps), "-i", path.join(dir, "%05d.png")];
    const even = "scale=trunc(iw/2)*2:trunc(ih/2)*2";
    let args;
    if(format === "gif") args = [...input, "-filter_complex", "split[a][b];[a]palettegen=stats_mode=diff:max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle", "-loop", "0", file];
    else if(format === "webm") args = [...input, "-vf", even, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-pix_fmt", "yuv420p", file];
    else args = [...input, "-vf", even, "-c:v", "libx264", "-crf", "23", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file];
    try{ execFileSync(ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"], maxBuffer: 16 << 20 }); }
    catch(e){
      const err = e.stderr ? String(e.stderr).trim().split("\n").slice(-3).join("\n") : e.message;
      throw new RecordError(`ffmpeg failed writing ${path.basename(file)}: ${err}`);
    }
    return n;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/* ─── recording ───────────────────────────────────────────────────────── */
/* <html dir>/<html name>-<flow>.gif. Flow keys are any object key, so the key is
   reduced to a safe file-name part: no folders, no ".." and nothing Windows rejects. */
function defaultOut(abs, flow){
  const dir = path.dirname(abs);
  const safe = String(flow).replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "flow";
  const file = path.join(dir, `${path.basename(abs, path.extname(abs))}-${safe}.gif`);
  if(path.dirname(file) !== dir) throw new RecordError(`cannot build an output name from flow "${flow}"; pass -o`);
  return file;
}

const sleep = ms=>new Promise(r=>setTimeout(r, ms));
const SCRIPT_DID_NOT_RUN = "The diagram script did not run (window.archValidate is missing). Check for an unescaped </script>,\n" +
  "  a `<!--` followed by `<script` inside a JS string (write `<\\!--`), or a syntax error.";

async function record(input){
  const o = normalize(input || {});
  const log = o.quiet ? ()=>{} : (o.log || console.log);
  const abs = path.resolve(o.html);
  if(!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new RecordError(`File not found: ${abs}`);
  const needsVideo = o.out.some(x=>x.format !== "gif");
  const needsGifFfmpeg = o.encoder === "ffmpeg";
  const ffmpeg = (needsVideo || needsGifFfmpeg) ? findFfmpeg() : null;
  if(needsVideo && !ffmpeg) throw new RecordError("WebM and MP4 output needs ffmpeg (set FFMPEG_PATH or put ffmpeg on PATH); GIF works without it.");
  if(needsGifFfmpeg && !ffmpeg) throw new RecordError("--encoder=ffmpeg needs ffmpeg (set FFMPEG_PATH or put ffmpeg on PATH); use --encoder=js or auto.");
  const puppeteer = loadDriver();
  const chrome = findChrome();
  if(!chrome) throw new RecordError("No Chrome/Chromium found. Install one or set PUPPETEER_EXECUTABLE_PATH.");

  const notes = [];
  const note = m=>{ notes.push(m); };
  const pageErrors = [];
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: launchArgs(), defaultViewport: null });
  try{
    const ctx = browser.createBrowserContext ? await browser.createBrowserContext() : await browser.createIncognitoBrowserContext();
    const page = await ctx.newPage();
    page.on("pageerror", e=>pageErrors.push(e && e.message ? e.message : String(e)));
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: o.theme },
      { name: "prefers-reduced-motion", value: o.reducedMotion ? "reduce" : "no-preference" }
    ]);
    await page.evaluateOnNewDocument(theme=>{ try{ localStorage.setItem("arch-theme", theme); }catch(e){} }, o.theme);
    let W = o.viewport ? o.viewport.width : 1280, H = o.viewport ? o.viewport.height : 800;
    /* capture at an integer DSF (1, or 2 when the output is wider than the viewport) and scale down */
    const dsf = o.width > W ? 2 : 1;
    /* The screencast is bounded by the emulated *screen*, which page.setViewport leaves at
       the headless default (800x600): override the screen size too, or frames come out cropped. */
    const emu = page.createCDPSession ? await page.createCDPSession() : await page.target().createCDPSession();
    const setView = async (w, h)=>{
      await emu.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dsf, mobile: false, screenWidth: w, screenHeight: h });
    };
    await setView(W, H);

    const hash = new URLSearchParams();
    if(o.flow) hash.set("flow", o.flow);
    if(o.mode) hash.set("mode", o.mode);
    hash.set("step", "1");
    hash.set("season", o.season);
    await page.goto(pathToFileURL(abs).href + "#" + hash.toString(), { waitUntil: "load" });
    try{
      await page.waitForFunction(()=>typeof window.archValidate === "function" && document.querySelector("#wires .wire"), { timeout: 8000 });
    }catch(e){
      const st = await page.evaluate(()=>({ v: typeof window.archValidate === "function", w: !!document.querySelector("#wires .wire") })).catch(()=>({ v: false, w: false }));
      if(!st.v && !st.w) throw new RecordError(SCRIPT_DID_NOT_RUN + (pageErrors.length ? "\n  ✗ " + pageErrors.join("\n  ✗ ") : ""));
      if(!st.v) note("no window.archValidate (template older than v1.4.0) — integrity check skipped");
    }
    await page.evaluate(()=>Promise.race([document.fonts ? document.fonts.ready : null, new Promise(r=>setTimeout(r, 3000))])).catch(()=>{});
    if(pageErrors.length) throw new RecordError("JavaScript errors on the page:\n  ✗ " + pageErrors.join("\n  ✗ "));
    const warnings = await page.evaluate(()=>typeof window.archValidate === "function" ? window.archValidate() : []);

    /* the request against what the diagram has */
    /* no eval here: the diagram's CSP forbids it, so every name is probed with typeof */
    const meta = await page.evaluate(()=>{
      const fl = typeof flows !== "undefined" && flows ? flows : {};
      const order = typeof FLOW_ORDER !== "undefined" ? FLOW_ORDER.slice() : [...document.querySelectorAll(".flowtab")].map(b=>b.dataset.flow);
      const st = typeof state !== "undefined" && state ? state : {};
      return {
        flows: order, modes: typeof MODES !== "undefined" ? MODES.slice() : [], mode: st.mode, flow: st.flow,
        onlyMode: Object.fromEntries(Object.keys(fl).map(k=>[k, fl[k] && fl[k].onlyMode || null])),
        api: typeof firstPlayable === "function" && typeof nextPlayable === "function" && typeof applyStep === "function" && typeof state !== "undefined",
        pickMode: typeof pickMode === "function", pickFlow: typeof pickFlow === "function",
        fullscreen: typeof toggleFullscreen === "function", season: typeof window.archSeason === "function"
      };
    });
    if(!meta.api) throw new RecordError("diagram too old to record (needs v1.4+ runtime)");
    if(o.mode && !meta.modes.includes(o.mode)) throw new RecordError(`unknown mode "${o.mode}" (${meta.modes.length ? "modes: " + meta.modes.join(", ") : "this diagram has no modes"})`);
    /* no --flow: the flow the page resolved from the hash when it plays in the target
       mode, else the first tab that does; only an explicit --flow can hit the onlyMode error */
    const playsIn = f=>!o.mode || !meta.onlyMode[f] || meta.onlyMode[f] === o.mode;
    const flow = o.flow || (meta.flow && meta.flows.includes(meta.flow) && playsIn(meta.flow) ? meta.flow : meta.flows.find(playsIn) || meta.flows[0]);
    if(!flow || !meta.flows.includes(flow)) throw new RecordError(`unknown flow "${o.flow}" (flows: ${meta.flows.join(", ") || "none"})`);
    const only = meta.onlyMode[flow];
    if(o.mode && only && only !== o.mode) throw new RecordError(`flow ${flow} only plays in mode ${only}`);
    const mode = o.mode || (only && meta.modes.includes(only) ? only : meta.mode);
    /* pre-1.6.0 diagrams ignore the hash: switch with the same calls as the MCP viewer */
    if(meta.modes.length && meta.mode !== mode && meta.pickMode) await page.evaluate(m=>pickMode(m), mode);
    const now = await page.evaluate(()=>({ flow: state.flow }));
    if(now.flow !== flow && meta.pickFlow) await page.evaluate(f=>pickFlow(f), flow);
    const fin = await page.evaluate(()=>({ flow: state.flow, mode: state.mode }));
    if(fin.flow !== flow || (meta.modes.length && fin.mode !== mode)) throw new RecordError(`could not switch the diagram to flow ${flow}${meta.modes.length ? " in mode " + mode : ""}`);

    /* seasonal theme */
    let seasonActive = "off";
    if(!meta.season){
      if(o.season !== "off") note("pre-1.8.0 diagram: no seasonal themes");
    } else {
      const s = await page.evaluate(motion=>window.archSeason(motion ? undefined : { motion: false }), o.seasonMotion);
      seasonActive = (s && s.active) || "off";
      if(o.season === "auto" && seasonActive === "off") note("--season=auto: no season today, so nothing seasonal is shown");
    }
    if(o.seasonMotion && seasonActive === "off") note("--season-motion has no effect without a season");
    else if(o.seasonMotion && o.reducedMotion) note("--season-motion has no effect with --reduced-motion (the decorations stay still)");

    /* view */
    let view = o.view;
    if(view === "fullscreen"){
      /* layout fullscreen only: native fullscreen would resize the headless "screen" to 800x600 and crop the screencast */
      if(meta.fullscreen) await page.evaluate(()=>{
        try{ Object.defineProperty(document.documentElement, "requestFullscreen", { value: ()=>Promise.resolve(), configurable: true }); }catch(e){}
        toggleFullscreen(true);
      });
      else { note("no fullscreen view in this diagram — recording the page view"); view = "page"; }
    }
    if(view === "page" && !o.viewport){
      const bottom = await page.evaluate(()=>{ const m = document.querySelector("main") || document.body; return Math.ceil(m.getBoundingClientRect().bottom + window.scrollY); });
      H = Math.max(LIMITS.viewportH[0], Math.min(LIMITS.viewportH[1], bottom + 24));
      await setView(W, H);
    }
    const steps = await page.evaluate(()=>{
      if(typeof setPlaying === "function") setPlaying(false);
      if(document.activeElement && document.activeElement.blur) document.activeElement.blur();
      window.scrollTo(0, 0);
      const s = []; let i = nextPlayable(-1, +1);
      while(i >= 0){ s.push(i); i = nextPlayable(i, +1); }
      return s;
    });
    if(!steps.length) throw new RecordError(`flow ${flow} has no playable steps in mode ${mode}`);
    await sleep(400);

    /* 30 s cap: shrink the step time, then drop later steps */
    let stepMs = o.stepMs, n = steps.length;
    const budget = LIMITS.maxDurationMs - LIMITS.leadMs - o.holdMs;
    if(n > 1 && (n - 1) * stepMs > budget){
      stepMs = Math.max(LIMITS.stepMs[0], Math.floor(budget / (n - 1)));
      if((n - 1) * stepMs > budget){
        n = Math.floor(budget / stepMs) + 1;
        note(`flow has ${steps.length} steps — recorded the first ${n} to stay within 30 s`);
      } else note(`step time shortened to ${stepMs} ms to stay within 30 s`);
    }
    const totalMs = LIMITS.leadMs + (n - 1) * stepMs + o.holdMs;
    let fps = o.fps;
    if(Math.ceil(totalMs / (1000 / fps)) + 1 > LIMITS.maxFrames){ fps = Math.max(1, Math.floor(LIMITS.maxFrames * 1000 / totalMs) - 1); note(`fps lowered to ${fps} to stay within ${LIMITS.maxFrames} frames`); }

    const outW = o.width, outH = Math.round(H * o.width / W);
    const I = 1000 / fps;
    /* capture: frames are bucketed per tick as they arrive (only the latest per tick is kept).
       Timestamps stay on the capture clock (Chrome's frame time; Date.now() for screenshots).
       skew = max(frame time − receive time) estimates capture clock − Date clock (the
       smallest delivery lag wins), so the start of play (t0, Date clock) maps onto frames. */
    const kept = [];
    let retainedMax = 0, frameCount = 0, lastAbs = -Infinity, skew = -Infinity, base = null;
    const keep = (buf, tsAbs, recv, lagged)=>{
      tsAbs = Math.max(lastAbs, tsAbs);
      lastAbs = tsAbs; frameCount++;
      skew = lagged ? Math.max(skew, tsAbs - recv) : 0;
      /* before play starts every frame shares one bucket: only the latest is kept */
      const bucket = base === null ? -1 : Math.max(-1, Math.ceil((tsAbs - base) / I - 1e-9));
      const tail = kept[kept.length - 1];
      if(tail && tail.bucket === bucket){ tail.buf = buf; tail.abs = tsAbs; }
      else kept.push({ abs: tsAbs, buf, bucket });
      if(kept.length > retainedMax) retainedMax = kept.length;
    };
    const cdp = emu;   /* same session as the metrics override, or the screencast ignores it */
    let screencasting = true;
    cdp.on("Page.screencastFrame", ev=>{
      const recv = Date.now();
      cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId }).catch(()=>{});
      if(!screencasting) return;
      const ts = ev.metadata && typeof ev.metadata.timestamp === "number" ? ev.metadata.timestamp * 1000 : recv;
      keep(Buffer.from(ev.data, "base64"), ts, recv, true);
    });
    await page.evaluate(()=>{
      const d = document.createElement("div");
      d.id = "__recPing";
      d.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;z-index:2147483647;opacity:0;background:#000";
      document.body.appendChild(d);
    });
    await cdp.send("Page.startScreencast", { format: "png", maxWidth: outW, maxHeight: outH, everyNthFrame: 1 });
    const ping = ()=>page.evaluate(()=>new Promise(r=>{
      const d = document.getElementById("__recPing");
      if(!d) return r();
      d.style.opacity = d.style.opacity === "0.004" ? "0.003" : "0.004";
      requestAnimationFrame(()=>requestAnimationFrame(r));
    })).catch(()=>{});
    const waitStart = Date.now();
    await ping();
    while(frameCount === 0 && Date.now() - waitStart < 1000){ await sleep(50); if(frameCount === 0) await ping(); }
    let shooter = null, shooting = false;
    if(frameCount === 0){
      screencasting = false;
      await cdp.send("Page.stopScreencast").catch(()=>{});
      note("screencast sent no frames — fell back to screenshots");
      shooting = true;
      shooter = (async ()=>{
        while(shooting){
          const t = Date.now();
          const buf = await page.screenshot({ type: "png" }).catch(()=>null);
          if(buf) keep(Buffer.from(buf), t, Date.now(), false);
          await sleep(Math.max(0, I / 2 - (Date.now() - t)));
        }
      })();
      const w0 = Date.now();
      while(frameCount === 0 && Date.now() - w0 < 3000) await sleep(20);
    }

    /* play, driven from Node. The page stamps when each step was applied (Date clock);
       on a slow host a step can land late, so the timeline below is retimed per segment. */
    const show = i=>page.evaluate(s=>{ state.step = s; applyStep(); return Date.now(); }, steps[i]);
    /* deadlines, not chained sleeps: a slow evaluate round trip must not stretch the recording */
    const t0 = Date.now();
    base = t0 + skew;   /* provisional (bucketing only); refined from every frame at the end */
    const until = ms=>sleep(Math.max(0, t0 + ms - Date.now()));
    const marks = [t0];
    await show(0);
    for(let i = 1; i < n; i++){ await until(LIMITS.leadMs + (i - 1) * stepMs); marks.push(await show(i)); }
    await until(totalMs);
    /* the last step is held for at least --hold-ms of real time, even if it landed late */
    if(n > 1) await sleep(Math.max(0, marks[n - 1] + o.holdMs - Date.now()));
    const stopAt = Date.now();
    if(shooter){ shooting = false; await shooter; }
    else {
      screencasting = false;
      await cdp.send("Page.stopScreencast").catch(()=>{});
    }
    if(pageErrors.length) throw new RecordError("JavaScript errors on the page during recording:\n  ✗ " + pageErrors.join("\n  ✗ "));
    if(!kept.length) throw new RecordError("no frames were captured");
    /* the timeline starts at show(0) and ends at totalMs: the last frame before t0 opens it
       (the page already showed step 1). Real segment k (between the moments step k and k+1
       were applied, on the capture clock) maps linearly onto its nominal slot, so each step
       lasts exactly its time in the GIF however late the host applied it. */
    const real = marks.map(m=>m + skew).concat(stopAt + skew);
    const nom = [0];
    for(let i = 1; i < n; i++) nom.push(LIMITS.leadMs + (i - 1) * stepMs);
    nom.push(totalMs);
    for(let i = 1; i < real.length; i++) real[i] = Math.max(real[i], real[i - 1] + 1);
    const retime = abs=>{
      if(abs <= real[0]) return 0;
      for(let k = 0; k < real.length - 1; k++){
        if(abs < real[k + 1]) return nom[k] + (abs - real[k]) * (nom[k + 1] - nom[k]) / (real[k + 1] - real[k]);
      }
      return totalMs;
    };
    const start = real[0], endTs = totalMs;
    let first = 0;
    for(let i = 0; i < kept.length; i++) if(kept[i].abs <= start) first = i;
    kept.splice(0, first);
    kept.forEach((k, i)=>{ k.ts = i === 0 ? 0 : Math.min(endTs, Math.max(0, retime(k.abs))); });
    await browser.close().catch(()=>{});

    /* encode */
    const outs = o.out.length ? o.out : [{ file: defaultOut(abs, flow), format: "gif" }];
    const outputs = [];
    let oversize = null, gifFrames = 0;
    /* encode into a temporary file in the destination folder (same extension, so
       ffmpeg picks the format); it is renamed over dest.file only once it is final */
    let prep = null;   /* frames are decoded once, for every GIF output and the retry */
    const encodeTo = (dest, f, tmp)=>{
      const timeline = resample(kept, f, endTs);
      if(dest.format === "gif" && o.encoder !== "ffmpeg"){
        if(!prep) prep = prepareGif(kept.map(k=>k.buf), outW, outH);
        const g = encodeGif(timeline, { prep });
        fs.writeFileSync(tmp, g.buffer);
        return { frames: g.frames, encoder: "js" };
      }
      const nf = encodeFfmpeg(ffmpeg, timeline, { width: outW, height: outH, fps: f, format: dest.format, file: tmp });
      return { frames: nf, encoder: "ffmpeg" };
    };
    for(const dest of outs){
      fs.mkdirSync(path.dirname(dest.file), { recursive: true });
      const ext = path.extname(dest.file) || "." + dest.format;
      const tmp = path.join(path.dirname(dest.file), `.${path.basename(dest.file, ext)}.tmp-${process.pid}${ext}`);
      let r, bytes;
      try{
        r = encodeTo(dest, fps, tmp);
        bytes = fs.statSync(tmp).size;
        const cap = o.maxMb * 1048576;
        if(dest.format === "gif" && bytes > cap){
          const f2 = Math.max(1, Math.round(fps * 2 / 3));
          note(`${path.basename(dest.file)} was ${(bytes / 1048576).toFixed(1)} MB — re-encoded at ${f2} fps`);
          r = encodeTo(dest, f2, tmp);
          bytes = fs.statSync(tmp).size;
          if(bytes > cap){
            oversize = `${dest.file} would be ${(bytes / 1048576).toFixed(2)} MB, over --max-mb=${o.maxMb} — not written. Try a lower --fps, --width or --step-ms.`;
            continue;
          }
        }
        fs.renameSync(tmp, dest.file);
      } finally { fs.rmSync(tmp, { force: true }); }
      if(dest.format === "gif") gifFrames = Math.max(gifFrames, r.frames);
      outputs.push({ file: dest.file, format: dest.format, bytes, encoder: r.encoder, frames: r.frames, width: outW, height: outH });
      log(`${dest.file}  ${outW}x${outH}  ${r.frames} frames  ${(endTs / 1000).toFixed(1)} s  ${(bytes / 1048576).toFixed(2)} MB  ${r.encoder}`);
    }
    log(`season: ${seasonActive}`);
    notes.forEach(m=>log(`note: ${m}`));
    if(warnings.length){
      log(`Diagram integrity warnings (${warnings.length}):`);
      warnings.forEach(w=>log(`  ! ${w}`));
    }
    const result = { outputs, frames: gifFrames || (outputs[0] && outputs[0].frames) || 0, durationMs: Math.round(endTs), warnings, notes, season: seasonActive, retainedMax, steps: n, stepMs, fps };
    if(oversize){ const e = new RecordError(oversize, 3); e.result = result; throw e; }
    return result;
  } finally {
    await browser.close().catch(()=>{});
  }
}

module.exports = { record, parseArgs, defaultOut, encodeGif, prepareGif, decodePng, encodePng, resample, downscale, LIMITS, RecordError };

/* ─── CLI ─────────────────────────────────────────────────────────────── */
if(require.main === module){
  (async ()=>{
    let opts;
    try{ opts = parseArgs(process.argv.slice(2)); }
    catch(e){ console.error(e.message); process.exitCode = 1; return; }
    if(opts.help){ console.log(USAGE); return; }
    try{
      const r = await record(opts);
      process.exitCode = r.warnings.length ? 2 : 0;
    }catch(e){
      if(e instanceof RecordError){ console.error(`✗ ${e.message}`); process.exitCode = e.exitCode; }
      else { console.error("Recording failed:", e); process.exitCode = 1; }
    }
  })();
}
