// Flyntr measured runtime (shared by every collection view). Derived from
// the Phase 3 renderer V (src/experiment/measured-dom.js, kept unchanged
// for historical builds). Owns: height index, range, observers, anchor
// correction, focus pin, recycling and disposal. Knows nothing about cards
// or tables: the view adapter supplies vList, vBody, vMake, vBind, vPos,
// vPlace, vPin, vRow, vFirst, vEnd, vAdopt, vHead and vMinH. Rows are keyed by collection slot (a bijection
// with the stable record ID), never by visible index, so a reorder keeps
// the element (and focus) of every record that stays in range.
// Needs measured-core.js and collection.js (recs, N, vis, M, posOf).
const mounted = new Map(), pool = [];
let hs = new Float64Array(N), hg = new Uint32Array(N), P = new Float64Array(N + 1);
let GEN = 1, minH = EST0, est = EST0, sumH = 0, nH = 0;
let first = 0, end = 0, pending = 0, mode = "measured", page = 0, pager = null, seq = 0;
// Anchor as of the last frame: [slot, offset into it, at end]. Width, font
// and mount changes can move or clamp the scroll position before the
// observer runs; corrections restore this anchor, not one read afterwards.
let lastA = null;
const stats = { frames: 0, maxLive: 0, stale: 0, invalid: 0, anchorFixes: 0, capClamps: 0, generations: 1, binds: 0, reorders: 0 };
const heightOf = k => { const s = vis[k]; return hg[s] === GEN ? hs[s] : est; };
const rebuild = () => prefix(P, M, heightOf);
// Grow per-slot arrays after the collection gained slots.
function rGrow() {
  if (hs.length >= N) { if (P.length < N + 1) P = new Float64Array(N + 1); return; }
  const h2 = new Float64Array(N), g2 = new Uint32Array(N);
  h2.set(hs); g2.set(hg); hs = h2; hg = g2; P = new Float64Array(N + 1);
}

function mount(s, p) {
  const el = pool.pop() || vMake();
  el._slot = s; el._pos = p; el._m = M; el._gen = GEN; el._seq = ++seq;
  vBind(el, s, p); stats.binds++;
  mounted.set(s, el);
  ro?.observe(el);
  return el;
}
function release(s, el) {
  if (el === pinEl) { vPin(el, null); pinEl = null; }
  mounted.delete(s);
  ro?.unobserve(el);
  el.remove();
  el._slot = -1;
  pool.push(el);
}
// Viewport start and height, relative to the top of the first row.
function view() {
  if (DOC) { const t = vBody.getBoundingClientRect().top; return [-t, innerHeight]; }
  // A sticky header (vHead px) covers the top of the scroller.
  const hd = vHead();
  return [vList.getBoundingClientRect().top + vList.clientTop + hd - vBody.getBoundingClientRect().top, vList.clientHeight - hd];
}
function moveBy(d) { if (DOC) scrollTo(0, scrollY + d); else vList.scrollTop += d; }
function toTop() {
  if (DOC) { const t = vBody.getBoundingClientRect().top; if (t < 0) scrollTo(0, scrollY + t); } else vList.scrollTop = 0;
}
function pinned() {
  const a = document.activeElement;
  return a && vBody.contains(a) ? vRow(a) : null;
}
function anchorNow(vs, H) {
  const [k, off] = anchorAt(P, M, vs);
  return [M ? vis[k] : -1, off, vs > 0 && M > 0 && vs + H >= P[M] - 1, k];
}
// A focused row outside the range stays mounted as one logical slot. The
// view decides how: vPin(el, top) either takes it out of flow at its true
// offset (returns true) or leaves it in flow just outside the range edge,
// offscreen inside the overscan margin (returns false); then the spacer on
// that side shrinks by its height, so no gap opens and every other offset
// stays exact. Tab scrolls it to its true offset first.
let pinEl = null;
function spacers() {
  const pin = pinned(), out = pin && pin._pos >= 0 && (pin._pos < first || pin._pos >= end) && mounted.get(pin._slot) === pin ? pin : null;
  if (pinEl && pinEl !== out) { vPin(pinEl, null); pinEl = null; }
  let flow = 0;
  if (out) { pinEl = out; if (!vPin(out, P[out._pos])) flow = hg[out._slot] === GEN ? hs[out._slot] : est; }
  vPlace(Math.max(0, P[first] - (out && out._pos < first ? flow : 0)), Math.max(0, P[M] - P[end] - (out && out._pos >= end ? flow : 0)));
}

function frame() {
  pending = 0;
  if (mode !== "measured") return;
  stats.frames++;
  const [vs, H] = view();
  lastA = anchorNow(vs, H);
  const pin = pinned();
  let [f, e] = range(P, M, vs, vs + H, H);
  const cap = flowCap(M, H, H, minH);
  if (e - f > cap) { e = f + cap; stats.capClamps++; }
  for (const [s, el] of mounted) {
    const p = posOf[s];
    if (el === pin && p >= 0) continue;
    if (p < f || p >= e || p < 0) release(s, el);
  }
  for (let p = f; p < e; p++) {
    const s = vis[p], el = mounted.get(s);
    if (!el) mount(s, p);
    else if (el._pos !== p || el._m !== M) { el._pos = p; el._m = M; vPos(el, p); }
  }
  if (pin && mounted.get(pin._slot) === pin && (pin._pos !== posOf[pin._slot] || pin._m !== M)) { pin._pos = posOf[pin._slot]; pin._m = M; vPos(pin, pin._pos); }
  // Order by position; the focused row is never moved (moving it drops focus).
  let cursor = vFirst();
  for (const el of [...mounted.values()].sort((a, b) => a._pos - b._pos)) {
    if (el === pin && el.parentNode === vBody) { cursor = el.nextElementSibling; continue; }
    if (el === cursor) cursor = cursor.nextElementSibling; else vBody.insertBefore(el, cursor);
  }
  first = f; end = e;
  spacers();
  if (mounted.size > stats.maxLive) stats.maxLive = mounted.size;
}
function schedule() { if (!pending && mode === "measured") pending = requestAnimationFrame(frame); }
function now() { if (pending) cancelAnimationFrame(pending); pending = 0; frame(); }

// Measurements: [el, borderBoxHeight] pairs. `regen` starts a new geometry
// generation (width or font change) and re-reads every mounted row.
function absorb(entries, regen) {
  if (mode !== "measured") return;
  const [vs, H] = view();
  const [as, off, atEnd] = lastA || anchorNow(vs, H);
  if (regen) {
    GEN++; stats.generations++;
    sumH = 0; nH = 0;
    minH = vMinH();
    est = minH;
    entries = [...mounted.values()].map(el => { el._gen = GEN; return [el, el.getBoundingClientRect().height]; });
  }
  let changed = regen;
  for (const [el, bh] of entries) {
    if (mounted.get(el._slot) !== el || el._gen !== GEN) { stats.stale++; continue; }
    if (!(bh > 0 && bh < 1e6)) {
      stats.invalid++;
      if (stats.invalid > INVALID_LIMIT) return degrade("invalid-height");
      continue;
    }
    const s = el._slot;
    if (hg[s] === GEN) { if (Math.abs(hs[s] - bh) < 0.01) continue; sumH += bh - hs[s]; } else { sumH += bh; nH++; }
    hs[s] = bh; hg[s] = GEN; changed = true;
  }
  if (!changed) return;
  if (nH) est = Math.max(minH, sumH / nH);
  rebuild();
  spacers();
  restore(as, off, atEnd, H);
  schedule();
}
// Put the anchor record back where the reader saw it.
function restore(as, off, atEnd, H) {
  const p = as >= 0 ? posOf[as] : -1;
  if (p < 0 && !atEnd) return;
  const target = atEnd ? P[M] - H : P[p] + off;
  // Re-read: new spacers can make the browser clamp the scroll position.
  const now0 = view()[0];
  if (Math.abs(target - now0) > 0.5) { moveBy(target - now0); stats.anchorFixes++; }
  lastA = [as, off, atEnd, p];
}

// After the collection changed. "top": new filter, start at the top.
// "anchor": reorder or membership change; keep the anchor record in place
// (or the same index if it left). "keep": same order and membership.
function rRefresh(how) {
  stats.reorders++;
  if (mode === "full") return mountAll();
  if (mode === "paged") { if (how === "top") page = 0; return showPage(); }
  const [vs, H] = view();
  const [as, off, atEnd, k] = lastA || anchorNow(vs, H);
  rebuild();
  if (how === "top") { first = end = 0; spacers(); toTop(); return now(); }
  now();
  if (how === "anchor") {
    if (as >= 0 && posOf[as] >= 0) restore(as, off, atEnd, H);
    else if (M) { const p = Math.min(k, M - 1); moveBy(P[p] - view()[0]); }
    now();
  }
}
// Rebind one slot in place (same element, same identity) if it is mounted.
function rRebind(s) {
  const el = mounted.get(s);
  if (!el) return false;
  vBind(el, s, el._pos); stats.binds++;
  return true;
}
// Mount the row at visible position p and return its element.
function rReveal(p) {
  if (p < 0 || p >= M) return null;
  if (mode === "measured") {
    const [vs, H] = view();
    if (P[p] < vs || P[p + 1] > vs + H) moveBy(P[p] - (P[p] < vs ? 0 : H - (P[p + 1] - P[p])) - vs);
    now();
  } else if (mode === "paged" && (p < first || p >= end)) { page = Math.floor(p / PAGE); showPage(); }
  return mounted.get(vis[p]) || null;
}

// Bounded, accessible recovery: pages of PAGE rows with explicit controls.
function degrade(reason) {
  if (mode !== "measured") return;
  mode = "paged";
  document.documentElement.dataset.windowFallback = "paged:" + reason;
  console.warn("flyntr: row measurement failed (" + reason + "); showing pages of " + PAGE);
  ro.disconnect(); geo.disconnect();
  pager = document.createElement("nav");
  pager.setAttribute("aria-label", PAGES);
  const prev = document.createElement("button"), status = document.createElement("span"), next = document.createElement("button");
  prev.textContent = PREV; next.textContent = NEXT; status.setAttribute("role", "status");
  prev.addEventListener("click", () => { page--; showPage(); });
  next.addEventListener("click", () => { page++; showPage(); });
  pager.append(prev, " ", status, " ", next);
  vList.after(pager);
  page = Math.floor(first / PAGE);
  showPage();
}
function showPage() {
  for (const [s, el] of mounted) release(s, el);
  const lo = Math.min(page * PAGE, Math.max(0, M - 1) - (Math.max(0, M - 1) % PAGE)), hi = Math.min(M, lo + PAGE);
  page = lo / PAGE;
  first = lo; end = hi;
  vPlace(0, 0);
  for (let p = lo; p < hi; p++) vBody.insertBefore(mount(vis[p], p), vEnd());
  const [prev, , status, , next] = pager.childNodes;
  status.textContent = (M ? lo + 1 : 0) + "–" + hi + " / " + M;
  prev.disabled = lo === 0; next.disabled = hi >= M;
}
// Without ResizeObserver no measurement exists: mount everything, flagged.
// Also the explicit full-DOM renderer (FULL), for diagnostics only.
function mountAll() {
  for (const [s, el] of mounted) if (posOf[s] < 0) release(s, el);
  first = 0; end = M;
  vPlace(0, 0);
  for (let p = 0; p < M; p++) { const s = vis[p], el = mounted.get(s); if (!el) mount(s, p); else if (el._pos !== p || el._m !== M) { el._pos = p; el._m = M; vPos(el, p); } }
  let cursor = vFirst();
  for (let p = 0; p < M; p++) { const el = mounted.get(vis[p]); if (el === cursor) cursor = cursor.nextElementSibling; else vBody.insertBefore(el, cursor); }
}

const RO = typeof ResizeObserver === "function" && !FULL ? ResizeObserver : null;
const ro = RO && new RO(es => absorb(es.map(e => [e.target, e.borderBoxSize?.[0]?.blockSize ?? e.target.getBoundingClientRect().height]), false));
const probe = document.createElement("span");
probe.textContent = "M";
probe.setAttribute("aria-hidden", "true");
probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;white-space:nowrap";
let geoKey = "";
const geoNow = () => vBody.clientWidth + "/" + probe.offsetWidth + "x" + probe.offsetHeight;
const geo = RO && new RO(() => { const k = geoNow(); if (k !== geoKey) { geoKey = k; absorb([], true); } });
// Adopt the baked cold window: rows 0..K-1 of the initial order.
function rStart() {
  for (const el of vAdopt()) {
    const p = el._pos, s = vis[p];
    el._slot = s; el._m = M; el._gen = GEN; el._seq = ++seq;
    mounted.set(s, el);
  }
  first = 0; end = mounted.size;
  rebuild();
  if (!ro) {
    mode = "full";
    if (!FULL) {
      document.documentElement.dataset.windowFallback = "full:no-resize-observer";
      console.warn("flyntr: ResizeObserver unavailable; mounting all rows");
    }
    return mountAll();
  }
  document.body.append(probe);
  geoKey = geoNow();
  if (mounted.size) minH = est = vMinH();
  rebuild();
  for (const el of mounted.values()) ro.observe(el);
  geo.observe(vBody); geo.observe(probe);
  (DOC ? window : vList).addEventListener("scroll", schedule, { passive: true });
  if (DOC) addEventListener("resize", schedule);
  vBody.addEventListener("focusin", () => { if (mode === "measured") now(); });
  vList.addEventListener("keydown", event => {
    if (event.key !== "Tab" || mode !== "measured") return;
    const el = pinned();
    if (!el || (el._pos >= first && el._pos < end)) return;
    const [vs, H] = view();
    moveBy(P[el._pos] - H / 2 - vs);
    now();
  });
  // Like the Phase 3 renderer V: with adopted rows, the first frame comes
  // from the initial ResizeObserver callback (absorb -> schedule), so the
  // first paint shows the baked rows and overscan mounts a frame later. A
  // synchronous frame here cost 4-10 ms of first correct viewport in the
  // pilot (decisions.md D28). Without adopted rows there is no observer
  // callback to wait for.
  if (!mounted.size) now();
}
function rDispose() {
  if (pending) cancelAnimationFrame(pending);
  pending = 0;
  ro?.disconnect(); geo?.disconnect();
  probe.remove();
}
addEventListener("pagehide", rDispose);
