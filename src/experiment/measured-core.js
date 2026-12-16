// Measured renderer, pure part: range math over prefix sums (no DOM).
// P[0] = 0 and P[k + 1] = P[k] + h(k), fractional CSS px, over the M
// filtered positions. Unit-tested by browser/v3/measured-core.test.mjs.
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
function upperBound(P, n, x) {
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (P[m] > x) hi = m; else lo = m + 1; }
  return lo;
}
function lowerBound(P, n, x) {
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (P[m] >= x) hi = m; else lo = m + 1; }
  return lo;
}
function prefix(P, M, hOf) {
  P[0] = 0;
  for (let k = 0; k < M; k++) P[k + 1] = P[k] + hOf(k);
  return P;
}
// Positions [first, end) intersecting [vs - over, ve + over) clipped to [0, P[M]].
function range(P, M, vs, ve, over) {
  const lo = Math.max(0, vs - over), hi = Math.min(P[M], ve + over);
  const first = clamp(upperBound(P, M + 1, lo) - 1, 0, M);
  return [first, clamp(lowerBound(P, M + 1, hi), first, M)];
}
// The row containing the viewport start and the offset into it.
function anchorAt(P, M, vs) {
  if (!M) return [0, 0];
  const pos = clamp(upperBound(P, M + 1, vs) - 1, 0, M - 1);
  return [pos, vs - P[pos]];
}
// Live-row bound: viewport plus overscan on both sides at the minimum card
// height, two partial rows (in flow), plus one focus pin.
const flowCap = (N, H, O, m) => Math.min(N, Math.ceil((H + 2 * O) / m) + 2);
const mountCap = (N, H, O, m) => Math.min(N, Math.ceil((H + 2 * O) / m) + 2 + 1);
