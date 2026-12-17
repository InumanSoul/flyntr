// Phase 4.5 freeze: copy the confirmation manifests, rebuild every arm from
// a clean state, and record sha256 of the manifests, the harness, the
// runtime sources, the compiler binary and every built file. run.sh refuses
// to confirm if any of these change afterwards.
//   node results/v4/freeze.mjs
import { mkdirSync, copyFileSync, writeFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { buildArm, ROOT } from "../../benchmarks/arms.mjs";

const HERE = dirname(fileURLToPath(import.meta.url)), F = join(HERE, "frozen");
mkdirSync(F, { recursive: true });
const sha = p => createHash("sha256").update(readFileSync(p)).digest("hex");
const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = [];
for (const m of ["catalog-desktop", "catalog-narrow", "inventory-desktop"]) {
  copyFileSync(join(HERE, "manifests", m + ".json"), join(F, m + ".json"));
  files.push(join(F, m + ".json"));
  for (const a of JSON.parse(readFileSync(join(F, m + ".json"), "utf8")).arms) {
    const { dist } = buildArm(a, { force: true });
    files.push(...walk(dist));
  }
}
for (const f of ["benchmarks/bench.mjs", "benchmarks/server.mjs", "benchmarks/arms.mjs", "benchmarks/inventory/oracle.mjs",
  "benchmarks/inventory/vanilla/app.js", "benchmarks/inventory/react/dist/app.js", "benchmarks/inventory/shared/app.css",
  "browser/v3/arms.mjs", "target/release/flyntr", "results/v4/run.sh"]) files.push(join(ROOT, f));
for (const d of ["src/runtime", "src/experiment"]) files.push(...walk(join(ROOT, d)));
const lines = files.map(p => `${sha(p)}  ${relative(F, p)}`);
writeFileSync(join(F, "manifest.sha256"), lines.join("\n") + "\n");
const git = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT }).toString().trim();
const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT }).toString().trim().split("\n").filter(Boolean).length;
writeFileSync(join(F, "freeze.json"), JSON.stringify({ date: new Date().toISOString(), commit: git, uncommittedPaths: dirty, files: lines.length,
  note: "Confirmation inputs. Arms were rebuilt with force; run.sh STAGE=confirm verifies every hash first." }, null, 1) + "\n");
console.log(`frozen ${lines.length} files at ${git}${dirty ? ` (+${dirty} uncommitted paths)` : ""}`);
