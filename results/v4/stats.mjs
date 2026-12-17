// Phase 4 statistics: the Phase 3 method (results/v3/stats.mjs: medians over
// blocks, 95% percentile bootstrap over whole blocks, 10,000 draws, seed
// 3301) with the zero shell matched on the Phase 4 arm identity (kind,
// renderer, features, transport, mutation) instead of the Phase 3
// presentation keys. Heap and PSS are never summed; missing values stay null.
import { lines, med, pct, rng, SEED, DRAWS } from "../v3/stats.mjs";
export { lines, med, pct, rng, SEED, DRAWS };

const ID = ["kind", "renderer", "features", "transport", "mutation"];
export function index(rows, profile) {
  const rs = profile ? rows.filter(x => x.profile === profile) : rows;
  const val = new Map(), arms = new Map();
  for (const x of rs) {
    val.set(`${x.block}|${x.arm}|${x.metric}`, x.value);
    if (!arms.has(x.arm)) arms.set(x.arm, Object.fromEntries([...ID, "fixture", "n", "workload"].map(k => [k, x[k] ?? null])));
  }
  const blocks = [...new Set(rs.map(x => x.block))].sort((a, b) => a - b);
  const get = (b, a, m) => { const v = val.get(`${b}|${a}|${m}`); return v == null ? null : v; };
  const shellOf = arm => {
    const d = arms.get(arm);
    if (!d) return null;
    for (const [k, e] of arms) if (e.n === 0 && ID.every(p => e[p] === d[p])) return k;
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
export function measures(ix) {
  const stat = (fn, bs) => med(bs.map(fn));
  const inc = (b, arm, m = "pssLateKiB") => { const s = ix.shellOf(arm), p = ix.get(b, arm, m), z = s && ix.get(b, s, m); return p == null || z == null ? null : p - z; };
  return { stat, inc };
}
/** Per-arm medians with 95% CIs (2,000 draws) for the listed metrics, plus incremental PSS. */
export function summarize(rows, profile, metrics) {
  const ix = index(rows, profile), { stat, inc } = measures(ix);
  const out = {};
  for (const arm of ix.arms.keys()) {
    const o = out[arm] = { ...ix.arms.get(arm), shell: ix.shellOf(arm), blocks: ix.blocks.length };
    for (const m of metrics) {
      const fn = b => ix.get(b, arm, m), v = stat(fn, ix.blocks);
      o[m] = v === null ? null : { median: v, ci95: bootstrap(ix.blocks, bs => stat(fn, bs), { draws: 2000 }) };
    }
    for (const m of ["pssLateKiB", "pssEarlyKiB", "pssUnforcedPeakKiB", "pssAnonLateKiB"]) {
      const fn = b => inc(b, arm, m), v = stat(fn, ix.blocks);
      o["inc_" + m] = v === null ? null : { median: v, ci95: bootstrap(ix.blocks, bs => stat(fn, bs), { draws: 2000 }) };
    }
  }
  return out;
}
