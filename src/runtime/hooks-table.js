// Table probe hooks (debug builds only): the implementation-neutral
// correctness surface shared with the handwritten controls (window.__inv).
window.__inv = {
  apply: (id, patch) => {
    const s = slotOf.get(id), r = recs[s].slice(0, DERIVED_AT);
    for (const [k, v] of Object.entries(patch)) r[API_FIELDS_IDX[k]] = v;
    applyRecord(r, false);
  },
  dump: () => {
    const v = [];
    for (let k = 0; k < M; k++) v.push(recs[vis[k]][KEY]);
    const revisions = {};
    if (REV >= 0) for (let s = 0; s < N; s++) if (alive[s]) revisions[recs[s][KEY]] = recs[s][REV];
    const d = active && drafts.get(active.id);
    return { vis: v, totals: totalsEl.textContent, selected: [...selected].sort(),
      draft: d ? { id: active.id, field: FIELD_NAMES[active.f], text: d.text, err: d.err || "" } : null,
      revisions: Object.fromEntries(Object.entries(revisions).sort()) };
  },
  live: () => mounted.size,
  stats: () => ({ ...stats, ...cstats, ...tstats }),
};
