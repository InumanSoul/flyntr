// Independent correctness oracle for the inventory workload. A plain model
// (no DOM, no Flyntr code) with the behavioral contract every inventory
// implementation must meet. Seeded command streams are replayed against the
// oracle and an implementation; visible IDs, order, selection, drafts,
// aggregates and revisions are compared after every step.
export const FIELDS = ["id", "sku", "name", "category", "warehouse", "onHand", "reserved", "unitPrice", "updated", "revision"];
export const NUMERIC = new Set(["onHand", "reserved", "unitPrice", "available", "value", "revision"]);
export const EDIT = { onHand: [0, 100000], unitPrice: [0, 1000000] };
export const MAX_TOTAL = Number.MAX_SAFE_INTEGER;
const norm = s => String(s).trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
export const group3 = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const derived = r => ({ ...r, available: r.onHand - r.reserved, value: r.onHand * r.unitPrice });

export class Oracle {
  constructor(data, { sort = [{ field: "sku", dir: 1 }] } = {}) {
    this.recs = new Map(data.items.map(r => [r.id, derived(r)]));
    this.query = ""; this.exact = { category: "", warehouse: "" };
    this.sort = sort.map(x => ({ ...x }));
    this.selected = new Set();
    this.active = null; // {id, field, text, err}
    this.revs = new Map(data.items.map(r => [r.id, r.revision]));
  }
  cmp(a, b) {
    for (const { field, dir } of this.sort) {
      let x = a[field], y = b[field];
      if (!NUMERIC.has(field)) { x = norm(x); y = norm(y); }
      if (x < y) return -dir;
      if (x > y) return dir;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  match(r) {
    if (this.exact.category && r.category !== this.exact.category) return false;
    if (this.exact.warehouse && r.warehouse !== this.exact.warehouse) return false;
    if (!this.query) return true;
    return (norm(r.sku) + "\u0001" + norm(r.name)).includes(this.query);
  }
  vis() { return [...this.recs.values()].filter(r => this.match(r)).sort((a, b) => this.cmp(a, b)).map(r => r.id); }
  totals(vis = this.vis()) {
    let value = 0; for (const id of vis) value += this.recs.get(id).value;
    const shown = new Set(vis);
    let hidden = 0; for (const id of this.selected) if (!shown.has(id)) hidden++;
    return { matches: vis.length, value, selected: this.selected.size, hidden };
  }
  totalsText(vis) {
    const t = this.totals(vis);
    return group3(t.matches) + " coincidencias · Valor del inventario: Gs. " + group3(t.value) + " · " + group3(t.selected) + " seleccionados" + (t.hidden ? " (" + group3(t.hidden) + " ocultos por el filtro)" : "");
  }
  grand() { let v = 0; for (const r of this.recs.values()) v += r.value; return v; }
  // Returns an error string for an invalid draft, else null.
  validate(r, field, text) {
    const [min, max] = EDIT[field], t = String(text).trim();
    const errInt = "Ingrese un número entero entre " + group3(min) + " y " + group3(max);
    if (!/^\d{1,16}$/.test(t)) return errInt;
    const v = Number(t);
    if (v < min || v > max) return errInt;
    if (field === "onHand" && v < r.reserved) return "No puede ser menor que lo reservado (" + group3(r.reserved) + ")";
    const next = derived({ ...r, [field]: v });
    if (this.grand() - r.value + next.value > MAX_TOTAL) return "El total superaría el máximo seguro";
    return null;
  }
  apply(c) {
    switch (c.op) {
      case "query": this.query = norm(c.text); break;
      case "filter": this.exact[c.field] = c.value; break;
      case "sort": {
        const cur = this.sort[0];
        this.sort = [{ field: c.field, dir: cur && cur.field === c.field ? -cur.dir : 1 }];
        break;
      }
      case "select": if (this.selected.has(c.id)) this.selected.delete(c.id); else this.selected.add(c.id); break;
      case "selectAll": {
        const vis = this.vis(), n = vis.filter(id => this.selected.has(id)).length, on = n !== vis.length;
        for (const id of vis) if (on) this.selected.add(id); else this.selected.delete(id);
        break;
      }
      case "edit": { // open editor, type text, press Enter
        const r = this.recs.get(c.id);
        if (this.active && (this.active.id !== c.id || this.active.field !== c.field)) {
          const a = this.active, ar = this.recs.get(a.id), err = ar && this.validate(ar, a.field, a.text);
          if (err) { a.err = err; return { blocked: true }; }
          if (ar) this.commit(ar, a.field, Number(a.text.trim()));
          this.active = null;
        }
        const err = this.validate(r, c.field, c.text);
        if (err) { this.active = { id: c.id, field: c.field, text: c.text, err }; return { invalid: err }; }
        this.active = null;
        this.commit(r, c.field, Number(String(c.text).trim()));
        break;
      }
      // Escape needs the editor on screen: a draft whose row is filtered out stays (drafts are kept by ID).
      case "cancel": if (this.active && this.vis().includes(this.active.id)) this.active = null; break;
      case "server": { // authoritative update (snapshot mode: simulated server push)
        const r = this.recs.get(c.id);
        if (!r) break;
        const next = derived({ ...r, ...c.patch, revision: r.revision + 1 });
        this.recs.set(c.id, next); this.revs.set(c.id, next.revision);
        break;
      }
      default: throw new Error("unknown op " + c.op);
    }
    return {};
  }
  commit(r, field, v) {
    if (r[field] === v) return;
    const next = derived({ ...r, [field]: v, revision: r.revision + 1 });
    this.recs.set(r.id, next); this.revs.set(r.id, next.revision);
  }
  dump() {
    const vis = this.vis();
    return { vis, totals: this.totalsText(vis), selected: [...this.selected].sort(),
      draft: this.active ? { id: this.active.id, field: this.active.field, text: this.active.text, err: this.active.err } : null,
      revisions: Object.fromEntries([...this.revs].sort()) };
  }
}

// Seeded command streams (deterministic), drawn from the fixture.
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export function stream(data, seed, n) {
  const r = rng(seed), ids = data.items.map(x => x.id), pick = a => a[Math.floor(r() * a.length)];
  const frag = () => { const x = pick(data.items); return r() < 0.5 ? x.sku.slice(3, 6) : x.name.split(" ")[0].slice(0, 4); };
  const out = [];
  for (let i = 0; i < n; i++) {
    const u = r();
    if (u < 0.12) out.push({ op: "query", text: r() < 0.3 ? "" : frag() });
    else if (u < 0.2) { const field = r() < 0.5 ? "category" : "warehouse"; out.push({ op: "filter", field, value: r() < 0.4 ? "" : pick(field === "category" ? data.categories : data.warehouses).id }); }
    else if (u < 0.3) out.push({ op: "sort", field: pick(["sku", "name", "onHand", "available", "unitPrice", "value"]) });
    else if (u < 0.45) out.push({ op: "select", id: pick(ids) });
    else if (u < 0.5) out.push({ op: "selectAll" });
    else if (u < 0.8) { const f = r() < 0.5 ? "onHand" : "unitPrice"; const bad = r() < 0.15; out.push({ op: "edit", id: pick(ids), field: f, text: bad ? pick(["-1", "1.5", "abc", "", "1000001", "99999999999"]) : String(Math.floor(r() * (f === "onHand" ? 3000 : 200000))) }); }
    else if (u < 0.85) out.push({ op: "cancel" });
    else { const id = pick(ids), x = data.items.find(y => y.id === id); out.push({ op: "server", id, patch: { onHand: Math.max(x.reserved, Math.floor(r() * 2000)), unitPrice: Math.floor(r() * 300000) } }); }
  }
  return out;
}
