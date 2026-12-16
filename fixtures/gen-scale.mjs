// Deterministic scale fixtures (Phase 1 formula: names, prices, IDs, 20 categories).
// Usage: node fixtures/gen-scale.mjs   -> fixtures/scale/<name>/menu.json + checksums.json
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "scale");
const categories = Array.from({ length: 20 }, (_, i) => ({ id: "c" + i, label: "Categoría " + i }));
const SHORT = ["Lomito árabe", "Jugo de piña", "Sopa paraguaya"];
// Second name-length distribution (M4 holdout): long Spanish names.
const LONG = ["Lomito árabe completo con papas fritas, huevo y ensalada de la casa",
  "Jugo natural de piña con menta y jengibre, sin azúcar agregada",
  "Sopa paraguaya tradicional horneada en tatakua con queso Paraguay"];
const menu = (n, names) => ({ categories, products: Array.from({ length: n }, (_, i) => ({
  id: "p" + i, name: names[i % 3] + " " + i, category: "c" + (i % 20), price: 8000 + i * 100, available: i % 11 !== 0 })) });
const sets = { "0": [0, SHORT], "20": [20, SHORT], "200": [200, SHORT], "1000": [1000, SHORT], "5000": [5000, SHORT], "10000": [10000, SHORT],
  "holdout-2000": [2000, SHORT], "holdout-2000-long": [2000, LONG] };
const sums = {};
for (const [name, [n, names]] of Object.entries(sets)) {
  const m = menu(n, names), text = JSON.stringify(m, null, 1) + "\n";
  mkdirSync(join(OUT, name), { recursive: true });
  writeFileSync(join(OUT, name, "menu.json"), text);
  const avail = m.products.filter(p => p.available).length;
  const lens = m.products.map(p => p.name.length).sort((a, b) => a - b);
  sums[name] = { products: n, sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text),
    available: avail, unavailable: n - avail, priceMin: n ? 8000 : null, priceMax: n ? 8000 + (n - 1) * 100 : null,
    nameLength: n ? { min: lens[0], median: lens[lens.length >> 1], max: lens.at(-1) } : null };
}
writeFileSync(join(OUT, "checksums.json"), JSON.stringify(sums, null, 2) + "\n");
console.log(sums);
