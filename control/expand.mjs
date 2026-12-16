// Handwritten-control fixture expander (independent of the Rust compiler).
// Reads a snapshot and writes static HTML in the same shape as
// reference/index.html, plus the handwritten reference CSS and JS unchanged.
// Usage: node control/expand.mjs <menu.json> <out-dir>
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [menuPath, out] = process.argv.slice(2);
if (!menuPath || !out) { console.error("usage: expand.mjs <menu.json> <out-dir>"); process.exit(2); }
const { categories, products } = JSON.parse(readFileSync(menuPath, "utf8"));
const title = "Pedila · Cocina del barrio";   // handwritten page: fixed title, limit 9 lives in app.js
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = s => esc(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const gs = n => "Gs. " + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const options = [["", "Todas"], ...categories.map(c => [c.id, c.label])]
  .map(([v, l]) => `<option value="${attr(v)}">${esc(l)}</option>`).join("");
const row = p => p.available
  ? `<li data-group="${attr(p.category)}" data-unit="${p.price}"><h2>${esc(p.name)}</h2><p>${gs(p.price)}</p><button disabled data-step="-1" aria-label="Quitar ${attr(p.name)}">−</button> <span>0</span> <button data-step="1" aria-label="Agregar ${attr(p.name)}">+</button></li>`
  : `<li data-group="${attr(p.category)}"><h2>${esc(p.name)}</h2><p>${gs(p.price)}</p>Agotado</li>`;
const html = `<!doctype html>
<html lang="es-PY"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="app.css"><script defer src="app.js"></script>
<main><h1>${esc(title)}</h1>
<label>Buscar <input type="search" id="q"></label>
<label>Categoría <select id="group">${options}</select></label>
<p id="summary" role="status">Carrito · 0 · Gs. 0</p>
<p id="empty" role="status" hidden>Sin resultados</p>
<ul id="rows">
${products.map(row).join("\n")}
</ul></main></html>
`;
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "index.html"), html);
copyFileSync(join(here, "../reference/app.css"), join(out, "app.css"));
copyFileSync(join(here, "app.js"), join(out, "app.js"));
