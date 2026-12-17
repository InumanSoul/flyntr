// Parity of the Flyntr catalog (F) with frozen V: index.html and app.css must
// be byte-identical (only app.js differs); sizes of every script.
// Usage (after freeze): node results/v4/parity.mjs > results/v4/parity.json
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { gzipSync, constants } from "node:zlib";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const d = a => join(ROOT, "tmp/v4/arms", a, "dist");
const sha = b => createHash("sha256").update(b).digest("hex");
const out = [];
for (const [f, v] of [["F-0", "V-0"], ["F-1000", "V-1000"], ["F-holdout-2000-long", "V-holdout-2000-long"]]) {
  if (!existsSync(d(f)) || !existsSync(d(v))) { out.push({ pair: [f, v], status: "unavailable", reason: "build missing" }); continue; }
  const row = { pair: [f, v] };
  for (const n of ["index.html", "app.css"]) row[n] = sha(readFileSync(join(d(f), n))) === sha(readFileSync(join(d(v), n))) ? "identical" : "differs";
  for (const [k, a] of [["flyntr", f], ["frozenV", v]]) { const b = readFileSync(join(d(a), "app.js")); row[k + "AppJs"] = { bytes: b.length, gzipBytes: gzipSync(b, { level: constants.Z_BEST_COMPRESSION }).length, sha256: sha(b) }; }
  row.status = row["index.html"] === "identical" && row["app.css"] === "identical" ? "pass" : "fail";
  out.push(row);
}
for (const n of ["items-1000", "items-10000", "holdout-7500"]) {
  const r = {};
  for (const k of ["F", "vanilla", "react"]) { const p = join(d(`inv-${k}-${n}`), "app.js"); if (existsSync(p)) { const b = readFileSync(p); const h = readFileSync(join(d(`inv-${k}-${n}`), "index.html")); r[k] = { appJsBytes: b.length, appJsGzip: gzipSync(b, { level: 9 }).length, htmlBytes: h.length, htmlGzip: gzipSync(h, { level: 9 }).length }; } }
  out.push({ inventory: n, sizes: r });
}
console.log(JSON.stringify(out, null, 1));
