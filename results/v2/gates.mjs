// Evaluate the frozen decision gates (brief section 6) on confirmation data.
// Cold blocks: paired by block. Incremental PSS = populated minus the same
// strategy's zero-product shell in the same block. CIs: percentile bootstrap
// resampling whole blocks (seed saved below), never individual samples.
// Sessions: per-session medians/p95 of latency; bootstrap over sessions.
// Usage: node results/v2/gates.mjs <cold samples.jsonl> [sessions samples.jsonl] > gates.json
import { readFileSync, existsSync } from "node:fs";

const SEED = 61, B = 4000;
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const r = rng(SEED);
const med = xs => { const s = xs.filter(x => x != null).sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]; };
const lines = f => readFileSync(f, "utf8").trim().split("\n").map(l => JSON.parse(l));

const [coldFile, sessFile] = process.argv.slice(2);
const cold = lines(coldFile);
const profiles = [...new Set(cold.map(x => x.profile))];
const out = { method: { seed: SEED, draws: B, resampling: "whole blocks (cold) / whole sessions (interaction)", savings: "1 - median(incX)/median(incA)" }, profiles: {} };

for (const profile of profiles) {
  const rows = cold.filter(x => x.profile === profile);
  const val = new Map(); // block|variant|metric -> value
  for (const x of rows) val.set(`${x.block}|${x.variant}|${x.metric}`, x.value);
  const blocks = [...new Set(rows.map(x => x.block))].sort((a, b) => a - b);
  const sizes = [...new Set(rows.filter(x => x.size > 0 && x.impl !== "blank").map(x => x.sizeName ?? String(x.size)))].sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)) || a.localeCompare(b));
  const get = (b, v, m) => val.get(`${b}|${v}|${m}`) ?? null;
  const inc = (b, v) => { const p = get(b, v, "rendererPssKiB"), s = get(b, v.replace(/-(holdout-)?\d+(-long)?$/, "-0"), "rendererPssKiB"); return p == null || s == null ? null : p - s; };
  const stat = (fn, bs) => med(bs.map(fn));
  const boot = fn => { const xs = []; for (let i = 0; i < B; i++) { const bs = blocks.map(() => blocks[Math.floor(r() * blocks.length)]); const v = fn(bs); if (v != null && Number.isFinite(v)) xs.push(v); } return xs.length ? [pct(xs, 0.025), pct(xs, 0.975)] : null; };
  const P = out.profiles[profile] = { blocks: blocks.length, sizes: {} };
  for (const n of sizes) {
    const A = `gen-full-${n}`;
    const S = P.sizes[n] = {};
    for (const X of [`gen-deferred-${n}`, `gen-windowed-${n}`, `hand-windowed-${n}`]) {
      if (get(blocks[0], X, "readyMs") === null && !rows.some(x => x.variant === X)) continue;
      const savings = bs => { const a = stat(b => inc(b, A), bs), x = stat(b => inc(b, X), bs); return a > 0 ? 1 - x / a : null; };
      const fewer = bs => 1 - stat(b => get(b, X, "elements"), bs) / stat(b => get(b, A, "elements"), bs);
      const faster = bs => 1 - stat(b => get(b, X, "readyMs"), bs) / stat(b => get(b, A, "readyMs"), bs);
      const pssDelta = bs => stat(b => get(b, X, "rendererPssKiB"), bs) - stat(b => get(b, A, "rendererPssKiB"), bs);
      S[X] = {
        incPssKiB: { A: stat(b => inc(b, A), blocks), X: stat(b => inc(b, X), blocks) },
        pssSavings: { point: savings(blocks), ci95: boot(savings) },
        populatedPssDeltaKiB: { point: pssDelta(blocks), ci95: boot(pssDelta) },
        fewerElements: { point: fewer(blocks), ci95: boot(fewer) },
        fasterReady: { point: faster(blocks), ci95: boot(faster) },
        readyMs: { A: stat(b => get(b, A, "readyMs"), blocks), X: stat(b => get(b, X, "readyMs"), blocks) },
        functionalFailures: rows.filter(x => x.variant === X && /Correct$/.test(x.metric) && x.value === 0).length,
        pageErrors: rows.filter(x => x.variant === X && x.metric === "pageErrors" && x.value > 0).length,
      };
    }
    // compiler control: generated C vs handwritten C
    const G = `gen-windowed-${n}`, H = `hand-windowed-${n}`;
    const rel = m => bs => stat(b => get(b, G, m), bs) / stat(b => get(b, H, m), bs) - 1;
    S.compilerVsHandwritten = Object.fromEntries(["readyMs", "rendererPssKiB", "scrollJumpTaskMs", "searchTaskMs", "clearTaskMs", "heapUsedPostGcBytes"].map(m => [m, { point: rel(m)(blocks), ci95: boot(rel(m)) }]));
  }
  // gate: windowing worthwhile at two adjacent tested sizes >= 1000
  const big = sizes.filter(n => /^\d+$/.test(n) && Number(n) >= 1000);
  const pass = n => { const s = P.sizes[n][`gen-windowed-${n}`]; return s && s.pssSavings.ci95?.[0] >= 0.4 && s.fewerElements.point >= 0.8 && s.fasterReady.ci95?.[0] >= 0.25; };
  P.windowingGate = { perSize: Object.fromEntries(big.map(n => [n, pass(n)])), adjacentPairs: big.slice(1).map((n, i) => ({ sizes: [big[i], n], pass: pass(big[i]) && pass(n) })), rule: "lower CI bound of PSS savings >= 40%, elements >= 80% fewer, lower CI bound of faster-ready >= 25%" };
  const passB = n => { const s = P.sizes[n][`gen-deferred-${n}`]; return s && s.fasterReady.ci95?.[0] >= 0.15 && (s.populatedPssDeltaKiB.ci95?.[1] ?? 1) <= 0; };
  P.deferredGateColdOnly = Object.fromEntries(sizes.map(n => [n, passB(n)]));
}

if (sessFile && existsSync(sessFile)) {
  const s = lines(sessFile);
  const keyOf = x => `${x.profile}|${x.variant}`;
  const by = new Map();
  for (const x of s) { const k = keyOf(x); if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
  const sess = {};
  for (const [k, xs] of by) {
    const [profile, variant] = k.split("|");
    const m = name => xs.filter(x => x.metric === name).map(x => x.value);
    sess[k] = { profile, variant, sessions: new Set(xs.map(x => x.session)).size,
      searchP95: med(m("searchLatencyP95Ms")), categoryP95: med(m("categoryLatencyP95Ms")), clickP95: med(m("clickLatencyP95Ms")),
      searchP50: med(m("searchLatencyMedianMs")), categoryP50: med(m("categoryLatencyMedianMs")), clickP50: med(m("clickLatencyMedianMs")),
      wheelBlankFrames: m("wheelBlankFrames").reduce((a, b) => a + b, 0), wheelLongFrames: med(m("wheelLongFrames")), wheelLongFramesMax: Math.max(...m("wheelLongFrames")),
      failures: ["search", "category", "scroll", "top", "cart"].reduce((a, f) => a + m(`fail_${f}`).reduce((p, q) => p + (q ?? 0), 0), 0),
      pageErrors: m("pageErrors").reduce((a, b) => a + b, 0),
      endGcPssKiB: med(xs.filter(x => x.metric === "gcRendererPssKiB" && x.checkpoint === "c100").map(x => x.value)),
      startGcPssKiB: med(xs.filter(x => x.metric === "gcRendererPssKiB" && x.checkpoint === "c0").map(x => x.value)),
      unforcedPeakPssKiB: med(m("unforcedPeakRendererPssKiB")),
      endGcHeapBytes: med(xs.filter(x => x.metric === "gcHeapUsedBytes" && x.checkpoint === "c100").map(x => x.value)) };
  }
  // usability guardrail vs A, same profile and size
  for (const v of Object.values(sess)) {
    const n = v.variant.match(/-(\d+)$/)[1];
    const a = sess[`${v.profile}|gen-full-${n}`];
    if (!a || v.variant.startsWith("gen-full")) continue;
    const reg = (x, y) => x - y > Math.max(0.1 * y, 2);
    v.guardrail = { searchP95Regression: reg(v.searchP95, a.searchP95), categoryP95Regression: reg(v.categoryP95, a.categoryP95), clickP95Regression: reg(v.clickP95, a.clickP95),
      blankFrames: v.wheelBlankFrames > 0, longFramesVsA: [v.wheelLongFrames, a.wheelLongFrames], failures: v.failures };
    v.guardrail.pass = !v.guardrail.searchP95Regression && !v.guardrail.categoryP95Regression && !v.guardrail.clickP95Regression && !v.guardrail.blankFrames && v.failures === 0 && v.pageErrors === 0 && v.wheelLongFrames <= a.wheelLongFrames + 0;
  }
  out.sessions = sess;
}
console.log(JSON.stringify(out, null, 1));
