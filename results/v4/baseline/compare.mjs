// 4.0 baseline reproduction check: Phase 3 confirmation (results/v3, raw,
// untouched) against the Phase 4 repro of the same arms with the same frozen
// harness. Medians over blocks; incremental PSS = arm minus the zero shell of
// the same renderer in the same block. Descriptive only (5 repro blocks).
//   node results/v4/baseline/compare.mjs > results/v4/baseline/compare.json
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const R = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const load = p => readFileSync(join(R, p), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
const med = xs => { xs = xs.filter(x => x != null).sort((a, b) => a - b); return xs.length ? (xs.length % 2 ? xs[xs.length >> 1] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2) : null; };
function table(rows) {
  const v = new Map(), blocks = new Set();
  for (const r of rows) { v.set(`${r.block}|${r.arm}|${r.metric}`, r.value); blocks.add(r.block); }
  const g = (b, a, m) => v.get(`${b}|${a}|${m}`) ?? null;
  return (arm, metric, inc) => med([...blocks].map(b => {
    const x = g(b, arm, metric);
    if (!inc) return x;
    const z = g(b, arm.split("-")[0] + "-0", metric);
    return x == null || z == null ? null : x - z;
  }));
}
const out = [];
for (const [name, v3, v4] of [["desktop", "v3/variable/confirm-desktop", "v4/baseline/repro-desktop"], ["narrow", "v3/variable/confirm-narrow", "v4/baseline/repro-narrow"]]) {
  const a = table(load(`results/${v3}/samples.jsonl`)), b = table(load(`results/${v4}/samples.jsonl`));
  const arms = [...new Set(load(`results/${v4}/samples.jsonl`).map(r => r.arm))].filter(x => !x.endsWith("-0"));
  for (const arm of arms) for (const [m, inc] of [["firstCorrectViewportMs", false], ["lcpMs", false], ["pssLateKiB", true]]) {
    const p3 = a(arm, m, inc), p4 = b(arm, m, inc);
    out.push({ profile: name, arm, metric: inc ? "incremental " + m : m, phase3: p3, phase4repro: p4, ratio: p3 && p4 != null ? p4 / p3 : null });
  }
}
console.log(JSON.stringify({ note: "Phase 3 confirmation vs Phase 4 repro, medians over blocks; null = arm not in the Phase 3 cell", rows: out }, null, 1));
