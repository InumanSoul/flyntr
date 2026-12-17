// Phase 3 sidecar: strict arm definitions -> built dist directories.
// Benchmark-only. Pedila arms go through `pedilac experiment` (outside the
// v2 schema); Exact arms through the pinned Exact CLI; `hand-fixed` is the
// handwritten C control. Unknown keys and incompatible combinations throw.
//
//   node browser/v3/arms.mjs --check <arms.json>   validate a manifest
//   node browser/v3/arms.mjs --build <arms.json>   build every arm, print records
//   node browser/v3/arms.mjs --build-measured <arms.json>   rebuild only V arms
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { appFor } from "../variants.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const BIN = process.env.PEDILAC || join(ROOT, "target/release/pedilac");
const EXACT = process.env.EXACT || "/home/user/ext/exact/target/debug/exact";

const ENUMS = {
  renderer: ["full", "fixed", "measured", "exact", "hand-fixed"],
  features: ["all", "list-search", "list"],
  card: ["grid", "flex", "block"],
  scrollRoot: ["inner", "document"],
  containment: ["none", "content"],
  exactMode: ["full", "virtualized"],
};
const REQ_KEYS = ["allItemsInHtml", "nativeFind", "completeListInAccessibilityTree"];
const KEYS = {
  pedila: { required: ["arm", "fixture", "renderer", "features", "card", "scrollRoot", "section", "containment"], optional: ["requirements", "limit", "debugHooks"] },
  exact: { required: ["arm", "fixture", "renderer", "features", "exactMode", "scrollRoot"], optional: ["portPx"] },
  "hand-fixed": { required: ["arm", "fixture", "renderer"], optional: [] },
};

export function fixturePath(name) {
  // Phase 4: "neutral/<set>" names the neutral-word copy (fixtures/neutral); historical names resolve as before.
  if (name.startsWith("neutral/") && /^neutral\/[A-Za-z0-9-]+$/.test(name)) {
    const p = join(ROOT, "fixtures", name, "menu.json");
    if (existsSync(p)) return p;
  }
  for (const d of ["fixtures/v3", "fixtures/scale", "fixtures/v4"]) {
    const p = join(ROOT, d, name, "menu.json");
    if (existsSync(p)) return p;
  }
  throw new Error(`unknown fixture ${name}`);
}

/** Throws on unknown keys, bad values and incompatible combinations. */
export function validateArm(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) throw new Error("arm must be an object");
  if (!ENUMS.renderer.includes(a.renderer)) throw new Error(`${a.arm}: renderer must be one of ${ENUMS.renderer}`);
  const kind = a.renderer === "exact" ? "exact" : a.renderer === "hand-fixed" ? "hand-fixed" : "pedila";
  const { required, optional } = KEYS[kind];
  for (const k of Object.keys(a)) if (!required.includes(k) && !optional.includes(k)) throw new Error(`${a.arm}: unknown key ${k} for renderer ${a.renderer}`);
  for (const k of required) if (!(k in a)) throw new Error(`${a.arm}: missing key ${k}`);
  if (typeof a.arm !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(a.arm)) throw new Error("arm id must be a slug");
  fixturePath(a.fixture);
  for (const [k, vals] of Object.entries(ENUMS)) if (k in a && k !== "renderer" && !vals.includes(a[k])) throw new Error(`${a.arm}: ${k} must be one of ${vals}`);
  if ("section" in a && typeof a.section !== "boolean") throw new Error(`${a.arm}: section must be boolean`);
  if (kind === "exact" && a.exactMode === "virtualized" && a.scrollRoot !== "inner") throw new Error(`${a.arm}: Exact caaaea2 refuses a virtualized list without a scrollport (web.input-invalid), so EV is inner-root only`);
  if (kind === "exact" && a.scrollRoot === "inner" && !(Number.isInteger(a.portPx) && a.portPx > 0)) throw new Error(`${a.arm}: an inner-root Exact arm needs portPx (fixed px scrollport)`);
  if (kind === "exact" && a.scrollRoot === "document" && "portPx" in a) throw new Error(`${a.arm}: portPx only with the inner root`);
  if (kind === "exact" && a.features === "all") throw new Error(`${a.arm}: Exact arms cover only the reduced workload (list, list-search)`);
  if (a.requirements !== undefined) {
    for (const k of Object.keys(a.requirements)) if (!REQ_KEYS.includes(k)) throw new Error(`${a.arm}: unknown requirement ${k}`);
    for (const k of REQ_KEYS) if (typeof a.requirements[k] !== "boolean") throw new Error(`${a.arm}: requirement ${k} must be boolean`);
    if (a.renderer !== "full" && REQ_KEYS.some(k => a.requirements[k])) throw new Error(`${a.arm}: a true document requirement disqualifies windowed renderers`);
  }
  if (a.containment === "content" && a.renderer !== "full") throw new Error(`${a.arm}: containment is a full-renderer ablation`);
  if (a.debugHooks && a.renderer !== "measured") throw new Error(`${a.arm}: debugHooks only with the measured renderer`);
  return kind;
}

const FEATURES = {
  all: { search: true, categories: true, cart: true, availability: true },
  "list-search": { search: true, categories: false, cart: false, availability: false },
  list: { search: false, categories: false, cart: false, availability: false },
};

/** Build one arm into tmp/v3/arms/<tag>/dist; returns { dist, record }. */
export function buildArm(a, { tag = a.arm, reuse = false } = {}) {
  const kind = validateArm(a);
  const dir = join(ROOT, "tmp/v3/arms", tag), dist = join(dir, "dist");
  if (reuse && existsSync(join(dir, "record.json"))) {
    // Reuse only a build of the identical definition; a changed arm is rebuilt.
    const record = JSON.parse(readFileSync(join(dir, "record.json"), "utf8"));
    if (JSON.stringify(record.arm) === JSON.stringify(a)) return { dist, record };
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const menuPath = join(dir, "menu.json");
  copyFileSync(fixturePath(a.fixture), menuPath);
  let record;
  if (kind === "pedila") {
    const strategy = a.renderer === "full" ? "full" : "windowed";
    const app = appFor(strategy, { features: FEATURES[a.features], limit: a.limit ?? 9 });
    if (a.requirements) app.rendering.requirements = a.requirements;
    writeFileSync(join(dir, "app.json"), JSON.stringify(app));
    const spec = { experimentVersion: 1, app: "app.json", card: a.card, scrollRoot: a.scrollRoot, section: a.section,
      containment: a.containment, renderer: a.renderer, ...(a.debugHooks ? { debugHooks: true } : {}) };
    writeFileSync(join(dir, "spec.json"), JSON.stringify(spec));
    record = JSON.parse(execFileSync(BIN, ["experiment", join(dir, "spec.json"), "--out", dist], { encoding: "utf8" }));
  } else if (kind === "hand-fixed") {
    execFileSync("node", [join(ROOT, "control/expand-windowed.mjs"), menuPath, dist]);
    record = { control: "handwritten windowed (Phase 2 control, fixed stride)" };
  } else {
    record = buildExact(a, dir, menuPath, dist);
  }
  record = { arm: a, ...record };
  writeFileSync(join(dir, "record.json"), JSON.stringify(record, null, 2) + "\n");
  return { dist, record };
}

// --------------------------------------------------------------- Exact
// Contract for the reduced workload. Card geometry mirrors the pedila
// plain card for one-line names: 80 px tall, text at the same offsets, the
// 36 px column reserve, a 1 px bottom border. Wrapped names grow taller
// than ours because min-height cannot be used (see above).
export function exactContract(a) {
  const search = a.features === "list-search";
  const virt = a.exactMode === "virtualized";
  // Exact windows only with a fixed px port (70vh, max-height or min-height
  // rows silently mount every row at caaaea2), so the port is the profile's
  // 70vh in px and cards get their 80 px from padding + gap, not min-height.
  const listAttrs = virt ? ` virtualized=true estimated-item-height=80 height=${a.portPx}` : a.scrollRoot === "inner" ? ` height=${a.portPx} overflow-y="auto"` : "";
  const rows = search ? "shown" : "items";
  return `type Item = {
  id: string,
  name: string,
  price: string,
}

data items: Item[] from "./items.json"

component App:
${search ? `  state query = ""
  derive needle = query.toLowerCase()
  derive shown = needle == "" ? items : items.filter(p => p.name.toLowerCase().includes(needle))
  action edit(value: string):
    query = value
` : ""}  view:
    main:
      h1("Pedila")
${search ? '      input value=query input=edit aria-label="Buscar" testId="q"\n' : ""}      ${virt ? "list" : "column"}${listAttrs} testId="list":
        for p in ${rows} key=p.id:
          column padding-top=13.75 padding-bottom=13.75 padding-left=16 padding-right=52 gap=11.5 border-style="solid" border-top-width=0 border-left-width=0 border-right-width=0 border-bottom-width=1 border-color="#e8def4" testId=\`p-\${p.id}\`:
            text p.name font-weight=700
            text p.price
`;
}

function buildExact(a, dir, menuPath, dist) {
  const app = join(dir, "exact-app");
  mkdirSync(app, { recursive: true });
  const m = JSON.parse(readFileSync(menuPath, "utf8"));
  const gs = n => "Gs. " + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  writeFileSync(join(app, "items.json"), JSON.stringify(m.products.map(p => ({ id: p.id, name: p.name, price: gs(p.price) }))));
  writeFileSync(join(app, "app.contract"), exactContract(a));
  const id = "com.example.pedila" + a.arm.toLowerCase().replace(/[^a-z0-9]/g, "");
  writeFileSync(join(app, "app.json"), JSON.stringify({ name: "Pedila " + a.arm, short_name: "Pedila", id, start_url: "/", display: "standalone",
    theme_color: "#ffffff", background_color: "#ffffff", app: { id, name: "Pedila " + a.arm },
    host: { ios: { minimumOS: "17.0", deviceFamily: ["iphone", "ipad"] }, macos: { minimumOS: "14.0", window: { width: 402, height: 700, minWidth: 320, minHeight: 420 } } },
    deploy: { store: { macos: "0", ios: "0" } } }, null, 2));
  const out = execFileSync(EXACT, ["--static-web", "build", app, "--out", dist, "--json"], { encoding: "utf8", maxBuffer: 1 << 26 });
  writeFileSync(join(dir, "exact-build.json"), out);
  return { exact: { commit: "caaaea2f2e946a72007f3dfe2644328131530b21", mode: a.exactMode, scrollRoot: a.scrollRoot } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [flag, file] = process.argv.slice(2);
  const arms = JSON.parse(readFileSync(file, "utf8")).arms;
  const seen = new Set();
  for (const a of arms) { if (seen.has(a.arm)) throw new Error(`duplicate arm ${a.arm}`); seen.add(a.arm); validateArm(a); }
  if (flag === "--build") for (const a of arms) console.log(JSON.stringify(buildArm(a).record));
  else if (flag === "--build-measured") for (const a of arms.filter(x => x.renderer === "measured")) console.log(JSON.stringify(buildArm(a).record));
  else console.log(`${arms.length} arms valid`);
}
