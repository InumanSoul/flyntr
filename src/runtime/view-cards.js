// Flyntr catalog view adapter: card markup, accessible labels, bindings and
// the cart command. Markup is identical to the Phase 3 renderer V. Records
// are the v2 payload rows [key, name, priceText, group?, unit?, sold?];
// field indices are generated (F_GROUP, F_UNIT, F_SOLD; -1 = absent).
const $ = id => document.getElementById(id);
const vList = $(LIST_ID), vBody = $("rows"), live = $("count"), empty = $("empty");
const q = SEARCH ? $("q") : null, group = CATS ? $("group") : null, summary = CART ? $("summary") : null;
const dataNode = $("data");
cLoad(API ? [] : JSON.parse(dataNode.textContent));
dataNode?.remove();
let qty = new Uint8Array(N);
let count = 0, total = 0;
const money = n => PREFIX + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const unit = s => F_UNIT < 0 || recs[s][F_UNIT] === null ? -1 : recs[s][F_UNIT];
const shapeOf = s => CART && unit(s) >= 0 ? 2 : SOLD && recs[s][F_SOLD] === 1 ? 1 : 0;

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
function paintQty(li, s) {
  const c = li.children, v = qty[s];
  c[3].textContent = String(v);
  c[2].disabled = v === 0;
  c[4].disabled = v === LIMIT;
}
const vMake = () => document.createElement("li");
function vPos(li, pos) {
  li.setAttribute("aria-posinset", pos + 1);
  li.setAttribute("aria-setsize", M);
}
// Every field is rebound on reuse.
function vBind(li, s, pos) {
  const shape = shapeOf(s), r = recs[s];
  if (li._shape !== shape) build(li, shape);
  vPos(li, pos);
  li.dataset.key = r[KEY];
  const c = li.children;
  c[0].textContent = r[1];
  c[1].textContent = r[2];
  if (shape === 2) {
    c[2].setAttribute("aria-label", REMOVE + r[1]);
    c[4].setAttribute("aria-label", ADD + r[1]);
    paintQty(li, s);
  }
}
function vPlace(top, bottom) { vBody.style.paddingTop = top + "px"; vBody.style.paddingBottom = bottom + "px"; }
// Cards pin out of flow at their true offset (as in Phase 3).
function vPin(li, top) {
  li.style.cssText = top === null ? "" : "position:absolute;left:0;right:0;top:" + top + "px";
  return true;
}
const vFirst = () => vBody.firstElementChild, vEnd = () => null, vHead = () => 0;
const vRow = node => node.closest("#rows > li");
function vMinH() {
  const any = vBody.querySelector("li");
  return any ? parseFloat(getComputedStyle(any).minHeight) || EST0 : EST0;
}
function vAdopt() {
  return [...vBody.children].map(li => {
    li._pos = Number(li.getAttribute("aria-posinset")) - 1;
    li._shape = li.querySelector("button") ? 2 : li.querySelector("em") ? 1 : 0;
    return li;
  });
}

function filter() {
  if (SEARCH) cSetQuery(q.value);
  if (CATS) cSetExact(0, group.value);
  if (empty) empty.hidden = M !== 0;
  live.textContent = M + RESULTS;
  rRefresh("top");
}
function adjust(event) {
  const button = event.target.closest("button[data-step]");
  if (!button || button.disabled) return;
  const li = vRow(button);
  if (!li || li._slot < 0) return;
  const s = li._slot, u = unit(s);
  if (u < 0) return;
  const step = Number(button.dataset.step), next = qty[s] + step;
  if (next < 0 || next > LIMIT) return;
  qty[s] = next;
  count += step;
  total += step * u;
  paintQty(li, s);
  summary.textContent = CART_TEXT + count + " · " + money(total);
}
// API mode (read-only catalog through the shared loader).
const say = text => { live.textContent = text; };
const vDecode = o => {
  const r = [o.id, o.name, money(o.price)];
  if (F_GROUP >= 0) r[F_GROUP] = o.category;
  if (F_UNIT >= 0) r[F_UNIT] = o.available ? o.price : null;
  if (F_SOLD >= 0) r[F_SOLD] = o.available ? 0 : 1;
  return r;
};
function vLoaded() {
  if (qty.length < N) { const q2 = new Uint8Array(N); q2.set(qty); qty = q2; }
  if (empty) empty.hidden = M !== 0;
}
function applyRecords(list, removed) {
  for (const r of list) cUpsert(r);
  const gone = removed.map(cRemove).filter(s => s >= 0);
  if (qty.length < N) vLoaded();
  if (N > hs.length) rGrow();
  cReposition(list.map(r => slotOf.get(r[KEY])).concat(gone));
  for (const r of list) rRebind(slotOf.get(r[KEY]));
  if (empty) empty.hidden = M !== 0;
  rRefresh("anchor");
}
function vStart() {
  if (SEARCH) q.addEventListener("input", filter);
  if (CATS) group.addEventListener("change", filter);
  if (CART) vBody.addEventListener("click", adjust);
  rStart();
  if ((SEARCH && q.value) || (CATS && group.value)) filter();
}
