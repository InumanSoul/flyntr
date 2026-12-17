// Phase 3 cold benchmark over arms (browser/v3/arms.mjs). One fresh
// browser per sample; renderer PSS is attributed only when exactly one
// renderer exists. Memory is sampled at EARLY (2.5 s) and LATE (25 s,
// primary) after navigation without forcing GC, PSS is polled every 250 ms
// for the unforced peak, and the post-GC heap is taken after LATE. Then
// interactions run (search is the first input). Bytes/KiB in raw rows.
//
// Usage: node browser/v3/bench-v3.mjs --out DIR --arms arms.json [--only a,b]
//        [--block 0] [--seed 1] [--profile desktop|mobile-emulated]
//        [--early 2500] [--late 25000] [--query Sopa]
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "../server.mjs";
import { buildArm, ROOT } from "./arms.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out");
const ARMS = JSON.parse(readFileSync(opt("arms"), "utf8")).arms;
const ONLY = opt("only", "") ? opt("only").split(",") : null;
const BLOCK = Number(opt("block", 0)), SEED = Number(opt("seed", 1));
const PROFILE = opt("profile", "desktop"), MOBILE = PROFILE === "mobile-emulated";
const EARLY = Number(opt("early", 2500)), LATE = Number(opt("late", 25000));
const QUERY = opt("query", "Sopa");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run",
  "--disable-default-apps", "--disable-extensions", "--disable-sync", "--metrics-recording-only",
  "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });
const SAMPLES = join(OUT, "samples.jsonl");
// Resume: a cell whose block already has its last metric (wallMs) is skipped,
// so an interrupted block can be re-run. A torn last line is cut first.
const DONE = new Set();
if (existsSync(SAMPLES)) {
  const txt = readFileSync(SAMPLES, "utf8");
  if (txt.length && !txt.endsWith("\n")) truncateSync(SAMPLES, Buffer.byteLength(txt.slice(0, txt.lastIndexOf("\n") + 1)));
  for (const l of txt.split("\n")) { try { const x = JSON.parse(l); if (x.metric === "wallMs") DONE.add(`${x.block}|${x.arm}`); } catch {} }
}

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const shuffle = (xs, r) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// --------------------------------------------------------------- cells
mkdirSync(join(ROOT, "tmp/blank"), { recursive: true });
writeFileSync(join(ROOT, "tmp/blank/index.html"), "<!doctype html><html lang=\"es-PY\"><meta charset=\"utf-8\"><title>blank</title>\n");
const dirs = { blank: join(ROOT, "tmp/blank") };
const cells = [{ arm: "blank", blank: true }];
const records = {};
for (const a of ARMS) {
  if (ONLY && !ONLY.includes(a.arm)) continue;
  const { dist, record } = buildArm(a, { reuse: true });
  dirs[a.arm] = dist; records[a.arm] = record;
  const n = JSON.parse(readFileSync(join(ROOT, "tmp/v3/arms", a.arm, "menu.json"), "utf8")).products.length;
  cells.push({ arm: a.arm, def: a, n });
}

// --------------------------------------------------------------- in page
const INIT = () => {
  window.__lcp = null; window.__ok = null; window.__vis = null;
  new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
  const L = window.__L = {
    cards: () => document.querySelectorAll("#rows > li:not([hidden]), [data-testid^='p-p']"),
    title: c => (c.querySelector("h2") || c.firstElementChild)?.textContent ?? "",
    idx: c => Number((L.title(c).match(/(\d+)$/) || [])[1]),
    box: () => document.getElementById("list") || document.getElementById("rows") || document.querySelector("[data-testid='list']"),
    scroller: () => { const b = L.box(); return b && ["auto", "scroll"].includes(getComputedStyle(b).overflowY) ? b : document.scrollingElement; },
    port: () => {
      const s = L.scroller();
      if (s === document.scrollingElement) return [0, innerHeight];
      const r = s.getBoundingClientRect(); return [r.top + s.clientTop, r.top + s.clientTop + s.clientHeight];
    },
    // Visible cards and whether they cover the part of the port the list occupies.
    view: () => {
      const [pt, pb] = L.port(), b = L.box()?.getBoundingClientRect();
      const top = Math.max(pt, b ? b.top : pt), bottom = Math.min(pb, b ? b.bottom : pb);
      const vis = [...L.cards()].map(c => [c, c.getBoundingClientRect()]).filter(([, r]) => r.height > 0 && r.bottom > top && r.top < bottom)
        .sort((x, y) => x[1].top - y[1].top);
      let y = top, gap = 0;
      for (const [, r] of vis) { if (r.top > y + 1) gap = Math.max(gap, r.top - y); y = Math.max(y, r.bottom); }
      // Space below the last card is blank only if there is more list to scroll to.
      const sc = L.scroller(), more = sc.scrollTop + (sc === document.scrollingElement ? innerHeight : sc.clientHeight) < sc.scrollHeight - 1;
      if (more && bottom > y + 1 && vis.length) gap = Math.max(gap, Math.min(bottom, b ? b.bottom : bottom) - y);
      return { idx: vis.map(([c]) => L.idx(c)), blankPx: vis.length ? gap : bottom - top, top, bottom };
    },
    frames: (n = 2) => new Promise(r => { const f = k => k ? requestAnimationFrame(() => f(k - 1)) : r(); f(n); }),
  };
  // First correct viewport: card 0 first and the port covered, two frames in a row.
  let prev = null;
  const tick = () => {
    if (window.__EMPTY) { if (document.readyState !== "loading") { window.__ok = performance.now(); return; } }
    else if (document.readyState !== "loading" || L.cards().length) {
      const v = L.view();
      const good = v.idx[0] === 0 && v.blankPx <= 1;
      if (good) { if (prev !== null) { window.__ok = prev; return; } prev = performance.now(); } else prev = null;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

const STEP = async ([name, query]) => {
  const L = window.__L, s = L.scroller();
  const q = document.getElementById("q") || document.querySelector("[data-testid='q']");
  const t = performance.now();
  if (name === "scrollMid") s.scrollTop = (s.scrollHeight - s.clientHeight) / 2;
  if (name === "scrollEnd") s.scrollTop = s.scrollHeight;
  if (name === "search" || name === "clear") {
    q.value = name === "search" ? query : ""; q.dispatchEvent(new Event("input", { bubbles: true }));
    if (name === "clear") s.scrollTop = 0;
  }
  await L.frames(2);
  const ms = performance.now() - t;
  await L.frames(4);
  const v = L.view(), titles = [...L.cards()].filter(c => { const r = c.getBoundingClientRect(); return r.bottom > v.top && r.top < v.bottom; }).map(L.title);
  return { ms, blankPx: v.blankPx, first: v.idx[0] ?? null, last: v.idx.at(-1) ?? null, titles: titles.slice(0, 50) };
};

function readProc(pid) {
  try {
    const roll = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
    const kb = k => Number((roll.match(new RegExp(`^${k}:\\s+(\\d+)`, "m")) || [])[1]);
    return { pss: kb("Pss"), rss: kb("Rss"), priv: kb("Private_Dirty") + kb("Private_Clean") };
  } catch { return null; }
}
async function renderers(browser) {
  try {
    const cdp = await browser.newBrowserCDPSession();
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    await cdp.detach();
    return processInfo.filter(p => p.type === "renderer").map(p => p.id);
  } catch { return null; }
}

async function sample(srv, cell, order) {
  const browser = await chromium.launch({ executablePath: CHROME, args: ARGS });
  const ctx = await browser.newContext(MOBILE
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (MOBILE) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Performance.enable");
  await page.addInitScript(`window.__EMPTY=${cell.blank || cell.n === 0};(${INIT})()`);
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  const t0 = Date.now();
  await page.goto(`${srv.base}/${cell.arm}/`, { waitUntil: "load" });
  const okFound = await page.waitForFunction(() => window.__ok !== null, null, { timeout: 15000 }).then(() => true, () => false);
  await page.waitForFunction(() => window.__lcp !== null, null, { timeout: 2000 }).catch(() => {});
  const pids = await renderers(browser);
  const one = pids && pids.length === 1 ? pids[0] : null;
  let peak = null;
  const mem = {};
  const navStart = t0;
  for (const [label, at] of [["early", EARLY], ["late", LATE]]) {
    while (Date.now() - navStart < at) {
      const p = one && readProc(one);
      if (p && (peak === null || p.pss > peak)) peak = p.pss;
      await new Promise(r => setTimeout(r, Math.min(250, Math.max(1, at - (Date.now() - navStart)))));
    }
    const p = one ? readProc(one) : null;
    if (p && (peak === null || p.pss > peak)) peak = p.pss;
    const heap = await cdp.send("Runtime.getHeapUsage");
    mem[label] = { pssKiB: p?.pss ?? null, privateKiB: p?.priv ?? null, rssKiB: p?.rss ?? null, heapUnforcedBytes: heap.usedSize };
  }
  const doc = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    return { ok: window.__ok, lcp: window.__lcp, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd,
      elements: document.getElementsByTagName("*").length, liveRows: window.__L.cards().length,
      transfer: nav.transferSize + performance.getEntriesByType("resource").reduce((s, r) => s + r.transferSize, 0),
      fallback: document.documentElement.dataset.windowFallback ?? null };
  });
  const dom = await cdp.send("Memory.getDOMCounters").catch(() => null);
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  const heapGc = await cdp.send("Runtime.getHeapUsage");
  const pAfterGc = one ? readProc(one) : null;
  const it = {};
  if (!cell.blank && cell.n > 0) {
    const met = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(x => [x.name, x.value]));
    for (const name of ["search", "clear", "scrollMid", "scrollEnd"]) {
      const a = await met();
      const r = await page.evaluate(STEP, [name, QUERY]);
      const b = await met();
      it[name] = { ...r, taskMs: (b.TaskDuration - a.TaskDuration) * 1000, layoutMs: ((b.LayoutDuration - a.LayoutDuration) + (b.RecalcStyleDuration - a.RecalcStyleDuration)) * 1000 };
    }
    const lastIdx = cell.n - 1, q = QUERY.toLowerCase();
    it.search.correct = it.search.titles.length > 0 && it.search.titles.every(t => t.toLowerCase().includes(q)) && it.search.blankPx <= 1 ? 1 : 0;
    it.clear.correct = it.clear.first === 0 && it.clear.blankPx <= 1 ? 1 : 0;
    it.scrollMid.correct = it.scrollMid.blankPx <= 1 && it.scrollMid.first !== null ? 1 : 0;
    it.scrollEnd.correct = it.scrollEnd.last === lastIdx && it.scrollEnd.blankPx <= 1 ? 1 : 0;
  }
  const maxLive = await page.evaluate(() => window.__L.cards().length);
  await browser.close();
  const row = {
    firstCorrectViewportMs: okFound ? doc.ok : null, controlsReadyMs: doc.dcl, domContentLoadedMs: doc.dcl, lcpMs: doc.lcp, loadMs: doc.load,
    elements: doc.elements, liveRows: doc.liveRows, liveRowsAfterInteraction: maxLive, transferBytes: doc.transfer,
    domNodes: dom?.nodes ?? null, jsListeners: dom?.jsEventListeners ?? null,
    rendererCount: pids ? pids.length : null,
    pssEarlyKiB: mem.early.pssKiB, pssLateKiB: mem.late.pssKiB, privateEarlyKiB: mem.early.privateKiB, privateLateKiB: mem.late.privateKiB,
    rssLateKiB: mem.late.rssKiB, pssUnforcedPeakKiB: peak, pssAfterGcKiB: pAfterGc?.pss ?? null,
    heapUnforcedEarlyBytes: mem.early.heapUnforcedBytes, heapUnforcedLateBytes: mem.late.heapUnforcedBytes, heapPostGcBytes: heapGc.usedSize,
    ...Object.fromEntries(["search", "clear", "scrollMid", "scrollEnd"].flatMap(k => [[k + "Ms", it[k]?.ms ?? null], [k + "TaskMs", it[k]?.taskMs ?? null],
      [k + "LayoutMs", it[k]?.layoutMs ?? null], [k + "BlankPx", it[k]?.blankPx ?? null], [k + "Correct", it[k]?.correct ?? null]])),
    firstInputMs: it.search?.ms ?? null, pageErrors: errors.length, wallMs: Date.now() - t0,
  };
  const a = cell.def || {};
  const base = { profile: PROFILE, block: BLOCK, order, arm: cell.arm, renderer: a.renderer ?? null, card: a.card ?? null, scrollRoot: a.scrollRoot ?? null,
    section: a.section ?? null, containment: a.containment ?? null, features: a.features ?? null, exactMode: a.exactMode ?? null,
    fixture: a.fixture ?? null, n: cell.n ?? null, fallback: doc.fallback, early: EARLY, late: LATE };
  for (const [metric, value] of Object.entries(row)) appendFileSync(SAMPLES, JSON.stringify({ ...base, metric, value: value ?? null }) + "\n");
  return row;
}

const srv = await serve(dirs);
const vb = await chromium.launch({ executablePath: CHROME, args: ARGS });
const version = vb.version(); await vb.close();
const metaPath = join(OUT, "meta.json");
const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : { runs: [], records: {} };
meta.runs.push({ date: new Date().toISOString(), chrome: version, node: process.version, profile: PROFILE, block: BLOCK, seed: SEED,
  viewport: MOBILE ? "390x844 dpr3 mobile emulation, CPU 4x throttle (NOT a real device)" : "1280x900", args: ARGS, early: EARLY, late: LATE,
  query: QUERY, cells: cells.map(c => c.arm), argv });
Object.assign(meta.records, records);
writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n");
const r = rng(SEED * 1000 + BLOCK);
let order = 0;
for (const cell of shuffle(cells, r)) {
  if (DONE.has(`${BLOCK}|${cell.arm}`)) { order++; continue; }
  const row = await sample(srv, cell, order++);
  process.stdout.write(`${BLOCK} ${cell.arm.padEnd(28)} ok=${row.firstCorrectViewportMs?.toFixed(1)} lcp=${row.lcpMs?.toFixed(1)} el=${row.elements} pss=${row.pssEarlyKiB}/${row.pssLateKiB} peak=${row.pssUnforcedPeakKiB} n=${row.rendererCount} search=${row.searchTaskMs?.toFixed(1)}/${row.searchCorrect} mid=${row.scrollMidCorrect} end=${row.scrollEndCorrect} clear=${row.clearCorrect} err=${row.pageErrors}\n`);
}
await srv.close();
