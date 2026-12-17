// Phase 4.4 documentation benchmark: Flyntr default build (zero JS), Flyntr
// search variant, and a minimal handwritten static page with the same home
// content. Fresh browser per sample, home page only, arms interleaved.
// Recorded: requests, transfer bytes, script bytes, FCP, LCP, DCL, load,
// elements, PSS at --late ms (single renderer only); for the search variant
// the time from first trusted keystroke to the first result link.
//
// Usage: node benchmarks/docs-bench.mjs --out DIR [--reps 20] [--late 5000] [--profile desktop|mobile-emulated] [--css-split]
import { mkdirSync, appendFileSync, readFileSync, writeFileSync, rmSync, cpSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { chromium } from "../browser/v4/pw.mjs";
import { serve } from "./server.mjs";
import { ROOT } from "./arms.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out"), REPS = Number(opt("reps", 20)), LATE = Number(opt("late", 5000));
const PROFILE = opt("profile", "desktop"), MOBILE = PROFILE === "mobile-emulated";
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-default-apps",
  "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });
const B = join(ROOT, "tmp/v4/docs-bench");
rmSync(B, { recursive: true, force: true });
const BIN = join(ROOT, "target/release/flyntr");
execFileSync(BIN, ["build", join(ROOT, "examples/documentation/app.json"), "--out", join(B, "flyntr")]);
execFileSync(BIN, ["build", join(ROOT, "examples/documentation/app-search.json"), "--out", join(B, "flyntr-search")]);
const dirs = { "flyntr": join(B, "flyntr"), "flyntr-search": join(B, "flyntr-search"), "handwritten": join(ROOT, "benchmarks/docs/handwritten") };
// --css-split (diagnostic, decisions.md D29): replace the search variant with
// the Flyntr build carrying the handwritten page's stylesheet, so an FCP gap
// can be attributed to markup or to CSS. The gate input stays the default run.
if (argv.includes("--css-split")) {
  delete dirs["flyntr-search"];
  cpSync(join(B, "flyntr"), join(B, "flyntr-mincss"), { recursive: true });
  copyFileSync(join(ROOT, "benchmarks/docs/handwritten/style.css"), join(B, "flyntr-mincss/style.css"));
  dirs["flyntr-mincss"] = join(B, "flyntr-mincss");
}
const pss = pid => { try { return Number(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/m)[1]); } catch { return null; } };
const srv = await serve(dirs);
writeFileSync(join(OUT, "meta.json"), JSON.stringify({ date: new Date().toISOString(), profile: PROFILE, reps: REPS, late: LATE, argv }, null, 1) + "\n");
for (let rep = 0; rep < REPS; rep++) for (const arm of rep % 2 ? Object.keys(dirs) : Object.keys(dirs).reverse()) {
  const browser = await chromium.launch({ executablePath: CHROME, args: ARGS });
  const ctx = await browser.newContext(MOBILE ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  if (MOBILE) { const c = await ctx.newCDPSession(page); await c.send("Emulation.setCPUThrottlingRate", { rate: 4 }); }
  await page.addInitScript(() => { window.__lcp = null; window.__fcp = null;
    new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver(l => { for (const e of l.getEntries()) if (e.name === "first-contentful-paint") window.__fcp = e.startTime; }).observe({ type: "paint", buffered: true }); });
  const t0 = Date.now();
  await page.goto(`${srv.base}/${arm}/`, { waitUntil: "load" });
  await page.waitForFunction(() => window.__lcp !== null, null, { timeout: 3000 }).catch(() => {});
  const b = await browser.newBrowserCDPSession();
  const pids = (await b.send("SystemInfo.getProcessInfo")).processInfo.filter(p => p.type === "renderer").map(p => p.id);
  const one = pids.length === 1 ? pids[0] : null;
  while (Date.now() - t0 < LATE) await new Promise(r => setTimeout(r, 100));
  const late = one ? pss(one) : null;
  const doc = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0], res = performance.getEntriesByType("resource");
    return { fcp: window.__fcp, lcp: window.__lcp, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd, requests: 1 + res.length,
      transfer: nav.transferSize + res.reduce((s, r) => s + r.transferSize, 0), scriptBytes: res.filter(r => r.initiatorType === "script").reduce((s, r) => s + r.encodedBodySize, 0),
      scripts: document.scripts.length, elements: document.getElementsByTagName("*").length };
  });
  let searchMs = null;
  if (arm === "flyntr-search") {
    await page.click("#sq");
    const t = await page.evaluate(() => performance.now());
    await page.keyboard.type("resizeobserver");
    searchMs = await page.waitForFunction(() => document.querySelector("#hits a") && performance.now(), null, { timeout: 5000 }).then(h => h.jsonValue(), () => null);
    if (searchMs !== null) searchMs -= t;
  }
  await browser.close();
  const row = { arm, profile: PROFILE, rep, renderers: pids.length, fcpMs: doc.fcp, lcpMs: doc.lcp, domContentLoadedMs: doc.dcl, loadMs: doc.load, requests: doc.requests,
    transferBytes: doc.transfer, scriptTransferBytes: doc.scriptBytes, scriptElements: doc.scripts, elements: doc.elements, pssLateKiB: late, searchFirstHitMs: searchMs };
  appendFileSync(join(OUT, "docs.jsonl"), JSON.stringify(row) + "\n");
  console.log(`${rep} ${arm.padEnd(14)} fcp=${doc.fcp?.toFixed(1)} lcp=${doc.lcp?.toFixed(1)} req=${doc.requests} bytes=${doc.transfer} js=${doc.scriptBytes} pss=${late} search=${searchMs?.toFixed?.(1) ?? "-"}`);
}
await srv.close();
