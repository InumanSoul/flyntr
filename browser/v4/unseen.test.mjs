// Phase 4.1 third, unseen configuration change. Written and run only after
// the implementation was frozen for confirmation (results/v4/frozen); no
// compiler or runtime change is allowed to make it pass. The change, decided
// before any run: "reserved" becomes sortable, the default sort becomes
// available descending, selection is turned off, and the totals label is
// renamed. Checked: it builds, the fragments are the frozen ones, the initial
// order and a new sort match the independent oracle, edits keep totals right.
//   node --test --test-concurrency=1 browser/v4/unseen.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { serve } from "../../benchmarks/server.mjs";
import { ROOT, inventoryData } from "../../benchmarks/arms.mjs";
import { Oracle } from "../../benchmarks/inventory/oracle.mjs";
import { launch, PAGE_LIB } from "./lib.mjs";

const DIR = join(ROOT, "tmp/v4/unseen"), DATA = "items-1000";
const data = JSON.parse(readFileSync(inventoryData(DATA), "utf8"));
let srv, browser, base;
const frags = d => JSON.parse(readFileSync(join(d, "fragments.json"), "utf8")).fragments.map(f => [f.name, f.sha256]);
before(async () => {
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(join(DIR, "src/data"), { recursive: true });
  const app = JSON.parse(readFileSync(join(ROOT, "examples/inventory/app.json"), "utf8"));
  app.data.file = "data/" + DATA + ".json";
  app.collection.sortable = [...app.collection.sortable, "reserved"];
  app.collection.sort = [{ field: "available", direction: "desc" }];
  app.view.selection = false;
  app.view.totals = app.view.totals.map(t => ({ ...t, label: "Valor total en depósitos" }));
  delete app.budgets;
  writeFileSync(join(DIR, "src/app.json"), JSON.stringify(app, null, 1));
  copyFileSync(inventoryData(DATA), join(DIR, "src/data", DATA + ".json"));
  execFileSync(join(ROOT, "target/release/flyntr"), ["build", join(DIR, "src/app.json"), "--out", join(DIR, "dist")]);
  base = join(DIR, "base");
  execFileSync(join(ROOT, "target/release/flyntr"), ["build", join(ROOT, "examples/inventory/app.json"), "--out", base]);
  srv = await serve({ u: join(DIR, "dist") });
  browser = await launch();
});
after(async () => { await browser?.close(); await srv?.close(); });

test("unseen change: same frozen fragments, oracle order, new sort, no selection, totals", async () => {
  assert.deepEqual(frags(join(DIR, "dist")), frags(base), "spec-only: the runtime fragments are unchanged");
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await page.goto(`${srv.base}/u/`);
  await page.waitForFunction(() => document.querySelector("#rows > tr[data-key]"));
  await page.evaluate(PAGE_LIB);
  const o = new Oracle(data, { sort: [{ field: "available", dir: -1 }] });
  const visible = () => page.evaluate(() => __T.rows().map(t => [Number(t.getAttribute("aria-rowindex")) - 2, t.dataset.key]).filter(([p]) => p >= 0));
  const check = async label => { const v = o.vis(); for (const [p, k] of await visible()) assert.equal(k, v[p], `${label}: row ${p}`); };
  await check("initial order (available desc)");
  assert.equal(await page.locator("#all").count(), 0, "no select-all");
  assert.equal(await page.locator("#rows input[type=checkbox]").count(), 0, "no row checkboxes");
  await page.locator("#grid thead button", { hasText: /^Reservado$/ }).click();
  o.apply({ op: "sort", field: "reserved" });
  await page.evaluate(() => __T.frames(3));
  await check("sorted by reserved asc");
  const totals = await page.textContent("#totals");
  assert.match(totals, /Valor total en depósitos/);
  const value = String(o.totals(o.vis()).value ?? o.grand()).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  assert.ok(totals.includes("Gs. " + value), `totals ${totals} vs ${value}`);
  assert.deepEqual(errors, []);
});
