// Handwritten vanilla inventory table with measured virtualization.
// Independent control for Phase 4: shares CSS, markup ids, fixtures and the
// behavioral contract with the Flyntr build, never its runtime code.
// Optimized the way a careful hand author would: records as objects from
// the inline fixture, sort/filter over an index array, one rAF render,
// ResizeObserver on mounted rows only, spacer rows, keyed row reuse.
"use strict";
(() => {
  const OVERSCAN_VIEWPORTS = 1, ROW_REM = 3.25, MAX_TOTAL = Number.MAX_SAFE_INTEGER;
  // Row estimate follows the root font (rows are 3.25rem), like the compiled build.
  let EST = ROW_REM * parseFloat(getComputedStyle(document.documentElement).fontSize) || 52;
  const EDIT = { onHand: [0, 100000], unitPrice: [0, 1000000] };
  const COLS = [["sku", 0, "SKU"], ["name", 0, "Nombre"], ["category", 3, "Categoría"], ["warehouse", 3, "Depósito"], ["onHand", 1, "Existencias"],
    ["reserved", 1, "Reservado"], ["available", 1, "Disponible"], ["unitPrice", 2, "Precio unitario"], ["value", 2, "Valor"], ["updated", 0, "Actualizado"]];
  const NUMERIC = new Set(["onHand", "reserved", "available", "unitPrice", "value"]);
  const $ = id => document.getElementById(id);
  const list = $("list"), table = $("grid"), tbody = $("rows"), thead = table.tHead, q = $("q"), fCat = $("f0"), fWh = $("f1");
  const totalsEl = $("totals"), note = $("note"), empty = $("empty"), all = $("all");
  const dataEl = $("data"), data = JSON.parse(dataEl.textContent); dataEl.remove();
  const labels = { category: Object.fromEntries(data.categories.map(c => [c.id, c.label])), warehouse: Object.fromEntries(data.warehouses.map(c => [c.id, c.label])) };
  const g3 = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const show = (kind, f, v) => kind === 1 ? g3(v) : kind === 2 ? "Gs. " + g3(v) : kind === 3 ? labels[f][v] : String(v);
  const fold = s => s.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const items = data.items;
  const byId = new Map();
  for (const it of items) { it.available = it.onHand - it.reserved; it.value = it.onHand * it.unitPrice; byId.set(it.id, it); }
  let sortField = "sku", sortDir = 1, query = "", cat = "", wh = "";
  let rows = []; // visible items in order
  const indexOf = new Map(); // id -> visible position
  const heights = new Map(); // id -> measured px (cleared on width/font change)
  let offsets = new Float64Array(1);
  const selected = new Set();
  let editing = null; // {id, field, text, err}
  let grandValue = 0; for (const it of items) grandValue += it.value;
  let matchValue = 0;
  const foldCache = new Map();
  const hay = it => { let h = foldCache.get(it.id); if (h === undefined) { h = fold(it.sku) + "\u0001" + fold(it.name); foldCache.set(it.id, h); } return h; };
  const sortKey = new Map();
  const skey = (it, f) => { const k = f + "\u0000" + it.id; let v = sortKey.get(k); if (v === undefined) { v = fold(String(it[f])); sortKey.set(k, v); } return v; };
  function compare(a, b) {
    let x, y;
    if (NUMERIC.has(sortField)) { x = a[sortField]; y = b[sortField]; } else { x = skey(a, sortField); y = skey(b, sortField); }
    if (x < y) return -sortDir;
    if (x > y) return sortDir;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  let sorted = items.slice().sort(compare);
  function recompute() {
    rows = [];
    indexOf.clear();
    matchValue = 0;
    for (const it of sorted) {
      if (cat && it.category !== cat) continue;
      if (wh && it.warehouse !== wh) continue;
      if (query && !hay(it).includes(query)) continue;
      indexOf.set(it.id, rows.length);
      rows.push(it);
      matchValue += it.value;
    }
    layoutOffsets();
  }
  function layoutOffsets() {
    if (offsets.length < rows.length + 1) offsets = new Float64Array(rows.length + 1);
    offsets[0] = 0;
    for (let i = 0; i < rows.length; i++) offsets[i + 1] = offsets[i] + (heights.get(rows[i].id) ?? EST);
  }
  // Binary search: first i with offsets[i + 1] > y.
  function rowAt(y) {
    let lo = 0, hi = rows.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (offsets[m + 1] > y) hi = m; else lo = m + 1; }
    return Math.min(lo, Math.max(rows.length - 1, 0));
  }

  // ------------------------------------------------------------- rendering
  const topSpacer = document.createElement("tr"), bottomSpacer = document.createElement("tr");
  for (const s of [topSpacer, bottomSpacer]) { s.className = "sp"; s.setAttribute("aria-hidden", "true"); const td = document.createElement("td"); td.colSpan = COLS.length + 1; s.append(td); }
  tbody.replaceChildren(topSpacer, bottomSpacer);
  const live = new Map(); // id -> tr
  const spare = [];
  let start = 0, stop = 0, raf = 0;
  const headH = () => thead.offsetHeight;
  function makeRow() {
    const tr = document.createElement("tr");
    const td0 = document.createElement("td"); td0.className = "c-sel";
    const cb = document.createElement("input"); cb.type = "checkbox"; td0.append(cb); tr.append(td0);
    for (const [f, kind] of COLS) {
      const td = document.createElement("td");
      if (kind === 1 || kind === 2) td.className = "n";
      if (EDIT[f]) { const b = document.createElement("button"); b.type = "button"; b.className = "ed"; b.dataset.field = f; td.append(b); }
      tr.append(td);
    }
    return tr;
  }
  function fill(tr, it, pos) {
    tr.dataset.key = it.id;
    tr.setAttribute("aria-rowindex", pos + 2);
    tr._id = it.id;
    const cb = tr.cells[0].firstChild;
    cb.checked = selected.has(it.id);
    cb.setAttribute("aria-label", "Seleccionar " + it.sku);
    COLS.forEach(([f, kind, label], j) => {
      const td = tr.cells[j + 1], text = show(kind, f, it[f]);
      if (!EDIT[f]) { if (td.textContent !== text) td.textContent = text; return; }
      if (editing && editing.id === it.id && editing.field === f) {
        let inp = td.firstChild;
        if (!inp || inp.tagName !== "INPUT") {
          inp = document.createElement("input"); inp.className = "ed-in"; inp.inputMode = "numeric"; inp.dataset.field = f;
          const err = document.createElement("span"); err.className = "err"; err.id = "verr-" + it.id;
          td.replaceChildren(inp, err);
        }
        if (inp.value !== editing.text) inp.value = editing.text;
        inp.setAttribute("aria-label", label + " " + it.sku);
        const err = inp.nextSibling; err.textContent = editing.err || "";
        if (editing.err) { inp.setAttribute("aria-invalid", "true"); inp.setAttribute("aria-describedby", err.id); } else { inp.removeAttribute("aria-invalid"); inp.removeAttribute("aria-describedby"); }
        return;
      }
      let b = td.firstChild;
      if (!b || b.tagName !== "BUTTON") { b = document.createElement("button"); b.type = "button"; b.className = "ed"; b.dataset.field = f; td.replaceChildren(b); }
      b.textContent = text;
      b.setAttribute("aria-label", label + " " + it.sku + ": " + text + ". Enter para editar");
    });
  }
  const ro = new ResizeObserver(entries => {
    let changed = false;
    const anchorBefore = anchor();
    for (const e of entries) {
      const tr = e.target, id = tr._id;
      if (!id || live.get(id) !== tr) continue;
      const h = e.borderBoxSize?.[0]?.blockSize ?? tr.getBoundingClientRect().height;
      if (h > 0 && Math.abs((heights.get(id) ?? -1) - h) > 0.01) { heights.set(id, h); changed = true; }
    }
    if (changed) { layoutOffsets(); placeSpacers(); restore(anchorBefore); schedule(); }
  });
  let widthKey = "";
  const geo = new ResizeObserver(() => {
    const k = tbody.clientWidth + ":" + getComputedStyle(document.documentElement).fontSize;
    if (k !== widthKey) { const a = anchor(); widthKey = k; EST = ROW_REM * parseFloat(getComputedStyle(document.documentElement).fontSize) || 52; heights.clear(); layoutOffsets(); placeSpacers(); restore(a); schedule(); }
  });
  geo.observe(tbody); geo.observe(document.documentElement);
  function viewport() { return [list.scrollTop, list.clientHeight - headH()]; }
  let lastAnchor = null;
  function anchor() {
    if (!rows.length) return null;
    const [y] = viewport(), i = rowAt(y);
    return lastAnchor || { id: rows[i].id, off: y - offsets[i], end: y > 0 && y + list.clientHeight >= list.scrollHeight - 1 };
  }
  function restore(a) {
    if (!a) return;
    // At the end of the list, stay at the end while rows near it are re-measured.
    if (a.end) { if (list.scrollTop + list.clientHeight < list.scrollHeight - 0.5) list.scrollTop = list.scrollHeight; return; }
    const i = indexOf.get(a.id);
    if (i === undefined) return;
    const want = offsets[i] + a.off;
    if (Math.abs(list.scrollTop - want) > 0.5) list.scrollTop = want;
  }
  function focusedRow() {
    const el = document.activeElement;
    if (!el || !tbody.contains(el)) return null;
    const tr = el.closest("tr");
    return tr && tr._id ? tr : null;
  }
  function placeSpacers() {
    const pin = focusedRow(), pi = pin ? indexOf.get(pin._id) : undefined;
    const out = pi !== undefined && (pi < start || pi >= stop);
    const ph = out ? heights.get(pin._id) ?? EST : 0;
    topSpacer.firstChild.style.height = Math.max(0, offsets[start] - (out && pi < start ? ph : 0)) + "px";
    bottomSpacer.firstChild.style.height = Math.max(0, offsets[rows.length] - offsets[stop] - (out && pi >= stop ? ph : 0)) + "px";
  }
  function render() {
    raf = 0;
    const [y, h] = viewport();
    lastAnchor = rows.length ? { id: rows[rowAt(y)].id, off: y - offsets[rowAt(y)], end: y + list.clientHeight >= list.scrollHeight - 1 && y > 0 } : null;
    const over = h * OVERSCAN_VIEWPORTS;
    start = rows.length ? rowAt(Math.max(0, y - over)) : 0;
    stop = rows.length ? Math.min(rows.length, rowAt(y + h + over) + 1) : 0;
    const pin = focusedRow();
    for (const [id, tr] of live) {
      const i = indexOf.get(id);
      if (tr === pin && i !== undefined) continue;
      if (i === undefined || i < start || i >= stop) { live.delete(id); ro.unobserve(tr); tr.remove(); tr._id = null; spare.push(tr); }
    }
    let cursor = topSpacer.nextSibling;
    const want = [];
    for (let i = start; i < stop; i++) want.push(rows[i]);
    if (pin && indexOf.has(pin._id) && !want.some(it => it.id === pin._id)) { const i = indexOf.get(pin._id); want.splice(i < start ? 0 : want.length, 0, rows[i]); }
    for (const it of want) {
      let tr = live.get(it.id);
      const pos = indexOf.get(it.id);
      if (!tr) { tr = spare.pop() || makeRow(); fill(tr, it, pos); live.set(it.id, tr); ro.observe(tr); }
      else if (tr.getAttribute("aria-rowindex") !== String(pos + 2)) tr.setAttribute("aria-rowindex", pos + 2);
      if (tr === cursor) cursor = cursor.nextSibling;
      else if (tr === pin) cursor = tr.nextSibling;
      else tbody.insertBefore(tr, cursor);
    }
    placeSpacers();
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(render); };
  const renderNow = () => { if (raf) cancelAnimationFrame(raf); render(); };

  function status() {
    let hidden = 0;
    for (const id of selected) if (!indexOf.has(id)) hidden++;
    totalsEl.textContent = g3(rows.length) + " coincidencias · Valor del inventario: Gs. " + g3(matchValue) + " · " + g3(selected.size) + " seleccionados" + (hidden ? " (" + g3(hidden) + " ocultos por el filtro)" : "");
    empty.hidden = rows.length !== 0;
    table.setAttribute("aria-rowcount", rows.length + 1);
    let n = 0; for (const it of rows) if (selected.has(it.id)) n++;
    all.checked = rows.length > 0 && n === rows.length; all.indeterminate = n > 0 && n < rows.length;
  }
  const announce = t => { note.textContent = ""; note.textContent = t; };
  function refresh(top) {
    recompute();
    if (top) { lastAnchor = null; list.scrollTop = 0; }
    renderNow();
    status();
  }

  // -------------------------------------------------------------- editing
  function check(it, field, text) {
    const [min, max] = EDIT[field], t = text.trim(), msg = "Ingrese un número entero entre " + g3(min) + " y " + g3(max);
    if (!/^\d{1,16}$/.test(t)) return [null, msg];
    const v = Number(t);
    if (v < min || v > max) return [null, msg];
    if (field === "onHand" && v < it.reserved) return [null, "No puede ser menor que lo reservado (" + g3(it.reserved) + ")"];
    const nv = (field === "onHand" ? v : it.onHand) * (field === "unitPrice" ? v : it.unitPrice);
    if (grandValue - it.value + nv > MAX_TOTAL) return [null, "El total superaría el máximo seguro"];
    return [v, ""];
  }
  function cellButton(id, field) {
    const tr = live.get(id);
    return tr ? tr.cells[1 + COLS.findIndex(c => c[0] === field)].firstChild : null;
  }
  function reveal(i) {
    if (i < 0 || i >= rows.length) return null;
    const [y, h] = viewport();
    if (offsets[i] < y) list.scrollTop = offsets[i];
    else if (offsets[i + 1] > y + h) list.scrollTop = offsets[i + 1] - h;
    renderNow();
    return live.get(rows[i].id) || null;
  }
  function begin(id, field) {
    if (editing && (editing.id !== id || editing.field !== field) && !commit(false)) return;
    if (!editing || editing.id !== id || editing.field !== field) editing = { id, field, text: String(byId.get(id)[field]), err: "" };
    const tr = live.get(id); fill(tr, byId.get(id), indexOf.get(id));
    const inp = cellButton(id, field); inp.focus(); inp.select();
  }
  function cancel() {
    if (!editing) return;
    const { id, field } = editing; editing = null;
    const tr = live.get(id);
    if (tr) { fill(tr, byId.get(id), indexOf.get(id)); cellButton(id, field)?.focus(); }
  }
  function commit(refocus) {
    if (!editing) return true;
    const e = editing, it = byId.get(e.id);
    const [v, err] = check(it, e.field, e.text);
    const tr = live.get(e.id);
    if (v === null) { e.err = err; if (tr) { fill(tr, it, indexOf.get(e.id)); if (refocus) cellButton(e.id, e.field)?.focus(); } else announce("La edición de " + it.sku + " sigue abierta; el filtro ocultó la fila"); return false; }
    editing = null;
    if (v !== it[e.field]) update(it, { [e.field]: v, revision: it.revision + 1 }, true);
    else if (tr) fill(tr, it, indexOf.get(e.id));
    if (refocus) cellButton(e.id, e.field)?.focus();
    return true;
  }
  // Apply a change to one item; reorders only if an order or filter field changed.
  function update(it, patch, local) {
    const before = { sku: it.sku, name: it.name, category: it.category, warehouse: it.warehouse, s: it[sortField] };
    const wasVisible = indexOf.has(it.id), oldValue = it.value;
    Object.assign(it, patch);
    it.available = it.onHand - it.reserved; it.value = it.onHand * it.unitPrice;
    grandValue += it.value - oldValue;
    foldCache.delete(it.id);
    for (const f of ["sku", "name"]) sortKey.delete(f + "\u0000" + it.id);
    const moves = before.s !== it[sortField] || before.sku !== it.sku || before.name !== it.name || before.category !== it.category || before.warehouse !== it.warehouse;
    if (moves) {
      const a = anchor();
      sorted.splice(sorted.indexOf(it), 1);
      let lo = 0, hi = sorted.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (compare(sorted[m], it) < 0) lo = m + 1; else hi = m; }
      sorted.splice(lo, 0, it);
      recompute();
      renderNow();
      restore(a);
      renderNow();
      if (local && indexOf.has(it.id)) announce(it.sku + " pasó a la posición " + g3(indexOf.get(it.id) + 1));
    } else if (wasVisible) matchValue += it.value - oldValue;
    const tr = live.get(it.id);
    if (tr) fill(tr, it, indexOf.get(it.id));
    status();
  }

  // --------------------------------------------------------------- events
  function onFilter() {
    const nq = q.value ? fold(q.value) : "";
    if (nq === query && fCat.value === cat && fWh.value === wh) return;
    query = nq; cat = fCat.value; wh = fWh.value;
    refresh(true);
    if (editing && !indexOf.has(editing.id)) announce("La edición de " + byId.get(editing.id).sku + " sigue abierta; el filtro ocultó la fila");
  }
  q.addEventListener("input", onFilter);
  fCat.addEventListener("change", onFilter);
  fWh.addEventListener("change", onFilter);
  thead.addEventListener("click", e => {
    if (e.target === all) {
      let n = 0; for (const it of rows) if (selected.has(it.id)) n++;
      const on = n !== rows.length;
      for (const it of rows) if (on) selected.add(it.id); else selected.delete(it.id);
      for (const [id, tr] of live) fill(tr, byId.get(id), indexOf.get(id));
      return status();
    }
    const b = e.target.closest("button[data-sort]");
    if (!b) return;
    const f = b.dataset.sort;
    sortDir = f === sortField ? -sortDir : 1; sortField = f;
    sorted = items.slice().sort(compare);
    for (const th of thead.rows[0].cells) if (th.dataset.sortField) th.setAttribute("aria-sort", th.dataset.sortField === f ? (sortDir > 0 ? "ascending" : "descending") : "none");
    refresh(true);
  });
  tbody.addEventListener("click", e => {
    const tr = e.target.closest("tr");
    if (!tr || !tr._id) return;
    if (e.target.type === "checkbox") { if (selected.has(tr._id)) selected.delete(tr._id); else selected.add(tr._id); fill(tr, byId.get(tr._id), indexOf.get(tr._id)); return status(); }
    const b = e.target.closest("button.ed");
    if (b) begin(tr._id, b.dataset.field);
  });
  const editable = COLS.filter(c => EDIT[c[0]]).map(c => c[0]);
  function tab(id, field, back) {
    let j = editable.indexOf(field) + (back ? -1 : 1), i = indexOf.get(id);
    if (j >= editable.length) { j = 0; i++; } else if (j < 0) { j = editable.length - 1; i--; }
    const tr = reveal(i);
    if (!tr) return false;
    cellButton(tr._id, editable[j])?.focus();
    return true;
  }
  tbody.addEventListener("keydown", e => {
    const t = e.target, tr = t.closest("tr");
    if (!tr || !tr._id) return;
    if (t.classList.contains("ed-in")) {
      if (editing) editing.text = t.value;
      if (e.key === "Enter") { e.preventDefault(); commit(true); }
      else if (e.key === "Escape") { e.preventDefault(); cancel(); }
      else if (e.key === "Tab") { e.preventDefault(); const f = t.dataset.field, id = tr._id; if (commit(true)) tab(id, f, e.shiftKey); }
      return;
    }
    if (t.classList.contains("ed")) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = reveal(indexOf.get(tr._id) + (e.key === "ArrowDown" ? 1 : -1));
        if (n) cellButton(n._id, t.dataset.field)?.focus();
      } else if (e.key === "Tab" && !e.ctrlKey && !e.altKey) { if (tab(tr._id, t.dataset.field, e.shiftKey)) e.preventDefault(); }
    }
  });
  tbody.addEventListener("input", e => { if (e.target.classList.contains("ed-in") && editing) editing.text = e.target.value; });
  tbody.addEventListener("focusin", () => renderNow());
  list.addEventListener("scroll", schedule, { passive: true });
  addEventListener("pagehide", () => { ro.disconnect(); geo.disconnect(); if (raf) cancelAnimationFrame(raf); });
  // Correctness hooks (test builds set data-hooks on <html>; never in memory runs).
  if (document.documentElement.dataset.hooks) window.__inv = {
    apply: (id, patch) => update(byId.get(id), patch, false),
    dump: () => ({ vis: rows.map(it => it.id), totals: totalsEl.textContent, selected: [...selected].sort(),
      draft: editing ? { ...editing } : null, revisions: Object.fromEntries(items.map(it => [it.id, it.revision]).sort()) }),
    live: () => live.size,
  };
  refresh(false);
})();
