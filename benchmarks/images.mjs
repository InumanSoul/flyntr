// Phase 4.0 image-sidecar experiment (catalog, measured renderer).
// Arms (manifest): images none (text baseline) | reserved | natural. Image
// arms get the same bytes, cache policy (no-store), decoding=async,
// loading=eager and the same server delay per image (--delay ms), so the
// only difference between them is whether the box is reserved. Each sample:
// fresh browser; load; scroll-through (0.9 viewport steps every --step ms) to
// the end and back to the top; then return to a remembered scrollTop.
// Recorded: blank frames (rAF frames with an uncovered port), anchor drift
// (movement of the first fully visible card between two user steps, when no
// user scroll happened), return drift, peak/late PSS (single renderer only),
// post-GC heap, images complete.
//
// Usage: node benchmarks/images.mjs --out DIR --arms arms.json [--reps 10] [--delay 300] [--step 120]
import { mkdirSync, appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../browser/v4/pw.mjs";
import { serve } from "./server.mjs";
import { buildArm } from "./arms.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out"), REPS = Number(opt("reps", 10)), DELAY = Number(opt("delay", 300)), STEP_MS = Number(opt("step", 120));
const MANIFEST = JSON.parse(readFileSync(opt("arms"), "utf8"));
const PROFILE = opt("profile", MANIFEST.profile || "desktop"), MOBILE = PROFILE === "mobile-emulated";
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-default-apps",
  "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });
const dirs = {}, delays = {};
for (const a of MANIFEST.arms) {
  dirs[a.arm] = buildArm(a).dist;
  if (a.images && a.images !== "none") delays[a.arm] = [/^\/img\//, DELAY];
}

const PAGE = () => {
  const list = document.getElementById("list");
  const cards = () => [...document.querySelectorAll("#rows > li:not([hidden])")];
  const view = () => {
    const b = list.getBoundingClientRect(), top = b.top + list.clientTop, bottom = top + list.clientHeight;
    const vis = cards().map(c => [c, c.getBoundingClientRect()]).filter(([, r]) => r.height > 0 && r.bottom > top && r.top < bottom).sort((x, y) => x[1].top - y[1].top);
    let y = top, gap = 0;
    for (const [, r] of vis) { if (r.top > y + 1) gap = Math.max(gap, r.top - y); y = Math.max(y, r.bottom); }
    const more = list.scrollTop + list.clientHeight < list.scrollHeight - 1;
    if (more && bottom > y + 1 && vis.length) gap = Math.max(gap, bottom - y);
    return { vis, blank: vis.length ? gap : bottom - top, top, bottom };
  };
  const S = window.__S = { frames: 0, blankFrames: 0, maxBlank: 0, drift: [], run: true };
  const f = () => { if (!S.run) return; S.frames++; const v = view(); if (v.blank > 1) { S.blankFrames++; S.maxBlank = Math.max(S.maxBlank, v.blank); } requestAnimationFrame(f); };
  requestAnimationFrame(f);
  const anchor = () => { const v = view(), c = v.vis.find(([, r]) => r.top >= v.top); return c ? { key: c[0].dataset.key, off: c[1].top - v.top } : null; };
  const offOf = (a) => { const el = a && document.querySelector(`#rows > li[data-key="${CSS.escape(a.key)}"]`); if (!el) return null; return el.getBoundingClientRect().top - (list.getBoundingClientRect().top + list.clientTop); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const frames = n => new Promise(r => { const g = k => k ? requestAnimationFrame(() => g(k - 1)) : r(); g(n); });
  S.scrollThrough = async (stepMs) => {
    let remembered = null;
    const stepTo = async (top) => {
      list.scrollTop = top; await frames(2);
      const a = anchor();
      await wait(stepMs);
      const o = offOf(a);
      if (a && o !== null) S.drift.push(Math.abs(o - a.off)); else if (a) S.drift.push(null); // unmounted anchor = lost
    };
    const h = () => list.clientHeight * 0.9;
    while (list.scrollTop + list.clientHeight < list.scrollHeight - 1) {
      if (!remembered && list.scrollTop > (list.scrollHeight - list.clientHeight) * 0.4) { await frames(2); remembered = { top: list.scrollTop, a: anchor() }; }
      await stepTo(list.scrollTop + h());
    }
    while (list.scrollTop > 0) await stepTo(Math.max(0, list.scrollTop - h()));
    // Return: restore the remembered scroll offset; does the same card come back at the same place?
    list.scrollTop = remembered.top; await frames(4);
    const back = anchor();
    const off = offOf(remembered.a);
    return { returnSameCard: back?.key === remembered.a.key ? 1 : 0, returnDriftPx: off === null ? null : Math.abs(off - remembered.a.off) };
  };
};

function pss(pid) { try { return Number(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/m)[1]); } catch { return null; } }
const srv = await serve(dirs, { delays });
writeFileSync(join(OUT, "meta.json"), JSON.stringify({ date: new Date().toISOString(), profile: PROFILE, reps: REPS, delayMs: DELAY, stepMs: STEP_MS, argv, arms: MANIFEST.arms }, null, 1) + "\n");
for (let rep = 0; rep < REPS; rep++) for (const a of rep % 2 ? MANIFEST.arms : [...MANIFEST.arms].reverse()) {
  const browser = await chromium.launch({ executablePath: CHROME, args: ARGS });
  const ctx = await browser.newContext(MOBILE ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (MOBILE) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const errors = []; page.on("pageerror", e => errors.push(String(e)));
  await page.goto(`${srv.base}/${a.arm}/`, { waitUntil: "load" });
  const b = await browser.newBrowserCDPSession();
  const pids = (await b.send("SystemInfo.getProcessInfo")).processInfo.filter(p => p.type === "renderer").map(p => p.id);
  const one = pids.length === 1 ? pids[0] : null;
  let peak = null, stop = false;
  const poll = (async () => { while (!stop) { const p = one && pss(one); if (p && (peak === null || p > peak)) peak = p; await new Promise(r => setTimeout(r, 250)); } })();
  await page.evaluate(PAGE);
  await page.waitForTimeout(500);
  const ret = await page.evaluate(ms => window.__S.scrollThrough(ms), STEP_MS);
  await page.waitForTimeout(Math.max(DELAY * 2, 1000));
  const s = await page.evaluate(() => { const S = window.__S; S.run = false; const imgs = [...document.images]; return { frames: S.frames, blankFrames: S.blankFrames, maxBlankPx: S.maxBlank, drift: S.drift, imgs: imgs.length, complete: imgs.filter(i => i.complete && i.naturalWidth > 0).length }; });
  stop = true; await poll;
  const late = one ? pss(one) : null;
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  const heap = (await cdp.send("Runtime.getHeapUsage")).usedSize;
  await browser.close();
  const d = s.drift.filter(x => x !== null).sort((x, y) => x - y);
  const row = { arm: a.arm, images: a.images ?? "none", profile: PROFILE, rep, renderers: pids.length, frames: s.frames, blankFrames: s.blankFrames, maxBlankPx: s.maxBlankPx,
    anchorSteps: s.drift.length, anchorLost: s.drift.filter(x => x === null).length, anchorDriftMaxPx: d.at(-1) ?? null, anchorDriftSumPx: d.reduce((t, x) => t + x, 0),
    anchorDriftOver1px: d.filter(x => x > 1).length, ...ret, mountedImages: s.imgs, completeImages: s.complete,
    pssPeakKiB: peak, pssEndKiB: late, heapPostGcBytes: heap, pageErrors: errors.length };
  appendFileSync(join(OUT, "images.jsonl"), JSON.stringify(row) + "\n");
  console.log(`${rep} ${a.arm.padEnd(22)} blank=${row.blankFrames}/${row.frames} drift>1=${row.anchorDriftOver1px}/${row.anchorSteps} max=${row.anchorDriftMaxPx?.toFixed(1)} lost=${row.anchorLost} ret=${row.returnSameCard}/${row.returnDriftPx?.toFixed(1)} peak=${peak} err=${errors.length}`);
}
await srv.close();
