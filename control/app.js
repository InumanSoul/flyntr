"use strict";
const byId = id => document.getElementById(id);
const q = byId("q"), group = byId("group"), list = byId("rows");
const rows = list.children, qty = new Uint8Array(rows.length);
let count = 0, total = 0;
const normalize = s => s.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");
function filter() {
  const query = normalize(q.value);
  let matches = 0;
  for (const row of rows) {
    const show = (!group.value || group.value === row.dataset.group)
      && (!query || normalize(row.firstElementChild.textContent).includes(query));
    if (row.hidden === show) row.hidden = !show;
    if (show) matches++;
  }
  byId("empty").hidden = matches !== 0;
}
q.addEventListener("input", filter);
group.addEventListener("change", filter);
list.addEventListener("click", event => {
  const button = event.target.closest("button[data-step]");
  if (!button || button.disabled) return;
  const row = button.parentElement, step = Number(button.dataset.step);
  const i = Array.prototype.indexOf.call(rows,row);
  const next = qty[i] + step;
  if (i < 0 || next < 0 || next > 9 || !row.hasAttribute("data-unit")) return;
  qty[i] = next;
  count += step;
  total += step * Number(row.dataset.unit);
  row.querySelector("span").textContent = String(next);
  row.querySelector('[data-step="-1"]').disabled = next === 0;
  row.querySelector('[data-step="1"]').disabled = next === 9;
  byId("summary").textContent = "Carrito · " + count + " · Gs. " + String(total).replace(/\B(?=(\d{3})+(?!\d))/g,".");
});
filter();
