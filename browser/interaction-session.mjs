// M3 interaction + memory sessions with the brief's workload.
// One fresh browser per session; 100 cycles per session. A cycle:
//   type "lomito" one key at a time, select c3, clear both filters,
//   scroll to the last available product, add it, remove it, return to top.
// Then, once per session, a wheel pass with matched distance and speed
// (60 ticks x 200 px at ~16 ms), checking for blank windows each frame.
// Assertions each cycle: match counts after search and after category,
// first visible ID at top, the target card visible after the scroll, cart 0
// at the end. Latency is an in-page approximation: event.timeStamp to a
// MessageChannel task after the next animation frame. It is NOT field INP.
// Memory: forced-GC snapshots at cycle 0 and 100 (+5 s quiet), unforced
// renderer PSS every 10 cycles (peak), kept separate. Heap and PSS never summed.
// Usage: node browser/interaction-session.mjs <outDir> --variants gen-full,gen-windowed --sizes 200,1000 --sessions 5 [--cycles 100] [--seed 7] [--profile desktop]
import { mkdirSync, appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "./server.mjs";
import { variant, ROOT } from "./variants.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = argv[0];
const VARS = opt("variants", "gen-full,gen-windowed").split(",");
const SIZES = opt("sizes", "200").split(",");
const SESSIONS = Number(opt("sessions", 5)), CYCLES = Number(opt("cycles", 100)), SEED = Number(opt("seed", 7));
const PROFILE = opt("profile", "desktop");
const MOBILE = PROFILE === "mobile-emulated";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-default-apps",
  "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });
const FILE = join(OUT, "samples.jsonl");

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const shuffle = (xs, r) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const norm = s => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

const dirs = {}, cells = [];
for (const v of VARS) for (const size of SIZES) {
  const [impl, strategy] = v.split("-");
  const key = `${v}-${size}`;
  dirs[key] = variant(impl === "gen" ? "generated" : "handwritten", strategy, size, { tag: `bench-${key}`, reuse: true });
  const menu = JSON.parse(readFileSync(join(ROOT, "fixtures/scale", size, "menu.json"), "utf8"));
  const P = menu.products;
  const lom = P.filter(p => norm(p.name).includes("lomito"));
  const last = P.map((p, i) => [p, i]).filter(([p]) => p.available).pop();
  cells.push({ key, impl, strategy, size: Number(size), expect: { search: lom.length, category: lom.filter(p => p.category === "c3").length, lastId: last[0].id, lastIndex: last[1], firstId: P[0].id } });
}

const HARNESS = () => {
  window.__lat = []; window.__frames = [];
  const mark = (kind, ts) => requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => window.__lat.push([kind, performance.now() - ts]); ch.port2.postMessage(0); });
  document.addEventListener("input", e => mark("search", e.timeStamp), true);
  document.addEventListener("change", e => mark("category", e.timeStamp), true);
  document.addEventListener("click", e => { if (e.target.closest && e.target.closest("button")) mark("click", e.timeStamp); }, true);
};
const MATCHES = () => {
  const lis = [...document.querySelectorAll("#rows > li:not([hidden])")];
  if (!lis.length) return 0;
  const set = lis[0].getAttribute("aria-setsize");
  return set !== null ? Number(set) : lis.length;
};
const FIRST_VISIBLE = () => {
  const l = document.getElementById("list").getBoundingClientRect();
  const li = [...document.querySelectorAll("#rows > li:not([hidden])")].find(li => { const r = li.getBoundingClientRect(); return r.height > 0 && r.bottom > l.top + 1 && r.top < l.bottom - 1; });
  return li ? "p" + li.querySelector("h2").textContent.split(" ").pop() : null;
};

async function pss(browser) {
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  await cdp.detach();
  const r = processInfo.filter(p => p.type === "renderer");
  if (r.length !== 1) return { pss: null, count: r.length };
  const roll = readFileSync(`/proc/${r[0].id}/smaps_rollup`, "utf8");
  const kb = k => Number((roll.match(new RegExp(`^${k}:\\s+(\\d+)`, "m")) || [])[1]);
  return { pss: kb("Pss"), privateDirty: kb("Private_Dirty"), privateClean: kb("Private_Clean"), count: 1, pid: r[0].id };
}

async function session(srv, cell, s, order) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ARGS });
  const ctx = await browser.newContext(MOBILE ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (MOBILE) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.addInitScript(`(${HARNESS})()`);
  const errors = []; page.on("pageerror", e => errors.push(String(e)));
  await page.goto(`${srv.base}/${cell.key}/`, { waitUntil: "load" });
  await page.waitForTimeout(300);
  const base = { profile: PROFILE, variant: cell.key, impl: cell.impl, strategy: cell.strategy, size: cell.size, session: s, order };
  const put = (metric, value, extra = {}) => appendFileSync(FILE, JSON.stringify({ ...base, ...extra, metric, value: value ?? null }) + "\n");
  const gcSnap = async label => {
    for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
    await page.waitForTimeout(100);
    const heap = await cdp.send("Runtime.getHeapUsage"), dom = await cdp.send("Memory.getDOMCounters"), p = await pss(browser);
    put("gcHeapUsedBytes", heap.usedSize, { checkpoint: label }); put("gcDomNodes", dom.nodes, { checkpoint: label });
    put("gcJsEventListeners", dom.jsEventListeners, { checkpoint: label }); put("gcRendererPssKiB", p.pss, { checkpoint: label });
    put("gcRendererPrivateKiB", p.pss === null ? null : p.privateDirty + p.privateClean, { checkpoint: label }); put("rendererCount", p.count, { checkpoint: label });
    return p;
  };
  await gcSnap("c0");
  const failures = { search: 0, category: 0, scroll: 0, top: 0, cart: 0 };
  let peak = 0;
  const E = cell.expect;
  for (let c = 0; c < CYCLES; c++) {
    await page.click("#q");
    for (const ch of "lomito") await page.keyboard.press(ch);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    if (await page.evaluate(MATCHES) !== E.search) failures.search++;
    await page.selectOption("#group", "c3");
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    if (await page.evaluate(MATCHES) !== E.category) failures.category++;
    await page.fill("#q", ""); await page.selectOption("#group", "");
    // scroll to the last available product (programmatic jump, then wait for it to mount)
    const found = await page.evaluate(async ({ idx, id }) => {
      const list = document.getElementById("list");
      const S = document.querySelector("#rows > li")?.getBoundingClientRect().height || 80;
      list.scrollTop = idx * S - list.clientHeight / 2;
      for (let f = 0; f < 10; f++) {
        await new Promise(r => requestAnimationFrame(r));
        const li = document.querySelector(`#rows > li[data-key="${id}"]`) || [...document.querySelectorAll("#rows > li")].find(l => l.querySelector("h2")?.textContent.endsWith(" " + id.slice(1)));
        if (li) { const r = li.getBoundingClientRect(), l = list.getBoundingClientRect(); if (r.bottom > l.top && r.top < l.bottom) return true; }
      }
      return false;
    }, { idx: E.lastIndex, id: E.lastId });
    if (!found) failures.scroll++;
    else {
      // real pointer clicks at the buttons' centres (no selector engine over N cards)
      for (const step of ["1", "-1"]) {
        const pt = await page.evaluate(({ num, step }) => {
          const li = [...document.querySelectorAll("#rows > li")].find(l => l.querySelector("h2")?.textContent.endsWith(" " + num));
          const r = li.querySelector(`[data-step="${step}"]`).getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, { num: E.lastId.slice(1), step });
        await page.mouse.click(pt.x, pt.y);
      }
    }
    await page.evaluate(() => { document.getElementById("list").scrollTop = 0; });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const fv = await page.evaluate(FIRST_VISIBLE);
    if (fv !== E.firstId) failures.top++;
    if (!(await page.evaluate(() => /· 0 ·/.test(document.getElementById("summary").textContent)))) failures.cart++;
    if (c % 10 === 9) { const p = await pss(browser); if (p.pss !== null && p.pss > peak) peak = p.pss; }
  }
  // wheel pass: matched distance and speed, blank-window and long-frame check
  const box = await page.locator("#list").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.evaluate(() => {
    window.__wheel = { frames: 0, blank: 0, long: 0, last: performance.now(), on: true };
    const list = document.getElementById("list");
    const tick = () => {
      const w = window.__wheel; if (!w.on) return;
      const now = performance.now(); if (now - w.last > 50) w.long++; w.last = now; w.frames++;
      const l = list.getBoundingClientRect();
      for (const y of [l.top + 4, (l.top + l.bottom) / 2, l.bottom - 4]) {
        const el = document.elementFromPoint(l.left + l.width / 2, y);
        if (!el || !el.closest("#rows > li")) { w.blank++; break; }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for (let i = 0; i < 60; i++) { await page.mouse.wheel(0, 200); await page.waitForTimeout(16); }
  await page.waitForTimeout(200);
  const wheel = await page.evaluate(() => { window.__wheel.on = false; return window.__wheel; });
  const lat = await page.evaluate(() => window.__lat);
  for (const kind of ["search", "category", "click"]) {
    const xs = lat.filter(l => l[0] === kind).map(l => l[1]).sort((a, b) => a - b);
    put(`${kind}LatencyMedianMs`, xs.length ? xs[Math.floor(xs.length / 2)] : null);
    put(`${kind}LatencyP95Ms`, xs.length ? xs[Math.min(xs.length - 1, Math.ceil(0.95 * xs.length) - 1)] : null);
    put(`${kind}Events`, xs.length);
  }
  put("wheelFrames", wheel.frames); put("wheelBlankFrames", wheel.blank); put("wheelLongFrames", wheel.long);
  put("unforcedPeakRendererPssKiB", peak || null);
  for (const [k, v] of Object.entries(failures)) put(`fail_${k}`, v);
  put("pageErrors", errors.length);
  await page.waitForTimeout(5000);
  const end = await gcSnap(`c${CYCLES}`);
  console.log(`${cell.key} s${s} fail=${JSON.stringify(failures)} wheel=${wheel.frames}/${wheel.blank}/${wheel.long} lat(search p50)=${(lat.filter(l => l[0] === "search").map(l => l[1]).sort((a, b) => a - b)[Math.floor(lat.filter(l => l[0] === "search").length / 2)] ?? NaN).toFixed(1)} pss=${end.pss} peak=${peak} err=${errors.length}`);
  await browser.close();
}

const srv = await serve(dirs);
const metaPath = join(OUT, "meta.json");
const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : { runs: [] };
meta.runs.push({ date: new Date().toISOString(), argv, seed: SEED, cycles: CYCLES, sessions: SESSIONS, profile: PROFILE, args: ARGS, cells: cells.map(c => ({ key: c.key, expect: c.expect })) });
writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n");
const r = rng(SEED);
let order = 0;
for (let s = 0; s < SESSIONS; s++) for (const cell of shuffle(cells, r)) await session(srv, cell, s, order++);
await srv.close();
