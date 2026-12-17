// Phase 4.5 implementation-effort metrics (static, from the tree). Counts
// non-blank, non-comment-only lines and bytes for each ownership area, the
// per-example spec size, and the hand-written control implementations.
// Usage: node results/v4/effort.mjs > results/v4/effort.json
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const loc = f => {
  const t = readFileSync(join(ROOT, f), "utf8");
  const code = t.split("\n").filter(l => { const s = l.trim(); return s && !s.startsWith("//") && !s.startsWith("///") && !s.startsWith("//!") && !s.startsWith("*") && !s.startsWith("/*"); });
  return { file: f, lines: code.length, bytes: Buffer.byteLength(t) };
};
const group = (name, files) => { const xs = files.filter(f => existsSync(join(ROOT, f))).map(loc); return { area: name, files: xs, lines: xs.reduce((s, x) => s + x.lines, 0), bytes: xs.reduce((s, x) => s + x.bytes, 0) }; };
const areas = [
  group("compiler (v3 input, validation, IR, emission)", ["src/compiler/mod.rs", "src/compiler/ir.rs", "src/compiler/out.rs", "src/compiler/runtime.rs"]),
  group("collection core (shared JS)", ["src/runtime/collection.js"]),
  group("measured runtime (shared JS)", ["src/experiment/measured-core.js", "src/runtime/measured.js"]),
  group("transport adapter (shared JS)", ["src/runtime/transport.js"]),
  group("catalog view adapter", ["src/compiler/cards.rs", "src/runtime/view-cards.js", "src/runtime/view-cards-images.js"]),
  group("inventory view adapter", ["src/compiler/table.rs", "src/runtime/view-table.js"]),
  group("documentation site", ["src/compiler/site.rs", "src/runtime/site-search.js"]),
  group("debug hooks", ["src/runtime/hooks.js", "src/runtime/hooks-table.js"]),
  group("control: vanilla inventory", ["benchmarks/inventory/vanilla/app.js"]),
  group("control: React + TanStack inventory", ["benchmarks/inventory/react/src/main.jsx", "benchmarks/inventory/react/build.mjs"]),
  group("example spec: catalog", ["examples/catalog/app.json"]),
  group("example spec: inventory", ["examples/inventory/app.json"]),
  group("example spec: documentation", ["examples/documentation/app.json"]),
];
console.log(JSON.stringify({ method: "non-blank lines excluding comment-only lines; bytes are raw file bytes", areas }, null, 1));
