#!/usr/bin/env node
/* Regenerates the GitHub Pages assets from docs/gallery/*.html:
     docs/gallery/<name>.png   card thumbnail for docs/index.html
     docs/demo.gif             README demo: a scripted click-through of one diagram
   Needs puppeteer-core + Chrome (as tests/README.md) and ffmpeg for the GIF.
     NODE_PATH=/tmp/pptr/node_modules node scripts/gallery-assets.js [--demo=name] [--no-gif]
   Not run by CI: the outputs are committed. */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { pathToFileURL } = require("url");

const ROOT = path.resolve(__dirname, "..");
const GAL = path.join(ROOT, "docs/gallery");
const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find(x => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const DEMO = opt("demo", "rag-eskadra-bielik");
const CHROME = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH ||
  ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => fs.existsSync(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const puppeteer = require("puppeteer-core");
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const open = async (file, w, h) => {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "no-preference" }]);
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => typeof archValidate === "function" && document.querySelector("#wires .wire"), { timeout: 8000 });
    await page.evaluate(() => document.fonts && document.fonts.ready);
    await page.evaluate(() => toggleFullscreen(true));   /* the presentation view: modes, tabs, canvas and panel, no page header */
    await sleep(500);
    return { page, close: () => ctx.close() };
  };

  /* thumbnails: the first flow on its second step, so a wire and the panel are lit */
  const files = fs.readdirSync(GAL).filter(f => f.endsWith(".html"));
  for(const f of files){
    const { page, close } = await open(path.join(GAL, f), 1440, 900);
    await page.evaluate(() => { go(1); });
    await sleep(700);
    const out = path.join(GAL, f.replace(/\.html$/, ".png"));
    await page.screenshot({ path: out, clip: { x: 0, y: 0, width: 1440, height: 900 } });
    await close();
    console.log("thumbnail", path.relative(ROOT, out));
  }

  if(args.includes("--no-gif")){ await browser.close(); return; }
  /* demo: frames at ~12 fps while a script clicks through the diagram, then ffmpeg (palette) → GIF */
  const frames = fs.mkdtempSync(path.join(os.tmpdir(), "arch-demo-"));
  const { page, close } = await open(path.join(GAL, DEMO + ".html"), 1280, 800);
  let n = 0, recording = true;
  const shoot = async () => {
    while(recording){
      const t = Date.now();
      await page.screenshot({ path: path.join(frames, String(n++).padStart(4, "0") + ".png") });
      await sleep(Math.max(0, 83 - (Date.now() - t)));
    }
  };
  const rec = shoot();
  const step = async (fn, wait) => { await page.evaluate(fn); await sleep(wait); };
  await sleep(900);
  for(let i = 0; i < 3; i++) await step(() => { go(1); }, 1500);           /* walk the first flow */
  await step(() => { const t = document.querySelectorAll(".flowtab"); if(t[1]) t[1].click(); }, 1200);   /* another flow */
  for(let i = 0; i < 2; i++) await step(() => { go(1); }, 1400);
  await step(() => { if(MODES.length > 1) pickMode(MODES[1]); }, 1800);    /* mode toggle swaps labels in place */
  await step(() => { go(1); }, 1500);
  recording = false; await rec; await close(); await browser.close();

  const gif = path.join(ROOT, "docs/demo.gif");
  const pal = path.join(frames, "palette.png");
  const input = ["-framerate", "12", "-i", path.join(frames, "%04d.png")];
  const scale = "scale=960:-1:flags=lanczos";
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...input, "-vf", `${scale},palettegen=stats_mode=diff:max_colors=128`, pal]);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...input, "-i", pal, "-lavfi", `${scale}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, "-loop", "0", gif]);
  fs.rmSync(frames, { recursive: true, force: true });
  console.log("demo", path.relative(ROOT, gif), (fs.statSync(gif).size / 1048576).toFixed(2) + " MB", n + " frames");
})().catch(e => { console.error(e); process.exit(1); });
