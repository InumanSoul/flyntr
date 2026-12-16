// Machine-readable manifest of results/v2: every file with bytes + sha256,
// the commit, toolchain versions and fixture hashes.
// Usage: node results/v2/make-manifest.mjs > results/v2/manifest.json
import { readdirSync, statSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../..");
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8" }).trim(); } catch { return null; } };
const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(HERE).filter(p => !p.endsWith("manifest.json")).sort().map(p => {
  const b = readFileSync(p);
  return { path: relative(HERE, p), bytes: b.length, sha256: createHash("sha256").update(b).digest("hex") };
});
const fixtures = JSON.parse(readFileSync(join(ROOT, "fixtures/scale/checksums.json"), "utf8"));
console.log(JSON.stringify({
  generator: "results/v2/make-manifest.mjs",
  commit: sh("git", ["rev-parse", "HEAD"]),
  dirty: (sh("git", ["status", "--porcelain"]) || "").split("\n").filter(Boolean).length,
  toolchain: { rustc: sh("rustc", ["--version"]), cargo: sh("cargo", ["--version"]), node: process.version },
  chrome: sh("/usr/bin/google-chrome", ["--version"]),
  fixtures: Object.fromEntries(Object.entries(fixtures).map(([k, v]) => [k, { products: v.products, sha256: v.sha256, bytes: v.bytes }])),
  exact: { commit: "caaaea2f2e946a72007f3dfe2644328131530b21", toolchain: "rustc 1.100.1", build: "debug (opt-level 0)" },
  files,
}, null, 1));
