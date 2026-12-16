// Phase 2 benchmark harness: rendering strategies A/B/C/D (+ handwritten C).
// One fresh browser per sample so the renderer PSS is attributable (we also
// record how many renderer processes existed; attribution is only claimed
// when exactly one did).
//
// Usage:
//   node browser/bench-v2.mjs --out DIR --reps N [--sizes 0,200,10000]
//        [--variants gen-full,gen-deferred,gen-windowed,gen-packed,hand-windowed]
//        [--viewport 1280x900] [--seed 1] [--profile desktop] [--block 0]
//        [--extra name=dir:readySelector ...]
// Writes DIR/samples.jsonl (long format: one row per metric, null = missing)
// and DIR/meta.json. Never mixes heap and PSS; never fills missing with 0.
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "./server.mjs";
import { variant, ROOT } from "./variants.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const all = k => argv.flatMap((a, i) => (a === "--" + k ? [argv[i + 1]] : []));
const OUT = opt("out", join(ROOT, "results/v2/pilot"));
const REPS = Number(opt("reps", 3));
const SIZES = opt("sizes", "0,200,10000").split(",");
const VARS = opt("variants", "gen-full,gen-deferred,gen-windowed,gen-packed,hand-windowed").split(",").filter(Boolean);
const [VW, VH] = opt("viewport", "1280x900").split("x").map(Number);
const SEED = Number(opt("seed", 1));
const PROFILE = opt("profile", "desktop");
const BLOCK = Number(opt("block", 0));
const MOBILE = PROFILE === "mobile-emulated";
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run",
  "--disable-default-apps", "--disable-extensions", "--disable-sync", "--metrics-recording-only",
  "--disable-features=SpareRendererForSitePerProcess"];

mkdirSync(OUT, { recursive: true });
const SAMPLES = join(OUT, "samples.jsonl");

// Seeded PRNG (mulberry32) for run order; seed saved in meta.
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const shuffle = (xs, r) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ---------------------------------------------------------------- variants
const STRAT = { full: "A", deferred: "B", windowed: "C", packed: "D" };
const cells = [];
const dirs = {};
mkdirSync(join(ROOT, "tmp/blank"), { recursive: true });
writeFileSync(join(ROOT, "tmp/blank/index.html"), "<!doctype html><html lang=\"es-PY\"><meta charset=\"utf-8\"><title>blank</title>\n");
dirs.blank = join(ROOT, "tmp/blank");
cells.push({ key: "blank", impl: "blank", strategy: null, size: null, ready: "html" });
for (const v of VARS) {
  const [impl, strategy] = v.split("-");
  for (const size of SIZES) {
    const key = `${impl}-${strategy}-${size}`;
    dirs[key] = variant(impl === "gen" ? "generated" : "handwritten", strategy, size, { tag: `${process.env.TAG_PREFIX || "bench"}-${key}`, reuse: true });
    cells.push({ key, impl: impl === "gen" ? "generated" : "handwritten", strategy, size: Number((size.match(/\d+/) || ["0"])[0]), sizeName: size, ready: size === "0" ? "#list" : "#rows > li:not([hidden])" });
  }
}
for (const e of all("extra")) {
  const name = e.slice(0, e.indexOf("=")), rest = e.slice(e.indexOf("=") + 1);
  const dir = rest.includes(":") ? rest.slice(0, rest.indexOf(":")) : rest, ready = rest.includes(":") ? rest.slice(rest.indexOf(":") + 1) : null;
  dirs[name] = dir;
  cells.push({ key: name, impl: name.split("-")[0], strategy: name, size: Number((name.match(/(\d+)$/) || [])[1] ?? NaN), ready: ready || "body > *", extra: true });
}

// --------------------------------------------------------------- in page
const INIT = () => {
  window.__lcp = null; window.__ready = null;
  new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lcp = e.startTime; })
    .observe({ type: "largest-contentful-paint", buffered: true });
  const sel = window.__READY_SEL;
  const tick = () => {
    if (sel === "html") { window.__ready = performance.now(); return; }
    const el = document.querySelector(sel);
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.top < innerHeight && r.bottom > 0) { window.__ready = performance.now(); return; }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

// Each interaction: frame-quantized latency (state change -> 2nd rAF; the
// headless compositor runs at ~60 Hz so this is a floor of ~33 ms) plus the
// main-thread cost from CDP TaskDuration/ScriptDuration deltas around it.
const STEPS = {
  scrollJump: async n => {
    const list = document.getElementById("list");
    const t = performance.now();
    list.scrollTop = Math.floor(n / 2) * 80;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return performance.now() - t;
  },
  search: async () => {
    const q = document.getElementById("q");
    const t = performance.now();
    q.value = "Sopa"; q.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return performance.now() - t;
  },
  clear: async () => {
    const q = document.getElementById("q");
    const t = performance.now();
    q.value = ""; q.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("list").scrollTop = 0;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return performance.now() - t;
  },
};
const VISIBLE = () => {
  const l = document.getElementById("list").getBoundingClientRect();
  return [...document.querySelectorAll("#rows > li:not([hidden])")].filter(li => {
    const r = li.getBoundingClientRect(); return r.height > 0 && r.bottom > l.top && r.top < l.bottom;
  }).map(li => li.querySelector("h2").textContent);
};

async function interact(page, cdp, cell) {
  if (cell.extra || cell.impl === "blank" || !cell.size) return {};
  const met = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(x => [x.name, x.value]));
  const out = {};
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  for (const [name, fn] of Object.entries(STEPS)) {
    const a = await met();
    out[name + "Ms"] = await page.evaluate(fn, cell.size);
    const b = await met();
    out[name + "TaskMs"] = (b.TaskDuration - a.TaskDuration) * 1000;
    out[name + "ScriptMs"] = (b.ScriptDuration - a.ScriptDuration) * 1000;
    out[name + "LayoutMs"] = ((b.LayoutDuration - a.LayoutDuration) + (b.RecalcStyleDuration - a.RecalcStyleDuration)) * 1000;
    const vis = await page.evaluate(VISIBLE);
    if (name === "scrollJump") out.scrollJumpCorrect = vis.some(s => s.endsWith(" " + Math.floor(cell.size / 2))) ? 1 : 0;
    if (name === "search") out.searchCorrect = vis.length > 0 && vis.every(s => s.startsWith("Sopa")) ? 1 : 0;
    if (name === "clear") out.clearCorrect = vis[0]?.endsWith(" 0") ? 1 : 0;
  }
  return out;
}

async function renderers(browser) {
  try {
    const cdp = await browser.newBrowserCDPSession();
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    await cdp.detach();
    return processInfo.filter(p => p.type === "renderer").map(p => {
      try {
        const roll = readFileSync(`/proc/${p.id}/smaps_rollup`, "utf8");
        const kb = k => Number((roll.match(new RegExp(`^${k}:\\s+(\\d+)`, "m")) || [])[1]);
        return { pid: p.id, pssKiB: kb("Pss"), rssKiB: kb("Rss"), privateDirtyKiB: kb("Private_Dirty") };
      } catch { return { pid: p.id, pssKiB: null }; }
    });
  } catch { return null; }
}

async function sample(srv, cell, rep, order) {
  const browser = await chromium.launch({ executablePath: CHROME, args: ARGS });
  const ctx = await browser.newContext(MOBILE
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
    : { viewport: { width: VW, height: VH } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (MOBILE) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.addInitScript(`window.__READY_SEL=${JSON.stringify(cell.ready)};(${INIT})()`);
  await cdp.send("Performance.enable");
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  const t0 = Date.now();
  await page.goto(`${srv.base}/${cell.key}/`, { waitUntil: "load" });
  let readyOk = true;
  await page.waitForFunction(() => window.__ready !== null, null, { timeout: 15000 }).catch(() => { readyOk = false; });
  await page.waitForFunction(() => window.__lcp !== null, null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(300);
  const { metrics } = await cdp.send("Performance.getMetrics");
  const m = Object.fromEntries(metrics.map(x => [x.name, x.value]));
  const doc = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    return { ready: window.__ready, lcp: window.__lcp, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd,
      elements: document.getElementsByTagName("*").length, listItems: document.querySelectorAll("li").length,
      transfer: nav.transferSize + performance.getEntriesByType("resource").reduce((s, r) => s + r.transferSize, 0),
      fallback: document.querySelector("[data-window-fallback]")?.dataset.windowFallback ?? null };
  });
  const domLoad = await cdp.send("Memory.getDOMCounters").catch(() => null);
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  await page.waitForTimeout(100);
  const heapLoad = await cdp.send("Runtime.getHeapUsage");
  const procs = await renderers(browser);
  const it = await interact(page, cdp, cell);
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  const heapAfter = await cdp.send("Runtime.getHeapUsage");
  const domAfter = await cdp.send("Memory.getDOMCounters").catch(() => null);
  await browser.close();
  const pssOne = procs && procs.length === 1 ? procs[0].pssKiB : null;
  const row = {
    readyMs: readyOk ? doc.ready : null, lcpMs: doc.lcp, domContentLoadedMs: doc.dcl, loadMs: doc.load,
    taskMs: m.TaskDuration != null ? m.TaskDuration * 1000 : null, scriptMs: m.ScriptDuration != null ? m.ScriptDuration * 1000 : null,
    layoutMs: m.LayoutDuration != null ? m.LayoutDuration * 1000 : null, styleMs: m.RecalcStyleDuration != null ? m.RecalcStyleDuration * 1000 : null,
    elements: doc.elements, listItems: doc.listItems, transferBytes: doc.transfer,
    domNodes: domLoad?.nodes ?? null, jsListeners: domLoad?.jsEventListeners ?? null, documents: domLoad?.documents ?? null,
    heapUsedPostGcBytes: heapLoad.usedSize, heapUsedAfterInteractionBytes: heapAfter.usedSize,
    nodesAfterInteraction: domAfter?.nodes ?? null,
    rendererCount: procs ? procs.length : null, rendererPssKiB: pssOne,
    rendererPssAggregateKiB: procs && procs.every(p => p.pssKiB != null) ? procs.reduce((s, p) => s + p.pssKiB, 0) : null,
    rendererPrivateDirtyKiB: procs && procs.length === 1 ? procs[0].privateDirtyKiB : null,
    ...Object.fromEntries(["scrollJump", "search", "clear"].flatMap(k => ["Ms", "TaskMs", "ScriptMs", "LayoutMs", "Correct"].map(s => [k + s, it[k + s] ?? null]))),
    pageErrors: errors.length, wallMs: Date.now() - t0,
  };
  const base = { profile: PROFILE, block: BLOCK, rep, order, variant: cell.key, impl: cell.impl, strategy: cell.strategy, label: STRAT[cell.strategy] ?? null, size: cell.size ?? null, sizeName: cell.sizeName ?? null, fallback: doc.fallback };
  for (const [metric, value] of Object.entries(row)) appendFileSync(SAMPLES, JSON.stringify({ ...base, metric, value: value ?? null }) + "\n");
  return row;
}

const srv = await serve(dirs);
const vb = await chromium.launch({ executablePath: CHROME, args: ARGS });
const version = vb.version(); await vb.close();
const metaPath = join(OUT, "meta.json");
const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : { runs: [] };
meta.runs.push({ date: new Date().toISOString(), chrome: version, node: process.version, profile: PROFILE, block: BLOCK,
  viewport: MOBILE ? "390x844 dpr3 mobile emulation, CPU 4x throttle (NOT a real device)" : `${VW}x${VH}`, args: ARGS, reps: REPS, seed: SEED,
  cells: cells.map(c => c.key), argv });
writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n");
const r = rng(SEED * 1000 + BLOCK);
let order = 0;
for (let rep = 0; rep < REPS; rep++) {
  for (const cell of shuffle(cells, r)) {
    const row = await sample(srv, cell, rep, order++);
    process.stdout.write(`${rep} ${cell.key.padEnd(26)} ready=${row.readyMs?.toFixed(1)} lcp=${row.lcpMs?.toFixed(1)} el=${row.elements} heap=${(row.heapUsedPostGcBytes / 1e6).toFixed(2)}MB pss=${row.rendererPssKiB} n=${row.rendererCount} scroll=${row.scrollJumpTaskMs?.toFixed(1)}/${row.scrollJumpCorrect} search=${row.searchTaskMs?.toFixed(1)}/${row.searchCorrect} clear=${row.clearTaskMs?.toFixed(1)}/${row.clearCorrect} err=${row.pageErrors}\n`);
  }
}
await srv.close();
