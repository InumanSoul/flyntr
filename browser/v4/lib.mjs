// Shared helpers for Phase 4 browser tests and harnesses.
import { chromium } from "playwright";
export const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
export const launch = (args = []) => chromium.launch({ executablePath: CHROME, args: ["--disable-features=SpareRendererForSitePerProcess", ...args] });
export const LABEL = { sku: "SKU", name: "Nombre", onHand: "Existencias", available: "Disponible", unitPrice: "Precio unitario", value: "Valor", reserved: "Reservado" };
export const FILTER_ID = { category: "#f0", warehouse: "#f1" };
// In-page helpers (implementation-neutral: ids, data-key, aria-rowindex).
export const PAGE_LIB = () => {
  window.__T = {
    frames: (n = 2) => new Promise(r => { const f = k => k ? requestAnimationFrame(() => f(k - 1)) : r(); f(n); }),
    rows: () => [...document.querySelectorAll("#rows > tr[data-key]")],
    // Scroll until the row with `id` (at visible position `pos`) is mounted and centered.
    reveal: async (id, pos) => {
      const list = document.getElementById("list");
      for (let k = 0; k < 40; k++) {
        const tr = document.querySelector(`#rows > tr[data-key="${CSS.escape(id)}"]`);
        if (tr) {
          const lr = list.getBoundingClientRect(), r = tr.getBoundingClientRect(), head = document.querySelector("#grid thead").offsetHeight;
          if (r.top < lr.top + head || r.bottom > lr.bottom) { list.scrollTop += r.top - (lr.top + head + (lr.height - head) / 2); await __T.frames(2); continue; }
          return true;
        }
        const idx = __T.rows().map(t => Number(t.getAttribute("aria-rowindex")) - 2).filter(x => x >= 0);
        if (!idx.length) { list.scrollTop = 0; await __T.frames(2); continue; }
        const lo = Math.min(...idx), hi = Math.max(...idx), n = Number(document.getElementById("grid").getAttribute("aria-rowcount")) - 1;
        const per = list.scrollHeight / Math.max(1, n);
        if (pos < lo) list.scrollTop -= Math.max(per * (lo - pos), 40); else if (pos > hi) list.scrollTop += Math.max(per * (pos - hi), 40);
        await __T.frames(2);
      }
      return false;
    },
    // Mounted rows agree with the visible order; no duplicates; spacers sane.
    audit: (vis) => {
      const bad = [], seen = new Set();
      for (const tr of __T.rows()) {
        const id = tr.dataset.key, p = Number(tr.getAttribute("aria-rowindex")) - 2;
        if (seen.has(id)) bad.push({ dup: id });
        seen.add(id);
        if (vis && vis[p] !== id) bad.push({ id, p, want: vis[p] });
      }
      return { bad, live: seen.size };
    },
  };
};
