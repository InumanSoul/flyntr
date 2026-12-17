// Phase 4.0 DCL trace. Explains where time goes before DOMContentLoaded for
// each arm without modifying frozen code: one fresh browser per sample with a
// Chrome trace (devtools.timeline + V8 CPU samples). Per sample it reports the
// main-thread time before DCL split into HTML parse, script evaluation
// (app.js top level), style/layout, paint, and the top JavaScript functions by
// self time (sampled; attribution is approximate at ~0.1 ms resolution).
//
// Usage: node benchmarks/dcl-trace.mjs --out DIR --arms arms.json [--reps 10]
import { mkdirSync, appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../browser/v4/pw.mjs";
import { serve } from "./server.mjs";
import { buildArm } from "./arms.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out"), REPS = Number(opt("reps", 10));
const MANIFEST = JSON.parse(readFileSync(opt("arms"), "utf8"));
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-default-apps",
  "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--disable-features=SpareRendererForSitePerProcess"];
const CATS = ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8.execute", "blink.user_timing", "loading",
  "disabled-by-default-v8.cpu_profiler"];
mkdirSync(OUT, { recursive: true });
const dirs = {};
for (const a of MANIFEST.arms) dirs[a.arm] = buildArm(a).dist;

function analyse(events, url) {
  const parse = events.find(e => e.name === "ParseHTML" && e.args?.beginData?.url?.startsWith(url));
  if (!parse) return null;
  const pid = parse.pid, tid = parse.tid;
  // The last DCL start/end in this renderer belongs to our navigation (earlier ones are about:blank).
  const marks = name => events.filter(e => e.pid === pid && e.name === name).sort((a, b) => a.ts - b.ts);
  const dclMark = marks("domContentLoadedEventStart").at(-1) ?? marks("MarkDOMContent").at(-1);
  const navStart = marks("navigationStart").filter(e => (e.args?.data?.documentLoaderURL ?? "").startsWith(url)).at(-1) ?? marks("navigationStart").at(-1);
  const dclTs = dclMark?.ts ?? null;
  const main = events.filter(e => e.pid === pid && e.tid === tid && e.ph === "X" && (dclTs === null || e.ts < dclTs));
  const sum = name => main.filter(e => e.name === name).reduce((s, e) => s + (e.dur || 0), 0) / 1000;
  const evalApp = main.filter(e => e.name === "EvaluateScript" && /app\.js/.test(e.args?.data?.url ?? "")).reduce((s, e) => s + e.dur, 0) / 1000;
  const fn = main.filter(e => e.name === "FunctionCall").reduce((s, e) => s + e.dur, 0) / 1000;
  // CPU samples (ProfileChunk) before DCL, self time by function.
  const nodes = new Map(), self = new Map();
  let t = null;
  // The sampling profiler may report under another pid: keep the profile whose frames include app.js.
  const chunks = events.filter(e => e.name === "ProfileChunk");
  const ids = new Set(chunks.filter(e => (e.args?.data?.cpuProfile?.nodes ?? []).some(n => /\/app\.js$/.test(n.callFrame?.url ?? ""))).map(e => e.pid + ":" + e.id));
  for (const e of chunks.filter(e => ids.has(e.pid + ":" + e.id))) {
    const cp = e.args?.data?.cpuProfile; if (!cp) continue;
    for (const n of cp.nodes ?? []) nodes.set(n.id, n.callFrame);
    const deltas = e.args.data.timeDeltas ?? [];
    if (t === null) { const prof = events.find(x => x.pid === e.pid && x.name === "Profile" && x.id === e.id); t = prof?.args?.data?.startTime ?? e.ts; }
    (cp.samples ?? []).forEach((id, i) => {
      t += deltas[i] ?? 0;
      if (dclTs !== null && t >= dclTs) return;
      const cf = nodes.get(id); if (!cf) return;
      const k = `${cf.functionName || "(anonymous)"}@${(cf.url || "").split("/").pop()}:${cf.lineNumber}`;
      self.set(k, (self.get(k) || 0) + (deltas[i + 1] ?? deltas[i] ?? 0));
    });
  }
  const top = [...self].filter(([k]) => !/^\((idle|program|root)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => [k, +(v / 1000).toFixed(2)]);
  return {
    dclFromNavMs: dclTs !== null && navStart ? (dclTs - navStart.ts) / 1000 : null,
    parseHtmlMs: sum("ParseHTML"), evaluateAppJsMs: evalApp, functionCallMs: fn,
    styleMs: sum("UpdateLayoutTree") + sum("RecalculateStyles"), layoutMs: sum("Layout"), paintMs: sum("Paint") + sum("PrePaint"),
    gcMs: sum("MinorGC") + sum("MajorGC") + sum("V8.GC_SCAVENGER") , topSelf: top,
  };
}

const srv = await serve(dirs);
writeFileSync(join(OUT, "meta.json"), JSON.stringify({ date: new Date().toISOString(), node: process.version, reps: REPS, categories: CATS, argv }, null, 1) + "\n");
for (let rep = 0; rep < REPS; rep++) for (const a of rep % 2 ? MANIFEST.arms : [...MANIFEST.arms].reverse()) {
  const browser = await chromium.launch({ executablePath: CHROME, args: ARGS });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await browser.startTracing(page, { categories: CATS });
  const url = `${srv.base}/${a.arm}/`;
  await page.goto(url, { waitUntil: "load" });
  await page.waitForTimeout(300);
  const nav = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; return { dcl: n.domContentLoadedEventEnd, dclStart: n.domContentLoadedEventStart, domInteractive: n.domInteractive, responseEnd: n.responseEnd }; });
  const buf = await browser.stopTracing();
  await browser.close();
  const trace = JSON.parse(buf.toString());
  const r = analyse(trace.traceEvents ?? trace, url);
  const row = { arm: a.arm, renderer: a.renderer ?? null, kind: a.kind, rep, ...nav, ...(r ?? { traceMissing: true }) };
  appendFileSync(join(OUT, "trace.jsonl"), JSON.stringify(row) + "\n");
  console.log(`${rep} ${a.arm.padEnd(20)} dcl=${nav.dcl.toFixed(1)} parse=${r?.parseHtmlMs?.toFixed(1)} eval=${r?.evaluateAppJsMs?.toFixed(1)} style=${r?.styleMs?.toFixed(1)} layout=${r?.layoutMs?.toFixed(1)} top=${r?.topSelf?.slice(0, 3).map(x => x.join("=")).join(",")}`);
}
await srv.close();
