// Phase 4 fresh catalog fixtures (new seeds; Phase 3 generators untouched).
// mixed-2000-s41: the Phase 3 "mixed" distribution (1-5 line cards at 390 px)
// with seed 41, using the neutral word pool. Usage: node fixtures/v4/gen-v4.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const OUT = dirname(fileURLToPath(import.meta.url));
const categories = Array.from({ length: 20 }, (_, i) => ({ id: "c" + i, label: "Categoría " + i }));
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const WORDS = ["mesa", "caja", "tapa", "lino", "hilo", "vaso", "rojo", "azul", "gris", "silla", "libro", "tinta", "papel", "verde",
  "cinta", "banco", "llave", "reloj", "lápiz", "clavo", "regla", "cuadro", "espejo", "cartón", "tijera", "tablón", "cajón", "sillón",
  "repisa", "lámpara", "maletín", "ventana", "cortina", "armario", "estante", "cuaderno", "alfombra", "cerámica", "perchero",
  "escalera", "taburete", "almohadón", "candelero", "escritorio", "recipiente", "colchoneta", "ventilador", "organizador", "baúl", "índigo"];
const cap = s => s[0].toUpperCase() + s.slice(1);
function phrase(r, chars) { const w = []; let n = 0; while (n < chars) { const x = WORDS[Math.floor(r() * WORDS.length)]; w.push(x); n += x.length + 1; } return cap(w.join(" ")); }
const mixed = r => phrase(r, 4 + Math.floor(r() * 5) * 20);
const menu = (n, seed, name) => { const r = rng(seed); return { categories, products: Array.from({ length: n }, (_, i) => ({
  id: "p" + i, name: name(r) + " " + i, category: "c" + (i % 20), price: 8000 + i * 100, available: i % 11 !== 0 })) }; };
const sets = { "mixed-2000-s41": menu(2000, 41, mixed) };
const sums = {};
for (const [name, m] of Object.entries(sets)) {
  const text = JSON.stringify(m, null, 1) + "\n";
  mkdirSync(join(OUT, name), { recursive: true });
  writeFileSync(join(OUT, name, "menu.json"), text);
  const lens = m.products.map(p => [...p.name].length).sort((a, b) => a - b);
  sums[name] = { products: m.products.length, seed: 41, sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text),
    unavailable: m.products.filter(p => !p.available).length, nameLength: { min: lens[0], median: lens[lens.length >> 1], max: lens.at(-1) } };
}
writeFileSync(join(OUT, "checksums.json"), JSON.stringify(sums, null, 2) + "\n");
console.log(sums);
