// Summarize long-format samples: median, p95, and a seeded percentile
// bootstrap 95% CI for the median and for the median difference vs strategy
// A (generated full) at the same size and profile. Missing values (null) are
// excluded and counted, never treated as 0. Heap and PSS are reported
// separately and never summed.
// Usage: node results/v2/analyze.mjs <samples.jsonl> [more.jsonl...] > summary.json
import { readFileSync } from "node:fs";

const SEED = 20261216, B = 2000;
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const median = xs => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] : null; };
const boot = (xs, r) => { if (xs.length < 3) return null; const m = []; for (let i = 0; i < B; i++) m.push(median(Array.from(xs, () => xs[Math.floor(r() * xs.length)]))); return [pct(m, 0.025), pct(m, 0.975)]; };
const bootDiff = (xs, ys, r) => { if (xs.length < 3 || ys.length < 3) return null; const m = []; for (let i = 0; i < B; i++) m.push(median(Array.from(xs, () => xs[Math.floor(r() * xs.length)])) - median(Array.from(ys, () => ys[Math.floor(r() * ys.length)]))); return [pct(m, 0.025), pct(m, 0.975)]; };

const rows = process.argv.slice(2).flatMap(f => readFileSync(f, "utf8").trim().split("\n").map(l => JSON.parse(l)));
const groups = new Map();
for (const r of rows) {
  const k = `${r.profile}|${r.variant}|${r.metric}`;
  if (!groups.has(k)) groups.set(k, { profile: r.profile, variant: r.variant, impl: r.impl, strategy: r.strategy, label: r.label, size: r.size, metric: r.metric, values: [], missing: 0 });
  const g = groups.get(k);
  if (r.value === null || r.value === undefined) g.missing++; else g.values.push(r.value);
}
const r = rng(SEED);
const out = [];
for (const g of groups.values()) {
  const s = { profile: g.profile, variant: g.variant, impl: g.impl, strategy: g.strategy, label: g.label, size: g.size, metric: g.metric, n: g.values.length, missing: g.missing,
    median: median(g.values), p95: pct(g.values, 0.95), min: g.values.length ? Math.min(...g.values) : null, max: g.values.length ? Math.max(...g.values) : null, ci95: boot(g.values, r) };
  if (g.impl === "generated" && g.strategy !== "full" && g.size !== null) {
    const a = groups.get(`${g.profile}|generated-full-${g.size}|${g.metric}`) || groups.get(`${g.profile}|gen-full-${g.size}|${g.metric}`);
    if (a && a.values.length) { s.diffVsA = s.median !== null ? s.median - median(a.values) : null; s.diffVsAci95 = bootDiff(g.values, a.values, r); }
  }
  if (g.impl === "generated" && (g.strategy === "windowed" || g.strategy === "packed") && g.size !== null) {
    const h = groups.get(`${g.profile}|hand-windowed-${g.size}|${g.metric}`);
    if (h && h.values.length) { s.diffVsHandC = s.median - median(h.values); s.diffVsHandCci95 = bootDiff(g.values, h.values, r); }
  }
  // incremental renderer PSS over this strategy's own zero-product shell
  if (g.metric === "rendererPssKiB" && g.size > 0) {
    const shell = groups.get(`${g.profile}|${g.variant.replace(/-\d+$/, "-0")}|${g.metric}`);
    if (shell && shell.values.length) s.incrementalOverShellKiB = s.median - median(shell.values);
  }
  out.push(s);
}
out.sort((a, b) => a.profile.localeCompare(b.profile) || a.metric.localeCompare(b.metric) || (a.size ?? -1) - (b.size ?? -1) || a.variant.localeCompare(b.variant));
console.log(JSON.stringify({ method: { seed: SEED, bootstrapResamples: B, statistic: "median", ci: "percentile 95%", missing: "excluded and counted" }, summary: out }, null, 1));
