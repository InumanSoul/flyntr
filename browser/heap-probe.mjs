// Heap-growth investigation: drive the same cycle from inside the page
// (synthetic events, no Playwright selector engine) to separate app
// retention from instrumentation. Usage: node browser/heap-probe.mjs
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { serve } from "./server.mjs";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const srv = await serve({ control: join(ROOT, "control/dist"), generated: join(ROOT, "dist-bench") });
const CYCLE = n => {
  const q = document.getElementById("q"), g = document.getElementById("group");
  const btn = s => document.querySelector(`[aria-label="${s} Jugo de piña 199"]`);
  for (let i = 0; i < n; i++) {
    q.value = ""; for (const ch of "lomito") { q.value += ch; q.dispatchEvent(new Event("input", { bubbles: true })); }
    g.value = "c3"; g.dispatchEvent(new Event("change", { bubbles: true }));
    q.value = ""; q.dispatchEvent(new Event("input", { bubbles: true }));
    g.value = ""; g.dispatchEvent(new Event("change", { bubbles: true }));
    btn("Agregar").click(); btn("Quitar").click();
  }
  return document.getElementById("summary").textContent;
};
const out = [];
for (const v of ["control", "generated"]) {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--disable-background-networking", "--disable-component-update"] });
  const page = await (await browser.newContext()).newPage();
  const cdp = await page.context().newCDPSession(page);
  await page.goto(`${srv.base}/${v}/`);
  const point = async (label) => {
    for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
    const h = await cdp.send("Runtime.getHeapUsage"), d = await cdp.send("Memory.getDOMCounters");
    out.push({ variant: v, label, heap: h.usedSize, nodes: d.nodes, listeners: d.jsEventListeners });
  };
  await point("idle"); let done = 0;
  for (const target of [10, 100, 1000, 5000]) { await page.evaluate(CYCLE, target - done); done = target; await point("cycle" + target); }
  await browser.close();
}
await srv.close();
console.table(out);
writeFileSync(join(ROOT, "results/raw/heap-probe.json"), JSON.stringify(out, null, 2) + "\n");
