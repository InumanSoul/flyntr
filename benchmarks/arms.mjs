// Phase 4 arm builder. Every arm is a directory under tmp/v4/arms/<arm>/
// with dist/ (served) and record.json (definition, file sizes, hashes).
// Kinds:
//   catalog-flyntr   Flyntr v3 cards build of a catalog fixture (extracted V or full)
//   catalog-frozen   Phase 3 experiment build (frozen V = src/experiment, or A1)
//   inventory-flyntr Flyntr v3 table build of an inventory data file
//   inventory-vanilla / inventory-react   handwritten controls (same CSS, ids, data)
// Definitions are strict: unknown keys fail. Re-building an unchanged
// definition reuses the previous output only if record.arm is identical.
import { mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { gzipSync, constants } from "node:zlib";
import { buildArm as buildV3Arm, fixturePath } from "../browser/v3/arms.mjs";
import { genImages, W as IMG_W, H as IMG_H } from "./images/gen.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FLYNTR = join(ROOT, "target/release/flyntr");
const OUT = join(ROOT, "tmp/v4/arms");
const KEYS = {
  "catalog-flyntr": ["arm", "kind", "fixture", "renderer", "features", "debugHooks", "data", "images", "title", "limit"],
  "catalog-frozen": ["arm", "kind", "fixture", "renderer", "features", "debugHooks"],
  "inventory-flyntr": ["arm", "kind", "data", "renderer", "debugHooks", "mutation", "transport"],
  "inventory-vanilla": ["arm", "kind", "data", "debugHooks"],
  "inventory-react": ["arm", "kind", "data", "debugHooks"],
};
export function inventoryData(name) {
  if (name === "empty") return null;
  const p = join(ROOT, "examples/inventory/data", name + ".json");
  if (!existsSync(p)) throw new Error(`missing ${p}: run node examples/inventory/gen.mjs`);
  return p;
}
const sha = b => createHash("sha256").update(b).digest("hex");
const gz = b => gzipSync(b, { level: constants.Z_BEST_COMPRESSION }).length;
function sizes(dir, names) {
  return names.filter(n => existsSync(join(dir, n))).map(n => { const b = readFileSync(join(dir, n)); return { name: n, bytes: b.length, gzipBytes: gz(b), sha256: sha(b) }; });
}
const CATALOG_FIELDS = (features, limit = 9) => {
  const all = features === "all";
  return {
    fields: [{ name: "id", type: "id" }, { name: "name", type: "text" }, ...(all ? [{ name: "category", type: "enum" }] : []),
      { name: "price", type: "money", min: 0, max: 100000000 }, ...(all ? [{ name: "available", type: "bool" }] : [])],
    view: { kind: "cards", title: "name", price: "price", ...(all ? { group: "category", availability: "available", cart: { maxPerItem: limit } } : {}) },
  };
};
export function catalogApp(a, dataFile) {
  const f = CATALOG_FIELDS(a.features, a.limit);
  return {
    // Comparison arms pass the Phase 3 title so only app.js differs from frozen V.
    version: 3, kind: "collection", title: a.title ?? "Catálogo", lang: "es-PY", currency: "PYG",
    data: { kind: "snapshot", file: dataFile, records: "products", ...(a.features === "all" ? { enums: { category: "categories" } } : {}) },
    collection: { key: "id", maxRecords: 50000, fields: f.fields, search: ["name"], filters: a.features === "all" ? ["category"] : [], renderer: a.renderer },
    view: a.images && a.images !== "none" ? { ...f.view, images: { file: "images.json", width: IMG_W, height: IMG_H, reserve: a.images === "reserved" } } : f.view,
    requirements: { allItemsInHtml: false, nativeFind: false, completeListInAccessibilityTree: false },
    ...(a.debugHooks ? { debugHooks: true } : {}),
  };
}
export function inventoryApp(a) {
  const app = JSON.parse(readFileSync(join(ROOT, "examples/inventory/app.json"), "utf8"));
  app.data.file = "data.json";
  app.collection.renderer = a.renderer || "measured";
  if (a.debugHooks) app.debugHooks = true;
  if (a.transport === "api") { app.data.kind = "api"; app.data.endpoint = "v1/products"; }
  for (const m of a.mutation ? a.mutation.split("+") : []) {
    // Spec-only changes (Phase 4.1 proof of reuse); applied to the copy.
    if (m === "unsortable-name") app.collection.sortable = app.collection.sortable.filter(f => f !== "name");
    else if (m === "no-warehouse-filter") app.collection.filters = app.collection.filters.filter(f => f !== "warehouse");
    else if (m.startsWith("unseen:")) { /* applied by the caller via a full app override */ }
    else throw new Error("unknown mutation " + m);
  }
  delete app.budgets;
  return app;
}
function validate(a) {
  const keys = KEYS[a.kind];
  if (!keys) throw new Error(`${a.arm}: unknown kind ${a.kind}`);
  for (const k of Object.keys(a)) if (!keys.includes(k)) throw new Error(`${a.arm}: unknown key ${k}`);
  if (!/^[A-Za-z0-9._-]+$/.test(a.arm)) throw new Error(`bad arm name ${a.arm}`);
}
// Shared control markup (vanilla, react): same ids, labels and CSS as Flyntr.
function controlHtml(kind, data, hooks) {
  const cats = data.categories.map(c => `<option value="${c.id}">${c.label}</option>`).join("");
  const whs = data.warehouses.map(c => `<option value="${c.id}">${c.label}</option>`).join("");
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const head = `<!doctype html>\n<html lang="es-PY"${hooks ? ' data-hooks="1"' : ""}><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Inventario</title>\n<link rel="stylesheet" href="app.css"><script defer src="app.js"></script>\n<main><h1>Inventario</h1>\n`;
  if (kind === "react") return head + `<div id="app"></div>\n<script type="application/json" id="data">${json}</script></main></html>\n`;
  const cols = `<col style="width:3.5rem"><col style="width:9rem"><col><col style="width:8rem"><col style="width:8rem"><col style="width:7rem"><col style="width:7rem"><col style="width:7rem"><col style="width:9.5rem"><col style="width:9.5rem"><col style="width:11rem">`;
  const th = (f, l, n, sort) => sort ? `<th scope="col"${n ? ' class="n"' : ""} aria-sort="${f === "sku" ? "ascending" : "none"}" data-sort-field="${f}"><button type="button" data-sort="${f}">${l}</button></th>` : `<th scope="col"${n ? ' class="n"' : ""}>${l}</th>`;
  return head + `<div class="bar"><label>Buscar <input type="search" id="q"></label><label>Categoría <select id="f0"><option value="">Todas</option>${cats}</select></label><label>Depósito <select id="f1"><option value="">Todas</option>${whs}</select></label></div>
<p id="totals" role="status"></p>
<p id="note" class="sr" role="status"></p>
<div id="list" role="region" aria-label="Inventario" tabindex="-1"><table id="grid" aria-rowcount="${data.items.length + 1}"><colgroup>${cols}</colgroup>
<thead><tr aria-rowindex="1"><th scope="col" class="c-sel"><input type="checkbox" id="all" aria-label="Seleccionar todas las coincidencias"></th>${th("sku", "SKU", 0, 1)}${th("name", "Nombre", 0, 1)}${th("category", "Categoría", 0, 0)}${th("warehouse", "Depósito", 0, 0)}${th("onHand", "Existencias", 1, 1)}${th("reserved", "Reservado", 1, 0)}${th("available", "Disponible", 1, 1)}${th("unitPrice", "Precio unitario", 1, 1)}${th("value", "Valor", 1, 1)}${th("updated", "Actualizado", 0, 0)}</tr></thead>
<tbody id="rows"></tbody></table></div>
<p id="empty" role="status" hidden>Sin resultados</p>
<script type="application/json" id="data">${json}</script></main></html>\n`;
}
const EMPTY = () => { const d = JSON.parse(readFileSync(inventoryData("items-200"), "utf8")); return { categories: d.categories, warehouses: d.warehouses, items: [] }; };
export function ensureControls() {
  const react = join(ROOT, "benchmarks/inventory/react/dist/app.js");
  if (!existsSync(react)) execFileSync("node", ["benchmarks/inventory/react/build.mjs"], { cwd: ROOT, stdio: "inherit" });
}
/** Build one arm; returns {dir, dist, record}. */
export function buildArm(a, { force = false } = {}) {
  validate(a);
  const dir = join(OUT, a.arm), dist = join(dir, "dist"), recPath = join(dir, "record.json");
  if (!force && existsSync(recPath)) {
    const old = JSON.parse(readFileSync(recPath, "utf8"));
    if (JSON.stringify(old.arm) === JSON.stringify(a)) return { dir, dist, record: old };
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  let record;
  if (a.kind === "catalog-frozen") {
    const r = buildV3Arm({ arm: "v4-" + a.arm, fixture: a.fixture, renderer: a.renderer, features: a.features, card: "grid", scrollRoot: "inner", section: true, containment: "none", ...(a.debugHooks ? { debugHooks: true } : {}) });
    for (const n of ["index.html", "app.css", "app.js"]) if (existsSync(join(r.dist, n))) copyFileSync(join(r.dist, n), join(dist, n));
    record = { arm: a, files: sizes(dist, ["index.html", "app.css", "app.js"]), source: "browser/v3/arms.mjs (Phase 3 experiment build)" };
  } else if (a.kind === "catalog-flyntr") {
    const src = join(dir, "src");
    mkdirSync(src, { recursive: true });
    const menu = JSON.parse(readFileSync(a.data ? join(ROOT, a.data) : fixturePath(a.fixture), "utf8"));
    // Records carry exactly the declared fields (unknown record fields are errors in v3).
    if (a.features !== "all") menu.products = menu.products.map(({ id, name, price }) => ({ id, name, price }));
    writeFileSync(join(src, "products.json"), JSON.stringify(menu));
    if (a.images && a.images !== "none") {
      if (!["reserved", "natural"].includes(a.images)) throw new Error(`${a.arm}: images must be none|reserved|natural`);
      genImages(JSON.parse(readFileSync(join(src, "products.json"), "utf8")).products, src);
    }
    writeFileSync(join(src, "app.json"), JSON.stringify(catalogApp(a, "products.json"), null, 1) + "\n");
    execFileSync(FLYNTR, ["build", join(src, "app.json"), "--out", dist], { stdio: ["ignore", "ignore", "inherit"] });
    record = { arm: a, files: sizes(dist, ["index.html", "app.css", "app.js", "fragments.json"]), source: "flyntr build" };
  } else if (a.kind === "inventory-flyntr") {
    const src = join(dir, "src");
    mkdirSync(src, { recursive: true });
    if (a.data === "empty") writeFileSync(join(src, "data.json"), JSON.stringify(EMPTY()));
    else copyFileSync(inventoryData(a.data), join(src, "data.json"));
    writeFileSync(join(src, "app.json"), JSON.stringify(inventoryApp(a), null, 1) + "\n");
    execFileSync(FLYNTR, ["build", join(src, "app.json"), "--out", dist], { stdio: ["ignore", "ignore", "inherit"] });
    record = { arm: a, files: sizes(dist, ["index.html", "app.css", "app.js", "fragments.json"]), source: "flyntr build" };
  } else {
    ensureControls();
    const kind = a.kind === "inventory-react" ? "react" : "vanilla";
    const data = a.data === "empty" ? EMPTY() : JSON.parse(readFileSync(inventoryData(a.data), "utf8"));
    writeFileSync(join(dist, "index.html"), controlHtml(kind, data, a.debugHooks));
    // CSS is the shared stylesheet the compiler emits for tables (identical bytes).
    copyFileSync(join(ROOT, "benchmarks/inventory/shared/app.css"), join(dist, "app.css"));
    copyFileSync(join(ROOT, kind === "react" ? "benchmarks/inventory/react/dist/app.js" : "benchmarks/inventory/vanilla/app.js"), join(dist, "app.js"));
    record = { arm: a, files: sizes(dist, ["index.html", "app.css", "app.js"]), source: "benchmarks/inventory/" + kind };
  }
  writeFileSync(recPath, JSON.stringify(record, null, 1) + "\n");
  return { dir, dist, record };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf("--build");
  if (i < 0) { console.error("usage: node benchmarks/arms.mjs --build manifest.json"); process.exit(2); }
  const m = JSON.parse(readFileSync(process.argv[i + 1], "utf8"));
  for (const a of m.arms) console.log(JSON.stringify(buildArm(a, { force: process.argv.includes("--force") }).record));
}
