// Diagnostic: where does the renderer memory that is not JS heap go?
// For each arm, a fresh browser, load, wait 25 s (the cold-run sample time),
// then read V8 heap used/committed and the renderer's smaps grouped by
// mapping kind. Not a gate; used to test the "transient startup allocation
// inflates committed memory" hypothesis for C0 vs H and V vs C1.
// Usage: node browser/v3/native-diag.mjs --out DIR --reps 3 ARM...
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "../server.mjs";
import { ROOT } from "./arms.mjs";

const argv = process.argv.slice(2);
const OUT = argv[argv.indexOf("--out") + 1], REPS = Number(argv.includes("--reps") ? argv[argv.indexOf("--reps") + 1] : 3);
const arms = argv.filter((a, i) => !a.startsWith("--") && !["--out", "--reps"].includes(argv[i - 1]));
mkdirSync(OUT, { recursive: true });
const dirs = Object.fromEntries(arms.map(a => [a, join(ROOT, "tmp/v3/arms", a, "dist")]));
const srv = await serve(dirs);
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-default-apps", "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--disable-features=SpareRendererForSitePerProcess"];
function smaps(pid) {
  const txt = readFileSync(`/proc/${pid}/smaps`, "utf8").split("\n");
  const g = {}; let kind = null;
  for (const l of txt) {
    const head = l.match(/^[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ \S+\s*(.*)$/);
    if (head) { const n = head[1]; kind = !n ? "anon" : n.startsWith("[") ? n : n.includes("/memfd:") || n.startsWith("/memfd") ? "memfd" : n.includes("/dev/shm") ? "shm" : "file"; g[kind] ??= { pss: 0, privDirty: 0 }; continue; }
    const m = l.match(/^(Pss|Private_Dirty):\s+(\d+)/);
    if (m && kind) g[kind][m[1] === "Pss" ? "pss" : "privDirty"] += Number(m[2]);
  }
  return g;
}
for (let r = 0; r < REPS; r++) for (const arm of arms) {
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ARGS });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const cdp = await ctx.newCDPSession(page);
  await page.goto(`${srv.base}/${arm}/`, { waitUntil: "load" });
  await page.waitForTimeout(25000);
  const heap = await cdp.send("Runtime.getHeapUsage");
  const bc = await b.newBrowserCDPSession();
  const { processInfo } = await bc.send("SystemInfo.getProcessInfo");
  const ren = processInfo.filter(p => p.type === "renderer");
  const row = { rep: r, arm, heapUsed: heap.usedSize, heapTotal: heap.totalSize, renderers: ren.length, smaps: ren.length === 1 ? smaps(ren[0].id) : null };
  appendFileSync(join(OUT, "samples.jsonl"), JSON.stringify(row) + "\n");
  console.log(arm, r, Math.round(heap.usedSize / 1024), Math.round(heap.totalSize / 1024), row.smaps && Object.fromEntries(Object.entries(row.smaps).map(([k, v]) => [k, v.pss])));
  await b.close();
}
await srv.close();
