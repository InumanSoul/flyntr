// Build helper shared by M2/M3 tests and benchmarks.
// variant(impl, strategy, menuName, opts) -> absolute dist directory.
//   impl: "generated" (pedilac) | "handwritten" (control/ expanders)
//   strategy: full | deferred | windowed | packed
//   menuName: a fixtures/scale/<name> directory, or { menu } inline JSON.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = process.env.PEDILAC || join(ROOT, "target/release/pedilac");
const APP = JSON.parse(readFileSync(join(ROOT, "fixtures/v2/app.json"), "utf8"));
const PERMISSIVE = { allItemsInHtml: false, nativeFind: false, completeListInAccessibilityTree: false };

export function appFor(strategy, { features, limit = 9, title } = {}) {
  const app = structuredClone(APP);
  app.rendering.strategy = strategy;
  app.rendering.requirements = strategy === "full" || strategy === "deferred" ? APP.rendering.requirements : PERMISSIVE;
  app.rendering.budgets = {};
  if (features) {
    app.view.features = features;
    if (features.cart) app.view.maxPerItem = limit; else delete app.view.maxPerItem;
  } else app.view.maxPerItem = limit;
  if (title) app.title = title;
  return app;
}

export function variant(impl, strategy, menuName, opts = {}) {
  const tag = opts.tag || `${impl}-${strategy}-${typeof menuName === "string" ? menuName : "inline"}`;
  const dir = join(ROOT, "tmp/variants", tag);
  const dist = join(dir, "dist");
  if (opts.reuse && existsSync(join(dist, "index.html"))) return dist;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const menuPath = join(dir, "menu.json");
  if (typeof menuName === "string") copyFileSync(join(ROOT, "fixtures/scale", menuName, "menu.json"), menuPath);
  else writeFileSync(menuPath, JSON.stringify(menuName.menu));
  const app = appFor(strategy, opts);
  writeFileSync(join(dir, "app.json"), JSON.stringify(app));
  if (impl === "generated") {
    execFileSync(BIN, ["build", join(dir, "app.json"), "--out", dist]);
  } else if (strategy === "full") {
    execFileSync("node", [join(ROOT, "control/expand-v2.mjs"), join(dir, "app.json"), dist]);
  } else if (strategy === "windowed") {
    execFileSync("node", [join(ROOT, "control/expand-windowed.mjs"), menuPath, dist]);
  } else throw new Error(`no handwritten ${strategy}`);
  return dist;
}

export function explain(tag) {
  return JSON.parse(execFileSync(BIN, ["explain", join(ROOT, "tmp/variants", tag, "app.json")]));
}
