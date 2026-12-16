// Feature matrix: compiler v2 (full) vs simple conditional expander, 16 combos x {3, 200} items.
// Usage: node results/v2/feature-matrix/run.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, constants } from "node:zlib";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const BIN = join(ROOT, "target/release/pedilac");
const APP = JSON.parse(readFileSync(join(ROOT, "fixtures/v2/app.json"), "utf8"));
const out = [];
const gz = b => gzipSync(b, { level: constants.Z_BEST_COMPRESSION }).length;
for (const [size, menuPath] of [[3, "menu.json"], [200, "bench/menu.json"]]) {
  for (let b = 0; b < 16; b++) {
    const f = { search: !!(b & 1), categories: !!(b & 2), cart: !!(b & 4), availability: !!(b & 8) };
    const app = structuredClone(APP);
    app.view.features = f;
    if (f.cart) app.view.maxPerItem = 9; else delete app.view.maxPerItem;
    if (!(f.search || f.categories || f.cart)) app.rendering.budgets.maxJsGzipBytes = 0;
    const dir = join(ROOT, "tmp/matrix", `${size}-${b}`);
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "app.json"), JSON.stringify(app));
    copyFileSync(join(ROOT, menuPath), join(dir, "menu.json"));
    execFileSync(BIN, ["build", join(dir, "app.json"), "--out", join(dir, "gen")]);
    execFileSync("node", [join(ROOT, "control/expand-v2.mjs"), join(dir, "app.json"), join(dir, "exp")]);
    const ex = JSON.parse(execFileSync(BIN, ["explain", join(dir, "app.json")]));
    const ir = JSON.parse(execFileSync(BIN, ["ir", join(dir, "app.json")]));
    const files = {}; let identical = true;
    for (const n of ["index.html", "app.css", "app.js"]) {
      const g = existsSync(join(dir, "gen", n)) ? readFileSync(join(dir, "gen", n)) : null;
      const e = existsSync(join(dir, "exp", n)) ? readFileSync(join(dir, "exp", n)) : null;
      files[n] = { compiler: g && { raw: g.length, gzip9: gz(g) }, expander: e && { raw: e.length, gzip9: gz(e) }, identical: (g === null && e === null) || (g && e && g.equals(e)) || false };
      identical &&= files[n].identical;
    }
    out.push({ products: size, combo: b, features: f, slots: ir.slots.map(s => s[0]), events: ir.events.length, listeners: ir.events.length,
      fragments: ir.fragments, styles: ir.styles, outputs: ir.outputs, elements: ex.facts.initialDocumentElements,
      jsGzipPinned: ex.facts.js.gzip, totalGzipPinned: ex.facts.total.gzip, removed: ex.removed.length, files, expanderByteIdentical: identical });
  }
}
writeFileSync(join(ROOT, "results/v2/feature-matrix/matrix.json"), JSON.stringify(out, null, 2) + "\n");
for (const r of out) console.log(r.products, r.combo, JSON.stringify(r.features).replace(/"|true|false/g, m => m === "true" ? "1" : m === "false" ? "0" : ""), "elements", r.elements, "jsGz", r.jsGzipPinned, "totGz", r.totalGzipPinned, "listeners", r.listeners, "expander identical", r.expanderByteIdentical);
