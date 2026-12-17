// React 19 + TanStack Virtual inventory table. Independent control for
// Phase 4: same CSS, markup ids, fixtures and behavioral contract as the
// Flyntr build; idiomatic production React (memoized rows, keyed
// virtualizer, dynamic measurement). Built with esbuild, minified,
// NODE_ENV=production (see build.mjs).
import { StrictMode, memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useVirtualizer, defaultRangeExtractor } from "@tanstack/react-virtual";

const EDIT = { onHand: [0, 100000], unitPrice: [0, 1000000] };
const COLS = [["sku", 0, "SKU"], ["name", 0, "Nombre"], ["category", 3, "Categoría"], ["warehouse", 3, "Depósito"], ["onHand", 1, "Existencias"],
  ["reserved", 1, "Reservado"], ["available", 1, "Disponible"], ["unitPrice", 2, "Precio unitario"], ["value", 2, "Valor"], ["updated", 0, "Actualizado"]];
const EDITABLE = COLS.filter(c => EDIT[c[0]]).map(c => c[0]);
const SORTABLE = new Set(["sku", "name", "onHand", "available", "unitPrice", "value"]);
const NUMERIC = new Set(["onHand", "reserved", "available", "unitPrice", "value"]);
const WIDTHS = { sku: "9rem", category: "8rem", warehouse: "8rem", onHand: "7rem", reserved: "7rem", available: "7rem", unitPrice: "9.5rem", value: "9.5rem", updated: "11rem" };
const MAX_TOTAL = Number.MAX_SAFE_INTEGER;
const g3 = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const fold = s => s.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const dataEl = document.getElementById("data");
const data = JSON.parse(dataEl.textContent);
dataEl.remove();
const LABELS = { category: Object.fromEntries(data.categories.map(c => [c.id, c.label])), warehouse: Object.fromEntries(data.warehouses.map(c => [c.id, c.label])) };
const show = (kind, f, v) => kind === 1 ? g3(v) : kind === 2 ? "Gs. " + g3(v) : kind === 3 ? LABELS[f][v] : String(v);
const derive = it => ({ ...it, available: it.onHand - it.reserved, value: it.onHand * it.unitPrice });

function check(it, field, text, grand) {
  const [min, max] = EDIT[field], t = text.trim(), msg = "Ingrese un número entero entre " + g3(min) + " y " + g3(max);
  if (!/^\d{1,16}$/.test(t)) return [null, msg];
  const v = Number(t);
  if (v < min || v > max) return [null, msg];
  if (field === "onHand" && v < it.reserved) return [null, "No puede ser menor que lo reservado (" + g3(it.reserved) + ")"];
  const nv = (field === "onHand" ? v : it.onHand) * (field === "unitPrice" ? v : it.unitPrice);
  if (grand - it.value + nv > MAX_TOTAL) return [null, "El total superaría el máximo seguro"];
  return [v, ""];
}

const Row = memo(function Row({ it, index, measure, selected, editing, version }) {
  return (
    <tr ref={measure} data-index={index} data-key={it.id} aria-rowindex={index + 2}>
      <td className="c-sel"><input type="checkbox" checked={selected} onChange={() => {}} data-act="sel" aria-label={"Seleccionar " + it.sku} /></td>
      {COLS.map(([f, kind, label]) => {
        const text = show(kind, f, it[f]);
        const cls = kind === 1 || kind === 2 ? "n" : undefined;
        if (!EDIT[f]) return <td key={f} className={cls}>{text}</td>;
        if (editing && editing.field === f) {
          const errId = "rerr-" + it.id;
          return <td key={f} className={cls}><input className="ed-in" inputMode="numeric" data-field={f} defaultValue={editing.text} aria-label={label + " " + it.sku}
            aria-invalid={editing.err ? "true" : undefined} aria-describedby={editing.err ? errId : undefined} />
            <span className="err" id={errId}>{editing.err}</span></td>;
        }
        return <td key={f} className={cls}><button type="button" className="ed" data-field={f} aria-label={label + " " + it.sku + ": " + text + ". Enter para editar"}>{text}</button></td>;
      })}
    </tr>
  );
});

function App() {
  const items = useRef(null);
  if (!items.current) items.current = new Map(data.items.map(it => [it.id, derive(it)]));
  const [version, bump] = useReducer(x => x + 1, 0);
  const [query, setQuery] = useState(""), [cat, setCat] = useState(""), [wh, setWh] = useState("");
  const [sort, setSort] = useState({ field: "sku", dir: 1 });
  const [selected, setSelected] = useState(() => new Set());
  const [editing, setEditing] = useState(null); // {id, field, text, err}
  const [note, setNote] = useState("");
  const listRef = useRef(null), headRef = useRef(null), focusKey = useRef(null), anchorRef = useRef(null), pendingFocus = useRef(null);
  const foldCache = useRef(new Map()), movedRef = useRef(null);
  const sorted = useMemo(() => {
    const k = sort.field, d = sort.dir, num = NUMERIC.has(k), cache = new Map();
    const key = it => { let v = cache.get(it.id); if (v === undefined) { v = num ? it[k] : fold(String(it[k])); cache.set(it.id, v); } return v; };
    return [...items.current.values()].sort((a, b) => { const x = key(a), y = key(b); return x < y ? -d : x > y ? d : a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
  }, [sort, version]);
  const rows = useMemo(() => {
    const q = query ? fold(query) : "";
    const out = [];
    for (const it of sorted) {
      if (cat && it.category !== cat) continue;
      if (wh && it.warehouse !== wh) continue;
      if (q) { let h = foldCache.current.get(it.id); if (h === undefined) { h = fold(it.sku) + "\u0001" + fold(it.name); foldCache.current.set(it.id, h); } if (!h.includes(q)) continue; }
      out.push(it);
    }
    return out;
  }, [sorted, query, cat, wh]);
  const indexOf = useMemo(() => new Map(rows.map((it, i) => [it.id, i])), [rows]);
  const totals = useMemo(() => { let v = 0; for (const it of rows) v += it.value; return v; }, [rows]);
  const grand = useMemo(() => { let v = 0; for (const it of items.current.values()) v += it.value; return v; }, [version]);
  useLayoutEffect(() => {
    const id = movedRef.current;
    if (!id) return;
    movedRef.current = null;
    const i = indexOf.get(id);
    if (i !== undefined) setNote(items.current.get(id).sku + " pasó a la posición " + g3(i + 1));
  });
  const [headH, setHeadH] = useState(0);
  useLayoutEffect(() => { setHeadH(headRef.current.offsetHeight); }, []);
  const rangeExtractor = useCallback(range => {
    const base = defaultRangeExtractor(range), pin = focusKey.current == null ? undefined : indexOf.get(focusKey.current);
    if (pin !== undefined && !base.includes(pin)) return pin < base[0] ? [pin, ...base] : [...base, pin];
    return base;
  }, [indexOf]);
  const est = useMemo(() => 3.25 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16), []);
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => listRef.current,
    // Rows are 3.25rem at the root font seen at mount (TanStack does not
    // re-run estimates when the font changes; measured rows are re-measured).
    estimateSize: () => est,
    overscan: 12,
    scrollMargin: headH,
    getItemKey: i => rows[i].id,
    rangeExtractor,
  });
  // Same end rule as the other arms: at the end of the list, re-measured
  // rows keep the view at the end (TanStack's default only adjusts for rows
  // above the scroll offset).
  // "At end" is decided from the last user scroll, before re-measured rows grow the list.
  const atEnd = useRef(false);
  useEffect(() => {
    const el = listRef.current;
    // Capture phase: runs before the virtualizer's own scroll handler re-renders rows.
    const on = () => { atEnd.current = el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1; };
    el.addEventListener("scroll", on, { passive: true, capture: true });
    return () => el.removeEventListener("scroll", on, { capture: true });
  }, []);
  v.shouldAdjustScrollPositionOnItemSizeChange = (item, delta, inst) => atEnd.current || item.start < inst.getScrollOffset();
  useLayoutEffect(() => {
    const el = listRef.current;
    if (atEnd.current && el.scrollTop + el.clientHeight < el.scrollHeight - 1) el.scrollTop = el.scrollHeight;
  });
  // Anchor restore after reorders caused by edits.
  useLayoutEffect(() => {
    const a = anchorRef.current;
    if (!a) return;
    anchorRef.current = null;
    const i = indexOf.get(a.id);
    if (i !== undefined) v.scrollToOffset(v.measurementsCache[i].start - headH + a.off);
  });
  useLayoutEffect(() => {
    const p = pendingFocus.current;
    if (!p) return;
    const tr = listRef.current.querySelector(`tr[data-key="${CSS.escape(p.id)}"]`);
    if (!tr) return;
    pendingFocus.current = null;
    const el = tr.querySelector(p.input ? "input.ed-in" : `button.ed[data-field="${p.field}"]`);
    if (el) { el.focus(); if (p.input) el.select(); }
  });
  const anchorNow = () => {
    const el = listRef.current, items_ = v.getVirtualItems();
    const top = el.scrollTop + headH;
    const it = items_.find(x => x.end > top) || items_[0];
    return it ? { id: rows[it.index].id, off: el.scrollTop + headH - it.start } : null;
  };
  const update = (id, patch, local) => {
    const it = items.current.get(id), old = it;
    const next = derive({ ...it, ...patch });
    const moves = old[sort.field] !== next[sort.field] || old.sku !== next.sku || old.name !== next.name || old.category !== next.category || old.warehouse !== next.warehouse;
    if (moves) anchorRef.current = anchorNow();
    items.current.set(id, next);
    foldCache.current.delete(id);
    bump();
    if (local && moves) movedRef.current = id;
  };
  const commit = (refocus) => {
    if (!editing) return true;
    const it = items.current.get(editing.id);
    const [val, err] = check(it, editing.field, editing.text, grand);
    if (val === null) { setEditing({ ...editing, err }); if (refocus) pendingFocus.current = { id: editing.id, input: true }; if (!indexOf.has(editing.id)) setNote("La edición de " + it.sku + " sigue abierta; el filtro ocultó la fila"); return false; }
    const { id, field } = editing;
    setEditing(null);
    if (val !== it[field]) { update(id, { [field]: val, revision: it.revision + 1 }, true); }
    if (refocus) pendingFocus.current = { id, field };
    return true;
  };
  const begin = (id, field) => {
    if (editing && (editing.id !== id || editing.field !== field) && !commit(false)) return;
    const it = items.current.get(id);
    setEditing({ id, field, text: String(it[field]), err: "" });
    pendingFocus.current = { id, input: true };
  };
  const reveal = (i, field) => {
    if (i < 0 || i >= rows.length) return false;
    v.scrollToIndex(i, { align: "auto" });
    pendingFocus.current = { id: rows[i].id, field };
    bump();
    return true;
  };
  const tab = (id, field, back) => {
    let j = EDITABLE.indexOf(field) + (back ? -1 : 1), i = indexOf.get(id);
    if (j >= EDITABLE.length) { j = 0; i++; } else if (j < 0) { j = EDITABLE.length - 1; i--; }
    return reveal(i, EDITABLE[j]);
  };
  const onBodyClick = e => {
    const tr = e.target.closest("tr[data-key]");
    if (!tr) return;
    const id = tr.dataset.key;
    if (e.target.dataset.act === "sel") { setSelected(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }); return; }
    const b = e.target.closest("button.ed");
    if (b) begin(id, b.dataset.field);
  };
  const onKey = e => {
    const t = e.target, tr = t.closest("tr[data-key]");
    if (!tr) return;
    const id = tr.dataset.key;
    if (t.classList.contains("ed-in")) {
      if (editing) editing.text = t.value;
      if (e.key === "Enter") { e.preventDefault(); commit(true); }
      else if (e.key === "Escape") { e.preventDefault(); const f = editing?.field; setEditing(null); pendingFocus.current = { id, field: f }; }
      else if (e.key === "Tab") { e.preventDefault(); const f = t.dataset.field; if (commit(true)) tab(id, f, e.shiftKey); }
      return;
    }
    if (t.classList.contains("ed")) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); reveal(indexOf.get(id) + (e.key === "ArrowDown" ? 1 : -1), t.dataset.field); }
      else if (e.key === "Tab" && !e.ctrlKey && !e.altKey) { if (tab(id, t.dataset.field, e.shiftKey)) e.preventDefault(); }
    }
  };
  const onInput = e => { if (e.target.classList.contains("ed-in") && editing) editing.text = e.target.value; };
  const onFocus = e => { const tr = e.target.closest("tr[data-key]"); focusKey.current = tr ? tr.dataset.key : null; };
  const toggleAll = () => {
    let n = 0; for (const it of rows) if (selected.has(it.id)) n++;
    const on = n !== rows.length;
    setSelected(s => { const x = new Set(s); for (const it of rows) if (on) x.add(it.id); else x.delete(it.id); return x; });
  };
  const onSort = f => { setSort(s => ({ field: f, dir: s.field === f ? -s.dir : 1 })); listRef.current.scrollTop = 0; };
  const filterTo = setter => e => { setter(e.target.value); listRef.current.scrollTop = 0; };
  let hidden = 0; for (const id of selected) if (!indexOf.has(id)) hidden++;
  let nSel = 0; for (const it of rows) if (selected.has(it.id)) nSel++;
  const allRef = useRef(null);
  useLayoutEffect(() => { allRef.current.indeterminate = nSel > 0 && nSel < rows.length; });
  const vItems = v.getVirtualItems();
  // A focused row outside the contiguous range stays mounted in flow; its
  // spacer shrinks by its height (same contract as the other controls).
  let lo = vItems, pinTop = 0, pinBottom = 0;
  if (vItems.length > 1) {
    const f = vItems[0], l = vItems[vItems.length - 1];
    if (vItems[1].index - f.index > 1) pinTop = f.size;
    if (l.index - vItems[vItems.length - 2].index > 1) pinBottom = l.size;
  }
  const contig = vItems.filter((x, k) => !(k === 0 && pinTop) && !(k === vItems.length - 1 && pinBottom));
  const padTop = contig.length ? contig[0].start - headH - pinTop : 0;
  const padBottom = contig.length ? v.getTotalSize() - (contig[contig.length - 1].end - headH) - pinBottom : 0;
  const editRow = editing ? editing.id : null;
  return (
    <>
      <div className="bar">
        <label>Buscar <input type="search" id="q" value={query} onChange={filterTo(setQuery)} /></label>
        <label>Categoría <select id="f0" value={cat} onChange={filterTo(setCat)}><option value="">Todas</option>{data.categories.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
        <label>Depósito <select id="f1" value={wh} onChange={filterTo(setWh)}><option value="">Todas</option>{data.warehouses.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
      </div>
      <p id="totals" role="status">{g3(rows.length) + " coincidencias · Valor del inventario: Gs. " + g3(totals) + " · " + g3(selected.size) + " seleccionados" + (hidden ? " (" + g3(hidden) + " ocultos por el filtro)" : "")}</p>
      <p id="note" className="sr" role="status">{note || ""}</p>
      <div id="list" role="region" aria-label="Inventario" tabIndex={-1} ref={listRef}>
        <table id="grid" aria-rowcount={rows.length + 1}>
          <colgroup><col style={{ width: "3.5rem" }} />{COLS.map(([f]) => <col key={f} style={WIDTHS[f] ? { width: WIDTHS[f] } : undefined} />)}</colgroup>
          <thead ref={headRef}><tr aria-rowindex={1}>
            <th scope="col" className="c-sel"><input type="checkbox" id="all" ref={allRef} checked={rows.length > 0 && nSel === rows.length} onChange={toggleAll} aria-label="Seleccionar todas las coincidencias" /></th>
            {COLS.map(([f, kind, label]) => SORTABLE.has(f)
              ? <th key={f} scope="col" className={kind === 1 || kind === 2 ? "n" : undefined} aria-sort={sort.field === f ? (sort.dir > 0 ? "ascending" : "descending") : "none"}><button type="button" data-sort={f} onClick={() => onSort(f)}>{label}</button></th>
              : <th key={f} scope="col" className={kind === 1 || kind === 2 ? "n" : undefined}>{label}</th>)}
          </tr></thead>
          <tbody id="rows" onClick={onBodyClick} onKeyDown={onKey} onInput={onInput} onFocus={onFocus}>
            <tr className="sp" aria-hidden="true"><td colSpan={COLS.length + 1} style={{ height: Math.max(0, padTop) + "px" }} /></tr>
            {vItems.map(x => { const it = rows[x.index]; return <Row key={it.id} it={it} index={x.index} measure={v.measureElement} selected={selected.has(it.id)} editing={editRow === it.id ? editing : null} version={version} />; })}
            <tr className="sp" aria-hidden="true"><td colSpan={COLS.length + 1} style={{ height: Math.max(0, padBottom) + "px" }} /></tr>
          </tbody>
        </table>
      </div>
      <p id="empty" role="status" hidden={rows.length !== 0}>Sin resultados</p>
      <Hooks rows={rows} selected={selected} editing={editing} items={items} update={update} />
    </>
  );
}

function Hooks({ rows, selected, editing, items, update }) {
  if (!document.documentElement.dataset.hooks) return null;
  window.__inv = {
    apply: (id, patch) => update(id, patch, false),
    dump: () => ({ vis: rows.map(it => it.id), totals: document.getElementById("totals").textContent, selected: [...selected].sort(),
      draft: editing ? { ...editing } : null, revisions: Object.fromEntries([...items.current.values()].map(it => [it.id, it.revision]).sort()) }),
    live: () => document.querySelectorAll("#rows > tr[data-key]").length,
  };
  return null;
}

createRoot(document.getElementById("app")).render(<StrictMode><App /></StrictMode>);
