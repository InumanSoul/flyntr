// Diagnostic (decisions.md D30): where does the renderer PSS of an arm live?
// Fresh browser per sample, arms alternating, same viewport and late time as
// bench.mjs cold samples (1280x900, 25 s). Reads /proc/<renderer>/smaps and
// sums Pss by mapping name (Chrome names anonymous regions on Linux, e.g.
// [anon:partition_alloc], [anon:v8]). No forced GC; the post-GC heap is read
// afterwards for reference. Linux only.
//   node benchmarks/smaps-split.mjs --out DIR --arms a,b --reps 10 [--late 25000]
import { mkdirSync, appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../browser/v4/pw.mjs";
import { serve } from "./server.mjs";
import { ROOT } from "./arms.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out"), ARMS = opt("arms").split(","), REPS = Number(opt("reps", 10)), LATE = Number(opt("late", 25000));
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-default-apps",
  "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--disable-features=SpareRendererForSitePerProcess"];
mkdirSync(OUT, { recursive: true });
const dirs = Object.fromEntries(ARMS.map(a => [a, join(ROOT, "tmp/v4/arms", a, "dist")]));
const split = pid => {
  const out = {}; let name = null;
  for (const line of readFileSync(`/proc/${pid}/smaps`, "utf8").split("\n")) {
    const h = line.match(/^[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ \d+\s*(.*)$/);
    if (h) { name = h[1] || "[anon]"; if (name.startsWith("/")) name = name.includes("chrome") ? "[chrome binary/libs]" : name.startsWith("/dev/shm") || name.startsWith("/memfd") ? "[shm]" : "[files]"; if (name.startsWith("/memfd")) name = "[shm]"; continue; }
    const p = line.match(/^Pss:\s+(\d+)/);
    if (p && name) out[name] = (out[name] || 0) + Number(p[1]);
  }
  return out;
};
const srv = await serve(dirs);
writeFileSync(join(OUT, "meta.json"), JSON.stringify({ date: new Date().toISOString(), arms: ARMS, reps: REPS, late: LATE }, null, 1) + "\n");
for (let rep = 0; rep < REPS; rep++) for (const arm of rep % 2 ? [...ARMS].reverse() : ARMS) {
  const browser = await chromium.launch({ executablePath: CHROME, args: ARGS });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const t0 = Date.now();
  await page.goto(`${srv.base}/${arm}/index.html`, { waitUntil: "load" });
  const b = await browser.newBrowserCDPSession();
  const pids = (await b.send("SystemInfo.getProcessInfo")).processInfo.filter(p => p.type === "renderer").map(p => p.id);
  while (Date.now() - t0 < LATE) await new Promise(r => setTimeout(r, 200));
  const parts = pids.length === 1 ? split(pids[0]) : null;
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  const heap = (await cdp.send("Runtime.getHeapUsage")).usedSize;
  const total = parts ? Object.values(parts).reduce((s, x) => s + x, 0) : null;
  appendFileSync(join(OUT, "smaps.jsonl"), JSON.stringify({ arm, rep, renderers: pids.length, pssKiB: total, heapPostGcBytes: heap, parts }) + "\n");
  const top = parts ? Object.entries(parts).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, v]) => `${k}=${v}`).join(" ") : "n/a";
  console.log(rep, arm.padEnd(10), "pss", total, top);
  await browser.close();
}
await srv.close(); process.exit(0);
