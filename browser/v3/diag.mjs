// Phase 3 diagnostic replay (NOT a clean benchmark run: tracing and polling
// perturb timing). For each variant dir: screenshot, viewport dimensions,
// product count, stride, longest row, first fallback reason, DOM peak and a
// Chrome timing trace.
//
// Usage: node browser/v3/diag.mjs --out DIR --profile desktop|mobile-emulated name=dir ...
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "../server.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out", "tmp/diag");
const PROFILE = opt("profile", "desktop");
const MOBILE = PROFILE === "mobile-emulated";
const pairs = argv.filter((a, i) => a.includes("=") && !argv[i - 1]?.startsWith("--"));
const dirs = Object.fromEntries(pairs.map(p => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run",
  "--disable-default-apps", "--disable-extensions", "--disable-sync", "--metrics-recording-only",
  "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });

const INIT = () => {
  window.__diag = { peak: 0, peakAt: 0, fallbackAt: null, fallback: null, warn: [] };
  const w = console.warn;
  console.warn = (...a) => { window.__diag.warn.push([performance.now(), a.join(" ")]); w.apply(console, a); };
  const poll = () => {
    const n = document.getElementsByTagName("*").length;
    if (n > window.__diag.peak) { window.__diag.peak = n; window.__diag.peakAt = performance.now(); }
    const f = document.documentElement.dataset.windowFallback;
    if (f && window.__diag.fallback === null) { window.__diag.fallback = f; window.__diag.fallbackAt = performance.now(); }
    if (performance.now() < 5000) requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
};

const srv = await serve(dirs);
const out = [];
for (const name of Object.keys(dirs)) {
  const browser = await chromium.launch({ executablePath: CHROME, args: ARGS });
  const ctx = await browser.newContext(MOBILE
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (MOBILE) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.addInitScript(`(${INIT})()`);
  const trace = join(OUT, `${name}.trace.json`);
  await browser.startTracing(page, { path: trace, screenshots: false, categories: ["devtools.timeline", "blink.user_timing", "loading"] });
  await page.goto(`${srv.base}/${name}/`, { waitUntil: "load" });
  await page.waitForTimeout(5500);
  await browser.stopTracing();
  const shot = join(OUT, `${name}.png`);
  await page.screenshot({ path: shot });
  const d = await page.evaluate(() => {
    const lis = [...document.querySelectorAll("#rows > li")];
    let longest = null;
    for (const li of lis) {
      const h = li.getBoundingClientRect().height;
      if (!longest || h > longest.heightPx) longest = { heightPx: h, title: li.querySelector("h2")?.textContent ?? null, posinset: li.getAttribute("aria-posinset") };
    }
    const heights = lis.map(li => li.getBoundingClientRect().height);
    const counts = {};
    for (const h of heights) { const k = h.toFixed(2); counts[k] = (counts[k] || 0) + 1; }
    const nav = performance.getEntriesByType("navigation")[0];
    const setsize = Number(lis[0]?.getAttribute("aria-setsize")) || null;
    return {
      viewport: { innerWidth, innerHeight, dpr: devicePixelRatio, listClientHeight: document.getElementById("list")?.clientHeight ?? null,
        listClientWidth: document.getElementById("list")?.clientWidth ?? null, docScrollHeight: document.scrollingElement.scrollHeight },
      productCount: setsize ?? lis.length, mountedRows: lis.length,
      firstRowHeightPx: heights[0] ?? null, configuredStridePx: document.querySelector("[aria-posinset]") ? 80 : null,
      longest, heightHistogram: counts,
      fallback: window.__diag.fallback, fallbackAtMs: window.__diag.fallbackAt, warnings: window.__diag.warn,
      domPeakElements: window.__diag.peak, domPeakAtMs: window.__diag.peakAt,
      elementsNow: document.getElementsByTagName("*").length,
      dclMs: nav.domContentLoadedEventEnd, loadMs: nav.loadEventEnd,
    };
  });
  await browser.close();
  out.push({ name, profile: PROFILE, viewportProfile: MOBILE ? "390x844 dpr3 mobile emulation, CPU 4x (NOT a real device)" : "1280x900", screenshot: shot, trace, ...d });
  process.stdout.write(`${name}: products=${d.productCount} mounted=${d.mountedRows} peak=${d.domPeakElements} fallback=${d.fallback}@${d.fallbackAtMs?.toFixed(0)} longest=${d.longest?.heightPx}\n`);
}
await srv.close();
writeFileSync(join(OUT, "diag.json"), JSON.stringify(out, null, 2) + "\n");
