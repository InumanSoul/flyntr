// Phase 4.0: neutral copies of the historical catalog fixtures for the Flyntr
// catalog example. Each product word maps to a neutral word of the same
// character length (accented to accented where possible), so name-length,
// wrapping and accent-folding distributions are preserved. IDs, categories,
// prices and availability are copied unchanged. Historical fixtures are read,
// never modified. Usage: node fixtures/neutral/gen-neutral.mjs
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url)), FIX = join(HERE, "..");
const POOL = ["eje", "pie", "ola", "tul", "red", "luz", "mesa", "caja", "tapa", "lino", "hilo", "vaso", "rojo", "azul", "gris",
  "silla", "libro", "tinta", "papel", "verde", "cinta", "banco", "llave", "reloj", "lápiz", "clavo", "regla", "cubo", "cuadro",
  "espejo", "cartón", "tijera", "tablón", "cajón", "sillón", "repisa", "lámpara", "maletín", "ventana", "cortina", "armario",
  "estante", "cuaderno", "alfombra", "cerámica", "perchero", "escalera", "taburete", "almohadón", "candelero", "escritorio",
  "recipiente", "colchoneta", "ventilador", "archivadora", "organizador", "portalápices", "mármol", "baúl", "té", "ático", "índigo",
  "pañuelo", "señal", "año", "caña", "piñón", "sábana", "música", "álbum", "botón", "carbón", "imán", "jarrón", "melón"];
// Function words and connectors are already neutral.
const KEEP = new Set(["de", "con", "y", "la", "las", "el", "los", "sin", "a", "à", "del", "en", "al", "o", "e"]);
const accented = w => /[^a-z]/i.test(w.normalize("NFD").replace(/[\u0300-\u036f]/g, "")) || w !== w.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const hash = s => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0; return h; };
const byLen = new Map();
for (const w of POOL) { const k = [...w].length + ":" + (accented(w) ? 1 : 0); (byLen.get(k) || byLen.set(k, []).get(k)).push(w); }
function neutralWord(w) {
  const lower = w.toLowerCase();
  if (KEEP.has(lower)) return w;
  const n = [...w].length, acc = accented(w) ? 1 : 0;
  let pick = (byLen.get(n + ":" + acc) || byLen.get(n + ":" + (1 - acc)))?.[hash(lower) % (byLen.get(n + ":" + acc) || byLen.get(n + ":" + (1 - acc))).length];
  if (!pick) { // Long or unusual: concatenate pool words, trim to the exact length.
    let s = "", h = hash(lower);
    while ([...s].length < n) { s += POOL[h % POOL.length]; h = Math.imul(h, 2654435761) >>> 0; }
    pick = [...s].slice(0, n).join("");
  }
  return w[0] === w[0].toUpperCase() && w[0] !== w[0].toLowerCase() ? pick[0].toUpperCase() + pick.slice(1) : pick;
}
export const neutralName = name => name.replace(/\p{L}[\p{L}']*/gu, neutralWord);
const LABELS = { Comidas: "Hogar", Bebidas: "Oficina" };
// The v2 example's IDs carry their old domain too; IDs elsewhere are p<N> / c<N>.
const IDS = { food: "home", drink: "office", lom: "a1", sop: "a2", jug: "a3" };
const sets = [["scale", "0"], ["scale", "20"], ["scale", "200"], ["scale", "1000"], ["scale", "5000"], ["scale", "10000"],
  ["scale", "holdout-2000"], ["scale", "holdout-2000-long"], ["v3", "holdout-500"], ["v3", "holdout-2000"], ["v3", "mixed-1000"],
  ["v3", "mixed-2000"], ["v3", "edge-48"], ["v3", "one"], ["v2", ""]];
const sha = t => createHash("sha256").update(t).digest("hex");
const out = {};
for (const [dir, name] of sets) {
  const src = join(FIX, dir, name, "menu.json"), text = readFileSync(src, "utf8"), m = JSON.parse(text);
  const n = { categories: m.categories.map(c => ({ ...c, id: IDS[c.id] ?? c.id, label: LABELS[c.label] ?? c.label })),
    products: m.products.map(p => ({ ...p, id: IDS[p.id] ?? p.id, category: IDS[p.category] ?? p.category, name: neutralName(p.name) })) };
  for (let i = 0; i < n.products.length; i++) if ([...n.products[i].name].length !== [...m.products[i].name].length) throw new Error("length drift " + src + " " + i);
  const key = name ? name : "v2-example", t = JSON.stringify(n, null, 1) + "\n";
  mkdirSync(join(HERE, key), { recursive: true });
  writeFileSync(join(HERE, key, "menu.json"), t);
  const lens = n.products.map(p => [...p.name].length).sort((a, b) => a - b);
  out[key] = { historical: join(dir, name, "menu.json"), historicalSha256: sha(text), sha256: sha(t), bytes: Buffer.byteLength(t),
    products: n.products.length, nameLength: lens.length ? { min: lens[0], median: lens[lens.length >> 1], max: lens.at(-1) } : null };
}
writeFileSync(join(HERE, "checksums.json"), JSON.stringify(out, null, 2) + "\n");
console.log(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.products])));
