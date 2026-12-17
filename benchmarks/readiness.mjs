// Phase 4.0 readiness probes. Each probe is one fresh browser and one
// navigation; the action is issued with trusted input (Playwright mouse and
// keyboard, not dispatched events) the moment its control is attached to the
// DOM, which may be before the script has run. A first action "fails" when
// the page does not reach the correct state within SETTLE ms without any
// retry. Probes: search for the FINAL product's full name, category select,
// cart "+" on the first available card.
//
// Usage: node benchmarks/readiness.mjs --out DIR --arms arms.json [--reps 10]
//          [--profile desktop|mobile-emulated] [--settle 3000] [--seed 1]
import { mkdirSync, appendFileSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../browser/v4/pw.mjs";
import { serve } from "./server.mjs";
import { buildArm, ROOT } from "./arms.mjs";
import { fixturePath } from "../browser/v3/arms.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out"), REPS = Number(opt("reps", 10)), SETTLE = Number(opt("settle", 3000)), SEED = Number(opt("seed", 1));
const MANIFEST = JSON.parse(readFileSync(opt("arms"), "utf8"));
const PROFILE = opt("profile", MANIFEST.profile || "desktop"), MOBILE = PROFILE === "mobile-emulated";
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-default-apps",
  "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });
const ROWS = join(OUT, "probes.jsonl");
const DONE = new Set(existsSync(ROWS) ? readFileSync(ROWS, "utf8").split("\n").filter(Boolean).map(l => { const x = JSON.parse(l); return `${x.arm}|${x.probe}|${x.rep}`; }) : []);
const norm = s => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const dirs = {}, cells = [];
for (const a of MANIFEST.arms) {
  const { dist } = buildArm(a);
  dirs[a.arm] = dist;
  const menu = JSON.parse(readFileSync(a.data ? join(ROOT, a.data) : fixturePath(a.fixture), "utf8"));
  if (!menu.products.length) continue;
  cells.push({ arm: a.arm, def: a, menu });
}

// In-page watcher: checks the expected state every animation frame from the
// moment of input; the rAF timestamp of the first frame that shows it is the
// "first correct result" (named proxy for the next presented frame).
const WATCH = (exp) => {
  window.__probe = null;
  const check = () => {
    // Cards are identified by their heading (A1 full rows carry no data-key).
    if (exp.kind === "cart") {
      const li = [...document.querySelectorAll("#rows > li")].find(l => l.querySelector("h2")?.textContent === exp.key);
      return li?.querySelector("span")?.textContent === "1" && /·\s*1\s*·/.test(document.getElementById("summary")?.textContent ?? "");
    }
    const box = document.getElementById("list"), b = box.getBoundingClientRect();
    const keys = [...document.querySelectorAll("#rows > li:not([hidden])")].filter(c => { const r = c.getBoundingClientRect(); return r.height > 0 && r.bottom > b.top && r.top < b.bottom; }).map(c => c.querySelector("h2")?.textContent);
    const set = new Set(exp.keys);
    return keys.length > 0 && keys[0] === exp.keys[0] && keys.every(k => set.has(k));
  };
  const f = t => { if (check()) window.__probe = { at: t, now: performance.now() }; else requestAnimationFrame(f); };
  requestAnimationFrame(f);
};
function expected(cell, probe, arg) {
  const ps = cell.menu.products;
  if (probe === "search") return { kind: "keys", keys: ps.filter(p => norm(p.name).includes(norm(arg))).map(p => p.name) };
  if (probe === "category") return { kind: "keys", keys: ps.filter(p => p.category === arg).map(p => p.name) };
  return { kind: "cart", key: ps.find(p => p.id === arg).name };
}

async function probe(srv, cell, name, rep) {
  const browser = await chromium.launch({ executablePath: CHROME, args: ARGS });
  const ctx = await browser.newContext(MOBILE ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  if (MOBILE) { const cdp = await ctx.newCDPSession(page); await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 }); }
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  const last = cell.menu.products.at(-1), cat = cell.menu.categories?.[3]?.id ?? null;
  const firstAvail = cell.menu.products.find(p => p.available !== false);
  const arg = name === "search" ? last.name : name === "category" ? cat : firstAvail.id;
  await page.goto(`${srv.base}/${cell.arm}/`, { waitUntil: "commit" });
  const sel = name === "search" ? "#q:not([disabled])" : name === "category" ? "#group:not([disabled])"
    : `xpath=//ul[@id="rows"]/li[h2[.=${JSON.stringify(firstAvail.name)}]]//button[@data-step="1"][not(@disabled)]`;
  // First visible enabled control.
  await page.waitForSelector(sel, { state: "visible", timeout: 15000 });
  const before = await page.evaluate(() => ({ t: performance.now(), rs: document.readyState, dcl: performance.getEntriesByType("navigation")[0]?.domContentLoadedEventEnd || 0 }));
  await page.evaluate(WATCH, expected(cell, name, arg));
  // Trusted input only, issued immediately, never retried.
  if (name === "search") { await page.click("#q", { noWaitAfter: true }); await page.keyboard.type(arg); }
  else if (name === "category") await page.selectOption("#group", arg, { noWaitAfter: true });
  else await page.click(sel, { noWaitAfter: true });
  const issued = await page.evaluate(() => performance.now());
  const got = await page.waitForFunction(() => window.__probe, null, { timeout: SETTLE, polling: 50 }).then(h => h.jsonValue(), () => null);
  const ok = !!got, okAt = got?.at ?? null;
  const nav = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; return { dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd }; });
  await browser.close();
  const row = { profile: PROFILE, arm: cell.arm, renderer: cell.def.renderer ?? null, kind: cell.def.kind, n: cell.menu.products.length, probe: name, rep,
    controlVisibleEnabledMs: before.t, readyStateAtAction: before.rs, actionIssuedMs: issued, beforeDcl: before.dcl ? 0 : 1,
    correctAtMs: okAt, firstActionFailed: ok ? 0 : 1, domContentLoadedMs: nav.dcl, loadMs: nav.load, pageErrors: errors.length };
  appendFileSync(ROWS, JSON.stringify(row) + "\n");
  return row;
}

const srv = await serve(dirs);
writeFileSync(join(OUT, "meta.json"), JSON.stringify({ date: new Date().toISOString(), node: process.version, profile: PROFILE, reps: REPS, settle: SETTLE, argv,
  viewport: MOBILE ? "390x844 dpr3 mobile emulation, CPU 4x throttle (NOT a real device)" : "1280x900" }, null, 1) + "\n");
// Interleave arms per repetition so drift hits every arm alike.
for (let rep = 0; rep < REPS; rep++) for (const cell of (rep + SEED) % 2 ? cells : [...cells].reverse()) for (const name of ["search", "category", "cart"]) {
  if (DONE.has(`${cell.arm}|${name}|${rep}`)) continue;
  const r = await probe(srv, cell, name, rep);
  console.log(`${rep} ${cell.arm.padEnd(24)} ${name.padEnd(8)} at=${r.actionIssuedMs.toFixed(1)} rs=${r.readyStateAtAction} ok=${r.correctAtMs?.toFixed(1) ?? "FAIL"} dcl=${r.domContentLoadedMs.toFixed(1)}`);
}
await srv.close();
