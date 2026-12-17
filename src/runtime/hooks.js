// Probe hooks (debug builds only; never in benchmark builds). Same surface
// as the Phase 3 window.__pedilaV, so the Phase 3 probes run unchanged.
window.__pedilaV = window.__flyntr = {
  stats, cstats,
  state: () => { const [vs, H] = view(); return { mode, first, end, M, N, live: mounted.size, est, minH, gen: GEN, total: P[M], vs, H, cap: mountCap(M, H, H, minH) }; },
  offset: k => P[k],
  inject: (kind, n = 1) => {
    if (kind === "stale") { const el = pool[0] || vMake(); el._slot = -1; absorb([[el, 123]], false); }
    if (kind === "invalid") absorb([...mounted.values()].slice(0, n).map(el => [el, NaN]), false);
  },
};
