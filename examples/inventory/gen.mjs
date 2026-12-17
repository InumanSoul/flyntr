// Synthetic warehouse inventory for the Flyntr inventory example. Fixed seeds,
// deterministic output, checksums in data/checksums.json.
//   node examples/inventory/gen.mjs            -> data/items-{200,1000,10000,50000}.json, data/holdout-7500.json
// Decision sizes 1,000 and 10,000; 200 for correctness; 50,000 stress;
// holdout-7500 uses a new seed and a longer name-length distribution.
// Edge cases present in every size: duplicate names, sort ties (equal price
// and stock), long accented names, zero stock, free items, fully reserved
// ("unavailable": available = 0 with stock on hand).
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "data");
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export const categories = ["Herramientas", "Ferretería", "Electricidad", "Plomería", "Jardín", "Pintura", "Limpieza", "Oficina", "Embalaje", "Seguridad", "Iluminación", "Repuestos"]
  .map((label, i) => ({ id: "cat" + String(i + 1).padStart(2, "0"), label }));
export const warehouses = ["Depósito Norte", "Depósito Sur", "Depósito Este", "Depósito Oeste", "Centro logístico", "Tienda central"]
  .map((label, i) => ({ id: "w" + (i + 1), label }));
const NOUNS = ["tornillo", "tuerca", "arandela", "martillo", "destornillador", "llave inglesa", "cinta métrica", "cable", "enchufe",
  "interruptor", "lámpara", "foco", "tubo", "codo", "válvula", "grifo", "manguera", "pala", "rastrillo", "maceta", "pintura", "rodillo",
  "pincel", "lija", "escoba", "balde", "detergente", "carpeta", "cuaderno", "bolígrafo", "caja", "cinta adhesiva", "film", "casco",
  "guantes", "gafas", "linterna", "batería", "filtro", "correa", "rodamiento", "junta", "abrazadera", "bisagra", "cerradura", "candado"];
const ADJ = ["galvanizado", "inoxidable", "reforzado", "económico", "profesional", "térmico", "eléctrico", "plástico", "metálico",
  "ajustable", "plegable", "industrial", "doméstico", "compacto", "resistente al agua", "de alta precisión", "multiuso", "ecológico"];
const SPEC = ["3 mm", "6 mm", "12 mm", "½ pulgada", "¾ pulgada", "1 m", "5 m", "10 m", "220 V", "12 V", "1 L", "4 L", "20 L", "talla M", "talla L", "x 100 unidades", "x 12", "color blanco", "color negro", "acabado mate"];
const PREFIX = ["AL", "BE", "CA", "DO", "EX", "FA", "GU", "HI"];
const pick = (r, a) => a[Math.floor(r() * a.length)];
function name(r, long) {
  const u = r();
  let s = pick(r, NOUNS);
  s = s[0].toUpperCase() + s.slice(1);
  if (u < (long ? 0.05 : 0.25)) return s;
  s += " " + pick(r, ADJ);
  if (u < (long ? 0.2 : 0.6)) return s;
  s += " " + pick(r, SPEC);
  if (u < (long ? 0.45 : 0.9)) return s;
  // Long accented names that wrap (1-3 lines at desktop name-column width).
  s += ", " + pick(r, ADJ) + " y " + pick(r, ADJ) + " para uso " + pick(r, ["intensivo", "diario", "en exteriores", "en interiores", "en obra"]) + ", " + pick(r, SPEC);
  if (long && r() < 0.5) s += "; incluye " + pick(r, NOUNS) + " " + pick(r, ADJ) + " y " + pick(r, NOUNS) + " de repuesto";
  return s;
}
export function inventory(n, seed, long = false) {
  const r = rng(seed);
  // SKU order is a seeded permutation of ID order, so sorting by SKU is real work.
  const perm = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  const items = [];
  for (let i = 0; i < n; i++) {
    const nm = i > 10 && r() < 0.05 ? items[Math.floor(r() * (i - 1))].name : name(r, long); // duplicate names
    const u = r();
    const onHand = u < 0.08 ? 0 : u < 0.5 ? Math.floor(r() * 200) : u < 0.95 ? Math.floor(r() * 5000) : Math.floor(r() * 100001);
    const v = r();
    const reserved = onHand === 0 ? 0 : v < 0.6 ? 0 : v < 0.97 ? Math.floor(r() * (onHand + 1)) : onHand; // 3% fully reserved
    const w = r();
    const unitPrice = w < 0.03 ? 0 : w < 0.4 ? 1000 * (1 + Math.floor(r() * 50)) : w < 0.98 ? 500 * Math.floor(r() * 2000) : Math.floor(r() * 1000001);
    const day = 1 + Math.floor(r() * 28), hh = Math.floor(r() * 24), mm = Math.floor(r() * 60);
    items.push({
      id: "it" + String(i + 1).padStart(6, "0"),
      sku: PREFIX[perm[i] % PREFIX.length] + "-" + String(perm[i] + 1).padStart(6, "0"),
      name: nm,
      category: categories[Math.floor(r() * categories.length)].id,
      warehouse: warehouses[Math.floor(r() * warehouses.length)].id,
      onHand, reserved, unitPrice,
      updated: `2026-11-${String(day).padStart(2, "0")}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00Z`,
      revision: 1,
    });
  }
  return { categories, warehouses, items };
}
export const SETS = { "items-200": [200, 7001, false], "items-1000": [1000, 7002, false], "items-10000": [10000, 7003, false],
  "items-50000": [50000, 7004, false], "holdout-7500": [7500, 7105, true] };
export const text = d => "{\"categories\":" + JSON.stringify(d.categories) + ",\"warehouses\":" + JSON.stringify(d.warehouses) +
  ",\"items\":[\n" + d.items.map(x => JSON.stringify(x)).join(",\n") + "\n]}\n";
if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(OUT, { recursive: true });
  const sums = {};
  for (const [k, [n, seed, long]] of Object.entries(SETS)) {
    const d = inventory(n, seed, long), t = text(d);
    writeFileSync(join(OUT, k + ".json"), t);
    const lens = d.items.map(x => [...x.name].length).sort((a, b) => a - b);
    const names = new Set(d.items.map(x => x.name));
    const value = d.items.reduce((s, x) => s + x.onHand * x.unitPrice, 0);
    sums[k] = { records: n, seed, longNames: long, sha256: createHash("sha256").update(t).digest("hex"), bytes: Buffer.byteLength(t),
      nameLength: { min: lens[0], median: lens[n >> 1], max: lens.at(-1) }, duplicateNames: n - names.size,
      zeroStock: d.items.filter(x => x.onHand === 0).length, free: d.items.filter(x => x.unitPrice === 0).length,
      fullyReserved: d.items.filter(x => x.onHand > 0 && x.reserved === x.onHand).length, inventoryValue: value, valueSafe: Number.isSafeInteger(value) };
  }
  writeFileSync(join(OUT, "checksums.json"), JSON.stringify(sums, null, 2) + "\n");
  console.log(sums);
}
