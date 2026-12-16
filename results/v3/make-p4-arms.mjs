// Generates the P4 arm manifests from the frozen A1 presentation.
//   node results/v3/make-p4-arms.mjs [--card grid] [--root inner] [--section true]
// Writes results/v3/{variable,exact,baseline}/p4-*.json. Re-running with the
// same arguments produces identical files.
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const P = { card: opt("card", "grid"), scrollRoot: opt("root", "inner"), section: opt("section", "true") === "true", containment: "none" };

const short = f => f === "holdout-2000-long" ? "long2000" : f;
const ped = (arm, fixture, renderer, features = "all", extra = {}) => ({ arm: `${arm}-${short(fixture)}`, fixture, renderer, features, ...P, ...extra });
const a0 = (arm, fixture, renderer) => ({ arm: `${arm}-${short(fixture)}`, fixture, renderer, features: "all", card: "grid", scrollRoot: "inner", section: true, containment: "none" });
const exact = (arm, fixture, exactMode, portPx) => ({ arm: `${arm}-${short(fixture)}`, fixture, renderer: "exact", features: "list-search", exactMode, scrollRoot: "inner", portPx });

function write(dir, name, note, arms) {
  mkdirSync(join(HERE, dir), { recursive: true });
  const ids = new Set();
  for (const a of arms) { if (ids.has(a.arm)) throw new Error(`duplicate ${a.arm}`); ids.add(a.arm); }
  writeFileSync(join(HERE, dir, name), JSON.stringify({ note, presentation: P, arms }, null, 1) + "\n");
  console.log(`${dir}/${name}: ${arms.length} arms`);
}

// Decision cells, desktop: A1 vs V vs C1 (C on the A1 presentation).
write("variable", "p4-desktop.json", "P4 decision, desktop 1280x800. A1 = frozen layout, V = measured on A1, C1 = fixed-stride windowed on A1.",
  ["0", "200", "1000", "5000", "mixed-1000"].flatMap(f => [ped("A1", f, "full"), ped("V", f, "measured"), ...(f === "200" || f === "mixed-1000" ? [] : [ped("C1", f, "fixed")])]));

// Decision cells, 390x844 emulated: the historical failure and its holdouts. C0 is the Phase 2 renderer as shipped.
write("variable", "p4-narrow.json", "P4 narrow, 390x844 DPR3 4x CPU emulated (not a device). long2000 = fixtures/scale/holdout-2000-long, the Phase 2 failure; holdout-2000 = new seed 32; mixed-2000 = 1-5 line cards.",
  ["0", "holdout-2000-long", "holdout-2000", "mixed-2000"].flatMap(f => [ped("A1", f, "full"), ped("V", f, "measured"), a0("C0", f, "fixed")]));

// Fresh holdouts, desktop.
write("variable", "p4-holdout.json", "P4 holdouts, desktop. holdout-500 seed 31, holdout-2000 seed 32; hashes frozen in fixtures/v3/checksums.json.",
  ["holdout-500", "holdout-2000"].flatMap(f => [ped("A1", f, "full"), ped("V", f, "measured")]));

// Shared reduced workload (list + search): E0/EV vs A1r/Vr.
write("exact", "p4-exact-desktop.json", "Reduced workload, desktop. Exact caaaea2 with a fixed 630 px port (70vh of the 1280x900 viewport). Pedila arms use the same 70vh inner root.",
  ["0", "1000", "5000"].flatMap(f => [exact("E0", f, "full", 630), exact("EV", f, "virtualized", 630), ped("A1r", f, "full", "list-search"), ped("Vr", f, "measured", "list-search")]));
write("exact", "p4-exact-narrow.json", "Reduced workload, 390x844 emulated. Exact port 591 px = 70vh of 844.",
  ["0", "holdout-2000-long"].flatMap(f => [exact("EVn", f, "virtualized", 591), ped("A1rn", f, "full", "list-search"), ped("Vrn", f, "measured", "list-search")]));

// 5,000 handwritten vs compiled fixed-stride repeat (Phase 2 claim).
write("baseline", "p4-hand.json", "Repeat of the Phase 2 5,000-row handwritten (H) vs compiled C comparison, same harness as every P4 cell.",
  ["0", "5000"].flatMap(f => [{ arm: `H-${f}`, fixture: f, renderer: "hand-fixed" }, a0("C0", f, "fixed")]));
