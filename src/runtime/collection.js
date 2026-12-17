// Flyntr collection core (shared, no DOM). Records by stable ID, ordered
// visible IDs, deterministic filtering and sorting, keyed row state.
// Generated constants: KEY (field index of the stable ID), SEARCH_F and
// EXACT_F (field indices), NUM_F (1 = numeric field, by index), SORT0
// ([[field, dir]...], dir 1 | -1), PRESORTED (records arrive in SORT0
// order), DERIVED ([[target, op, a, b]...], op "sub" | "mul").
// A slot is a record's index in `recs`. Slots are never reused within a
// page lifetime: deletion leaves a tombstone, so slot <-> ID is a
// bijection and per-slot caches (heights, search text) stay valid.
let recs = [], N = 0, alive = new Uint8Array(0);
const slotOf = new Map();
let order = new Uint32Array(0), nOrder = 0; // live slots, sorted
let vis = new Uint32Array(0), M = 0; // visible slots in order
let posOf = new Int32Array(0); // slot -> visible position, or -1
let query = "", sortKeys = SORT0;
const exact = EXACT_F.map(() => "");
let hay = [], skey = new Map();
const cstats = { sorts: 0, filters: 0, repositions: 0, derived: 0 };
const norm = s => s.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

function derive(r) {
  for (const [t, op, a, b] of DERIVED) r[t] = op === "sub" ? r[a] - r[b] : r[a] * r[b];
  if (DERIVED.length) cstats.derived++;
  return r;
}
function cGrowSlots(n) {
  const a = new Uint8Array(n), q = new Int32Array(n).fill(-1);
  a.set(alive.subarray(0, Math.min(alive.length, n))); q.set(posOf.subarray(0, Math.min(posOf.length, n)));
  alive = a; posOf = q;
}
// Initial records (array of arrays in field order, without derived fields).
function cLoad(list) {
  recs = list; N = list.length;
  slotOf.clear();
  for (let s = 0; s < N; s++) { derive(list[s]); slotOf.set(list[s][KEY], s); }
  alive = new Uint8Array(N).fill(1); posOf = new Int32Array(N);
  hay = []; skey = new Map();
  if (PRESORTED) { order = new Uint32Array(N); for (let s = 0; s < N; s++) order[s] = s; nOrder = N; }
  else cResort();
  cFilter();
}
function textKey(f, s) {
  let k = skey.get(f);
  if (!k) skey.set(f, k = []);
  return k[s] ??= norm(String(recs[s][f]));
}
function cCompare(a, b) {
  for (const [f, d] of sortKeys) {
    let x, y;
    if (NUM_F[f]) { x = recs[a][f]; y = recs[b][f]; } else { x = textKey(f, a); y = textKey(f, b); }
    if (x < y) return -d;
    if (x > y) return d;
  }
  const x = recs[a][KEY], y = recs[b][KEY];
  return x < y ? -1 : x > y ? 1 : 0;
}
function cResort() {
  cstats.sorts++;
  const live = [];
  for (let s = 0; s < N; s++) if (alive[s]) live.push(s);
  live.sort(cCompare);
  order = Uint32Array.from(live); nOrder = live.length;
}
function cMatch(s) {
  for (let j = 0; j < EXACT_F.length; j++) if (exact[j] && String(recs[s][EXACT_F[j]]) !== exact[j]) return false;
  if (!query) return true;
  const h = hay[s] ??= SEARCH_F.map(f => norm(String(recs[s][f]))).join("\u0001");
  return h.includes(query);
}
function cFilter() {
  cstats.filters++;
  if (vis.length < nOrder) vis = new Uint32Array(nOrder);
  posOf.fill(-1);
  let m = 0;
  for (let k = 0; k < nOrder; k++) { const s = order[k]; if (cMatch(s)) { vis[m] = s; posOf[s] = m++; } }
  M = m;
}
// Controls: each returns true when the visible list changed.
function cSetQuery(text) { const q = norm(text); if (q === query) return false; query = q; cFilter(); return true; }
function cSetExact(j, value) { if (exact[j] === value) return false; exact[j] = value; cFilter(); return true; }
function cSetSort(keys) { sortKeys = keys; cResort(); cFilter(); return true; }
// Replace or add one record (array without derived fields). Returns its slot.
function cUpsert(r) {
  derive(r);
  const id = r[KEY];
  let s = slotOf.get(id);
  if (s === undefined) {
    s = N++;
    recs.push(r); slotOf.set(id, s);
    if (alive.length < N) cGrowSlots(Math.max(N, alive.length * 2));
    alive[s] = 1; posOf[s] = -1;
    return s;
  }
  recs[s] = r; alive[s] = 1;
  hay[s] = undefined;
  for (const k of skey.values()) k[s] = undefined;
  return s;
}
function cRemove(id) {
  const s = slotOf.get(id);
  if (s === undefined || !alive[s]) return -1;
  alive[s] = 0;
  return s;
}
// After cUpsert/cRemove of a few slots: move each into its sorted place
// (binary insertion, O(n) memmove) and recompute visibility.
function cReposition(slots) {
  cstats.repositions++;
  const set = new Set(slots);
  let n = 0;
  const o = new Uint32Array(Math.max(N, 1));
  for (let k = 0; k < nOrder; k++) if (!set.has(order[k])) o[n++] = order[k];
  for (const s of set) {
    if (!alive[s]) continue;
    let lo = 0, hi = n;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (cCompare(o[mid], s) < 0) lo = mid + 1; else hi = mid; }
    o.copyWithin(lo + 1, lo, n); o[lo] = s; n++;
  }
  order = o; nOrder = n;
  cFilter();
}
// Fields whose change can move a record or change its visibility.
function cOrderFields() {
  const f = new Set(SEARCH_F.concat(EXACT_F));
  for (const [k] of sortKeys) f.add(k);
  return f;
}
