// Flyntr docs search (separate build variant, search: true). Progressive:
// the form is hidden without script; the index is fetched on first use.
"use strict";
(() => {
  const me = document.currentScript, root = me.dataset.root || "";
  const form = document.querySelector("form[role=search]"), input = document.getElementById("sq");
  const box = document.getElementById("results"), hits = document.getElementById("hits");
  let index = null, loading = null;
  const fold = s => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const load = () => loading ||= fetch(root + "search-index.json").then(r => r.json()).then(d => { index = d.map(p => ({ ...p, f: fold(p.t + " " + p.x) })); });
  function show() {
    const q = fold(input.value.trim());
    box.hidden = !q;
    hits.replaceChildren();
    if (!q || !index) return;
    for (const p of index) {
      if (!p.f.includes(q)) continue;
      const h = p.h.find(([, t]) => fold(t).includes(q));
      const li = document.createElement("li"), a = document.createElement("a");
      a.href = root + p.u + (h ? "#" + h[0] : "");
      a.textContent = p.t + (h ? " › " + h[1] : "");
      li.append(a); hits.append(li);
    }
    if (!hits.children.length) { const li = document.createElement("li"); li.textContent = "No results"; hits.append(li); }
  }
  form.hidden = false;
  form.addEventListener("submit", e => e.preventDefault());
  input.addEventListener("focus", load, { once: true });
  input.addEventListener("input", () => load().then(show));
})();
