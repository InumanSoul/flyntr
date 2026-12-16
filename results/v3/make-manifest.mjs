// Freezes results/v3/manifest.json before P4 confirmation: fixture hashes
// (re-hashed now and compared with the frozen checksums), every P4 arm,
// seeds, thresholds, exclusions and toolchain. Fails if a fixture changed.
// Usage: node results/v3/make-manifest.mjs [--frozen-at ISO]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fixturePath } from "../../browser/v3/arms.mjs";

const ROOT = new URL("../..", import.meta.url).pathname, V3 = join(ROOT, "results/v3");
const sha = p => createHash("sha256").update(readFileSync(p)).digest("hex");
const sums = { ...JSON.parse(readFileSync(join(ROOT, "fixtures/scale/checksums.json"), "utf8")), ...JSON.parse(readFileSync(join(ROOT, "fixtures/v3/checksums.json"), "utf8")) };
const groups = {
  desktop: ["variable/p4-desktop.json", "desktop", 20, 4301], narrow: ["variable/p4-narrow.json", "mobile-emulated", 20, 4302],
  holdout: ["variable/p4-holdout.json", "desktop", 10, 4303], "exact-desktop": ["exact/p4-exact-desktop.json", "desktop", 10, 4304],
  "exact-narrow": ["exact/p4-exact-narrow.json", "mobile-emulated", 10, 4305], hand: ["baseline/p4-hand.json", "desktop", 20, 4306],
};
const fixtures = {}, arms = {};
for (const [g, [m, profile, blocks, seed]] of Object.entries(groups)) {
  const j = JSON.parse(readFileSync(join(V3, m), "utf8"));
  arms[g] = { manifest: m, profile, confirmationBlocks: blocks, seed, presentation: j.presentation, arms: j.arms };
  for (const a of j.arms) {
    const p = fixturePath(a.fixture), h = sha(p);
    if (sums[a.fixture] && sums[a.fixture].sha256 !== h) throw new Error(`fixture ${a.fixture} changed: ${h} != ${sums[a.fixture].sha256}`);
    fixtures[a.fixture] = { path: p.slice(ROOT.length), sha256: h, products: JSON.parse(readFileSync(p, "utf8")).products.length };
  }
}
const ver = (c, a) => { try { return execFileSync(c, a, { encoding: "utf8" }).trim(); } catch { return null; } };
const bin = join(ROOT, "target/release/pedilac");
const manifest = {
  phase: "3.0/3.1", frozenAt: process.argv.includes("--frozen-at") ? process.argv[process.argv.indexOf("--frozen-at") + 1] : new Date().toISOString(),
  commit: ver("git", ["-C", ROOT, "rev-parse", "HEAD"]), pedilacSha256: existsSync(bin) ? sha(bin) : null,
  toolchain: { rustc: ver("rustc", ["--version"]), node: process.version, chrome: ver("/usr/bin/google-chrome", ["--version"]), exact: "caaaea2f2e946a72007f3dfe2644328131530b21" },
  machine: "Linux container VM, 4 cores, no GPU; not a phone",
  fixtures, groups: arms,
  sampling: { coldPerSample: "fresh browser, one renderer, --disable-features=SpareRendererForSitePerProcess", early: 2500, late: 25000, primary: "late (25 s), no forced GC before it", query: "Sopa",
    stages: { smoke: "1 block, late 3 s, seed 4000+g", pilot: "3 blocks, seed 4100+g", screen: "5 blocks, seed 4200+g", confirm: "20 blocks (holdout, exact: 10), seed 4300+g" },
    sessions: { perCell: 10, cycles: 100, seeds: { desktop: 5101, narrow: 5201 } }, retention: { checkpoints: [0, 10, 100, 1000], quietMs: 30000, sessions: 2 } },
  statistics: { bootstrap: "percentile, 95%, resampling whole blocks or sessions", draws: 10000, seed: 3301, savings: "1 - median(candidate increment) / median(control increment)",
    increment: "arm PSS minus its own zero-product shell in the same block", verdict: "pass if the interval is wholly on the passing side, fail if wholly on the other, else inconclusive", noiseFloorKiB: 2048 },
  gates: {
    layout: "parity pass and >= 20% incremental PSS saving vs A0 at both 200 and 1,000 (P2)",
    vMemory: ">= 40% lower incremental PSS vs A1 at 1,000 and 5,000 (desktop)", vElements: ">= 80% fewer elements vs A1 at 1,000 and 5,000",
    vStartupWin: ">= 25% faster first correct viewport vs A1 (only for a startup-win claim)",
    narrow: "no full fallback, blank windows, clipping, focus loss or cap violation; first viewport and search within UX guardrail vs A1 on long2000 and holdout-2000",
    smallMenu: "at 200 keep A1 unless V shows a confirmed material benefit",
    ux: "candidate - A1 <= max(10% of A1, 2 ms) at the upper 95% bound, for first viewport, controls ready, search/clear and interaction p95",
    payload: "< 10 KiB gzip executable JS for V including recovery code; data reported separately", peak: "unforced peak PSS <= A1 + 10%",
    reuse: "prefer Exact if EV matches Vr within the guardrails on the reduced workload",
  },
  exclusions: [
    "Flex and block cards: fail parity at 200% text and narrow widths (parity/), excluded from P2 and P4",
    "Exact arms: reduced workload only (list + search), inner root with a fixed px port (630 desktop, 591 narrow); Exact silently mounts every row otherwise",
    "Name collision: fixtures/scale/holdout-2000 (Phase 2) and fixtures/v3/holdout-2000 (seed 32) differ; every Phase 3 arm resolves fixtures/v3 first, so holdout-2000 here is the new seed-32 holdout",
    "Smoke numbers for V predate the end-of-list fix and are not used",
    "Real device: unavailable (device/rows.jsonl); emulation is never substituted",
    "Image stress: not run as a cold matrix; the v2 schema has no image field and adding one would change the v2 contract. Covered only by the V probe with a real delayed image",
  ],
};
writeFileSync(join(V3, "manifest.json"), JSON.stringify(manifest, null, 1) + "\n");
console.log(`manifest: ${Object.keys(fixtures).length} fixtures, ${Object.values(arms).reduce((s, g) => s + g.arms.length, 0)} arms`);
