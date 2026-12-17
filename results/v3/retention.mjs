// Retention table: growth from c0 to c10/c100/c1000 and after 30 s quiet,
// per variant and driver, medians over sessions. Forced GC before every
// checkpoint. PSS and private in KiB, heap in bytes; never summed.
// Usage: node results/v3/retention.mjs [dir] > results/v3/variable/retention.md
import { lines, med } from "./stats.mjs";
const dir = process.argv[2] || new URL("variable/retention", import.meta.url).pathname;
const rows = lines(dir + "/samples.jsonl");
const v = new Map();
for (const r of rows) v.set(`${r.variant}|${r.driver}|${r.session}|${r.checkpoint}|${r.metric}`, r.value);
const cells = [...new Set(rows.map(r => `${r.variant}|${r.driver}`))];
const sessions = [...new Set(rows.map(r => r.session))];
const g = (c, cp, m) => med(sessions.map(s => { const a = v.get(`${c}|${s}|${cp}|${m}`), b = v.get(`${c}|${s}|c0|${m}`); return a == null || b == null ? null : a - b; }));
const f = (x, d = 1) => x == null ? "–" : (x > 0 ? "+" : "") + x.toFixed(d);
const out = [`Retention, ${sessions.length} sessions per cell, medians of the change from c0. PSS and private dirty in MiB (KiB/1024), JS heap in KiB, DOM nodes as counts. "quiet" = 30 s after the last cycle.`, "",
  "| Variant | Driver | PSS c10 | PSS c100 | PSS c1000 | PSS quiet | Private c1000 | Heap c1000 KiB | DOM nodes c1000 | Listeners c1000 |", "|---|---|---|---|---|---|---|---|---|---|"];
for (const c of cells) {
  const [variant, driver] = c.split("|");
  const M = (cp, m, k = 1024) => { const x = g(c, cp, m); return x == null ? null : x / k; };
  out.push(`| ${variant} | ${driver} | ${f(M("c10", "rendererPssKiB"))} | ${f(M("c100", "rendererPssKiB"))} | ${f(M("c1000", "rendererPssKiB"))} | ${f(M("quiet", "rendererPssKiB"))} | ${f(M("c1000", "rendererPrivateDirtyKiB"))} | ${f(M("c1000", "heapUsedBytes"), 0)} | ${f(g(c, "c1000", "domNodes"), 0)} | ${f(g(c, "c1000", "jsEventListeners"), 0)} |`);
}
console.log(out.join("\n"));
