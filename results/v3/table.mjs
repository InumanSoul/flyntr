// Markdown table for a screening/confirmation run: arms grouped by family
// (arm id minus its trailing fixture), one column group per fixture.
// Incremental PSS (late, 25 s) is against the family's own zero shell;
// "vs ref" is the paired saving of incremental PSS against --ref family.
// Usage: node results/v3/table.mjs <samples.jsonl> --ref L-grid-in [--profile desktop] [--draws 2000]
import { lines, index, measures, bootstrap, med } from "./stats.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const rows = lines(argv[0]);
const REF = opt("ref"), PROFILE = opt("profile", rows[0].profile), DRAWS = Number(opt("draws", 2000));
const ix = index(rows, PROFILE), { stat, inc, saving } = measures(ix);
const fam = a => a.replace(/-(holdout-|mixed-|edge-)?\d+$|-long\d+$/, "");
const fixOf = a => a.slice(fam(a).length + 1) || "-";
const fams = [...new Set([...ix.arms.keys()].filter(a => a !== "blank").map(fam))];
const fixtures = [...new Set([...ix.arms.keys()].filter(a => a !== "blank").map(fixOf))].sort((a, b) => (parseInt(a.match(/\d+/)) || 0) - (parseInt(b.match(/\d+/)) || 0));
const MiB = k => k == null ? "–" : (k / 1024).toFixed(1);
const pctf = x => x == null ? "–" : (x * 100).toFixed(0) + "%";
const ci = c => c ? `[${pctf(c[0])}, ${pctf(c[1])}]` : "";
const blankPss = stat(b => ix.get(b, "blank", "pssLateKiB"), ix.blocks);
console.log(`Profile ${PROFILE}, ${ix.blocks.length} blocks. Blank page PSS (25 s) ${MiB(blankPss)} MiB. MiB = KiB/1024.\n`);
console.log("| Family | Fixture | PSS 25 s MiB | Shell MiB | Incremental MiB | vs " + (REF || "ref") + " (inc. saving, 95% CI) | PSS 2.5 s MiB | First viewport ms | Elements | Failures |");
console.log("|---|---|---|---|---|---|---|---|---|---|");
for (const f of fams) for (const x of fixtures) {
  const arm = `${f}-${x}`;
  if (!ix.arms.has(arm)) continue;
  const n = ix.arms.get(arm).n;
  const shell = ix.shellOf(arm);
  const ref = REF && `${REF}-${x}`;
  let vs = "–";
  if (ref && ix.arms.has(ref) && ref !== arm && n > 0) {
    const s = saving(b => inc(b, arm), b => inc(b, ref));
    vs = `${pctf(s(ix.blocks))} ${ci(bootstrap(ix.blocks, s, { draws: DRAWS }))}`;
  }
  const fails = rows.filter(r => r.profile === PROFILE && r.arm === arm && /Correct$/.test(r.metric) && r.value === 0).length;
  console.log(`| ${f} | ${x} | ${MiB(stat(b => ix.get(b, arm, "pssLateKiB"), ix.blocks))} | ${MiB(shell && stat(b => ix.get(b, shell, "pssLateKiB"), ix.blocks))} | ${n ? MiB(stat(b => inc(b, arm), ix.blocks)) : "–"} | ${vs} | ${MiB(stat(b => ix.get(b, arm, "pssEarlyKiB"), ix.blocks))} | ${med(ix.blocks.map(b => ix.get(b, arm, "firstCorrectViewportMs")))?.toFixed(1) ?? "–"} | ${med(ix.blocks.map(b => ix.get(b, arm, "elements")))} | ${fails} |`);
}
