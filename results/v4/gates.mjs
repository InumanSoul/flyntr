// Phase 4.5 gates, computed from raw samples only (results/v4/<stage>/...).
// Rules (frozen in results/v4/manifest.json "gates"):
//   time guardrail: candidate - reference <= max(10% of reference, 2 ms) at the
//     upper end of the 95% bootstrap interval of the paired median difference
//   memory guardrail: incremental PSS (arm minus its own zero shell, same
//     block) candidate <= 1.10 x reference at the interval's upper end
//   pass: whole interval inside; fail: whole interval outside; otherwise inconclusive
//   correctness: every recorded correctness flag is 1, zero page errors
// Unavailable inputs produce "unavailable" rows, never zeros.
// Usage: node results/v4/gates.mjs [--stage confirm] [--out results/v4/gates.json]
import { existsSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, constants } from "node:zlib";
import { lines, index, measures, bootstrap, med, DRAWS, SEED } from "./stats.mjs";

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, "../..");
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const STAGE = opt("stage", "confirm"), OUT = opt("out", join(HERE, STAGE === "confirm" ? "gates.json" : `gates-${STAGE}.json`));
const load = rel => { const f = join(HERE, STAGE, rel, "samples.jsonl"); return existsSync(f) ? lines(f) : null; };
const rows = [];
const add = r => (rows.push(r), r);
const unavailable = (gate, cell, reason) => add({ gate, cell, status: "unavailable", reason });
const verdictBelow = (ci, thr) => !ci ? "inconclusive" : ci[1] <= thr ? "pass" : ci[0] > thr ? "fail" : "inconclusive";

function timeGuard(data, profile, cand, ref, metric, gate) {
  if (!data) return unavailable(gate, `${cand} vs ${ref}`, `${STAGE} samples missing`);
  const ix = index(data, profile), { stat } = measures(ix);
  if (!ix.arms.has(cand) || !ix.arms.has(ref)) return unavailable(gate, `${cand} vs ${ref}`, "arm missing");
  const fx = b => ix.get(b, cand, metric), fr = b => ix.get(b, ref, metric);
  const mx = stat(fx, ix.blocks), mr = stat(fr, ix.blocks);
  if (mx == null || mr == null) return add({ gate, cell: `${cand} vs ${ref}`, profile, metric, status: "inconclusive", reason: "unknown value" });
  const tol = Math.max(0.1 * mr, 2);
  const ci = bootstrap(ix.blocks, bs => { const a = stat(fx, bs), c = stat(fr, bs); return a == null || c == null ? null : a - c; }, { draws: DRAWS, seed: SEED });
  return add({ gate, cell: `${cand} vs ${ref}`, profile, blocks: ix.blocks.length, metric, unit: "ms", cand: mx, ref: mr, diff: mx - mr, ci95: ci, tolerance: tol, status: verdictBelow(ci, tol) });
}
function memGuard(data, profile, cand, ref, gate, metric = "pssLateKiB") {
  if (!data) return unavailable(gate, `${cand} vs ${ref}`, `${STAGE} samples missing`);
  const ix = index(data, profile), { stat, inc } = measures(ix);
  if (!ix.arms.has(cand) || !ix.arms.has(ref)) return unavailable(gate, `${cand} vs ${ref}`, "arm missing");
  const fx = b => inc(b, cand, metric), fr = b => inc(b, ref, metric);
  const mx = stat(fx, ix.blocks), mr = stat(fr, ix.blocks);
  const base = { gate, cell: `${cand} vs ${ref}`, profile, blocks: ix.blocks.length, metric: "incremental " + metric, candIncKiB: mx, refIncKiB: mr,
    candShell: ix.shellOf(cand), refShell: ix.shellOf(ref) };
  if (mx == null || mr == null || mr <= 0) return add({ ...base, status: "inconclusive", reason: "missing samples or non-positive reference increment" });
  // ratio of medians - 1, bootstrapped; tolerance +10%.
  const ci = bootstrap(ix.blocks, bs => { const a = stat(fx, bs), c = stat(fr, bs); return a == null || !(c > 0) ? null : a / c - 1; }, { draws: DRAWS, seed: SEED });
  return add({ ...base, ratio: mx / mr, ci95: ci, tolerance: 0.1, status: verdictBelow(ci, 0.1) });
}
function correctness(data, cell, gate) {
  if (!data) return unavailable(gate, cell, `${STAGE} samples missing`);
  const flags = data.filter(r => r.metric.endsWith("Correct") || r.metric === "incorrectSteps" || r.metric === "pageErrors");
  const bad = flags.filter(r => r.metric.endsWith("Correct") ? r.value !== 1 && r.value !== null : r.value !== 0);
  const unknown = flags.filter(r => r.metric.endsWith("Correct") && r.value === null && r.n > 0);
  const byArm = {};
  for (const r of bad) byArm[`${r.arm} ${r.metric}`] = (byArm[`${r.arm} ${r.metric}`] || 0) + 1;
  return add({ gate, cell, checks: flags.length, violations: bad.length, unknown: unknown.length, detail: byArm, status: bad.length ? "fail" : unknown.length ? "inconclusive" : "pass" });
}

// ------------------------------------------------------------ correctness
const C = { cd: load("catalog-desktop"), cn: load("catalog-narrow"), id: load("inventory-desktop"),
  cdc: load("catalog-desktop-cycles"), cnc: load("catalog-narrow-cycles"), idc: load("inventory-desktop-cycles") };
for (const [k, n] of [["cd", "catalog desktop cold"], ["cn", "catalog narrow cold"], ["id", "inventory desktop cold"], ["cdc", "catalog desktop cycles"], ["cnc", "catalog narrow cycles"], ["idc", "inventory desktop cycles"]]) correctness(C[k], n, "G1 correctness");

// ------------------------------------------------------------ shared architecture
{
  const frag = arm => { const p = join(ROOT, "tmp/v4/arms", arm, "dist/fragments.json"); return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null; };
  const a = frag("F-1000"), b = frag("inv-F-items-1000");
  if (!a || !b) unavailable("G2 shared architecture", "F-1000 / inv-F-items-1000", "builds missing (node results/v4/freeze.mjs)");
  else {
    const shared = n => { const x = a.fragments.find(f => f.name === n), y = b.fragments.find(f => f.name === n); return x && y && x.sha256 === y.sha256 ? x.bytes : null; };
    const names = ["collection-core", "measured-core", "measured-runtime"], bytes = names.map(shared);
    const ok = bytes.every(x => x !== null);
    const sum = bytes.reduce((s, x) => s + (x || 0), 0);
    add({ gate: "G2 shared architecture", cell: "catalog cards vs inventory table", sharedFragments: names, sharedBytes: sum,
      catalogScriptBytes: a.scriptBytes, inventoryScriptBytes: b.scriptBytes, sharedShareOfCatalog: sum / a.scriptBytes, sharedShareOfInventory: sum / b.scriptBytes,
      status: ok ? "pass" : "fail", rule: "the collection core and measured runtime are byte-identical fragments in both workloads; spec-only mutations reuse every fragment (tests/v3.rs)" });
  }
}

// ------------------------------------------------------------ catalog preservation
{
  const T = ["firstCorrectViewportMs", "domContentLoadedMs", "lcpMs", "searchTaskMs", "scrollEndTaskMs"];
  for (const m of T) timeGuard(C.cd, "desktop", "F-1000", "V-1000", m, "G3 catalog preservation (time)");
  memGuard(C.cd, "desktop", "F-1000", "V-1000", "G3 catalog preservation (memory)");
  memGuard(C.cd, "desktop", "F-1000", "V-1000", "A anonymous PSS (reported, not gating; D30)", "pssAnonLateKiB");
  for (const m of T) timeGuard(C.cn, "mobile-emulated", "F-holdout-2000-long", "V-holdout-2000-long", m, "G3 catalog preservation (time)");
  memGuard(C.cn, "mobile-emulated", "F-holdout-2000-long", "V-holdout-2000-long", "G3 catalog preservation (memory)");
  memGuard(C.cn, "mobile-emulated", "F-holdout-2000-long", "V-holdout-2000-long", "A anonymous PSS (reported, not gating; D30)", "pssAnonLateKiB");
  const js = join(ROOT, "tmp/v4/arms/F-1000/dist/app.js");
  if (existsSync(js)) { const g = gzipSync(readFileSync(js), { level: constants.Z_BEST_COMPRESSION }).length; add({ gate: "G3 catalog preservation (size)", cell: "F-1000 app.js", gzipBytes: g, limit: 10240, status: g < 10240 ? "pass" : "fail" }); }
  else unavailable("G3 catalog preservation (size)", "F-1000 app.js", "build missing");
}

// ------------------------------------------------------------ inventory vs vanilla (React separately)
{
  const T = ["firstCorrectViewportMs", "domContentLoadedMs", "searchTaskMs", "sortTaskMs", "scrollEndTaskMs", "editMs"];
  for (const d of ["items-1000", "items-10000", "holdout-7500"]) {
    for (const m of T) timeGuard(C.id, "desktop", `inv-F-${d}`, `inv-vanilla-${d}`, m, "G4 inventory vs vanilla (time)");
    memGuard(C.id, "desktop", `inv-F-${d}`, `inv-vanilla-${d}`, "G4 inventory vs vanilla (memory)");
    memGuard(C.id, "desktop", `inv-F-${d}`, `inv-vanilla-${d}`, "A anonymous PSS (reported, not gating; D30)", "pssAnonLateKiB");
    for (const m of T) timeGuard(C.id, "desktop", `inv-F-${d}`, `inv-react-${d}`, m, "R inventory vs React (reported, not gating)");
    memGuard(C.id, "desktop", `inv-F-${d}`, `inv-react-${d}`, "R inventory vs React (reported, not gating)");
  }
}

// ------------------------------------------------------------ 50k stress (reported, not gating; 5 blocks)
{
  const f = join(HERE, "stress", "stress-50k", "samples.jsonl"), S = existsSync(f) ? lines(f) : null;
  for (const c of ["vanilla", "react"]) {
    for (const m of ["firstCorrectViewportMs", "domContentLoadedMs", "searchTaskMs", "sortTaskMs", "scrollEndTaskMs", "editMs"]) timeGuard(S, "desktop", "inv-F-items-50000", `inv-${c}-items-50000`, m, "S 50k stress (reported, not gating)");
    memGuard(S, "desktop", "inv-F-items-50000", `inv-${c}-items-50000`, "S 50k stress (reported, not gating)");
  }
}

// ------------------------------------------------------------ static site
{
  const f = join(HERE, "diag/docs-desktop/docs.jsonl");
  if (!existsSync(f)) unavailable("G5 static site", "documentation", "docs benchmark missing");
  else {
    const xs = lines(f), by = a => xs.filter(r => r.arm === a);
    const m = (a, k) => med(by(a).map(r => r[k]));
    const js = Math.max(...by("flyntr").map(r => r.scriptTransferBytes)), scripts = Math.max(...by("flyntr").map(r => r.scriptElements));
    const fcpF = m("flyntr", "fcpMs"), fcpH = m("handwritten", "fcpMs"), pssF = m("flyntr", "pssLateKiB"), pssH = m("handwritten", "pssLateKiB");
    const reqF = m("flyntr", "requests"), reqH = m("handwritten", "requests"), bytesF = m("flyntr", "transferBytes"), bytesH = m("handwritten", "transferBytes");
    const fcpOk = fcpF - fcpH <= Math.max(0.1 * fcpH, 2);
    add({ gate: "G5 static site", cell: "flyntr default vs handwritten (home page, desktop)", samples: by("flyntr").length,
      flyntrScriptBytes: js, flyntrScriptElements: scripts, fcpMs: [fcpF, fcpH], pssLateKiB: [pssF, pssH], requests: [reqF, reqH], transferBytes: [bytesF, bytesH],
      rule: "zero script bytes and elements; FCP within max(10%, 2 ms) of handwritten (medians; descriptive, 20 alternating samples)",
      status: js === 0 && scripts === 0 && fcpOk ? "pass" : "fail" });
  }
}

const summary = {};
for (const r of rows) { const g = r.gate.split(" (")[0]; summary[g] ??= { pass: 0, fail: 0, inconclusive: 0, unavailable: 0 }; summary[g][r.status]++; }
writeFileSync(OUT, JSON.stringify({ stage: STAGE, generated: new Date().toISOString(), method: { draws: DRAWS, seed: SEED, time: "max(10%, 2 ms)", memory: "incremental PSS +10%" }, summary, rows }, null, 1) + "\n");
const txt = rows.map(r => `${r.status.padEnd(12)} ${r.gate} | ${r.cell}${r.metric ? " | " + r.metric : ""}${r.diff != null ? ` | diff ${r.diff.toFixed(2)} ms ci [${r.ci95?.map(x => x.toFixed(2)).join(", ")}] tol ${r.tolerance.toFixed(2)}` : ""}${r.ratio != null ? ` | inc ratio ${r.ratio.toFixed(3)} ci [${r.ci95?.map(x => (1 + x).toFixed(3)).join(", ")}]` : ""}${r.reason ? " | " + r.reason : ""}`).join("\n");
writeFileSync(OUT.replace(/\.json$/, ".txt"), txt + "\n");
console.log(txt);
console.log(JSON.stringify(summary, null, 1));
