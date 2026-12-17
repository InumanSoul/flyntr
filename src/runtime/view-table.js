// Flyntr table view adapter (inventory): row markup, labels, bindings,
// sorting UI, selection, totals and cell editing. Generated constants:
// COLS [[field, kind, label]] (kind 0 text, 1 int, 2 money, 3 enum, 4 time),
// EDIT {field: [min, max, floorField]} (floorField: value must stay >= it,
// -1 none), ENUM_L {field: {id: label}}, TOTALS [[field, label, kind]], SEL,
// REV (revision field or -1), NAME_F (field used in labels), T (strings),
// MAX_TOTAL, DERIVED_AT (declared field count), ROW_REM, PREFIX, PENDING.
const $ = id => document.getElementById(id);
const vList = $(LIST_ID), vBody = $("rows"), grid = $("grid"), head = grid.tHead;
const q = SEARCH_F.length ? $("q") : null, fsel = EXACT_F.map((_, j) => $("f" + j));
const totalsEl = $("totals"), note = $("note"), empty = $("empty"), all = SEL ? $("all") : null;
const spTop = vBody.firstElementChild, spEnd = vBody.lastElementChild;
const NCOL = COLS.length + (SEL ? 1 : 0);
const selected = new Set(); // record IDs
const drafts = new Map(); // ID -> {f, text, err}
let active = null; // {id, f}: the one open editor
const tstats = { totalsFull: 0, totalsDelta: 0, commits: 0, rejected: 0, touched: 0 };
let sums = TOTALS.map(() => 0); // over visible (matching) records
let grand = TOTALS.map(() => 0); // over all live records (bound check)
const group3 = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
function fmt(kind, f, v) {
  if (kind === 1) return group3(v);
  if (kind === 2) return PREFIX + group3(v);
  if (kind === 3) return ENUM_L[f][v] ?? String(v);
  return String(v);
}
if (!API) { const d = $("data"); cLoad(JSON.parse(d.textContent)); d.remove(); } else cLoad([]);

function vMake() {
  const tr = document.createElement("tr");
  if (SEL) { const td = document.createElement("td"), c = document.createElement("input"); c.type = "checkbox"; td.className = "c-sel"; td.append(c); tr.append(td); }
  for (const [f, kind] of COLS) {
    const td = document.createElement("td");
    if (kind === 1 || kind === 2) td.className = "n";
    if (EDIT[f]) { const b = document.createElement("button"); b.type = "button"; b.className = "ed"; b.dataset.f = f; td.append(b); }
    tr.append(td);
  }
  return tr;
}
const vPos = (tr, p) => tr.setAttribute("aria-rowindex", p + 2);
function cellOf(tr, f) { return tr.children[(SEL ? 1 : 0) + COLS.findIndex(c => c[0] === f)]; }
function paintCell(tr, s, j) {
  const [f, kind, label] = COLS[j], td = tr.children[j + (SEL ? 1 : 0)], r = recs[s], text = fmt(kind, f, r[f]);
  if (!EDIT[f]) { if (td.textContent !== text) td.textContent = text; return; }
  const id = r[KEY], d = drafts.get(id);
  if (d && d.f === f) return paintEditor(td, f, label, r, d);
  let b = td.firstElementChild;
  if (!b || b.tagName !== "BUTTON") { b = document.createElement("button"); b.type = "button"; b.className = "ed"; b.dataset.f = f; td.replaceChildren(b); }
  b.textContent = text;
  b.setAttribute("aria-label", label + " " + r[NAME_F] + ": " + text + T.editHint);
}
function paintEditor(td, f, label, r, d) {
  let i = td.firstElementChild;
  if (!i || i.tagName !== "INPUT") {
    i = document.createElement("input");
    i.className = "ed-in"; i.inputMode = "numeric"; i.dataset.f = f;
    const err = document.createElement("span"); err.className = "err"; err.id = "err-" + r[KEY];
    td.replaceChildren(i, err);
  }
  if (i.value !== d.text) i.value = d.text;
  i.setAttribute("aria-label", label + " " + r[NAME_F]);
  const err = i.nextElementSibling;
  err.textContent = d.err || "";
  if (d.err) { i.setAttribute("aria-invalid", "true"); i.setAttribute("aria-describedby", err.id); } else { i.removeAttribute("aria-invalid"); i.removeAttribute("aria-describedby"); }
}
function vBind(tr, s, p) {
  vPos(tr, p);
  const r = recs[s];
  tr.dataset.key = r[KEY];
  if (SEL) { const c = tr.firstElementChild.firstElementChild, on = selected.has(r[KEY]); c.checked = on; c.setAttribute("aria-label", T.select + r[NAME_F]); }
  for (let j = 0; j < COLS.length; j++) paintCell(tr, s, j);
  if (PENDING) tr.classList.toggle("pending", tPending(r[KEY]));
}
function vPlace(top, bottom) { spTop.firstElementChild.style.height = top + "px"; spEnd.firstElementChild.style.height = bottom + "px"; }
const vPin = () => false; // table rows stay in flow (see measured.js)
const vFirst = () => spTop.nextElementSibling, vEnd = () => spEnd;
const vRow = node => { const tr = node.closest("tr"); return tr && tr.parentNode === vBody && tr !== spTop && tr !== spEnd ? tr : null; };
const vHead = () => head.offsetHeight;
const vMinH = () => ROW_REM * parseFloat(getComputedStyle(document.documentElement).fontSize);
function vAdopt() {
  const out = [];
  for (let tr = spTop.nextElementSibling; tr && tr !== spEnd; tr = tr.nextElementSibling) { tr._pos = Number(tr.getAttribute("aria-rowindex")) - 2; out.push(tr); }
  return out;
}

// ------------------------------------------------------------ status
function recomputeTotals() {
  tstats.totalsFull++;
  sums = TOTALS.map(([f]) => { let t = 0; for (let k = 0; k < M; k++) t += recs[vis[k]][f]; return t; });
}
function recomputeGrand() { grand = TOTALS.map(([f]) => { let t = 0; for (let s = 0; s < N; s++) if (alive[s]) t += recs[s][f]; return t; }); }
function hiddenSelected() { let h = 0; for (const id of selected) { const s = slotOf.get(id); if (s === undefined || !alive[s] || posOf[s] < 0) h++; } return h; }
function paintStatus() {
  let t = group3(M) + T.matches;
  TOTALS.forEach(([f, label, kind], j) => { t += " · " + label + ": " + fmt(kind, f, sums[j]); });
  if (SEL) { const h = hiddenSelected(); t += " · " + group3(selected.size) + T.selected + (h ? " (" + group3(h) + T.hidden + ")" : ""); }
  totalsEl.textContent = t;
  if (empty) empty.hidden = M !== 0;
  grid.setAttribute("aria-rowcount", M + 1);
  if (SEL) { let n = 0; for (let k = 0; k < M; k++) if (selected.has(recs[vis[k]][KEY])) n++; all.checked = M > 0 && n === M; all.indeterminate = n > 0 && n < M; }
}
function say(text) { note.textContent = ""; note.textContent = text; }

// ---------------------------------------------------------- commands
function afterFilter() {
  recomputeTotals();
  paintStatus();
  if (active && (slotOf.get(active.id) === undefined || posOf[slotOf.get(active.id)] < 0)) say(T.editHidden.replace("{name}", recs[slotOf.get(active.id)]?.[NAME_F] ?? active.id));
  rRefresh("top");
}
function onFilter() {
  let ch = false;
  if (q) ch = cSetQuery(q.value) || ch;
  fsel.forEach((el, j) => { ch = cSetExact(j, el.value) || ch; });
  if (ch) afterFilter();
}
function onSort(f) {
  const cur = sortKeys[0];
  const dir = cur && cur[0] === f ? -cur[1] : 1;
  cSetSort([[f, dir]]);
  for (const th of head.rows[0].cells) if (th.dataset.f !== undefined) th.setAttribute("aria-sort", Number(th.dataset.f) === f ? (dir > 0 ? "ascending" : "descending") : "none");
  rRefresh("top");
  paintStatus();
}
function toggle(tr) {
  const id = recs[tr._slot][KEY];
  if (selected.has(id)) selected.delete(id); else selected.add(id);
  rRebind(tr._slot);
  paintStatus();
}
function selectAll() {
  let n = 0;
  for (let k = 0; k < M; k++) if (selected.has(recs[vis[k]][KEY])) n++;
  const on = n !== M;
  for (let k = 0; k < M; k++) { const id = recs[vis[k]][KEY]; if (on) selected.add(id); else selected.delete(id); }
  for (const s of mounted.keys()) rRebind(s);
  paintStatus();
}
// Validate a draft; returns the integer or sets d.err.
function validate(s, f, d) {
  const [min, max, floor] = EDIT[f];
  const t = d.text.trim();
  if (!/^\d{1,16}$/.test(t)) { d.err = T.errInt.replace("{min}", group3(min)).replace("{max}", group3(max)); return null; }
  const v = Number(t);
  if (v < min || v > max) { d.err = T.errInt.replace("{min}", group3(min)).replace("{max}", group3(max)); return null; }
  if (floor >= 0 && v < recs[s][floor]) { d.err = T.errFloor.replace("{v}", group3(recs[s][floor])); return null; }
  const next = recs[s].slice(0, DERIVED_AT); next[f] = v; derive(next);
  for (let j = 0; j < TOTALS.length; j++) { const tf = TOTALS[j][0]; if (grand[j] - recs[s][tf] + next[tf] > MAX_TOTAL) { d.err = T.errTotal; return null; } }
  d.err = "";
  return v;
}
function startEdit(tr, f) {
  const s = tr._slot, id = recs[s][KEY];
  if (active && (active.id !== id || active.f !== f)) { if (!commitActive(false)) return focusActive(); }
  if (!drafts.has(id) || drafts.get(id).f !== f) drafts.set(id, { f, text: String(recs[s][f]), err: "" });
  active = { id, f };
  rRebind(s);
  const i = cellOf(tr, f).firstElementChild;
  i.focus(); i.select();
}
function focusActive() {
  const s = slotOf.get(active.id), p = s === undefined ? -1 : posOf[s];
  if (p < 0) return say(T.editHidden.replace("{name}", s === undefined ? active.id : recs[s][NAME_F]));
  const tr = rReveal(p);
  tr && cellOf(tr, active.f).firstElementChild?.focus();
}
function cancelEdit() {
  if (!active) return;
  const { id, f } = active, s = slotOf.get(id);
  drafts.delete(id); active = null;
  if (s !== undefined && rRebind(s)) cellOf(mounted.get(s), f).firstElementChild.focus();
}
// Commit the active draft. Returns false (editor stays, error shown) if invalid.
function commitActive(refocus) {
  if (!active) return true;
  const { id, f } = active, s = slotOf.get(id), d = drafts.get(id);
  if (s === undefined || !alive[s]) { drafts.delete(id); active = null; say(T.editGone); return true; }
  if (API && tPending(id)) { d.err = T.busy; rRebind(s); if (refocus) focusActive(); return false; }
  const v = validate(s, f, d);
  if (v === null) { tstats.rejected++; rRebind(s); if (refocus) focusActive(); return false; }
  drafts.delete(id); active = null;
  if (v === recs[s][f]) { rRebind(s); if (refocus) refocusCell(s, f); return true; }
  tstats.commits++;
  if (API) tPatch(s, f, v); else { const r = recs[s].slice(0, DERIVED_AT); r[f] = v; if (REV >= 0) r[REV]++; applyRecord(r, true); }
  if (refocus) refocusCell(s, f);
  return true;
}
function refocusCell(s, f) {
  const el = mounted.get(s);
  if (el) cellOf(el, f).firstElementChild?.focus();
}
// Apply authoritative (or optimistic) records and removals as one batch.
// Unrelated updates rebind in place (same elements, anchor kept); only an
// order or filter field change repositions, then one refresh keeps the
// anchor record where the reader saw it.
function applyRecords(list, removed, local) {
  const of = cOrderFields(), moved = [];
  for (const r of list) {
    const s0 = slotOf.get(r[KEY]), old = s0 === undefined || !alive[s0] ? null : recs[s0];
    const wasVis = s0 !== undefined && posOf[s0] >= 0;
    const s = cUpsert(r);
    tstats.touched++;
    let moves = !old;
    if (old) for (const f of of) if (old[f] !== r[f]) { moves = true; break; }
    for (let j = 0; j < TOTALS.length; j++) { const f = TOTALS[j][0]; grand[j] += r[f] - (old ? old[f] : 0); }
    if (moves) moved.push(s);
    else if (wasVis) for (let j = 0; j < TOTALS.length; j++) { const f = TOTALS[j][0]; sums[j] += r[f] - old[f]; }
  }
  for (const id of removed) {
    const s = cRemove(id);
    if (s < 0) continue;
    for (let j = 0; j < TOTALS.length; j++) grand[j] -= recs[s][TOTALS[j][0]];
    selected.delete(id);
    if (active && active.id === id) { active = null; drafts.delete(id); say(T.editGone); }
    moved.push(s);
  }
  if (N > hs.length) rGrow();
  if (moved.length) {
    cReposition(moved);
    recomputeTotals();
    rRefresh("anchor");
  } else {
    tstats.totalsDelta++;
  }
  for (const r of list) rRebind(slotOf.get(r[KEY]));
  paintStatus();
  if (local && list.length === 1 && moved.length) {
    const s = slotOf.get(list[0][KEY]);
    if (posOf[s] >= 0) say(T.moved.replace("{name}", list[0][NAME_F]).replace("{p}", group3(posOf[s] + 1)));
  }
}
const applyRecord = (r, local) => applyRecords([r], [], local);
const removeRecord = id => applyRecords([], [id], false);
// After a full (re)load: totals and status from scratch.
function vLoaded() { recomputeGrand(); recomputeTotals(); paintStatus(); }
// API record object -> record array (declared field order).
const vDecode = o => API_FIELDS.map(([name]) => o[name]);

// ------------------------------------------------------------ events
function onClick(e) {
  const t = e.target, tr = vRow(t);
  if (SEL && t === all) return selectAll();
  const sb = t.closest("th button[data-sort]");
  if (sb) return onSort(Number(sb.dataset.sort));
  if (!tr || tr._slot < 0) return;
  if (SEL && t.type === "checkbox") return toggle(tr);
  const b = t.closest("button.ed");
  if (b) startEdit(tr, Number(b.dataset.f));
}
function move(tr, f, d) {
  const p = tr._pos + d;
  if (p < 0 || p >= M) return;
  const next = rReveal(p);
  const el = next && cellOf(next, f).firstElementChild;
  el?.focus();
}
// Tab order inside the table: editable cells left to right, row by row.
const EDIT_COLS = COLS.filter(c => EDIT[c[0]]).map(c => c[0]);
function tabFrom(tr, f, back) {
  let j = EDIT_COLS.indexOf(f) + (back ? -1 : 1), p = tr._pos;
  if (j >= EDIT_COLS.length) { j = 0; p++; } else if (j < 0) { j = EDIT_COLS.length - 1; p--; }
  if (p < 0 || p >= M) return false;
  const n = rReveal(p);
  n && cellOf(n, EDIT_COLS[j]).firstElementChild?.focus();
  return true;
}
function onKey(e) {
  const t = e.target, tr = vRow(t);
  if (!tr) return;
  if (t.classList.contains("ed-in")) {
    const f = Number(t.dataset.f), d = drafts.get(recs[tr._slot][KEY]);
    if (e.key === "Enter") { e.preventDefault(); if (d) d.text = t.value; commitActive(true); }
    else if (e.key === "Escape") { e.preventDefault(); cancelEdit(); }
    else if (e.key === "Tab") { e.preventDefault(); if (d) d.text = t.value; if (commitActive(true)) tabFrom(mounted.get(tr._slot) || tr, f, e.shiftKey); }
    return;
  }
  if (t.classList.contains("ed")) {
    const f = Number(t.dataset.f);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); move(tr, f, e.key === "ArrowDown" ? 1 : -1); }
    else if (e.key === "Tab" && !e.ctrlKey && !e.altKey) { if (tabFrom(tr, f, e.shiftKey)) e.preventDefault(); }
  }
}
function onInput(e) {
  const t = e.target;
  if (!t.classList.contains("ed-in")) return;
  const tr = vRow(t), d = tr && drafts.get(recs[tr._slot][KEY]);
  if (d) d.text = t.value;
}
function vStart() {
  q?.addEventListener("input", onFilter);
  for (const el of fsel) el.addEventListener("change", onFilter);
  grid.addEventListener("click", onClick);
  vBody.addEventListener("keydown", onKey);
  vBody.addEventListener("input", onInput);
  recomputeGrand();
  rStart();
  if ((q && q.value) || fsel.some(el => el.value)) onFilter();
  else { recomputeTotals(); paintStatus(); }
}
