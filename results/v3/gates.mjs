// P5 gate evaluation. Every gate is computed from raw samples with the
// frozen rules (results/v3/manifest.json "gates"): 95% percentile bootstrap,
// 10,000 draws over whole blocks (cold) or sessions, seed 3301.
//   pass:  the whole interval is on the right side of the threshold
//   fail:  the whole interval is on the wrong side
//   inconclusive: the interval crosses the threshold, or a value is missing
// Usage: node results/v3/gates.mjs [--out results/v3/gates.json]
// Missing inputs produce rows with status "unavailable", never zeros.
import { existsSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { lines, index, measures, bootstrap, med, DRAWS, SEED } from "./stats.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const OUT = opt("out", join(HERE, "gates.json"));

const load = (rel, { sessions = false } = {}) => {
  const f = join(HERE, rel, "samples.jsonl");
  if (!existsSync(f)) return null;
  const rows = lines(f);
  return sessions ? rows.filter(r => r.checkpoint === undefined).map(r => ({ ...r, block: r.session })) : rows;
};
const rows = [];
const add = r => { rows.push(r); return r; };
const unavailable = (gate, cell, reason) => add({ gate, cell, status: "unavailable", reason });

function verdictAbove(ci, thr) { if (!ci) return "inconclusive"; if (ci[0] >= thr) return "pass"; if (ci[1] < thr) return "fail"; return "inconclusive"; }
function verdictBelow(ci, thr) { if (!ci) return "inconclusive"; if (ci[1] <= thr) return "pass"; if (ci[0] > thr) return "fail"; return "inconclusive"; }

/** Paired saving of incremental PSS (1 - med(cand inc)/med(ref inc)). */
function incSaving(data, profile, cand, ref, thr, gate) {
  const ix = index(data, profile), { stat, inc, saving } = measures(ix);
  if (!ix.arms.has(cand) || !ix.arms.has(ref)) return unavailable(gate, `${cand} vs ${ref}`, "arm missing");
  const fx = b => inc(b, cand), fr = b => inc(b, ref);
  const mr = stat(fr, ix.blocks), mx = stat(fx, ix.blocks);
  const noise = 2048; // KiB: increments below ~2 MiB are within run-to-run shell drift
  const totalDiff = stat(b => { const x = ix.get(b, cand, "pssLateKiB"), y = ix.get(b, ref, "pssLateKiB"); return x == null || y == null ? null : x - y; }, ix.blocks);
  const shellDiff = stat(b => { const x = ix.get(b, ix.shellOf(cand), "pssLateKiB"), y = ix.get(b, ix.shellOf(ref), "pssLateKiB"); return x == null || y == null ? null : x - y; }, ix.blocks);
  const base = { gate, cell: `${cand} vs ${ref}`, profile, blocks: ix.blocks.length, metric: "incremental pssLateKiB (25 s)",
    candIncKiB: mx, refIncKiB: mr, totalDiffKiB: totalDiff, shellDiffKiB: shellDiff, threshold: thr };
  if (mr == null || mx == null) return add({ ...base, status: "inconclusive", reason: "missing samples" });
  if (mr <= noise) return add({ ...base, status: "inconclusive", reason: `reference increment ${mr} KiB is within noise; absolute differences only` });
  const ci = bootstrap(ix.blocks, saving(fx, fr), { draws: DRAWS, seed: SEED });
  return add({ ...base, saving: 1 - mx / mr, ci95: ci, status: verdictAbove(ci, thr) });
}

/** Paired relative reduction of a raw metric. */
function reduction(data, profile, cand, ref, metric, thr, gate) {
  const ix = index(data, profile), { stat, saving } = measures(ix);
  if (!ix.arms.has(cand) || !ix.arms.has(ref)) return unavailable(gate, `${cand} vs ${ref}`, "arm missing");
  const fx = b => ix.get(b, cand, metric), fr = b => ix.get(b, ref, metric);
  const mx = stat(fx, ix.blocks), mr = stat(fr, ix.blocks);
  const ci = bootstrap(ix.blocks, saving(fx, fr), { draws: DRAWS, seed: SEED });
  return add({ gate, cell: `${cand} vs ${ref}`, profile, blocks: ix.blocks.length, metric, cand: mx, ref: mr,
    reduction: mr > 0 && mx != null ? 1 - mx / mr : null, ci95: ci, threshold: thr, status: verdictAbove(ci, thr) });
}

/** UX guardrail: candidate - ref must stay below max(10% of ref, 2 ms) at the upper bound. */
function guard(data, profile, cand, ref, metric, gate, { unit = "ms", pctTol = 0.1, absTol = 2 } = {}) {
  const ix = index(data, profile), { stat } = measures(ix);
  if (!ix.arms.has(cand) || !ix.arms.has(ref)) return unavailable(gate, `${cand} vs ${ref}`, "arm missing");
  const fx = b => ix.get(b, cand, metric), fr = b => ix.get(b, ref, metric);
  const mr = stat(fr, ix.blocks), mx = stat(fx, ix.blocks);
  if (mr == null || mx == null) return add({ gate, cell: `${cand} vs ${ref}`, profile, metric, status: "inconclusive", reason: "unknown value" });
  const tol = Math.max(pctTol * mr, absTol);
  const ci = bootstrap(ix.blocks, bs => { const a = stat(fx, bs), b = stat(fr, bs); return a == null || b == null ? null : a - b; }, { draws: DRAWS, seed: SEED });
  return add({ gate, cell: `${cand} vs ${ref}`, profile, blocks: ix.blocks.length, metric, unit, cand: mx, ref: mr, diff: mx - mr, ci95: ci, tolerance: tol, status: verdictBelow(ci, tol) });
}

/** Functional zero-tolerance counts: every sample must be 0 (or within cap). */
function zero(data, profile, arm, metric, gate, { max = 0 } = {}) {
  const xs = data.filter(r => r.profile === profile && r.arm === arm && r.metric === metric);
  if (!xs.length) return unavailable(gate, `${arm} ${metric}`, "no samples");
  const vals = xs.map(r => r.value), known = vals.filter(v => v != null);
  const bad = known.filter(v => v > max).length;
  return add({ gate, cell: `${arm} ${metric}`, profile, samples: xs.length, unknown: vals.length - known.length, max: known.length ? Math.max(...known) : null,
    limit: max, violations: bad, status: bad ? "fail" : known.length < vals.length ? "inconclusive" : "pass" });
}
function fallbacks(data, profile, arm, gate) {
  const xs = data.filter(r => r.profile === profile && r.arm === arm && r.metric === "firstCorrectViewportMs");
  if (!xs.length) return unavailable(gate, `${arm} fallback`, "no samples");
  const fb = xs.filter(r => r.fallback != null);
  return add({ gate, cell: `${arm} fallback`, profile, samples: xs.length, fallbacks: fb.length, kinds: [...new Set(fb.map(r => r.fallback))], status: fb.length ? "fail" : "pass" });
}

// ------------------------------------------------------------- P2 layout
const p2 = load("layout/confirm-desktop");
if (!p2) unavailable("layout", "P2", "results/v3/layout/confirm-desktop missing");
else for (const c of ["Lgd", "Lfd"]) for (const f of ["200", "1000", "holdout-500"]) incSaving(p2, "desktop", `${c}-${f}`, `A0-${f}`, 0.2, "layout-memory");

// ------------------------------------------------------------- V vs A1
const desk = load("variable/confirm-desktop"), narrow = load("variable/confirm-narrow"), hold = load("variable/confirm-holdout");
if (!desk) unavailable("V", "desktop", "results/v3/variable/confirm-desktop missing");
else {
  for (const f of ["1000", "5000"]) {
    incSaving(desk, "desktop", `V-${f}`, `A1-${f}`, 0.4, "V-memory");
    reduction(desk, "desktop", `V-${f}`, `A1-${f}`, "elements", 0.8, "V-elements");
    reduction(desk, "desktop", `V-${f}`, `A1-${f}`, "firstCorrectViewportMs", 0.25, "V-startup-win");
    reduction(desk, "desktop", `V-${f}`, `C1-${f}`, "pssLateKiB", 0, "V-vs-C1-total-pss (info)");
  }
  for (const f of ["200", "1000", "5000", "mixed-1000"]) {
    for (const m of ["firstCorrectViewportMs", "controlsReadyMs", "searchMs", "clearMs"]) guard(desk, "desktop", `V-${f}`, `A1-${f}`, m, "UX-cold");
    guard(desk, "desktop", `V-${f}`, `A1-${f}`, "pssUnforcedPeakKiB", "peak", { unit: "KiB", absTol: 0 });
    fallbacks(desk, "desktop", `V-${f}`, "V-fallback");
    for (const m of ["searchBlankPx", "scrollMidBlankPx", "scrollEndBlankPx"]) zero(desk, "desktop", `V-${f}`, m, "V-blank");
  }
  incSaving(desk, "desktop", "V-200", "A1-200", 0.2, "small-menu (V material benefit?)");
}
if (!narrow) unavailable("narrow", "mobile-emulated", "results/v3/variable/confirm-narrow missing");
else for (const f of ["long2000", "holdout-2000", "mixed-2000"]) {
  fallbacks(narrow, "mobile-emulated", `V-${f}`, "narrow-fallback");
  fallbacks(narrow, "mobile-emulated", `C0-${f}`, "narrow-fallback (C0 reference)");
  for (const m of ["searchBlankPx", "scrollMidBlankPx", "scrollEndBlankPx"]) zero(narrow, "mobile-emulated", `V-${f}`, m, "narrow-blank");
  for (const m of ["firstCorrectViewportMs", "controlsReadyMs", "searchMs", "clearMs"]) guard(narrow, "mobile-emulated", `V-${f}`, `A1-${f}`, m, "narrow-UX");
  incSaving(narrow, "mobile-emulated", `V-${f}`, `A1-${f}`, 0.4, "narrow-memory (info)");
  reduction(narrow, "mobile-emulated", `V-${f}`, `A1-${f}`, "elements", 0.8, "narrow-elements");
}
if (hold) for (const f of ["holdout-500", "holdout-2000"]) {
  fallbacks(hold, "desktop", `V-${f}`, "holdout-fallback");
  for (const m of ["firstCorrectViewportMs", "searchMs"]) guard(hold, "desktop", `V-${f}`, `A1-${f}`, m, "holdout-UX");
  // The holdout group has no zero-product shells (a design omission), so
  // only the paired total PSS reduction is reported for it.
  reduction(hold, "desktop", `V-${f}`, `A1-${f}`, "pssLateKiB", 0, "holdout-total-pss (info, no shell)");
  reduction(hold, "desktop", `V-${f}`, `A1-${f}`, "elements", 0.8, "holdout-elements");
}

// ------------------------------------------------------------- sessions
for (const [rel, profile, cells] of [["variable/sessions-desktop", "desktop", ["1000", "5000"]], ["variable/sessions-narrow", "mobile-emulated", ["long2000", "holdout-2000"]]]) {
  const s = load(rel, { sessions: true });
  if (!s) { unavailable("sessions", rel, "missing"); continue; }
  for (const f of cells) {
    for (const k of ["search", "category", "click"]) guard(s, profile, `V-${f}`, `A1-${f}`, `${k}LatencyP95Ms`, "UX-interaction-p95");
    for (const m of ["droppedFocus", "fallback", "wheelBlankFrames", "pageErrors"]) zero(s, profile, `V-${f}`, m, "V-session-functional");
    guard(s, profile, `V-${f}`, `A1-${f}`, "unforcedPeakRendererPssKiB", "session-peak", { unit: "KiB", absTol: 0 });
  }
}

// ------------------------------------------------------------- Exact
const ex = load("exact/confirm-exact-desktop");
if (!ex) unavailable("exact", "desktop", "results/v3/exact/confirm-exact-desktop missing");
else for (const f of ["1000", "5000"]) {
  incSaving(ex, "desktop", `EV-${f}`, `E0-${f}`, 0.4, "EV-memory vs E0");
  incSaving(ex, "desktop", `Vr-${f}`, `A1r-${f}`, 0.4, "Vr-memory vs A1r");
  for (const m of ["firstCorrectViewportMs", "searchMs", "clearMs"]) guard(ex, "desktop", `EV-${f}`, `Vr-${f}`, m, "EV-matches-Vr (UX)");
  guard(ex, "desktop", `EV-${f}`, `Vr-${f}`, "pssLateKiB", "EV-matches-Vr (total PSS, 10%)", { unit: "KiB", absTol: 0 });
  for (const m of ["searchBlankPx", "scrollMidBlankPx", "scrollEndBlankPx"]) zero(ex, "desktop", `EV-${f}`, m, "EV-blank");
}

// ------------------------------------------------------------- H repeat
const h = load("baseline/confirm-hand");
if (!h) unavailable("hand", "5000", "results/v3/baseline/confirm-hand missing");
else {
  guard(h, "desktop", "C0-5000", "H-5000", "firstCorrectViewportMs", "C0-vs-H startup");
  incSaving(h, "desktop", "C0-5000", "H-5000", 0, "C0-vs-H memory (info)");
}

const summary = {};
for (const r of rows) { summary[r.gate] ??= {}; summary[r.gate][r.status] = (summary[r.gate][r.status] || 0) + 1; }
writeFileSync(OUT, JSON.stringify({ method: { draws: DRAWS, seed: SEED, ci: "95% percentile bootstrap over blocks/sessions",
  rule: "pass if the interval is on the passing side of the threshold, fail if wholly on the other side, else inconclusive" }, summary, rows }, null, 1) + "\n");
for (const r of rows) console.log(`${r.status.padEnd(12)} ${r.gate.padEnd(34)} ${r.cell}${r.metric && !r.cell.includes(r.metric) ? " [" + r.metric + "]" : ""}${r.cand != null && r.ref != null ? ` cand=${(+r.cand).toFixed(1)} ref=${(+r.ref).toFixed(1)}` : ""}${r.ci95 ? `  ci=[${r.ci95.map(x => x.toFixed(3)).join(", ")}]` : ""}${r.reason ? "  " + r.reason : ""}`);
