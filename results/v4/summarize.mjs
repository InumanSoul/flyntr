// Per-cell summary tables from raw samples. Medians over blocks with 95%
// bootstrap intervals (2,000 draws, seed 3301), incremental PSS against the
// arm's own zero shell, and a SHA-256 of every raw file. Missing values are
// printed as "n/a" and stored as null, never as zero.
// Usage: node results/v4/summarize.mjs [--stage confirm]
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { lines, summarize } from "./stats.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const STAGE = argv.includes("--stage") ? argv[argv.indexOf("--stage") + 1] : "confirm";
const DIR = join(HERE, STAGE);
const COLD = ["firstCorrectViewportMs", "domContentLoadedMs", "lcpMs", "searchTaskMs", "clearTaskMs", "sortTaskMs", "scrollMidTaskMs", "scrollEndTaskMs", "editMs",
  "searchBlankPx", "scrollEndBlankPx", "elements", "domNodes", "liveRows", "transferBytes", "pssLateKiB", "pssAnonLateKiB", "heapUnforcedLateBytes", "heapPostGcBytes"];
const CYC = ["cycleMs", "pssLateKiB", "pssAfterGcKiB", "heapPostGcBytes", "heapUnforcedLateBytes", "domNodes", "jsListeners"];
const fmt = v => v == null ? "n/a" : Math.abs(v.median) >= 1000 ? Math.round(v.median).toString() : v.median.toFixed(1);
const ci = v => v?.ci95 ? ` [${v.ci95.map(x => Math.abs(x) >= 1000 ? Math.round(x) : x.toFixed(1)).join(", ")}]` : "";

if (!existsSync(DIR)) { console.error(`no ${STAGE} results`); process.exit(2); }
const sums = [];
for (const cell of readdirSync(DIR).sort()) {
  const f = join(DIR, cell, "samples.jsonl");
  if (!existsSync(f)) continue;
  const raw = readFileSync(f), rows = lines(f);
  const metricsPresent = new Set(rows.map(r => r.metric));
  const want = (cell.endsWith("-cycles") ? CYC : COLD).filter(m => metricsPresent.has(m));
  const profiles = [...new Set(rows.map(r => r.profile))];
  const out = { stage: STAGE, cell, sha256: createHash("sha256").update(raw).digest("hex"), samples: rows.length, profiles: {} };
  const md = [`# ${STAGE} / ${cell}`, "", `Raw: samples.jsonl (${rows.length} rows, sha256 ${out.sha256}). Medians over blocks (sessions for cycles), 95% bootstrap interval in brackets. inc = arm PSS minus its own zero shell in the same block. n/a = not measured, never zero.`, ""];
  for (const p of profiles) {
    const s = summarize(rows, p, want);
    out.profiles[p] = s;
    const cols = [...want, "inc_pssLateKiB"];
    md.push(`## ${p}`, "", `| arm | blocks | ${cols.join(" | ")} |`, `|---|---|${cols.map(() => "---").join("|")}|`);
    for (const [arm, o] of Object.entries(s)) md.push(`| ${arm} | ${o.blocks} | ${cols.map(c => fmt(o[c]) + ci(o[c])).join(" | ")} |`);
    md.push("");
  }
  writeFileSync(join(DIR, cell, "summary.json"), JSON.stringify(out, null, 1) + "\n");
  writeFileSync(join(DIR, cell, "summary.md"), md.join("\n"));
  writeFileSync(join(DIR, cell, "samples.jsonl.sha256"), `${out.sha256}  samples.jsonl\n`);
  sums.push(`${out.sha256}  ${cell}/samples.jsonl`);
  console.log(`${cell}: ${rows.length} rows, ${Object.keys(out.profiles).join(",")}`);
}
writeFileSync(join(DIR, "SHA256SUMS"), sums.join("\n") + "\n");
