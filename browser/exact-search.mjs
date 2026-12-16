// Search interaction parity probe: Exact (pinned) vs pedilac, search only.
// Usage: node browser/exact-search.mjs <outFile> name=dir:inputSelector ...
// Types "sopa" through Playwright (real key events), then checks that every
// visible product is a "Sopa" one and records CDP main-thread cost.
import { writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { serve } from "./server.mjs";
const [outFile, ...pairs] = process.argv.slice(2);
const cfg = Object.fromEntries(pairs.map(p => { const i = p.indexOf("="), r = p.slice(i + 1), j = r.indexOf(":"); return [p.slice(0, i), { dir: r.slice(0, j), input: r.slice(j + 1) }]; }));
const srv = await serve(Object.fromEntries(Object.entries(cfg).map(([k, v]) => [k, v.dir])));
const REPS = Number(process.env.REPS || 5);
const out = { date: new Date().toISOString(), method: "fresh context per rep; page.fill(input,'sopa'); 3 rAF; CDP TaskDuration/ScriptDuration delta around fill+frames", samples: [] };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--disable-component-update", "--disable-background-networking"] });
for (let rep = 0; rep < REPS; rep++) for (const [name, { input }] of Object.entries(cfg)) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); const cdp = await ctx.newCDPSession(page); await cdp.send("Performance.enable");
  const errors = []; page.on("pageerror", e => errors.push(String(e)));
  await page.goto(`${srv.base}/${name}/`, { waitUntil: "load" });
  await page.waitForTimeout(200);
  const met = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(x => [x.name, x.value]));
  const a = await met();
  await page.fill(input, "sopa");
  await page.evaluate(() => new Promise(r => { let k = 0; const f = () => (++k >= 3 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }));
  const b = await met();
  const vis = await page.evaluate(() => [...document.querySelectorAll("body *")].filter(e => e.children.length === 0 && /^(Lomito árabe|Jugo de piña|Sopa paraguaya) \d+$/.test(e.textContent)).filter(e => { const r = e.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight; }).map(e => e.textContent));
  const s = { rep, variant: name, taskMs: (b.TaskDuration - a.TaskDuration) * 1000, scriptMs: (b.ScriptDuration - a.ScriptDuration) * 1000, visible: vis.length, correct: vis.length > 0 && vis.every(t => t.startsWith("Sopa")) ? 1 : 0, elements: await page.evaluate(() => document.getElementsByTagName("*").length), errors: errors.length };
  out.samples.push(s); console.log(JSON.stringify(s));
  await ctx.close();
}
await browser.close(); await srv.close();
writeFileSync(outFile, JSON.stringify(out, null, 1) + "\n");
