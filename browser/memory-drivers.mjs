// M3 memory attribution: does renderer memory grow with interaction cycles,
// and does the growth depend on the driver?
// One fresh browser per session. A cycle is: "+" on the first card, "-" on the
// first card, search "Sopa", clear search. That is stationary: the end state
// equals the start state.
// Drivers:
//   idle-blank      blank document, no input (renderer baseline drift)
//   idle            populated page, no input, same wall time as a CDP session
//   playwright      page.click / page.fill (Playwright actionability + injected script)
//   cdp             raw CDP Input.dispatchMouseEvent / Input.insertText / key events
//   inpage          one evaluate() loop: el.click(), value + input event
//   cdp-text        CDP text input into the search field only
//   cdp-click       CDP clicks on + and - only
//   cdp-free        CDP text input into an injected field with no listeners
//   assign          search field value writes with no event
// Checkpoints after 0, 10, 100, 1000 cycles, then after 30 s quiescent.
// Each checkpoint: 3x HeapProfiler.collectGarbage, then JS heap,
// DOM counters, and renderer PSS (only when exactly one renderer exists).
// Usage: node browser/memory-drivers.mjs <outDir> [--sessions 2] [--variants A,C] [--quiet-ms 30000]
import { mkdirSync, appendFileSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "./server.mjs";
import { variant, ROOT } from "./variants.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = argv[0];
const SESSIONS = Number(opt("sessions", 2));
const QUIET = Number(opt("quiet-ms", 30000));
const CHECK = [0, 10, 100, 1000].filter(c => c <= Number(opt("max", 1000)));
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-default-apps",
  "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });
const FILE = join(OUT, "samples.jsonl");

const dirs = { blank: join(ROOT, "tmp/blank") };
mkdirSync(dirs.blank, { recursive: true });
writeFileSync(join(dirs.blank, "index.html"), "<!doctype html><html lang=\"es-PY\"><meta charset=\"utf-8\"><title>blank</title>\n");
const V = { A: ["generated", "full"], C: ["generated", "windowed"], hC: ["handwritten", "windowed"] };
const vars = opt("variants", "A,C").split(",").filter(Boolean);
for (const v of vars) dirs[v] = variant(V[v][0], V[v][1], "200", { tag: `mem-${v}-200`, reuse: true });
// Phase 3: extra prebuilt dist directories, --dir NAME=path (repeatable).
argv.forEach((a, i) => { if (a === "--dir") { const e = argv[i + 1], k = e.slice(0, e.indexOf("=")); dirs[k] = e.slice(e.indexOf("=") + 1); vars.push(k); } });
const DRIVERS = opt("drivers", "idle,playwright,cdp,inpage").split(",");

async function pss(browser) {
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  await cdp.detach();
  const r = processInfo.filter(p => p.type === "renderer");
  if (r.length !== 1) return { pss: null, count: r.length };
  const roll = readFileSync(`/proc/${r[0].id}/smaps_rollup`, "utf8");
  const kb = k => Number((roll.match(new RegExp(`^${k}:\\s+(\\d+)`, "m")) || [])[1]);
  return { pss: kb("Pss"), privateDirty: kb("Private_Dirty"), count: 1 };
}

async function checkpoint(browser, cdp, base, label, cycles, t0) {
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  await new Promise(r => setTimeout(r, 100));
  const heap = await cdp.send("Runtime.getHeapUsage");
  const dom = await cdp.send("Memory.getDOMCounters");
  const p = await pss(browser);
  const row = { heapUsedBytes: heap.usedSize, heapTotalBytes: heap.totalSize, domNodes: dom.nodes, jsEventListeners: dom.jsEventListeners, documents: dom.documents,
    rendererPssKiB: p.pss, rendererPrivateDirtyKiB: p.privateDirty ?? null, rendererCount: p.count, elapsedMs: Date.now() - t0 };
  for (const [metric, value] of Object.entries(row)) appendFileSync(FILE, JSON.stringify({ ...base, checkpoint: label, cycles, metric, value: value ?? null }) + "\n");
  return row;
}

async function center(page, sel) {
  return page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, sel);
}

const PLUS = "#rows > li:not([hidden]) [data-step=\"1\"]", MINUS = "#rows > li:not([hidden]) [data-step=\"-1\"]";
const drivers = {
  async playwright(page, n) {
    for (let i = 0; i < n; i++) {
      await page.click(PLUS); await page.click(MINUS);
      await page.fill("#q", "Sopa"); await page.fill("#q", "");
    }
  },
  async cdp(page, n, cdp, pos) {
    const click = async ({ x, y }) => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    };
    for (let i = 0; i < n; i++) {
      await click(pos.plus); await click(pos.minus);
      await click(pos.q); await cdp.send("Input.insertText", { text: "Sopa" });
      for (let k = 0; k < 4; k++) {
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      }
    }
  },
  // Phase 3 split of the CDP cycle, to attribute A's residual growth.
  async "cdp-text"(page, n, cdp, pos) {
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...pos.q, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...pos.q, button: "left", clickCount: 1 });
    for (let i = 0; i < n; i++) {
      await cdp.send("Input.insertText", { text: "Sopa" });
      for (let k = 0; k < 4; k++) {
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      }
    }
  },
  async "cdp-click"(page, n, cdp, pos) {
    for (let i = 0; i < n; i++) for (const p of [pos.plus, pos.minus]) {
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...p, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p, button: "left", clickCount: 1 });
    }
  },
  async inpage(page, n) {
    await page.evaluate(async ({ n, PLUS, MINUS }) => {
      const q = document.getElementById("q");
      const frame = () => new Promise(r => requestAnimationFrame(r));
      for (let i = 0; i < n; i++) {
        document.querySelector(PLUS).click(); document.querySelector(MINUS).click();
        q.value = "Sopa"; q.dispatchEvent(new Event("input", { bubbles: true }));
        await frame();
        q.value = ""; q.dispatchEvent(new Event("input", { bubbles: true }));
        await frame();
      }
    }, { n, PLUS, MINUS });
  },
  async idle(page, n) { await page.waitForTimeout(n * 25); },
  // Phase 3 retention split: the same CDP text input into a field the app
  // never listens to (an injected <input>), and a value write with no event.
  async "cdp-free"(page, n, cdp) {
    const at = await page.evaluate(() => {
      let f = document.getElementById("__free");
      if (!f) { f = document.createElement("input"); f.id = "__free"; f.setAttribute("aria-hidden", "true"); f.style.cssText = "position:fixed;left:0;bottom:0;width:80px"; document.body.append(f); }
      const r = f.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
    for (let i = 0; i < n; i++) {
      await cdp.send("Input.insertText", { text: "Sopa" });
      for (let k = 0; k < 4; k++) {
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      }
    }
  },
  async assign(page, n) {
    await page.evaluate(async n => {
      const q = document.getElementById("q");
      for (let i = 0; i < n; i++) { q.value = "Sopa"; q.value = ""; if (i % 10 === 9) await new Promise(r => requestAnimationFrame(r)); }
    }, n);
  },
};

const srv = await serve(dirs);
const plan = [];
for (let s = 0; s < SESSIONS; s++) {
  plan.push({ v: "blank", driver: "idle-blank", s });
  for (const v of vars) for (const d of DRIVERS) plan.push({ v, driver: d, s });
}
const meta = { date: new Date().toISOString(), checkpoints: CHECK, quietMs: QUIET, sessions: SESSIONS, args: ARGS, cycle: "+ first card, - first card, search 'Sopa', clear", plan };
for (const { v, driver, s } of plan) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ARGS });
  meta.chrome = browser.version();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const errors = []; page.on("pageerror", e => errors.push(String(e)));
  await page.goto(`${srv.base}/${v}/`, { waitUntil: "load" });
  await page.waitForTimeout(300);
  const base = { variant: v, driver, session: s };
  const t0 = Date.now();
  let done = 0;
  const pos = v === "blank" ? null : { plus: await center(page, PLUS), minus: await center(page, MINUS), q: await center(page, "#q") };
  let last = await checkpoint(browser, cdp, base, "c0", 0, t0);
  for (const target of CHECK.slice(1)) {
    const n = target - done;
    if (driver === "idle-blank") await page.waitForTimeout(n * 25); else await drivers[driver](page, n, cdp, pos);
    done = target;
    last = await checkpoint(browser, cdp, base, `c${target}`, target, t0);
  }
  await page.waitForTimeout(QUIET);
  last = await checkpoint(browser, cdp, base, "quiet", done, t0);
  const state = v === "blank" ? null : await page.evaluate(() => ({ q: document.getElementById("q").value, visible: document.querySelectorAll("#rows > li:not([hidden])").length, qty: document.querySelector("#rows > li span")?.textContent }));
  appendFileSync(FILE, JSON.stringify({ ...base, checkpoint: "end", cycles: done, metric: "pageErrors", value: errors.length }) + "\n");
  console.log(`${v} ${driver} s${s} pss=${last.rendererPssKiB} heap=${(last.heapUsedBytes / 1e6).toFixed(2)}MB nodes=${last.domNodes} listeners=${last.jsEventListeners} state=${JSON.stringify(state)} errors=${errors.length} ${last.elapsedMs}ms`);
  await browser.close();
}
writeFileSync(join(OUT, "meta.json"), JSON.stringify(meta, null, 2) + "\n");
await srv.close();
