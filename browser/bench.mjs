// Benchmark protocol for Phase 1: handwritten control vs generated output.
// Usage: node browser/bench.mjs <load|interact|heap|all> [outDir]
// Writes raw samples + summaries as JSON into results/ (default).
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
import { chromium } from "playwright";
import { serve } from "./server.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const OUT = process.argv[3] || join(ROOT, "results");
const MODE = process.argv[2] || "all";
const VARIANTS = { control: join(ROOT, "control/dist"), generated: join(ROOT, "dist-bench") };
const LOAD_RUNS = Number(process.env.LOAD_RUNS || 20), CYCLES = Number(process.env.CYCLES || 100);
const VIEWPORT = { width: 1280, height: 900 };
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run",
  "--disable-default-apps", "--disable-extensions", "--disable-sync", "--metrics-recording-only"];

mkdirSync(OUT, { recursive: true });
const save = (name, data) => writeFileSync(join(OUT, name), JSON.stringify(data, null, 2) + "\n");

const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); if (!s.length) return null; const i = Math.min(s.length - 1, Math.ceil(p * s.length) - 1); return s[Math.max(0, i)]; };
const stats = xs => ({ n: xs.length, median: q(xs, 0.5), p95: q(xs, 0.95), min: Math.min(...xs), max: Math.max(...xs) });
const launch = () => chromium.launch({ executablePath: CHROME, args: ARGS });

// --------------------------------------------------------------- sizes
function sizes() {
  const out = {};
  for (const [v, dir] of Object.entries(VARIANTS)) {
    out[v] = {};
    let raw = 0, gz = 0, br = 0;
    for (const f of ["index.html", "app.css", "app.js"]) {
      const b = readFileSync(join(dir, f));
      const g = gzipSync(b, { level: constants.Z_BEST_COMPRESSION }).length;
      const r = brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
      out[v][f] = { raw: b.length, gzip9: g, brotli11: r };
      raw += b.length; gz += g; br += r;
    }
    out[v].total = { raw, gzip9: gz, brotli11: br };
  }
  return out;
}

// ---------------------------------------------------------------- load
const LCP_INIT = () => {
  window.__lcp = null;
  new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lcp = e.startTime; })
    .observe({ type: "largest-contentful-paint", buffered: true });
};

async function metrics(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map(m => [m.name, m.value]));
}

async function measureLoad(page, cdp, before) {
  await page.waitForFunction(() => window.__lcp !== null, null, { timeout: 5000 });
  await page.waitForTimeout(250); // let LCP settle (no interaction happens)
  const m = await metrics(cdp);
  const doc = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const res = performance.getEntriesByType("resource").map(r => ({ name: r.name.split("/").pop(), transfer: r.transferSize, encoded: r.encodedBodySize, decoded: r.decodedBodySize }));
    return {
      lcp: window.__lcp,
      elements: document.getElementsByTagName("*").length,
      domContentLoaded: nav.domContentLoadedEventEnd, load: nav.loadEventEnd,
      transfer: [{ name: "index.html", transfer: nav.transferSize, encoded: nav.encodedBodySize, decoded: nav.decodedBodySize }, ...res],
    };
  });
  const d = k => (m[k] ?? 0) - (before?.[k] ?? 0);
  return { ...doc, cdpNodes: m.Nodes, scriptMs: d("ScriptDuration") * 1000, taskMs: d("TaskDuration") * 1000, layoutMs: d("LayoutDuration") * 1000, styleMs: d("RecalcStyleDuration") * 1000, jsHeapUsed: m.JSHeapUsedSize };
}

async function load(srv) {
  const browser = await launch();
  const samples = { control: { cold: [], warm: [] }, generated: { cold: [], warm: [] } };
  const order = [];
  for (let i = 0; i < LOAD_RUNS; i++) {
    const seq = i % 2 === 0 ? ["control", "generated"] : ["generated", "control"];
    for (const v of seq) {
      order.push(v);
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      await ctx.addInitScript(LCP_INIT);
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
      await page.goto(`${srv.base}/${v}/`, { waitUntil: "load" });
      samples[v].cold.push(await measureLoad(page, cdp, null));
      // Warm: reload in the same context (no-store => bytes re-fetched; V8/code caches may apply).
      // CDP duration metrics restart at navigation (observed: post-reload values < pre-reload),
      // so warm samples use absolute post-reload values. cdpNodes is NOT reset (it includes the
      // previous document until GC) -- use `elements` for warm DOM size.
      const before = await metrics(cdp);
      await page.reload({ waitUntil: "load" });
      const warm = await measureLoad(page, cdp, null);
      warm.preReloadScriptMs = before.ScriptDuration * 1000;
      samples[v].warm.push(warm);
      await ctx.close();
    }
  }
  await browser.close();
  const summary = {};
  for (const v of Object.keys(samples)) {
    summary[v] = {};
    for (const kind of ["cold", "warm"]) {
      const s = samples[v][kind];
      summary[v][kind] = {
        lcpMs: stats(s.map(x => x.lcp)), scriptMs: stats(s.map(x => x.scriptMs)), taskMs: stats(s.map(x => x.taskMs)),
        loadEventMs: stats(s.map(x => x.load)), elements: stats(s.map(x => x.elements)), cdpNodes: stats(s.map(x => x.cdpNodes)),
        transferTotal: stats(s.map(x => x.transfer.reduce((a, r) => a + r.transfer, 0))),
      };
    }
  }
  return { runOrder: order, summary, samples };
}

// ------------------------------------------------------------ interact
// In-page probe: event.timeStamp -> after the next frame (rAF + MessageChannel).
// This approximates input-to-next-paint; it is NOT a trace-derived paint time.
// Event Timing entries (8 ms granularity, >=16 ms threshold) are collected too.
const PROBE_INIT = () => {
  window.__lat = [];
  window.__et = [];
  const ch = new MessageChannel();
  let pending = [], scheduled = false;
  const batches = [];
  // Events dispatched before a frame's rAF belong to that frame; the
  // MessageChannel task runs after that frame's rendering steps.
  ch.port1.onmessage = () => { const t = performance.now(); for (const p of batches.shift() || []) window.__lat.push({ type: p.type, ms: t - p.ts }); };
  const onFrame = () => { scheduled = false; batches.push(pending); pending = []; ch.port2.postMessage(0); };
  for (const type of ["input", "change", "click"]) {
    addEventListener(type, e => {
      pending.push({ type, ts: e.timeStamp });
      if (!scheduled) { scheduled = true; requestAnimationFrame(onFrame); }
    }, { capture: true });
  }
  try {
    new PerformanceObserver(l => { for (const e of l.getEntries()) window.__et.push({ name: e.name, duration: e.duration, interactionId: e.interactionId }); })
      .observe({ type: "event", durationThreshold: 16, buffered: true });
  } catch { /* unsupported */ }
};

const visibleCount = () => document.querySelectorAll("#rows > li:not([hidden])").length;

async function cycle(page) {
  await page.locator("#q").focus();
  await page.keyboard.type("lomito");
  await page.waitForFunction(n => document.querySelectorAll("#rows > li:not([hidden])").length === n, 67);
  await page.selectOption("#group", "c3");
  await page.waitForFunction(n => document.querySelectorAll("#rows > li:not([hidden])").length === n, 4);
  await page.fill("#q", "");
  await page.selectOption("#group", "");
  await page.waitForFunction(n => document.querySelectorAll("#rows > li:not([hidden])").length === n, 200);
  await page.getByRole("button", { name: "Agregar Jugo de piña 199", exact: true }).click();
  await page.waitForFunction(() => document.getElementById("summary").textContent === "Carrito · 1 · Gs. 27.900");
  await page.getByRole("button", { name: "Quitar Jugo de piña 199", exact: true }).click();
  await page.waitForFunction(() => document.getElementById("summary").textContent === "Carrito · 0 · Gs. 0");
}

async function interact(srv) {
  const browser = await launch();
  const sessions = [];
  for (const v of ["control", "generated", "generated", "control"]) {
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    await ctx.addInitScript(PROBE_INIT);
    const page = await ctx.newPage();
    await page.goto(`${srv.base}/${v}/`, { waitUntil: "load" });
    const t0 = Date.now();
    for (let c = 0; c < CYCLES; c++) await cycle(page);
    const wallMs = Date.now() - t0;
    const final = await page.evaluate(visibleCount);
    const summaryText = await page.locator("#summary").textContent();
    const { lat, et } = await page.evaluate(() => ({ lat: window.__lat, et: window.__et }));
    sessions.push({ variant: v, cycles: CYCLES, wallMs, finalVisible: final, finalSummary: summaryText, latency: lat, eventTiming: et });
    await ctx.close();
  }
  await browser.close();
  const summary = {};
  for (const v of ["control", "generated"]) {
    const lat = sessions.filter(s => s.variant === v).flatMap(s => s.latency);
    summary[v] = { all: stats(lat.map(x => x.ms)) };
    for (const t of ["input", "change", "click"]) summary[v][t] = stats(lat.filter(x => x.type === t).map(x => x.ms));
    const et = sessions.filter(s => s.variant === v).flatMap(s => s.eventTiming);
    summary[v].eventTiming = { note: "browser Event Timing; only entries >= 16 ms are reported (censored), 8 ms granularity" };
    for (const n of ["keydown", "input", "pointerdown", "click"]) summary[v].eventTiming[n] = stats(et.filter(e => e.name === n).map(e => e.duration));
    summary[v].finalStateOk = sessions.filter(s => s.variant === v).every(s => s.finalVisible === 200 && s.finalSummary === "Carrito · 0 · Gs. 0");
  }
  return { method: "rAF+MessageChannel after event.timeStamp (approximation of input-to-next-paint)", runOrder: sessions.map(s => s.variant), summary, sessions };
}

// ---------------------------------------------------------------- heap
async function rendererMemory(browser) {
  try {
    const cdp = await browser.newBrowserCDPSession();
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    const out = [];
    for (const p of processInfo.filter(p => p.type === "renderer")) {
      try {
        const roll = readFileSync(`/proc/${p.id}/smaps_rollup`, "utf8");
        const kb = k => Number((roll.match(new RegExp(`^${k}:\\s+(\\d+)`, "m")) || [])[1]);
        out.push({ pid: p.id, rssKiB: kb("Rss"), pssKiB: kb("Pss"), privateDirtyKiB: kb("Private_Dirty") });
      } catch (e) { out.push({ pid: p.id, error: String(e.message) }); }
    }
    await cdp.detach();
    return out;
  } catch (e) { return { unavailable: String(e.message) }; }
}

async function heapPoint(page, cdp, browser, label) {
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  await page.waitForTimeout(100);
  const heap = await cdp.send("Runtime.getHeapUsage");
  const dom = await cdp.send("Memory.getDOMCounters").catch(e => ({ unavailable: e.message }));
  let detached;
  try { detached = (await cdp.send("DOM.getDetachedDomNodes")).detachedNodes.length; } catch (e) { detached = `unavailable: ${e.message.split("\n")[0]}`; }
  return { label, jsHeapUsed: heap.usedSize, jsHeapTotal: heap.totalSize, dom, detachedNodes: detached, renderer: await rendererMemory(browser) };
}

async function heap(srv) {
  const runs = [];
  for (const v of ["control", "generated", "generated", "control"]) {
    const browser = await launch(); // fresh browser => one renderer to attribute
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("HeapProfiler.enable");
    await cdp.send("DOM.enable");
    await page.goto(`${srv.base}/${v}/`, { waitUntil: "load" });
    await page.waitForTimeout(300);
    const points = [await heapPoint(page, cdp, browser, "idle")];
    for (let c = 1; c <= CYCLES; c++) {
      await cycle(page);
      if (c === Math.min(10, CYCLES) || c === CYCLES) points.push(await heapPoint(page, cdp, browser, `cycle${c}`));
    }
    runs.push({ variant: v, points });
    await browser.close();
  }
  return { method: "3x HeapProfiler.collectGarbage, then Runtime.getHeapUsage; renderer via SystemInfo pid + /proc smaps_rollup", runOrder: runs.map(r => r.variant), runs };
}

// ---------------------------------------------------------------- main
const srv = await serve(VARIANTS);
const vb = await launch();
const version = vb.version();
await vb.close();
const meta = { chrome: version, node: process.version, viewport: VIEWPORT, headless: true, args: ARGS, server: "browser/server.mjs: gzip level 9 precompressed, Cache-Control: no-store, 127.0.0.1", date: new Date().toISOString() };
try {
  save("sizes.json", sizes());
  if (MODE === "sizes") { /* sizes only */ }
  if (MODE === "load" || MODE === "all") save("load.json", { meta, ...(await load(srv)) });
  if (MODE === "interact" || MODE === "all") save("interaction.json", { meta, ...(await interact(srv)) });
  if (MODE === "heap" || MODE === "all") save("heap.json", { meta, ...(await heap(srv)) });
  const unexpected = srv.log.filter(p => !/^\/(control|generated)\/(app\.css|app\.js)?$/.test(p));
  save("requests.json", { total: srv.log.length, unexpected });
} finally {
  await srv.close();
  process.exit(0);
}
