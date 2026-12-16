// "Simple conditional expander" for contract v2 strategy=full (M1 comparison).
// Plain Node, no validation beyond JSON.parse, one if-branch per feature.
// Usage: node control/expand-v2.mjs <app.json> <out-dir>
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
const [appPath, out] = process.argv.slice(2);
const app = JSON.parse(readFileSync(appPath, "utf8"));
const { categories, products } = JSON.parse(readFileSync(join(dirname(appPath), "menu.json"), "utf8"));
const { search, categories: cats, cart, availability } = app.view.features;
const limit = app.view.maxPerItem;
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = s => esc(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const gs = n => "Gs. " + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const js = search || cats || cart;

let h = `<!doctype html>\n<html lang="es-PY"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${esc(app.title)}</title>\n<link rel="stylesheet" href="app.css">${js ? '<script defer src="app.js"></script>' : ""}\n<main><h1>${esc(app.title)}</h1>\n`;
if (search) h += `<label>Buscar <input type="search" id="q"></label>\n`;
if (cats) h += `<label>Categoría <select id="group"><option value="">Todas</option>${categories.map(c => `<option value="${attr(c.id)}">${esc(c.label)}</option>`).join("")}</select></label>\n`;
if (cart) h += `<p id="summary" role="status">Carrito · 0 · Gs. 0</p>\n`;
if (search || cats || !products.length) h += `<p id="empty" role="status"${products.length ? " hidden" : ""}>Sin resultados</p>\n`;
h += `<section id="list" aria-label="Productos" tabindex="0"><ul id="rows">\n`;
for (const p of products) {
  const buy = cart && p.available;
  h += `<li${cats ? ` data-group="${attr(p.category)}"` : ""}${buy ? ` data-unit="${p.price}"` : ""}><h2>${esc(p.name)}</h2><p>${gs(p.price)}</p>`;
  if (buy) h += `<button disabled data-step="-1" aria-label="Quitar ${attr(p.name)}">−</button> <span>0</span> <button data-step="1" aria-label="Agregar ${attr(p.name)}">+</button>`;
  else if (availability && !p.available) h += `<em>Agotado</em>`;
  h += `</li>\n`;
}
h += `</ul></section></main></html>\n`;

let css = `[hidden]{display:none!important}
body{font:1rem system-ui;color:#291641;background:#faf8ff;margin:5vw}
main{max-width:60rem;margin:auto}
#list{height:70vh;overflow:auto;border:1px solid #e8def4;border-radius:1rem;background:white}
ul{list-style:none;margin:0;padding:0}
li{box-sizing:border-box;min-height:5rem;padding:.5rem 1rem;border-bottom:1px solid #e8def4;display:grid;grid-template-columns:1fr auto auto auto;align-items:center;column-gap:.75rem}
h2{font-size:1rem;margin:0}
h2,li p{grid-column:1}
li p{margin:0}
li em{grid-column:2/5;grid-row:1/3}
`;
if (search || cats) css += `label{display:inline-block;margin:.3rem}\n${[search && "input", cats && "select"].filter(Boolean).join(",")}{font:inherit;padding:.65rem;border:1px solid #8568a3;border-radius:.6rem}\n`;
if (cart) css += `button{font:inherit;padding:.4rem;border:1px solid #8568a3;border-radius:.6rem;min-width:44px;min-height:44px;background:#5926af;color:white}
button:disabled{background:#eee;color:#59545f}
li button,li span{grid-row:1/3}
li [data-step="-1"]{grid-column:2}
li span{grid-column:3;min-width:1.5em;text-align:center}
li [data-step="1"]{grid-column:4}
`;

let j = `"use strict";\n`;
if (cart) j += `const LIMIT = ${limit}, N = ${products.length};\nconst CART = "Carrito · ", PREFIX = "Gs. ";\n`;
j += `const $ = id => document.getElementById(id);\n`;
j += `const ${["list = $(\"rows\")", search && "q = $(\"q\")", cats && "group = $(\"group\")", (search || cats) && "empty = $(\"empty\")", cart && "summary = $(\"summary\")"].filter(Boolean).join(", ")};\nconst rows = list.children;\n`;
if (cart) j += `const qty = new Uint8Array(N);\nlet count = 0, total = 0;\n`;
if (search) j += `const norm = s => s.trim().toLowerCase().normalize("NFD").replace(/[\\u0300-\\u036f]/g, "");\n`;
if (cart) j += `const money = n => PREFIX + String(n).replace(/\\B(?=(\\d{3})+(?!\\d))/g, ".");\n`;
if (search || cats) {
  j += `function filter() {\n${search ? "  const query = norm(q.value);\n" : ""}${cats ? "  const g = group.value;\n" : ""}  let matches = 0;\n  for (const row of rows) {\n    const show = ${[cats && "(!g || g === row.dataset.group)", search && "(!query || norm(row.firstElementChild.textContent).includes(query))"].filter(Boolean).join("\n      && ")};\n    if (row.hidden === show) row.hidden = !show;\n    if (show) matches++;\n  }\n  empty.hidden = matches !== 0;\n}\n`;
}
if (cart) j += `function adjust(event) {
  const button = event.target.closest("button[data-step]");
  if (!button || button.disabled) return;
  const row = button.parentElement, step = Number(button.dataset.step);
  const i = Array.prototype.indexOf.call(rows, row);
  if (i < 0 || !row.hasAttribute("data-unit")) return;
  const next = qty[i] + step;
  if (next < 0 || next > LIMIT) return;
  qty[i] = next;
  count += step;
  total += step * Number(row.dataset.unit);
  row.querySelector("span").textContent = String(next);
  row.querySelector('[data-step="-1"]').disabled = next === 0;
  row.querySelector('[data-step="1"]').disabled = next === LIMIT;
  summary.textContent = CART + count + " · " + money(total);
}
`;
if (search) j += `q.addEventListener("input", filter);\n`;
if (cats) j += `group.addEventListener("change", filter);\n`;
if (cart) j += `list.addEventListener("click", adjust);\n`;
if (search || cats) j += `filter();\n`;

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "index.html"), h);
writeFileSync(join(out, "app.css"), css);
if (js) writeFileSync(join(out, "app.js"), j); else rmSync(join(out, "app.js"), { force: true });
