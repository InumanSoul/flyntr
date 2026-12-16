// Print a compact median table from a summary.json for chosen metrics.
import { readFileSync } from "node:fs";
const [file, ...metrics] = process.argv.slice(2);
const { summary } = JSON.parse(readFileSync(file, "utf8"));
const by = new Map();
for (const s of summary) { const k = `${s.profile} ${s.variant}`; if (!by.has(k)) by.set(k, {}); by.get(k)[s.metric] = s; }
const fmt = s => s == null || s.median == null ? "null" : (Math.abs(s.median) >= 1000 ? Math.round(s.median) : +s.median.toFixed(1)) + (s.ci95 ? ` [${s.ci95.map(x => Math.abs(x) >= 1000 ? Math.round(x) : +x.toFixed(1)).join(",")}]` : "");
console.log(["variant", ...metrics].join(" | "));
for (const [k, m] of [...by].sort()) console.log([k, ...metrics.map(x => fmt(m[x]))].join(" | "));
