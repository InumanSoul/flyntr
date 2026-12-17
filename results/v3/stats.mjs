// Phase 3 statistics over long-format samples (bench-v3 rows).
// Paired by block; bootstrap resamples whole blocks (10,000 draws, seed
// recorded). Incremental PSS = arm minus the same presentation's
// zero-product shell in the same block. Never sums heap and PSS.
//
// CLI: node results/v3/stats.mjs <samples.jsonl> [--metric pssLateKiB] > summary.json
import { readFileSync } from "node:fs";

export const SEED = 3301, DRAWS = 10000;
export function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export const med = xs => { const s = xs.filter(x => x != null && Number.isFinite(x)).sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
export const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] : null; };
// A torn line (a run killed mid-write) is skipped and reported on stderr.
export const lines = f => readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { console.error(`skipped torn line in ${f}`); return []; } });

const PRES = ["renderer", "card", "scrollRoot", "section", "containment", "features", "exactMode"];

/** Index rows: get(block, arm, metric), arm definitions, blocks. */
export function index(rows, profile) {
  const rs = profile ? rows.filter(x => x.profile === profile) : rows;
  const val = new Map(), arms = new Map();
  for (const x of rs) {
    val.set(`${x.block}|${x.arm}|${x.metric}`, x.value);
    if (!arms.has(x.arm)) arms.set(x.arm, Object.fromEntries([...PRES, "fixture", "n"].map(k => [k, x[k]])));
  }
  const blocks = [...new Set(rs.map(x => x.block))].sort((a, b) => a - b);
  const get = (b, a, m) => { const v = val.get(`${b}|${a}|${m}`); return v == null ? null : v; };
  // The zero-product shell with the same presentation.
  const shellOf = arm => {
    const d = arms.get(arm);
    if (!d) return null;
    for (const [k, e] of arms) if (e.n === 0 && PRES.every(p => e[p] === d[p])) return k;
    return null;
  };
  return { get, blocks, arms, shellOf };
}

export function bootstrap(blocks, fn, { draws = DRAWS, seed = SEED } = {}) {
  const r = rng(seed), xs = [];
  for (let i = 0; i < draws; i++) {
    const bs = blocks.map(() => blocks[Math.floor(r() * blocks.length)]);
    const v = fn(bs);
    if (v != null && Number.isFinite(v)) xs.push(v);
  }
  return xs.length ? [pct(xs, 0.025), pct(xs, 0.975)] : null;
}

/** Helpers bound to one index. */
export function measures(ix) {
  const { get } = ix;
  const stat = (fn, bs) => med(bs.map(fn));
  const inc = (b, arm, m = "pssLateKiB") => { const s = ix.shellOf(arm), p = get(b, arm, m), z = s && get(b, s, m); return p == null || z == null ? null : p - z; };
  // 1 - median(X)/median(R) over the given blocks for a per-block value fn.
  const saving = (fx, fr) => bs => { const x = stat(fx, bs), y = stat(fr, bs); return y > 0 && x != null ? 1 - x / y : null; };
  const ratio = (fx, fr) => bs => { const x = stat(fx, bs), y = stat(fr, bs); return y > 0 && x != null ? x / y - 1 : null; };
  return { stat, inc, saving, ratio };
}

export function summarize(rows, profile) {
  const ix = index(rows, profile), { stat } = measures(ix);
  const metrics = [...new Set(rows.filter(x => !profile || x.profile === profile).map(x => x.metric))];
  const out = {};
  for (const arm of ix.arms.keys()) {
    out[arm] = { ...ix.arms.get(arm), shell: ix.shellOf(arm), blocks: ix.blocks.length };
    for (const m of metrics) {
      const fn = b => ix.get(b, arm, m);
      const v = stat(fn, ix.blocks);
      if (v === null) { out[arm][m] = null; continue; }
      out[arm][m] = { median: v, ci95: bootstrap(ix.blocks, bs => stat(fn, bs), { draws: 2000 }) };
    }
  }
  return out;
}

if (process.argv[1] && process.argv[1].endsWith("stats.mjs")) {
  const [file] = process.argv.slice(2);
  const rows = lines(file);
  const profiles = [...new Set(rows.map(x => x.profile))];
  console.log(JSON.stringify({ method: { seed: SEED, perArmDraws: 2000, note: "medians over blocks; CI = percentile bootstrap over blocks" },
    profiles: Object.fromEntries(profiles.map(p => [p, summarize(rows, p)])) }, null, 1));
}
