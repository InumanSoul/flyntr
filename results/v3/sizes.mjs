// Payload sizes for every built P4 arm: raw and gzip -9 bytes, split into
// executable JS (external + inline <script> without a data type), inert data
// (<script type="application/json">), CSS and markup. Exact inlines its rows
// in its JS, so its code cost is read at n = 0 (the *-0 arm).
// Usage: node results/v3/sizes.mjs > results/v3/raw/sizes.json
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
const ROOT = new URL("../..", import.meta.url).pathname;
const gz = s => gzipSync(Buffer.from(s), { level: 9 }).length;
const out = {};
const arms = new Set();
for (const f of readdirSync(join(ROOT, "results/v3"), { recursive: true })) if (/p4-.*\.json$/.test(f) && !f.endsWith(".build.jsonl")) {
  try { for (const a of JSON.parse(readFileSync(join(ROOT, "results/v3", f), "utf8")).arms) arms.add(a.arm); } catch {}
}
for (const arm of [...arms].sort()) {
  const d = join(ROOT, "tmp/v3/arms", arm, "dist");
  if (!existsSync(d)) { out[arm] = { status: "unavailable", reason: "not built" }; continue; }
  const html = readFileSync(join(d, "index.html"), "utf8");
  let js = "", data = "", css = "";
  const markup = html.replace(/<script([^>]*)>([\s\S]*?)<\/script>/g, (m, attrs, body) => { if (/application\/json/.test(attrs)) data += body; else js += body; return ""; })
    .replace(/<style[^>]*>([\s\S]*?)<\/style>/g, (m, body) => { css += body; return ""; });
  for (const f of readdirSync(d)) {
    if (f.endsWith(".js")) js += readFileSync(join(d, f), "utf8");
    if (f.endsWith(".css")) css += readFileSync(join(d, f), "utf8");
  }
  const row = s => ({ bytes: Buffer.byteLength(s), gzipBytes: s ? gz(s) : 0 });
  out[arm] = { js: row(js), data: row(data), css: row(css), markup: row(markup),
    totalTransferGzipBytes: readdirSync(d).filter(f => !f.startsWith(".") && f !== "404.html" && statSync(join(d, f)).isFile()).reduce((s, f) => s + gz(readFileSync(join(d, f))), 0) };
}
console.log(JSON.stringify({ note: "gzip level 9 per part; parts gzipped separately, so they do not sum to transfer", arms: out }, null, 1));
