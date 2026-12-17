// Phase 4.0 C0 startup row-copy diagnostic. Historical C0 is built unchanged
// by the Phase 3 builder; the diagnostic variant C0-norowcopy is a copy of
// that build whose decode block keeps the parsed row arrays instead of
// mapping them into objects (the only edit, asserted to apply exactly once).
// Evidence per fresh browser: sampling heap profile from navigation to
// +3 s (allocation attributed to the top-level map callback), post-GC heap,
// unforced PSS at 2.5 s and 25 s (single renderer only, else null).
//
// Usage: node benchmarks/c0-rowcopy.mjs --out DIR [--fixture 5000] [--reps 10] [--late 25000]
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../browser/v4/pw.mjs";
import { serve } from "./server.mjs";
import { ROOT } from "./arms.mjs";
import { buildArm as buildV3Arm } from "../browser/v3/arms.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out"), FIX = opt("fixture", "5000"), REPS = Number(opt("reps", 10)), LATE = Number(opt("late", 25000)), EARLY = 2500;
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-default-apps",
  "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });

const OLD = `const recs = raw.map(r => ({ key: r[0], title: r[1], display: r[2], group: r[3], unit: r[4], sold: r[5] }));
raw = null;
const N = recs.length;
const key = i => recs[i].key, title = i => recs[i].title, display = i => recs[i].display;
const groupOf = i => recs[i].group;
const unit = i => recs[i].unit === null ? -1 : recs[i].unit;
const sold = i => recs[i].sold === 1;`;
const NEW = `const recs = raw;
raw = null;
const N = recs.length;
const key = i => recs[i][0], title = i => recs[i][1], display = i => recs[i][2];
const groupOf = i => recs[i][3];
const unit = i => recs[i][4] === null ? -1 : recs[i][4];
const sold = i => recs[i][5] === 1;`;

const def = { arm: `C0-${FIX}`, fixture: FIX, renderer: "fixed", features: "all", card: "grid", scrollRoot: "inner", section: true, containment: "none" };
const c0 = buildV3Arm(def);
const diag = join(ROOT, "tmp/v4/c0-norowcopy", FIX);
rmSync(diag, { recursive: true, force: true }); mkdirSync(diag, { recursive: true });
for (const n of ["index.html", "app.css"]) copyFileSync(join(c0.dist, n), join(diag, n));
const js = readFileSync(join(c0.dist, "app.js"), "utf8");
if (js.split(OLD).length !== 2) throw new Error("C0 decode block not found exactly once; historical C0 changed?");
writeFileSync(join(diag, "app.js"), js.replace(OLD, NEW));
// Remaining uses of record fields would silently read undefined: refuse.
if (/recs\[[^\]]*\]\.[a-z]/.test(js.replace(OLD, ""))) throw new Error("C0 reads record object fields outside the decode block");

function pss(pid) {
  try { return Number(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/m)[1]); } catch { return null; }
}
const dirs = { [`C0-${FIX}`]: c0.dist, [`C0-norowcopy-${FIX}`]: diag };
const srv = await serve(dirs);
writeFileSync(join(OUT, "meta.json"), JSON.stringify({ date: new Date().toISOString(), fixture: FIX, reps: REPS, late: LATE, argv,
  edit: { from: OLD, to: NEW }, historicalC0: c0.record ?? null }, null, 1) + "\n");
for (let rep = 0; rep < REPS; rep++) for (const arm of rep % 2 ? Object.keys(dirs) : Object.keys(dirs).reverse()) {
  const browser = await chromium.launch({ executablePath: CHROME, args: ARGS });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("HeapProfiler.enable");
  // Count collected objects too: the copy is transient, so live-only sampling would hide it.
  await cdp.send("HeapProfiler.startSampling", { samplingInterval: 4096, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  const t0 = Date.now();
  await page.goto(`${srv.base}/${arm}/`, { waitUntil: "load" });
  await page.waitForTimeout(Math.max(0, 3000 - (Date.now() - t0)));
  const { profile } = await cdp.send("HeapProfiler.stopSampling");
  // Allocation self size by function (sampled; includes objects already collected, so transient copies count).
  const by = new Map();
  const walk = n => { const k = `${n.callFrame.functionName || "(anon)"}:${n.callFrame.lineNumber}`; by.set(k, (by.get(k) || 0) + n.selfSize); n.children.forEach(walk); };
  walk(profile.head);
  const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const b = await browser.newBrowserCDPSession();
  const pids = (await b.send("SystemInfo.getProcessInfo")).processInfo.filter(p => p.type === "renderer").map(p => p.id);
  const one = pids.length === 1 ? pids[0] : null;
  while (Date.now() - t0 < EARLY) await new Promise(r => setTimeout(r, 50));
  const early = one ? pss(one) : null;
  while (Date.now() - t0 < LATE) await new Promise(r => setTimeout(r, 250));
  const late = one ? pss(one) : null;
  const heapUnforced = (await cdp.send("Runtime.getHeapUsage")).usedSize;
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  const heapGc = (await cdp.send("Runtime.getHeapUsage")).usedSize;
  const ok = await page.evaluate(() => document.querySelectorAll("#rows > li").length > 0 && !!document.querySelector("#rows > li h2")?.textContent);
  await browser.close();
  const row = { arm, fixture: FIX, rep, renderers: pids.length, pssEarlyKiB: early, pssLateKiB: late, heapUnforcedLateBytes: heapUnforced, heapPostGcBytes: heapGc,
    sampledAllocTopBytes: top, sampledAllocMapCallbackBytes: top.filter(([k]) => /^\(anon\):11$/.test(k)).reduce((s, [, v]) => s + v, 0), rendered: ok };
  appendFileSync(join(OUT, "rowcopy.jsonl"), JSON.stringify(row) + "\n");
  console.log(`${rep} ${arm.padEnd(22)} pss=${early}/${late} heapGc=${(heapGc / 1048576).toFixed(2)}MiB top=${top.slice(0, 3).map(([k, v]) => k + "=" + (v / 1024).toFixed(0) + "K").join(",")}`);
}
await srv.close();
