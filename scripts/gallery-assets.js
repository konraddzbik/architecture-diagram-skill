#!/usr/bin/env node
/* Regenerates the GitHub Pages assets from docs/gallery/*.html:
     docs/gallery/<name>.png   card thumbnail for docs/index.html
     docs/demo.gif             README demo: one flow of one diagram, played step by step
                               (recorded with skills/architecture-diagram/references/record.js)
   Needs puppeteer-core + Chrome (as tests/README.md). ffmpeg is optional: record.js
   uses it for the GIF when it is on PATH (or FFMPEG_PATH), else its built-in encoder.
     NODE_PATH=/tmp/pptr/node_modules node scripts/gallery-assets.js [--demo=name] [--demo-flow=key] [--no-gif]
   Seasonal themes are pinned off (#season=off), so the assets don't depend on the date.
   Not run by CI: the outputs are committed. */
"use strict";
const fs = require("fs");
const path = require("path");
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
    await page.goto(pathToFileURL(file).href + "#season=off");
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
  await browser.close();

  if(args.includes("--no-gif")) return;
  /* demo: one flow (--demo-flow, default the first tab) in the fullscreen view */
  const { record } = require("../skills/architecture-diagram/references/record.js");
  const gif = path.join(ROOT, "docs/demo.gif");
  const r = await record({
    html: path.join(GAL, DEMO + ".html"), flow: opt("demo-flow") || undefined,
    theme: "dark", season: "off", view: "fullscreen", width: 960, fps: 12, stepMs: 1500,
    out: [gif], encoder: "auto"
  });
  if(r.warnings.length) console.log(`! ${DEMO}.html has ${r.warnings.length} integrity warning(s)`);
})().catch(e => { console.error(e && e.message ? e.message : e); process.exit(e && e.exitCode ? e.exitCode : 1); });
