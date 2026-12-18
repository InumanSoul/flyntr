// Builds results/v4/manifest.json: environment, cells, arms, seeds, gate
// rules and an index of every raw file with its sha256 and line count.
//   node results/v4/make-manifest.mjs
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, "../..");
const sh = (c, a) => { try { return execFileSync(c, a, { cwd: ROOT }).toString().trim(); } catch { return null; } };
const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const raw = walk(HERE).filter(p => /\.(jsonl)$/.test(p)).sort().map(p => {
  const b = readFileSync(p);
  return { path: relative(HERE, p), sha256: createHash("sha256").update(b).digest("hex"), lines: b.toString().split("\n").filter(Boolean).length };
});
const arms = Object.fromEntries(["catalog-desktop", "catalog-narrow", "inventory-desktop", "stress-50k", "images", "readiness", "readiness-narrow", "dcl"]
  .map(m => [m, JSON.parse(readFileSync(join(HERE, "manifests", m + ".json"), "utf8"))]));
const frozen = JSON.parse(readFileSync(join(HERE, "frozen/freeze.json"), "utf8"));
const manifest = {
  phase: "4", project: "Flyntr (package id pedilac)",
  environment: { cpus: 4, os: "Linux VM, headless", rust: sh("rustc", ["--version"]), node: process.version,
    chrome: sh("/usr/bin/google-chrome", ["--version"]), playwright: "1.63", device: null, deviceReason: "no physical device was available or authorized; all narrow cells are Chrome mobile emulation" },
  frozen: { commit: frozen.commit, date: frozen.date, files: frozen.files, hashes: "frozen/manifest.sha256" },
  stages: {
    baseline: { harness: "browser/v3/bench-v3.mjs (frozen Phase 3)", blocks: 5, seeds: { desktop: 5001, narrow: 5002 } },
    pilot: { blocks: 3, seeds: [6101, 6102, 6103], note: "pre-D28 builds" },
    screen: { blocks: 5, seeds: [6201, 6202, 6203] },
    confirm: { blocks: 20, seeds: [6301, 6302, 6303], cycles: { sessions: 10, cycles: 100, seeds: [6311, 6312, 6313] },
      interruptions: ["VM restart at ~00:43 UTC 2026-12-18 during inventory cycles session 6; resumed (frozen hashes re-verified, finished cells skipped, the interrupted session had written nothing)"] },
    stress: { blocks: 5, sessions: 3, seeds: [6401, 6411] },
  },
  fixtures: { catalog: "fixtures/neutral (checksums.json)", inventory: "examples/inventory/data (seeds 7001-7004, holdout 7105; checksums.json)" },
  gates: { time: "candidate - reference <= max(10% of reference, 2 ms) over the 95% bootstrap interval of the paired median difference",
    memory: "incremental PSS (arm minus its own zero shell, same block) ratio <= 1.10 over the interval", bootstrap: { draws: 10000, seed: 3301, unit: "block" },
    verdicts: "pass = whole interval inside, fail = whole interval outside, otherwise inconclusive; missing data = unavailable",
    file: "gates.json", recompute: "node results/v4/gates.mjs" },
  arms, raw,
};
writeFileSync(join(HERE, "manifest.json"), JSON.stringify(manifest, null, 1) + "\n");
console.log(`manifest: ${raw.length} raw files`);
