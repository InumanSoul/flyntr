// Phase 4 benchmark harness (catalog and inventory workloads).
//
// Cold mode (default): one fresh browser per sample, the Phase 3 method
// unchanged (browser/v3/bench-v3.mjs): renderer PSS only when exactly one
// renderer exists (otherwise null), EARLY 2.5 s and LATE 25 s unforced
// samples, unforced peak polled every 250 ms, post-GC heap after LATE, then
// interactions. Arm order is shuffled per block from --seed.
//
// Cycles mode (--cycles N --session K): one browser, one page, N repeated
// interaction cycles with PSS/heap checkpoints; detects growth across a
// long session. Correctness is checked against the oracle on every step.
//
// Every row is one metric (long format) in OUT/samples.jsonl; a cell is done
// when its last metric (wallMs) exists, so an interrupted run resumes.
//
// Usage: node benchmarks/bench.mjs --out DIR --arms arms.json [--only a,b]
//          [--block 0] [--seed 1] [--profile desktop|mobile-emulated]
//          [--early 2500] [--late 25000] [--cycles 100 --session 0]
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../browser/v4/pw.mjs";
import { serve } from "./server.mjs";
import { buildArm, inventoryData, ROOT } from "./arms.mjs";
import { fixturePath } from "../browser/v3/arms.mjs";
import { Oracle } from "./inventory/oracle.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out");
if (!OUT || !opt("arms")) { console.error("usage: node benchmarks/bench.mjs --out DIR --arms arms.json"); process.exit(2); }
const MANIFEST = JSON.parse(readFileSync(opt("arms"), "utf8"));
const ONLY = opt("only", "") ? opt("only").split(",") : null;
const BLOCK = Number(opt("block", 0)), SEED = Number(opt("seed", 1));
const PROFILE = opt("profile", MANIFEST.profile || "desktop"), MOBILE = PROFILE === "mobile-emulated";
const EARLY = Number(opt("early", 2500)), LATE = Number(opt("late", 25000));
const CYCLES = Number(opt("cycles", 0)), SESSION = Number(opt("session", 0));
const CAT_QUERY = opt("query", MANIFEST.query || "Sopa");
const INV_QUERY = opt("inv-query", MANIFEST.invQuery || "CA-");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run",
  "--disable-default-apps", "--disable-extensions", "--disable-sync", "--metrics-recording-only",
  "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });
const SAMPLES = join(OUT, "samples.jsonl");
const KEYCOL = CYCLES ? "session" : "block", KEYVAL = CYCLES ? SESSION : BLOCK;
const DONE = new Set();
if (existsSync(SAMPLES)) {
  const txt = readFileSync(SAMPLES, "utf8");
  if (txt.length && !txt.endsWith("\n")) truncateSync(SAMPLES, Buffer.byteLength(txt.slice(0, txt.lastIndexOf("\n") + 1)));
  for (const l of txt.split("\n")) { try { const x = JSON.parse(l); if (x.metric === "wallMs" && x.mode === (CYCLES ? "cycles" : "cold")) DONE.add(`${x[KEYCOL]}|${x.arm}`); } catch {} }
}
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const shuffle = (xs, r) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// --------------------------------------------------------------- cells
const dirs = {}, cells = [], records = {};
for (const a of MANIFEST.arms) {
  if (ONLY && !ONLY.includes(a.arm)) continue;
  const { dist, record } = buildArm(a);
  dirs[a.arm] = dist; records[a.arm] = record;
  const workload = a.kind.startsWith("inventory") ? "inventory" : "catalog";
  let n, data = null;
  if (workload === "inventory") {
    data = a.data === "empty" ? { items: [] } : JSON.parse(readFileSync(inventoryData(a.data), "utf8"));
    n = data.items.length;
  } else n = JSON.parse(readFileSync(a.data ? join(ROOT, a.data) : fixturePath(a.fixture), "utf8")).products.length;
  cells.push({ arm: a.arm, def: a, n, workload, data });
}

// --------------------------------------------------------------- in page
// Catalog: identical to Phase 3 (bench-v3.mjs INIT), copied so the frozen
// harness stays byte-for-byte untouched. Inventory: rows are identified by
// aria-rowindex (all three implementations emit it); the port starts below
// the sticky header.
const INIT = (workload) => {
  window.__lcp = null; window.__ok = null;
  new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
  const inv = workload === "inventory";
  const L = window.__L = {
    cards: inv ? () => document.querySelectorAll("#rows > tr[data-key]") : () => document.querySelectorAll("#rows > li:not([hidden]), [data-testid^='p-p']"),
    title: c => (c.querySelector("h2") || c.firstElementChild)?.textContent ?? "",
    idx: inv ? c => Number(c.getAttribute("aria-rowindex")) - 2 : c => Number((L.title(c).match(/(\d+)$/) || [])[1]),
    box: () => document.getElementById("list") || document.getElementById("rows") || document.querySelector("[data-testid='list']"),
    scroller: () => { const b = L.box(); return b && ["auto", "scroll"].includes(getComputedStyle(b).overflowY) ? b : document.scrollingElement; },
    port: () => {
      const s = L.scroller();
      if (s === document.scrollingElement) return [0, innerHeight];
      const r = s.getBoundingClientRect(), head = inv ? (document.querySelector("#grid thead")?.offsetHeight ?? 0) : 0;
      return [r.top + s.clientTop + head, r.top + s.clientTop + s.clientHeight];
    },
    view: () => {
      const [pt, pb] = L.port(), b = L.box()?.getBoundingClientRect();
      const top = Math.max(pt, b ? b.top : pt), bottom = Math.min(pb, b ? b.bottom : pb);
      const vis = [...L.cards()].map(c => [c, c.getBoundingClientRect()]).filter(([, r]) => r.height > 0 && r.bottom > top && r.top < bottom)
        .sort((x, y) => x[1].top - y[1].top);
      let y = top, gap = 0;
      for (const [, r] of vis) { if (r.top > y + 1) gap = Math.max(gap, r.top - y); y = Math.max(y, r.bottom); }
      const sc = L.scroller(), more = sc.scrollTop + (sc === document.scrollingElement ? innerHeight : sc.clientHeight) < sc.scrollHeight - 1;
      if (more && bottom > y + 1 && vis.length) gap = Math.max(gap, Math.min(bottom, b ? b.bottom : bottom) - y);
      return { idx: vis.map(([c]) => L.idx(c)), keys: vis.map(([c]) => c.dataset.key ?? null), blankPx: vis.length ? gap : bottom - top, top, bottom };
    },
    frames: (n = 2) => new Promise(r => { const f = k => k ? requestAnimationFrame(() => f(k - 1)) : r(); f(n); }),
  };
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

// One interaction, timed to two frames after the input (Phase 3 rule), then
// four more frames before the view is read.
const STEP = async ([name, arg]) => {
  const L = window.__L, s = L.scroller();
  const q = document.getElementById("q") || document.querySelector("[data-testid='q']");
  let t = performance.now();
  if (name === "scrollMid") s.scrollTop = (s.scrollHeight - s.clientHeight) / 2;
  if (name === "scrollEnd") s.scrollTop = s.scrollHeight;
  if (name === "scrollTop") s.scrollTop = 0;
  // The native setter: frameworks that track input values (React) see the change like a user edit.
  const setValue = (el, v) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v);
  if (name === "search" || name === "clear") {
    setValue(q, name === "search" ? arg : ""); q.dispatchEvent(new Event("input", { bubbles: true }));
    if (name === "clear") s.scrollTop = 0;
  }
  if (name === "sort") [...document.querySelectorAll("#grid thead button")].find(b => b.textContent.trim() === arg).click();
  if (name === "edit") {
    // Open the editor on the last visible row's field, type, press Enter.
    const v0 = L.view(), key = v0.keys.at(-1);
    const tr = document.querySelector(`#rows > tr[data-key="${CSS.escape(key)}"]`);
    const col = [...document.querySelectorAll("#grid thead th")].findIndex(th => th.textContent.trim() === arg.label);
    const btn = tr.cells[col].querySelector("button");
    const cur = Number(btn.textContent.replace(/\D/g, ""));
    t = performance.now();
    btn.click();
    // An implementation may render the editor asynchronously (React batches): wait for it, inside the timed span.
    let inp = null;
    for (let k = 0; k < 10 && !(inp = document.querySelector(`#rows > tr[data-key="${CSS.escape(key)}"] input.ed-in`)); k++) await L.frames(1);
    if (!inp) return { ms: null, key, value: null, totals: null, ...L.view(), noEditor: true };
    const next = String(cur >= 100000 ? cur - arg.delta : cur + arg.delta);
    setValue(inp, next); inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await L.frames(2);
    const ms = performance.now() - t;
    await L.frames(4);
    return { ms, key, value: Number(next), totals: document.getElementById("totals")?.textContent ?? null, ...L.view() };
  }
  await L.frames(2);
  const ms = performance.now() - t;
  await L.frames(4);
  const v = L.view(), titles = [...L.cards()].filter(c => { const r = c.getBoundingClientRect(); return r.bottom > v.top && r.top < v.bottom; }).map(L.title);
  return { ms, blankPx: v.blankPx, idx: v.idx, keys: v.keys, first: v.idx[0] ?? null, last: v.idx.at(-1) ?? null, titles: titles.slice(0, 50) };
};

// --------------------------------------------------------------- steps
const CAT_STEPS = ["search", "clear", "scrollMid", "scrollEnd"];
const INV_STEPS = ["search", "clear", "sort", "scrollMid", "scrollEnd", "edit"];
function catalogCheck(cell, name, r) {
  const q = CAT_QUERY.toLowerCase();
  if (name === "search") return r.titles.length > 0 && r.titles.every(t => t.toLowerCase().includes(q)) && r.blankPx <= 1;
  if (name === "clear" || name === "scrollTop") return r.first === 0 && r.blankPx <= 1;
  if (name === "scrollMid") return r.blankPx <= 1 && r.first !== null;
  if (name === "scrollEnd") return r.last === cell.n - 1 && r.blankPx <= 1;
  return false;
}
// Inventory: the oracle advances with the step; mounted rows in the viewport
// must be exactly the oracle's visible order at their positions.
function inventoryStep(oracle, name) {
  if (name === "search") oracle.apply({ op: "query", text: INV_QUERY });
  if (name === "clear") oracle.apply({ op: "query", text: "" });
  if (name === "sort") oracle.apply({ op: "sort", field: "value" });
  return name === "search" ? INV_QUERY : name === "sort" ? "Valor" : name === "edit" ? { label: "Existencias", delta: 1 } : null;
}
function inventoryCheck(oracle, name, r) {
  if (name === "edit") {
    const rec = oracle.recs.get(r.key);
    if (!rec) return false;
    oracle.apply({ op: "edit", id: r.key, field: "onHand", text: String(r.value) });
    return r.totals === oracle.totalsText(oracle.vis()) && r.blankPx <= 1;
  }
  const vis = oracle.vis();
  if (r.blankPx > 1 || (vis.length && !r.keys.length)) return false;
  if (!r.idx.every((p, i) => vis[p] === r.keys[i])) return false;
  if (name === "search" || name === "clear" || name === "sort" || name === "scrollTop") return r.idx[0] === 0;
  if (name === "scrollEnd") return r.idx.at(-1) === vis.length - 1;
  return true;
}

function readProc(pid) {
  try {
    const roll = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
    const kb = k => Number((roll.match(new RegExp(`^${k}:\\s+(\\d+)`, "m")) || [])[1]);
    return { pss: kb("Pss"), rss: kb("Rss"), priv: kb("Private_Dirty") + kb("Private_Clean"), anon: Number.isFinite(kb("Pss_Anon")) ? kb("Pss_Anon") : null };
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
async function open(srv, cell) {
  const browser = await chromium.launch({ executablePath: CHROME, args: ARGS });
  const ctx = await browser.newContext(MOBILE
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (MOBILE) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Performance.enable");
  await page.addInitScript(`window.__EMPTY=${cell.n === 0};(${INIT})(${JSON.stringify(cell.workload)})`);
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  const t0 = Date.now();
  await page.goto(`${srv.base}/${cell.arm}/`, { waitUntil: "load" });
  const okFound = await page.waitForFunction(() => window.__ok !== null, null, { timeout: 15000 }).then(() => true, () => false);
  await page.waitForFunction(() => window.__lcp !== null, null, { timeout: 2000 }).catch(() => {});
  const pids = await renderers(browser);
  return { browser, page, cdp, errors, t0, okFound, pids, one: pids && pids.length === 1 ? pids[0] : null };
}
const metrics = async cdp => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(x => [x.name, x.value]));
async function runSteps(s, cell, oracle) {
  const it = {};
  for (const name of cell.workload === "inventory" ? INV_STEPS : CAT_STEPS) {
    const arg = cell.workload === "inventory" ? inventoryStep(oracle, name) : CAT_QUERY;
    const a = await metrics(s.cdp);
    const r = await s.page.evaluate(STEP, [name, arg]);
    const b = await metrics(s.cdp);
    const correct = cell.workload === "inventory" ? inventoryCheck(oracle, name, r) : catalogCheck(cell, name, r);
    if (!correct && process.env.DEBUG) console.error("INCORRECT", cell.arm, name, JSON.stringify({ ...r, titles: undefined }).slice(0, 600), cell.workload === "inventory" ? JSON.stringify(oracle.vis().slice(0, 3)) + " n=" + oracle.vis().length : "");
    it[name] = { ms: r.ms, blankPx: r.blankPx, correct: correct ? 1 : 0, taskMs: (b.TaskDuration - a.TaskDuration) * 1000,
      layoutMs: ((b.LayoutDuration - a.LayoutDuration) + (b.RecalcStyleDuration - a.RecalcStyleDuration)) * 1000 };
  }
  return it;
}
function base(cell, order) {
  const a = cell.def;
  return { mode: CYCLES ? "cycles" : "cold", profile: PROFILE, [KEYCOL]: KEYVAL, order, arm: cell.arm, workload: cell.workload, kind: a.kind,
    renderer: a.renderer ?? null, features: a.features ?? null, fixture: a.fixture ?? a.data ?? null, transport: a.transport ?? null,
    mutation: a.mutation ?? null, n: cell.n, early: EARLY, late: LATE };
}
const write = (b, row) => { for (const [metric, value] of Object.entries(row)) appendFileSync(SAMPLES, JSON.stringify({ ...b, metric, value: value ?? null }) + "\n"); };

async function cold(srv, cell, order) {
  const s = await open(srv, cell);
  let peak = null;
  const mem = {};
  for (const [label, at] of [["early", EARLY], ["late", LATE]]) {
    while (Date.now() - s.t0 < at) {
      const p = s.one && readProc(s.one);
      if (p && (peak === null || p.pss > peak)) peak = p.pss;
      await new Promise(r => setTimeout(r, Math.min(250, Math.max(1, at - (Date.now() - s.t0)))));
    }
    const p = s.one ? readProc(s.one) : null;
    if (p && (peak === null || p.pss > peak)) peak = p.pss;
    const heap = await s.cdp.send("Runtime.getHeapUsage");
    mem[label] = { pssKiB: p?.pss ?? null, anonKiB: p?.anon ?? null, privateKiB: p?.priv ?? null, rssKiB: p?.rss ?? null, heapUnforcedBytes: heap.usedSize };
  }
  const doc = await s.page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    return { ok: window.__ok, lcp: window.__lcp, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd,
      elements: document.getElementsByTagName("*").length, liveRows: window.__L.cards().length,
      transfer: nav.transferSize + performance.getEntriesByType("resource").reduce((t, r) => t + r.transferSize, 0) };
  });
  const dom = await s.cdp.send("Memory.getDOMCounters").catch(() => null);
  for (let i = 0; i < 3; i++) await s.cdp.send("HeapProfiler.collectGarbage");
  const heapGc = await s.cdp.send("Runtime.getHeapUsage");
  const pAfterGc = s.one ? readProc(s.one) : null;
  const it = cell.n > 0 ? await runSteps(s, cell, cell.data ? new Oracle(cell.data) : null) : {};
  const maxLive = await s.page.evaluate(() => window.__L.cards().length);
  await s.browser.close();
  const steps = cell.workload === "inventory" ? INV_STEPS : CAT_STEPS;
  const row = {
    firstCorrectViewportMs: s.okFound ? doc.ok : null, domContentLoadedMs: doc.dcl, lcpMs: doc.lcp, loadMs: doc.load,
    elements: doc.elements, liveRows: doc.liveRows, liveRowsAfterInteraction: maxLive, transferBytes: doc.transfer,
    domNodes: dom?.nodes ?? null, jsListeners: dom?.jsEventListeners ?? null, rendererCount: s.pids ? s.pids.length : null,
    pssEarlyKiB: mem.early.pssKiB, pssLateKiB: mem.late.pssKiB, pssAnonLateKiB: mem.late.anonKiB, privateLateKiB: mem.late.privateKiB, rssLateKiB: mem.late.rssKiB,
    pssUnforcedPeakKiB: peak, pssAfterGcKiB: pAfterGc?.pss ?? null, pssAnonAfterGcKiB: pAfterGc?.anon ?? null,
    heapUnforcedEarlyBytes: mem.early.heapUnforcedBytes, heapUnforcedLateBytes: mem.late.heapUnforcedBytes, heapPostGcBytes: heapGc.usedSize,
    ...Object.fromEntries(steps.flatMap(k => [[k + "Ms", it[k]?.ms ?? null], [k + "TaskMs", it[k]?.taskMs ?? null],
      [k + "LayoutMs", it[k]?.layoutMs ?? null], [k + "BlankPx", it[k]?.blankPx ?? null], [k + "Correct", it[k]?.correct ?? null]])),
    pageErrors: s.errors.length, wallMs: Date.now() - s.t0,
  };
  write(base(cell, order), row);
  if (s.errors.length) appendFileSync(join(OUT, "errors.log"), `${cell.arm} ${BLOCK}: ${s.errors.join(" | ")}\n`);
  return row;
}

// Long session: N cycles of the full step list plus a return to the top.
const CHECK = new Set([0, 1, 10, 25, 50, 75, 100, 200, 500, 1000]);
async function cycles(srv, cell, order) {
  const s = await open(srv, cell);
  await new Promise(r => setTimeout(r, EARLY));
  const oracle = cell.data ? new Oracle(cell.data) : null;
  const row = { firstCorrectViewportMs: null, rendererCount: s.pids ? s.pids.length : null };
  let wrong = 0, cycleMs = [];
  const checkpoint = async k => {
    const p = s.one ? readProc(s.one) : null, heap = await s.cdp.send("Runtime.getHeapUsage");
    row[`pssKiB@${k}`] = p?.pss ?? null; row[`heapUnforcedBytes@${k}`] = heap.usedSize;
    row[`liveRows@${k}`] = await s.page.evaluate(() => window.__L.cards().length);
  };
  row.firstCorrectViewportMs = s.okFound ? await s.page.evaluate(() => window.__ok) : null;
  await checkpoint(0);
  for (let k = 1; k <= CYCLES; k++) {
    const t = performance.now();
    const it = await runSteps(s, cell, oracle);
    const back = await s.page.evaluate(STEP, ["scrollTop", null]);
    wrong += Object.values(it).filter(x => !x.correct).length + ((cell.workload === "inventory" ? inventoryCheck(oracle, "scrollTop", back) : catalogCheck(cell, "scrollTop", back)) ? 0 : 1);
    cycleMs.push(performance.now() - t);
    if (CHECK.has(k) || k === CYCLES) await checkpoint(k);
  }
  for (let i = 0; i < 3; i++) await s.cdp.send("HeapProfiler.collectGarbage");
  const heapGc = await s.cdp.send("Runtime.getHeapUsage"), pGc = s.one ? readProc(s.one) : null;
  await s.browser.close();
  cycleMs.sort((a, b) => a - b);
  Object.assign(row, { cycles: CYCLES, incorrectSteps: wrong, cycleMedianMs: cycleMs[cycleMs.length >> 1], cycleP95Ms: cycleMs[Math.floor(cycleMs.length * 0.95)],
    pssAfterGcKiB: pGc?.pss ?? null, pssAnonAfterGcKiB: pGc?.anon ?? null, heapPostGcBytes: heapGc.usedSize, pageErrors: s.errors.length, wallMs: Date.now() - s.t0 });
  write(base(cell, order), row);
  return row;
}

const srv = await serve(dirs);
const vb = await chromium.launch({ executablePath: CHROME, args: ARGS });
const version = vb.version(); await vb.close();
const metaPath = join(OUT, "meta.json");
const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : { runs: [], records: {} };
meta.runs.push({ date: new Date().toISOString(), chrome: version, node: process.version, profile: PROFILE, mode: CYCLES ? "cycles" : "cold",
  block: BLOCK, session: SESSION, seed: SEED, cycles: CYCLES,
  viewport: MOBILE ? "390x844 dpr3 mobile emulation, CPU 4x throttle (NOT a real device)" : "1280x900", args: ARGS, early: EARLY, late: LATE,
  catalogQuery: CAT_QUERY, inventoryQuery: INV_QUERY, cells: cells.map(c => c.arm), argv });
Object.assign(meta.records, records);
writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n");
const r = rng(SEED * 1000 + KEYVAL + (CYCLES ? 500 : 0));
let order = 0;
for (const cell of shuffle(cells, r)) {
  if (DONE.has(`${KEYVAL}|${cell.arm}`)) { order++; continue; }
  if (CYCLES && cell.n === 0) { order++; continue; }
  const row = await (CYCLES ? cycles : cold)(srv, cell, order++);
  const ok = Object.entries(row).filter(([k]) => k.endsWith("Correct")).map(([, v]) => v).join("");
  process.stdout.write(`${KEYVAL} ${cell.arm.padEnd(30)} ok=${row.firstCorrectViewportMs?.toFixed?.(1)} dcl=${row.domContentLoadedMs?.toFixed?.(1) ?? "-"} pss=${row.pssEarlyKiB ?? row["pssKiB@0"]}/${row.pssLateKiB ?? row[`pssKiB@${CYCLES}`]} r=${row.rendererCount} correct=${ok || (CYCLES ? "wrong:" + row.incorrectSteps : "-")} err=${row.pageErrors}\n`);
}
await srv.close();
