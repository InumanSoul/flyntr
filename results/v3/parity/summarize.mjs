// Summarize every parity run into parity/README.md.
import { readdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const D = new URL(".", import.meta.url).pathname;
const out = ["# Layout parity (P1)", "", "Reference: A0 (grid card, inner 70vh root). Widths 320/390/768/1280, text 100% and 200% (`Page.setFontSizes`), states top/middle/end/cart/filter. A cell passes when common cards exist, card-relative edges drift ≤ 1 px, no name changes line count, the candidate adds no defect the reference lacks, and no new horizontal overflow. Pixel differences per card are reported but are not part of the pass rule; the noise floor (reference vs a second reference load) was 0 px in every cell. Passing candidates still differ in pixels on most cards, with identical card geometry; the likely cause is a different sub-pixel vertical offset between an inner scroller and the document (antialiasing), which was not verified card by card. Treat that as an unexplained visual difference, not as proof of identity.", "",
  "| Candidate | Fixture | Cells passed | Max edge drift px | Cells with line changes | Candidate-only defects | Cards with pixel diffs (of compared) | Max diff pixels in a card | Keyboard focus same | AX listitems ref/cand |", "|---|---|---|---|---|---|---|---|---|---|"];
for (const d of readdirSync(D).sort()) {
  const f = join(D, d, "parity.json");
  if (!existsSync(f)) continue;
  const p = JSON.parse(readFileSync(f, "utf8"));
  const cells = p.cells.filter(c => c.applicable !== false);
  const pass = cells.filter(c => c.pass).length;
  const drift = Math.max(0, ...cells.map(c => c.maxEdgeDriftPx ?? 0));
  const lines = cells.filter(c => c.lineChanges > 0).length;
  const cod = cells.reduce((s, c) => s + (c.candOnlyDefects?.length || 0), 0);
  const px = cells.flatMap(c => c.pixelDiffs || []);
  const kb = p.keyboard ? (Array.isArray(p.keyboard) ? p.keyboard : [p.keyboard]).every(k => k.focusSame !== false) : null;
  const axs = Array.isArray(p.ax) ? p.ax : p.ax ? [p.ax] : [];
  const ax = axs.length ? `${axs.map(a => a.ref.axListItemsProxy).join(",")} / ${axs.map(a => a.cand.axListItemsProxy).join(",")}` : "–";
  const name = d.replace(/-(edge-48|holdout-2000-long|0)$/, ""), fx = d.slice(name.length + 1);
  out.push(`| ${name} | ${fx} | ${pass}/${cells.length} | ${drift} | ${lines} | ${cod} | ${px.filter(x => x.diffPixels > 0).length} of ${px.length} | ${Math.max(0, ...px.map(x => x.diffPixels || 0))} | ${kb === null ? "–" : kb ? "yes" : "no"} | ${ax} |`);
}
out.push("", "Fixture 0 is the empty state (one rule: the empty message and toolbar rects match). Only grid/document (with or without containment) passes every cell; it was carried to P2 and did not meet the memory gate, so A1 = A0 and no layout change is recommended.");
writeFileSync(join(D, "README.md"), out.join("\n") + "\n");
console.log(out.join("\n"));
