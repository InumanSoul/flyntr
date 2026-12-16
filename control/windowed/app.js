// Handwritten windowed control (independent of pedilac's generated runtime).
// Same payload, geometry, CSS and markup contract; different structure:
// a contiguous run of slots that is extended/trimmed at both ends.
"use strict";
(() => {
  const LIMIT = 9, OVER = 4;
  const el = id => document.getElementById(id);
  const box = el("list"), ul = el("rows"), q = el("q"), sel = el("group"), empty = el("empty"),
    status = el("count"), summary = el("summary"), data = el("data");
  const rows = JSON.parse(data.textContent); // [key, title, display, group, unit|null, sold]
  data.remove();
  const qty = new Uint8Array(rows.length);
  let hits = rows.map((_, i) => i), items = 0, sum = 0;
  let stride = 0, lo = 0, frame = 0, degraded = false, pinned = null;
  const run = [...ul.children]; // contiguous cards for positions lo .. lo + run.length - 1
  run.forEach(li => { li.$src = Number(li.getAttribute("aria-posinset")) - 1; });
  const fold = s => s.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const gs = n => "Gs. " + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const spare = [];
  ul.style.position = "relative"; // pinned card is positioned against the list

  function make(kind) {
    const li = document.createElement("li");
    li.append(document.createElement("h2"), document.createElement("p"));
    if (kind === "buy") {
      const a = document.createElement("button"), s = document.createElement("span"), b = document.createElement("button");
      a.dataset.step = "-1"; a.textContent = "−"; b.dataset.step = "1"; b.textContent = "+";
      li.append(a, " ", s, " ", b);
    } else if (kind === "out") {
      const e = document.createElement("em"); e.textContent = "Agotado"; li.append(e);
    }
    li.$kind = kind;
    return li;
  }
  const kindOf = r => r[4] !== null ? "buy" : r[5] ? "out" : "plain";
  function card(pos) {
    const src = hits[pos], r = rows[src], kind = kindOf(r);
    const at = spare.findIndex(li => li.$kind === kind);
    const li = at >= 0 ? spare.splice(at, 1)[0] : make(kind);
    li.$src = src;
    li.setAttribute("aria-posinset", pos + 1);
    li.setAttribute("aria-setsize", hits.length);
    li.dataset.key = r[0];
    li.children[0].textContent = r[1];
    li.children[1].textContent = r[2];
    if (kind === "buy") {
      li.children[2].setAttribute("aria-label", "Quitar " + r[1]);
      li.children[4].setAttribute("aria-label", "Agregar " + r[1]);
      paint(li);
    }
    return li;
  }
  function paint(li) {
    const n = qty[li.$src], c = li.children;
    c[3].textContent = String(n); c[2].disabled = n === 0; c[4].disabled = n === LIMIT;
  }
  for (const li of run) if (!li.$kind) li.$kind = li.querySelector("button") ? "buy" : li.querySelector("em") ? "out" : "plain";

  function focusedIndex() {
    const a = document.activeElement, li = a && a.closest && a.closest("#rows > li");
    return li ? run.indexOf(li) : -1;
  }
  function render() {
    frame = 0;
    if (!stride) stride = (run[0] && run[0].getBoundingClientRect().height) || 80;
    const n = hits.length, top = box.scrollTop, height = box.clientHeight;
    let a = 0, b = n;
    if (!degraded) {
      a = Math.min(n, Math.max(0, Math.floor(top / stride) - OVER));
      b = Math.min(n, Math.max(a, Math.ceil((top + height) / stride) + OVER));
    }
    // Never recycle the focused card. If it falls outside [a, b) it leaves
    // the contiguous run and is pinned out of flow at its own offset, so
    // the run never has to span the gap (fix for the M3 session defect).
    const fi = focusedIndex(), keep = fi >= 0 ? lo + fi : -1;
    if (pinned && pinned.li !== document.activeElement?.closest?.("#rows > li")) unpin();
    if (keep >= 0 && (keep < a || keep >= b)) pin(run[fi], keep);
    const drop = li => { if (!pinned || li !== pinned.li) { li.remove(); spare.push(li); } };
    while (run.length && lo < a) { drop(run.shift()); lo++; }
    while (run.length && lo + run.length > b) drop(run.pop());
    if (!run.length) lo = a;
    // a jump past the run: rebuild from scratch
    if (run.length && (lo > b || lo + run.length < a)) {
      for (const li of run.splice(0)) drop(li);
      lo = a;
    }
    // extend the front and back
    // Insert by logical position; the formerly pinned node is never moved
    // (moving a focused node would drop focus).
    let kept = null;
    const take = pos => { if (pinned && pinned.pos === pos) { kept = pinned.li; kept.style.cssText = ""; pinned = null; return kept; } return card(pos); };
    const place = (li, pos) => {
      if (li === kept) return;
      let ref = null;
      for (const c of ul.children) if (Number(c.getAttribute("aria-posinset")) - 1 > pos) { ref = c; break; }
      ul.insertBefore(li, ref);
    };
    while (lo > a) { lo--; const li = take(lo); place(li, lo); run.unshift(li); }
    while (lo + run.length < b) { const pos = lo + run.length, li = take(pos); place(li, pos); run.push(li); }
    ul.style.paddingTop = lo * stride + "px";
    ul.style.paddingBottom = Math.max(0, n - lo - run.length) * stride + "px";
    if (!degraded && run.some(li => Math.abs(li.getBoundingClientRect().height - stride) > 0.5)) {
      degraded = true; document.documentElement.dataset.windowFallback = "card-height"; render();
    }
  }
  function pin(li, pos) {
    pinned = { li, pos };
    li.style.cssText = `position:absolute;left:0;right:0;top:${pos * stride}px`;
  }
  function unpin() {
    const { li } = pinned; pinned = null; li.style.cssText = ""; li.remove(); spare.push(li);
  }
  const later = () => { if (!frame) frame = requestAnimationFrame(render); };
  const sync = () => { if (frame) cancelAnimationFrame(frame); render(); };

  function refilter() {
    const t = fold(q.value), g = sel.value;
    hits = [];
    for (let i = 0; i < rows.length; i++) {
      if ((!g || rows[i][3] === g) && (!t || fold(rows[i][1]).includes(t))) hits.push(i);
    }
    empty.hidden = hits.length !== 0;
    status.textContent = hits.length + " resultados";
    if (pinned) unpin();
    for (const li of run.splice(0)) { li.remove(); spare.push(li); }
    lo = 0; box.scrollTop = 0; sync();
  }
  q.addEventListener("input", refilter);
  sel.addEventListener("change", refilter);
  ul.addEventListener("click", e => {
    const btn = e.target.closest("button[data-step]");
    if (!btn || btn.disabled) return;
    const li = btn.parentElement, r = rows[li.$src];
    if (!r || r[4] === null) return;
    const d = Number(btn.dataset.step), v = qty[li.$src] + d;
    if (v < 0 || v > LIMIT) return;
    qty[li.$src] = v; items += d; sum += d * r[4];
    paint(li);
    summary.textContent = "Carrito · " + items + " · " + gs(sum);
  });
  box.addEventListener("scroll", later, { passive: true });
  ul.addEventListener("focusin", sync);
  box.addEventListener("keydown", e => {
    if (e.key !== "Tab") return;
    const i = focusedIndex(), onPin = pinned && pinned.li.contains(document.activeElement);
    if (i < 0 && !onPin) return;
    const pos = onPin ? pinned.pos : lo + i, a = Math.floor(box.scrollTop / stride) - OVER, b = Math.ceil((box.scrollTop + box.clientHeight) / stride) + OVER;
    if (pos < a || pos >= b) { box.scrollTop = Math.max(0, pos * stride - box.clientHeight / 2); sync(); }
  });
  const watch = new ResizeObserver(() => { stride = 0; later(); });
  watch.observe(box);
  addEventListener("pagehide", () => { if (frame) cancelAnimationFrame(frame); watch.disconnect(); });
  if (q.value || sel.value) refilter(); else sync();
})();
