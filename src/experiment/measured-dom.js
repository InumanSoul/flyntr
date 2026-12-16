// Measured renderer, DOM part. Records are immutable; `matches` is the
// filtered index vector; quantities live by source index; heights are
// cached by source index (a bijection with product ID) and geometry
// generation. One rAF frame reads, computes, then writes. ResizeObserver
// watches mounted rows only and corrects spacers and the scroll anchor
// before paint.
const $ = id => document.getElementById(id);
const list = $(LIST_ID), ul = $("rows"), live = $("count"), empty = $("empty");
const q = SEARCH ? $("q") : null, group = CATS ? $("group") : null, summary = CART ? $("summary") : null;
const dataNode = $("data");
const recs = JSON.parse(dataNode.textContent);
dataNode.remove();
const N = recs.length;
const matches = new Uint32Array(N);
for (let i = 0; i < N; i++) matches[i] = i;
let M = N;
const qty = new Uint8Array(N);
let count = 0, total = 0;
const hs = new Float64Array(N), hg = new Uint32Array(N), P = new Float64Array(N + 1);
let GEN = 1, minH = EST0, est = EST0, sumH = 0, nH = 0;
const mounted = new Map(), pool = [];
let first = 0, end = 0, pending = 0, mode = "measured", page = 0, pager = null, seq = 0;
// Anchor as of the last frame (scroll events always schedule one, and frames
// run before resize observations). A width or font change can move content
// above the list, and mounting can clamp the scroll position, before the
// observer runs; corrections restore this anchor, not one read afterwards.
let lastA = null;
const stats = { frames: 0, maxLive: 0, stale: 0, invalid: 0, anchorFixes: 0, capClamps: 0, generations: 1 };
const money = n => PREFIX + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const norm = s => s.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const unit = i => F_UNIT < 0 || recs[i][F_UNIT] === null ? -1 : recs[i][F_UNIT];
const shapeOf = i => CART && unit(i) >= 0 ? 2 : SOLD && recs[i][F_SOLD] === 1 ? 1 : 0;
const heightOf = k => { const i = matches[k]; return hg[i] === GEN ? hs[i] : est; };
const rebuild = () => prefix(P, M, heightOf);

function build(li, shape) {
  const h = document.createElement("h2"), p = document.createElement("p");
  const kids = [h, p];
  if (shape === 2) {
    const minus = document.createElement("button"), n = document.createElement("span"), plus = document.createElement("button");
    minus.dataset.step = "-1"; minus.textContent = "−"; plus.dataset.step = "1"; plus.textContent = "+";
    kids.push(minus, " ", n, " ", plus);
  }
  if (shape === 1) { const e = document.createElement("em"); e.textContent = SOLD_TEXT; kids.push(e); }
  li.replaceChildren(...kids);
  li._shape = shape;
  if (SHAPE_CLASS) li.className = ["", "x", "b"][shape];
}
function paintQty(li, i) {
  const c = li.children, v = qty[i];
  c[3].textContent = String(v);
  c[2].disabled = v === 0;
  c[4].disabled = v === LIMIT;
}
// Every field is rebound on reuse.
function bind(li, pos) {
  const i = matches[pos], shape = shapeOf(i), r = recs[i];
  if (li._shape !== shape) build(li, shape);
  if (li._pinned) { li.style.cssText = ""; li._pinned = false; }
  li._i = i; li._pos = pos; li._gen = GEN; li._seq = ++seq;
  li.setAttribute("aria-posinset", pos + 1);
  li.setAttribute("aria-setsize", M);
  li.dataset.key = r[0];
  const c = li.children;
  c[0].textContent = r[1];
  c[1].textContent = r[2];
  if (shape === 2) {
    c[2].setAttribute("aria-label", REMOVE + r[1]);
    c[4].setAttribute("aria-label", ADD + r[1]);
    paintQty(li, i);
  }
}
function release(pos, li) {
  mounted.delete(pos);
  ro?.unobserve(li);
  li.remove();
  pool.push(li);
}
// Viewport start and height, relative to the top of the first row.
function view() {
  if (DOC) { const t = ul.getBoundingClientRect().top; return [-t, innerHeight]; }
  if (list === ul) return [list.scrollTop, list.clientHeight];
  return [list.getBoundingClientRect().top + list.clientTop - ul.getBoundingClientRect().top, list.clientHeight];
}
function moveBy(d) { if (DOC) scrollTo(0, scrollY + d); else list.scrollTop += d; }
function toTop() {
  if (DOC) { const t = ul.getBoundingClientRect().top; if (t < 0) scrollTo(0, scrollY + t); } else list.scrollTop = 0;
}
function pinned() {
  const a = document.activeElement;
  return a && a !== ul && ul.contains(a) ? a.closest("#rows > li") : null;
}
function spacers() {
  ul.style.paddingTop = P[first] + "px";
  ul.style.paddingBottom = P[M] - P[end] + "px";
  for (const li of mounted.values()) if (li._pinned) li.style.top = P[li._pos] + "px";
}

function frame() {
  pending = 0;
  if (mode !== "measured") return;
  stats.frames++;
  const [vs, H] = view();
  lastA = [anchorAt(P, M, vs), vs > 0 && M > 0 && vs + H >= P[M] - 1];
  const pin = pinned();
  let [f, e] = range(P, M, vs, vs + H, H);
  const cap = flowCap(M, H, H, minH);
  if (e - f > cap) { e = f + cap; stats.capClamps++; }
  for (const [pos, li] of mounted) if ((pos < f || pos >= e) && li !== pin) release(pos, li);
  for (let pos = f; pos < e; pos++) {
    if (!mounted.has(pos)) { const li = pool.pop() || document.createElement("li"); bind(li, pos); mounted.set(pos, li); ro.observe(li); }
  }
  // Order by position; the focused row is never moved (moving it drops focus).
  let cursor = ul.firstElementChild;
  for (const pos of [...mounted.keys()].sort((a, b) => a - b)) {
    const li = mounted.get(pos);
    if (li === pin && li.parentNode === ul) { if (li === cursor) cursor = cursor.nextElementSibling; else cursor = li.nextElementSibling; continue; }
    if (li === cursor) cursor = cursor.nextElementSibling; else ul.insertBefore(li, cursor);
  }
  // A focused row outside the range is one logical slot at its true offset.
  if (pin && (pin._pos < f || pin._pos >= e)) {
    pin.style.cssText = "position:absolute;left:0;right:0;top:" + P[pin._pos] + "px";
    pin._pinned = true;
  } else if (pin?._pinned) { pin.style.cssText = ""; pin._pinned = false; }
  first = f; end = e;
  spacers();
  if (mounted.size > stats.maxLive) stats.maxLive = mounted.size;
}
function schedule() { if (!pending && mode === "measured") pending = requestAnimationFrame(frame); }
function now() { if (pending) cancelAnimationFrame(pending); pending = 0; frame(); }

// Measurements: [li, borderBoxHeight] pairs. `regen` starts a new geometry
// generation (width or font change) and re-reads every mounted row.
function absorb(entries, regen) {
  if (mode !== "measured") return;
  const [vs, H] = view();
  // The anchor the reader last saw. Mounting rows or a geometry change can
  // clamp or shift the scroll position before this runs; neither is intent.
  const [[ap, off], atEnd] = lastA || [anchorAt(P, M, vs), vs > 0 && M > 0 && vs + H >= P[M] - 1];
  if (regen) {
    GEN++; stats.generations++;
    sumH = 0; nH = 0;
    const any = mounted.values().next().value;
    minH = any ? parseFloat(getComputedStyle(any).minHeight) || EST0 : EST0;
    est = minH;
    entries = [...mounted.values()].map(li => { li._gen = GEN; return [li, li.getBoundingClientRect().height]; });
  }
  let changed = regen;
  for (const [li, bh] of entries) {
    if (mounted.get(li._pos) !== li || matches[li._pos] !== li._i || li._gen !== GEN) { stats.stale++; continue; }
    if (!(bh > 0 && bh < 1e6)) {
      stats.invalid++;
      if (stats.invalid > INVALID_LIMIT) return degrade("invalid-height");
      continue;
    }
    const i = li._i;
    if (hg[i] === GEN) { if (Math.abs(hs[i] - bh) < 0.01) continue; sumH += bh - hs[i]; } else { sumH += bh; nH++; }
    hs[i] = bh; hg[i] = GEN; changed = true;
  }
  if (!changed) return;
  if (nH) est = Math.max(minH, sumH / nH);
  rebuild();
  spacers();
  const target = atEnd ? P[M] - H : P[ap] + off;
  // Re-read: new spacers can make the browser clamp the scroll position.
  const now0 = view()[0];
  if (Math.abs(target - now0) > 0.5) { moveBy(target - now0); stats.anchorFixes++; }
  lastA = [[ap, off], atEnd];
  schedule();
}

// Bounded, accessible recovery: pages of PAGE rows with explicit controls.
function degrade(reason) {
  if (mode !== "measured") return;
  mode = "paged";
  document.documentElement.dataset.windowFallback = "paged:" + reason;
  console.warn("pedila: row measurement failed (" + reason + "); showing pages of " + PAGE);
  ro.disconnect(); geo.disconnect();
  pager = document.createElement("nav");
  pager.setAttribute("aria-label", PAGES);
  const prev = document.createElement("button"), status = document.createElement("span"), next = document.createElement("button");
  prev.textContent = PREV; next.textContent = NEXT; status.setAttribute("role", "status");
  prev.addEventListener("click", () => { page--; showPage(); });
  next.addEventListener("click", () => { page++; showPage(); });
  pager.append(prev, " ", status, " ", next);
  ul.after(pager);
  page = Math.floor(first / PAGE);
  showPage();
}
function showPage() {
  for (const [pos, li] of mounted) release(pos, li);
  ul.style.paddingTop = ul.style.paddingBottom = "";
  const lo = Math.min(page * PAGE, Math.max(0, M - 1) - (Math.max(0, M - 1) % PAGE)), hi = Math.min(M, lo + PAGE);
  page = lo / PAGE;
  for (let pos = lo; pos < hi; pos++) { const li = pool.pop() || document.createElement("li"); bind(li, pos); mounted.set(pos, li); ul.append(li); }
  first = lo; end = hi;
  const [prev, , status, , next] = pager.childNodes;
  status.textContent = (M ? lo + 1 : 0) + "–" + hi + " / " + M;
  prev.disabled = lo === 0; next.disabled = hi >= M;
}
// Before init only: no measurement available, so mount everything, flagged.
function mountAll() {
  for (const [pos, li] of mounted) release(pos, li);
  ul.style.paddingTop = ul.style.paddingBottom = "";
  for (let pos = 0; pos < M; pos++) { const li = pool.pop() || document.createElement("li"); bind(li, pos); mounted.set(pos, li); ul.append(li); }
  first = 0; end = M;
}

function filter() {
  const query = SEARCH ? norm(q.value) : "", g = CATS ? group.value : "";
  let m = 0;
  for (let i = 0; i < N; i++) {
    if ((!g || recs[i][F_GROUP] === g) && (!query || norm(recs[i][1]).includes(query))) matches[m++] = i;
  }
  M = m;
  if (empty) empty.hidden = M !== 0;
  live.textContent = M + RESULTS;
  if (mode === "full") return mountAll();
  for (const [pos, li] of mounted) release(pos, li);
  first = end = 0;
  rebuild();
  if (mode === "paged") { page = 0; return showPage(); }
  spacers();
  toTop();
  now();
}
function adjust(event) {
  const button = event.target.closest("button[data-step]");
  if (!button || button.disabled) return;
  const li = button.parentElement, i = li._i;
  if (i === undefined) return;
  const u = unit(i);
  if (u < 0) return;
  const step = Number(button.dataset.step), next = qty[i] + step;
  if (next < 0 || next > LIMIT) return;
  qty[i] = next;
  count += step;
  total += step * u;
  paintQty(li, i);
  summary.textContent = CART_TEXT + count + " · " + money(total);
}

// Adopt the baked cold window.
for (const li of [...ul.children]) {
  const pos = Number(li.getAttribute("aria-posinset")) - 1;
  li._i = pos; li._pos = pos; li._gen = GEN; li._seq = ++seq;
  li._shape = li.querySelector("button") ? 2 : li.querySelector("em") ? 1 : 0;
  mounted.set(pos, li);
}
first = 0; end = mounted.size;
rebuild();
const RO = typeof ResizeObserver === "function" ? ResizeObserver : null;
const ro = RO && new RO(es => absorb(es.map(e => [e.target, e.borderBoxSize?.[0]?.blockSize ?? e.target.getBoundingClientRect().height]), false));
const probe = document.createElement("span");
probe.textContent = "M";
probe.setAttribute("aria-hidden", "true");
probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;white-space:nowrap";
let geoKey = "";
const geoNow = () => ul.clientWidth + "/" + probe.offsetWidth + "x" + probe.offsetHeight;
const geo = RO && new RO(() => { const k = geoNow(); if (k !== geoKey) { geoKey = k; absorb([], true); } });
if (!ro) {
  mode = "full";
  document.documentElement.dataset.windowFallback = "full:no-resize-observer";
  console.warn("pedila: ResizeObserver unavailable; mounting all rows");
} else {
  document.body.append(probe);
  geoKey = geoNow();
  const any = mounted.values().next().value;
  if (any) minH = est = parseFloat(getComputedStyle(any).minHeight) || EST0;
  rebuild();
  for (const li of mounted.values()) ro.observe(li);
  geo.observe(ul); geo.observe(probe);
}
if (SEARCH) q.addEventListener("input", filter);
if (CATS) group.addEventListener("change", filter);
if (CART) ul.addEventListener("click", adjust);
(DOC ? window : list).addEventListener("scroll", schedule, { passive: true });
if (DOC) addEventListener("resize", schedule);
ul.addEventListener("focusin", () => { if (mode === "measured") now(); });
list.addEventListener("keydown", event => {
  if (event.key !== "Tab" || mode !== "measured") return;
  const li = pinned();
  if (!li || (li._pos >= first && li._pos < end)) return;
  const [vs, H] = view();
  moveBy(P[li._pos] - H / 2 - vs);
  now();
});
addEventListener("pagehide", () => { if (pending) cancelAnimationFrame(pending); ro?.disconnect(); geo?.disconnect(); });
if (HOOKS) {
  window.__pedilaV = {
    stats,
    state: () => { const [vs, H] = view(); return { mode, first, end, M, N, live: mounted.size, est, minH, gen: GEN, total: P[M], vs, H, cap: mountCap(M, H, H, minH) }; },
    offset: k => P[k],
    inject: (kind, n = 1) => {
      if (kind === "stale") { const li = pool[0] || document.createElement("li"); absorb([[li, 123]], false); }
      if (kind === "invalid") absorb([...mounted.values()].slice(0, n).map(li => [li, NaN]), false);
    },
  };
}
if ((SEARCH && q.value) || (CATS && group.value)) filter();
else if (mode === "full") mountAll();
else now();
