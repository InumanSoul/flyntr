// Phase 3 interaction + memory sessions over arms. One fresh browser per
// session, CYCLES cycles. A cycle: type "lomito" key by key, (all features:
// select c3), clear, reveal the last available product, (all features: add
// then remove it), return to top. Then one wheel pass (60 x 200 px at 16 ms)
// checking blank frames, long frames and in-viewport layout shift (cards
// moving relative to each other), and a focus probe (focus a card's button,
// scroll to the end, check focus survived). Latency: event.timeStamp to a
// MessageChannel task after the next frame (an in-page approximation, not
// field INP). Memory: forced-GC snapshots at c0, c10 and c<CYCLES> (+5 s),
// unforced PSS every 10 cycles. Heap and PSS are never summed.
// Usage: node browser/v3/sessions-v3.mjs --out DIR --arms arms.json --only a,b
//        [--sessions 10] [--cycles 100] [--seed 7] [--profile desktop]
import { mkdirSync, appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "../server.mjs";
import { buildArm, ROOT } from "./arms.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out");
const ARMS = JSON.parse(readFileSync(opt("arms"), "utf8")).arms.filter(a => !opt("only") || opt("only").split(",").includes(a.arm));
const SESSIONS = Number(opt("sessions", 10)), CYCLES = Number(opt("cycles", 100)), SEED = Number(opt("seed", 7));
const START = Number(opt("start", 0));
const PROFILE = opt("profile", "desktop"), MOBILE = PROFILE === "mobile-emulated";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-default-apps",
  "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });
const FILE = join(OUT, "samples.jsonl");
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const shuffle = (xs, r) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const dirs = {}, cells = [];
for (const a of ARMS) {
  dirs[a.arm] = buildArm(a, { reuse: true }).dist;
  const P = JSON.parse(readFileSync(join(ROOT, "tmp/v3/arms", a.arm, "menu.json"), "utf8")).products;
  const full = a.features === "all";
  const lom = P.filter(p => p.name.toLowerCase().includes("lomito"));
  const lastI = full ? P.map((p, i) => [p, i]).filter(([p]) => p.available).pop()[1] : P.length - 1;
  cells.push({ arm: a.arm, def: a, full, expect: { search: lom.length, category: lom.filter(p => p.category === "c3").length, lastIndex: lastI } });
}

const HARNESS = () => {
  window.__lat = [];
  const mark = (kind, ts) => requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => window.__lat.push([kind, performance.now() - ts]); ch.port2.postMessage(0); });
  document.addEventListener("input", e => mark("search", e.timeStamp), true);
  document.addEventListener("change", e => mark("category", e.timeStamp), true);
  document.addEventListener("click", e => { if (e.target.closest && e.target.closest("button")) mark("click", e.timeStamp); }, true);
  const L = window.__L = {
    cards: () => [...document.querySelectorAll("#rows > li:not([hidden]), [data-testid^='p-p']")],
    title: c => (c.querySelector("h2") || c.firstElementChild)?.textContent ?? "",
    idx: c => Number((L.title(c).match(/(\d+)$/) || [])[1]),
    box: () => document.getElementById("list") || document.getElementById("rows") || document.querySelector("[data-testid='list']"),
    sc: () => { const b = L.box(); return ["auto", "scroll"].includes(getComputedStyle(b).overflowY) ? b : document.scrollingElement; },
    region: () => { const s = L.sc(), b = L.box().getBoundingClientRect(); const [t, h] = s === document.scrollingElement ? [0, innerHeight] : [s.getBoundingClientRect().top + s.clientTop, s.clientHeight]; return [Math.max(t, b.top), Math.min(t + h, b.bottom), b.left, b.right]; },
    // The part of the region inside the window, for blank checks: at 390x844 the
    // 70vh scroller ends below the viewport.
    visible: () => { const [t, b, l, r] = L.region(); return [Math.max(t, 0), Math.min(b, innerHeight), l, r]; },
    frames: (n = 2) => new Promise(r => { const f = k => k ? requestAnimationFrame(() => f(k - 1)) : r(); f(n); }),
    matches: () => { const c = L.cards(); if (!c.length) return 0; const s = c[0].getAttribute("aria-setsize"); return s !== null ? Number(s) : c.length; },
    firstVisible: () => { const [t, b] = L.region(); const c = L.cards().map(x => [x, x.getBoundingClientRect()]).filter(([, r]) => r.height > 0 && r.bottom > t + 1 && r.top < b - 1).sort((x, y) => x[1].top - y[1].top)[0]; return c ? L.idx(c[0]) : null; },
    async reveal(k) {
      const s = L.sc();
      for (let t = 0; t < 40; t++) {
        const [top, bottom] = L.region();
        const c = L.cards().find(x => L.idx(x) === k);
        if (c) { const r = c.getBoundingClientRect(); if (r.top >= top - 1 && r.bottom <= bottom + 1) return true; s.scrollTop += r.top - (top + bottom) / 2 + r.height / 2; }
        else {
          const v = L.cards().map(x => [L.idx(x), x.getBoundingClientRect().height]).filter(([i]) => Number.isFinite(i));
          const lo = Math.min(...v.map(x => x[0])), hi = Math.max(...v.map(x => x[0])), avg = v.reduce((a, x) => a + x[1], 0) / v.length || 80;
          s.scrollTop += (k < lo ? k - lo : k - hi) * avg;
        }
        await L.frames(2);
      }
      return false;
    },
  };
};

async function pss(browser) {
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  await cdp.detach();
  const r = processInfo.filter(p => p.type === "renderer");
  if (r.length !== 1) return { pss: null, count: r.length };
  const roll = readFileSync(`/proc/${r[0].id}/smaps_rollup`, "utf8");
  const kb = k => Number((roll.match(new RegExp(`^${k}:\\s+(\\d+)`, "m")) || [])[1]);
  return { pss: kb("Pss"), priv: kb("Private_Dirty") + kb("Private_Clean"), count: 1 };
}

async function session(srv, cell, s, order) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ARGS });
  const ctx = await browser.newContext(MOBILE ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (MOBILE) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.addInitScript(`(${HARNESS})()`);
  const errors = []; page.on("pageerror", e => errors.push(String(e)));
  await page.goto(`${srv.base}/${cell.arm}/`, { waitUntil: "load" });
  await page.waitForTimeout(300);
  const d = cell.def;
  const base = { profile: PROFILE, arm: cell.arm, renderer: d.renderer, card: d.card ?? null, scrollRoot: d.scrollRoot, features: d.features, fixture: d.fixture, session: s, order };
  const put = (metric, value, extra = {}) => appendFileSync(FILE, JSON.stringify({ ...base, ...extra, metric, value: value ?? null }) + "\n");
  const gcSnap = async label => {
    for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
    await page.waitForTimeout(100);
    const heap = await cdp.send("Runtime.getHeapUsage"), dom = await cdp.send("Memory.getDOMCounters"), p = await pss(browser);
    put("gcHeapUsedBytes", heap.usedSize, { checkpoint: label }); put("gcDomNodes", dom.nodes, { checkpoint: label });
    put("gcJsEventListeners", dom.jsEventListeners, { checkpoint: label }); put("gcRendererPssKiB", p.pss, { checkpoint: label });
    put("gcRendererPrivateKiB", p.priv ?? null, { checkpoint: label }); put("rendererCount", p.count, { checkpoint: label });
    return p;
  };
  await gcSnap("c0");
  const failures = { search: 0, category: 0, scroll: 0, top: 0, cart: 0 };
  let peak = 0, peakLive = 0;
  const E = cell.expect, q = (await page.$("#q")) ? "#q" : "[data-testid='q']";
  for (let c = 0; c < CYCLES; c++) {
    await page.click(q);
    for (const ch of "lomito") await page.keyboard.press(ch);
    await page.evaluate(() => __L.frames(2));
    if (await page.evaluate(() => __L.matches()) !== E.search) failures.search++;
    if (cell.full) {
      await page.selectOption("#group", "c3");
      await page.evaluate(() => __L.frames(2));
      if (await page.evaluate(() => __L.matches()) !== E.category) failures.category++;
      await page.selectOption("#group", "");
    }
    await page.fill(q, "");
    await page.evaluate(() => __L.frames(2));
    const found = await page.evaluate(k => __L.reveal(k), E.lastIndex);
    if (!found) failures.scroll++;
    else if (cell.full) {
      for (const step of ["1", "-1"]) {
        const pt = await page.evaluate(({ k, step }) => {
          const li = __L.cards().find(l => __L.idx(l) === k);
          const r = li.querySelector(`[data-step="${step}"]`).getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, { k: E.lastIndex, step });
        await page.mouse.click(pt.x, pt.y);
      }
      if (!(await page.evaluate(() => /· 0 ·/.test(document.getElementById("summary").textContent)))) failures.cart++;
    }
    const live = await page.evaluate(() => __L.cards().length);
    if (live > peakLive) peakLive = live;
    await page.evaluate(async () => { __L.sc().scrollTop = 0; await __L.frames(3); });
    if (await page.evaluate(() => __L.firstVisible()) !== 0) failures.top++;
    if (c === 9) await gcSnap("c10");
    if (c % 10 === 9) { const p = await pss(browser); if (p.pss !== null && p.pss > peak) peak = p.pss; }
  }
  // wheel pass
  const reg = await page.evaluate(() => __L.region());
  await page.mouse.move((reg[2] + reg[3]) / 2, (reg[0] + reg[1]) / 2);
  await page.evaluate(() => {
    const w = window.__wheel = { frames: 0, blank: 0, long: 0, shift: 0, maxShift: 0, last: performance.now(), on: true, prev: null };
    const tick = () => {
      if (!w.on) return;
      const now = performance.now(); if (now - w.last > 50) w.long++; w.last = now; w.frames++;
      const [t, b, l, r] = __L.visible();
      for (const y of [t + 4, (t + b) / 2, b - 4]) { const el = document.elementFromPoint((l + r) / 2, y); if (!el || !el.closest("#rows > li, [data-testid^='p-p']")) { w.blank++; break; } }
      const pos = new Map(__L.cards().map(c => [__L.idx(c), c.getBoundingClientRect().top]).filter(([, y]) => y > t - 200 && y < b + 200));
      if (w.prev) {
        const ds = [...pos].filter(([k]) => w.prev.has(k)).map(([k, y]) => y - w.prev.get(k));
        if (ds.length > 1) { const sp = Math.max(...ds) - Math.min(...ds); if (sp > 2) w.shift++; if (sp > w.maxShift) w.maxShift = sp; }
      }
      w.prev = pos;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for (let i = 0; i < 60; i++) { await page.mouse.wheel(0, 200); await page.waitForTimeout(16); }
  await page.waitForTimeout(200);
  const wheel = await page.evaluate(() => { window.__wheel.on = false; const { prev, ...w } = window.__wheel; return w; });
  // focus probe (all features: a card's + button; reduced: skipped)
  let dropped = null;
  if (cell.full) {
    await page.evaluate(async () => { __L.sc().scrollTop = 0; await __L.frames(3); });
    await page.focus("#rows > li:not([hidden]) [data-step='1']");
    dropped = await page.evaluate(async () => {
      const a = document.activeElement, s = __L.sc();
      for (let i = 0; i < 4; i++) { s.scrollTop = s.scrollHeight; await __L.frames(3); }
      const ok = document.activeElement === a && document.contains(a);
      s.scrollTop = 0; await __L.frames(3);
      return ok ? 0 : 1;
    });
  }
  const lat = await page.evaluate(() => window.__lat);
  for (const kind of ["search", "category", "click"]) {
    const xs = lat.filter(l => l[0] === kind).map(l => l[1]).sort((a, b) => a - b);
    put(`${kind}LatencyMedianMs`, xs.length ? xs[Math.floor(xs.length / 2)] : null);
    put(`${kind}LatencyP95Ms`, xs.length ? xs[Math.min(xs.length - 1, Math.ceil(0.95 * xs.length) - 1)] : null);
    put(`${kind}Events`, xs.length);
  }
  put("wheelFrames", wheel.frames); put("wheelBlankFrames", wheel.blank); put("wheelLongFrames", wheel.long);
  put("wheelShiftFrames", wheel.shift); put("wheelMaxShiftPx", wheel.maxShift);
  put("droppedFocus", dropped); put("peakLiveRows", peakLive);
  put("fallback", await page.evaluate(() => document.documentElement.dataset.windowFallback ? 1 : 0));
  put("unforcedPeakRendererPssKiB", peak || null);
  for (const [k, v] of Object.entries(failures)) put(`fail_${k}`, v);
  put("pageErrors", errors.length);
  await page.waitForTimeout(5000);
  const end = await gcSnap(`c${CYCLES}`);
  console.log(`${cell.arm} s${s} fail=${JSON.stringify(failures)} wheel=${wheel.frames}/${wheel.blank}/${wheel.long}/${wheel.shift} focusDrop=${dropped} live=${peakLive} pss=${end.pss} peak=${peak} err=${errors.length}`);
  await browser.close();
}

const srv = await serve(dirs);
const metaPath = join(OUT, "meta.json");
const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : { runs: [] };
meta.runs.push({ date: new Date().toISOString(), argv, seed: SEED, cycles: CYCLES, sessions: SESSIONS, profile: PROFILE, args: ARGS, cells: cells.map(c => ({ arm: c.arm, expect: c.expect })) });
writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n");
const r = rng(SEED);
let order = 0;
// Resume: skip (session, arm) pairs whose final checkpoint is on disk.
const DONE = new Set();
if (existsSync(FILE)) for (const l of readFileSync(FILE, "utf8").split("\n")) {
  try { const x = JSON.parse(l); if (x.checkpoint === `c${CYCLES}` && x.metric === "rendererCount") DONE.add(`${x.session}|${x.arm}`); } catch {}
}
for (let s = 0; s < SESSIONS; s++) for (const cell of shuffle(cells, r)) { if (s >= START && !DONE.has(`${s}|${cell.arm}`)) await session(srv, cell, s, order); order++; }
await srv.close();
