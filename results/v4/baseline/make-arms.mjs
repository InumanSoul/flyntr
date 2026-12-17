// Phase 4.0 baseline reproduction manifests (Phase 3 arm definitions, unchanged
// semantics). A1 = full DOM, V = frozen measured renderer (src/experiment),
// C0 = historical fixed-stride windowing (regression control only).
//   node results/v4/baseline/make-arms.mjs  -> results/v4/baseline/{desktop,narrow}.json
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
const P = { card: "grid", scrollRoot: "inner", section: true, containment: "none" };
const short = f => f === "holdout-2000-long" ? "long2000" : f;
const arm = (a, f, renderer) => ({ arm: `${a}-${short(f)}`, fixture: f, renderer, features: "all", ...P });
const write = (name, note, arms) => { writeFileSync(join(HERE, name), JSON.stringify({ note, presentation: P, arms }, null, 1) + "\n"); console.log(name, arms.length); };
write("desktop.json", "4.0 baseline repro, desktop 1280x900 DPR1. Same definitions as results/v3/variable/p4-desktop.json (A1, V) plus C0.",
  ["0", "200", "1000", "5000"].flatMap(f => [arm("A1", f, "full"), arm("V", f, "measured"), ...(f === "200" ? [] : [arm("C0", f, "fixed")])]));
write("narrow.json", "4.0 baseline repro, 390x844 DPR3 4x CPU emulation (not a device). long2000 = the Phase 2 failure; mixed-2000-s41 = fresh mixed fixture.",
  ["0", "holdout-2000-long", "mixed-2000-s41"].flatMap(f => [arm("A1", f, "full"), arm("V", f, "measured"), arm("C0", f, "fixed")]));
