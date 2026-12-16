// Phase 3 fixtures. Seeded, deterministic; checksums are frozen in
// fixtures/v3/checksums.json before any tuning (see results/v3/decisions.md).
// Usage: node fixtures/gen-v3.mjs  -> fixtures/v3/<name>/menu.json + checksums.json
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "v3");
const categories = Array.from({ length: 20 }, (_, i) => ({ id: "c" + i, label: "Categoría " + i }));
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const WORDS = ["lomito", "árabe", "jugo", "piña", "sopa", "paraguaya", "chipa", "guazú", "mbejú", "milanesa", "napolitana", "empanada",
  "mandioca", "frita", "queso", "Paraguay", "tereré", "cocido", "pastel", "mandi'o", "bori", "vori", "pollo", "asado", "costilla",
  "ensalada", "rusa", "tomate", "cebolla", "huevo", "papas", "jamón", "caldo", "pescado", "surubí", "dorado", "maracuyá", "limón",
  "menta", "jengibre", "batido", "frutilla", "banana", "dulce", "leche", "kosereva", "arroz", "porotos", "locro", "tradicional"];
const cap = s => s[0].toUpperCase() + s.slice(1);
function phrase(r, chars) {
  const w = [];
  let n = 0;
  while (n < chars) { const x = WORDS[Math.floor(r() * WORDS.length)]; w.push(x); n += x.length + 1; }
  return cap(w.join(" "));
}
// One product per index; `name(i)` decides the length distribution.
function menu(n, seed, name, { avail = i => i % 11 !== 0 } = {}) {
  const r = rng(seed);
  return { categories, products: Array.from({ length: n }, (_, i) => ({
    id: "p" + i, name: name(r, i) + " " + i, category: "c" + (i % 20), price: 8000 + i * 100, available: avail(i) })) };
}
// Holdouts: new seed, mixed short / medium / long names (1-4 lines at 390 px).
const holdout = (r) => { const u = r(); return phrase(r, u < 0.4 ? 10 : u < 0.75 ? 28 : u < 0.92 ? 50 : 75); };
// Mixed 1-5-line cards at 390 px (about 20 characters per line).
const mixed = (r) => phrase(r, 4 + Math.floor(r() * 5) * 20);
// Parity edge cases: accents, long unbroken strings, free, unavailable, long price.
const EDGE = ["Ñandutí de mandioca con ñoquis à la crème brûlée", "Superhamburguesaconquesoyjamónextragrandesinespacios",
  "Jugo", "Pacú a la parrilla con mandioca, ensalada y chimichurri de la casa del chef", "Café", "Éxito ácido «comillas» & <etiquetas>"];
const edge = { categories, products: Array.from({ length: 48 }, (_, i) => ({ id: "p" + i, name: EDGE[i % EDGE.length] + " " + i,
  category: "c" + (i % 20), price: i % 7 === 3 ? 0 : i % 9 === 5 ? 99999900 + i : 8000 + i * 100, available: i % 5 !== 2 })) };
const sets = {
  "holdout-500": menu(500, 31, holdout), "holdout-2000": menu(2000, 32, holdout),
  "mixed-1000": menu(1000, 33, mixed), "mixed-2000": menu(2000, 34, mixed), "edge-48": edge,
  one: { categories, products: [{ id: "p0", name: "Sopa paraguaya 0", category: "c0", price: 8000, available: true }] },
};
const sums = {};
for (const [name, m] of Object.entries(sets)) {
  const text = JSON.stringify(m, null, 1) + "\n", n = m.products.length;
  mkdirSync(join(OUT, name), { recursive: true });
  writeFileSync(join(OUT, name, "menu.json"), text);
  const lens = m.products.map(p => p.name.length).sort((a, b) => a - b);
  sums[name] = { products: n, sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text),
    unavailable: m.products.filter(p => !p.available).length, free: m.products.filter(p => p.price === 0).length,
    nameLength: { min: lens[0], median: lens[lens.length >> 1], max: lens.at(-1) } };
}
writeFileSync(join(OUT, "checksums.json"), JSON.stringify(sums, null, 2) + "\n");
console.log(sums);
