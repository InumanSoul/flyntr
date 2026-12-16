// HTML for the handwritten windowed control: copies the shared shell/CSS
// contract from the matched full-list expander output and swaps the list body
// for a baked cold window plus the inert payload (same format as pedilac C).
// Usage: node control/expand-windowed.mjs <menu.json> <out-dir>
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const [menuPath, out] = process.argv.slice(2);
const { categories, products } = JSON.parse(readFileSync(menuPath, "utf8"));
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = s => esc(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const gs = n => "Gs. " + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const COLD = Math.min(products.length, Math.ceil(756 / 80) + 4), S = 80;
const cardHtml = (p, i) => `<li aria-posinset="${i + 1}" aria-setsize="${products.length}" data-key="${attr(p.id)}"><h2>${esc(p.name)}</h2><p>${gs(p.price)}</p>` +
  (p.available ? `<button disabled data-step="-1" aria-label="Quitar ${attr(p.name)}">−</button> <span>0</span> <button data-step="1" aria-label="Agregar ${attr(p.name)}">+</button>` : `<em>Agotado</em>`) + `</li>\n`;
const payload = JSON.stringify(products.map(p => [p.id, p.name, gs(p.price), p.category, p.available ? p.price : null, p.available ? 0 : 1])).replace(/</g, "\\u003c");
const html = `<!doctype html>
<html lang="es-PY"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pedila · Cocina del barrio</title>
<link rel="stylesheet" href="app.css"><script defer src="app.js"></script>
<main><h1>Pedila · Cocina del barrio</h1>
<label>Buscar <input type="search" id="q"></label>
<label>Categoría <select id="group"><option value="">Todas</option>${categories.map(c => `<option value="${attr(c.id)}">${esc(c.label)}</option>`).join("")}</select></label>
<p id="summary" role="status">Carrito · 0 · Gs. 0</p>
<p id="empty" role="status"${products.length ? " hidden" : ""}>Sin resultados</p>
<p id="count" class="sr" role="status"></p>
<section id="list" aria-label="Productos" tabindex="0"><ul id="rows" style="padding-bottom:${(products.length - COLD) * S}px">
${products.slice(0, COLD).map(cardHtml).join("")}</ul></section>
<script type="application/json" id="data">${payload}</script></main></html>
`;
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "index.html"), html);
writeFileSync(join(out, "app.css"), readFileSync(join(here, "windowed/app.css")));
copyFileSync(join(here, "windowed/app.js"), join(out, "app.js"));
