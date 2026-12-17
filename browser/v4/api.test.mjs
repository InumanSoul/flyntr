// Phase 4.3 local API mode: deterministic race and failure tests. The mock
// (benchmarks/api/mock.mjs) runs in this process; its scheduler holds,
// delays, drops or corrupts specific responses so every interleaving below
// is exact, not timing-dependent.
//   node --test --test-concurrency=1 browser/v4/api.test.mjs
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serve } from "../../benchmarks/server.mjs";
import { buildArm, inventoryData } from "../../benchmarks/arms.mjs";
import { createMock } from "../../benchmarks/api/mock.mjs";
import { launch, PAGE_LIB } from "./lib.mjs";

const data = JSON.parse(readFileSync(inventoryData("items-200"), "utf8"));
const mock = createMock(data);
let srv, browser;
before(async () => {
  const dist = buildArm({ arm: "t-api-200", kind: "inventory-flyntr", data: "items-200", transport: "api", debugHooks: true }).dist;
  srv = await serve({ a: dist }, { apis: { a: mock } });
  browser = await launch();
});
after(async () => { await browser?.close(); await srv?.close(); });
beforeEach(() => mock.reset());

async function open({ wait = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await page.goto(`${srv.base}/a/`);
  await page.evaluate(PAGE_LIB);
  if (wait) await page.waitForFunction(() => document.documentElement.dataset.load === "ready");
  return { page, ctx, errors };
}
const dump = page => page.evaluate(() => window.__inv.dump());
const sorted = () => [...data.items].sort((a, b) => a.sku < b.sku ? -1 : 1);
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 8000 });
const g3 = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
async function edit(page, id, label, text) {
  const pos = (await dump(page)).vis.indexOf(id);
  await page.evaluate(([i, p]) => __T.reveal(i, p), [id, pos]);
  const row = page.locator(`#rows > tr[data-key="${id}"]`);
  await row.locator(`button.ed[aria-label^="${label} "]`).click();
  const inp = row.locator("input.ed-in");
  await inp.fill(text);
  await inp.press("Enter");
}
const cell = (page, id, label) => page.locator(`#rows > tr[data-key="${id}"] button.ed[aria-label^="${label} "]`).textContent();
const kinds = () => mock.timeline().map(x => x.kind + (x.id ? " " + x.id : "") + " " + x.status);

test("loading, ready, empty and failure-with-retry states; last good data kept", async () => {
  mock.schedule([{ kind: "GET list", action: "hold", tag: "first" }]);
  const { page, ctx, errors } = await open({ wait: false });
  await until(page, () => document.documentElement.dataset.load === "loading");
  assert.equal(await page.textContent("#state"), "Cargando…");
  mock.release("first");
  await until(page, () => document.documentElement.dataset.load === "ready");
  assert.equal((await dump(page)).vis.length, 200);
  mock.schedule([{ kind: "GET list", action: "malformed" }]);
  await page.click("#refresh");
  await until(page, () => document.documentElement.dataset.load === "failure");
  assert.match(await page.textContent("#state"), /Datos desactualizados/);
  assert.equal((await dump(page)).vis.length, 200, "last good data kept");
  mock.schedule([{ kind: "GET list", action: "http", status: 500 }]);
  await page.click("text=Reintentar");
  await until(page, () => document.documentElement.dataset.load === "failure");
  await page.click("text=Reintentar");
  await until(page, () => document.documentElement.dataset.load === "ready");
  assert.equal(await page.isVisible("text=Reintentar"), false);
  for (const it of data.items) mock.remove(it.id);
  await page.click("#refresh");
  await until(page, () => document.documentElement.dataset.load === "empty");
  assert.equal((await dump(page)).vis.length, 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("slow old read after fast new read: the newer snapshot wins", async () => {
  const { page, ctx, errors } = await open();
  const id = sorted()[0].id;
  mock.schedule([{ kind: "GET list", action: "hold", tag: "old" }]);
  await page.click("#refresh"); // read A (held, still returns the old store when released)
  await until(page, () => document.documentElement.dataset.load === "refreshing");
  mock.mutate(id, { onHand: 4321 });
  await page.click("#refresh"); // read B, supersedes A
  await until(page, () => document.documentElement.dataset.load === "ready");
  assert.equal(await cell(page, id, "Existencias"), "4.321");
  mock.release("old");
  await page.waitForTimeout(150);
  assert.equal(await cell(page, id, "Existencias"), "4.321", "old read must not overwrite");
  const st = await page.evaluate(() => window.__inv.stats());
  assert.equal(errors.length, 0);
  assert.ok(st, "stats available");
  await ctx.close();
});

test("refresh during PATCH keeps the optimistic value, then the server value", async () => {
  const { page, ctx, errors } = await open();
  const it = sorted()[1];
  mock.schedule([{ kind: "PATCH item", action: "hold", tag: "w" }]);
  await edit(page, it.id, "Existencias", String(it.reserved + 11));
  assert.equal(await cell(page, it.id, "Existencias"), g3(it.reserved + 11), "optimistic");
  const optimisticTotals = (await dump(page)).totals;
  await page.click("#refresh");
  await until(page, () => document.documentElement.dataset.load === "ready");
  assert.equal(await cell(page, it.id, "Existencias"), g3(it.reserved + 11), "refresh must not undo a pending write");
  assert.equal((await dump(page)).totals, optimisticTotals, "totals applied once");
  mock.release("w");
  await until(page, id => window.__inv.dump().revisions[id] === 2, it.id);
  assert.equal(await cell(page, it.id, "Existencias"), g3(it.reserved + 11));
  assert.equal(mock.item(it.id).onHand, it.reserved + 11);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("rejected edit after a newer server update keeps the input and needs an explicit retry", async () => {
  const { page, ctx, errors } = await open();
  const it = sorted()[2];
  mock.mutate(it.id, { unitPrice: 77000 }); // revision 2, client still has 1
  await edit(page, it.id, "Precio unitario", "5000");
  await until(page, id => window.__inv.dump().draft?.id === id && /Otro cambio/.test(window.__inv.dump().draft.err), it.id);
  const d = await dump(page);
  assert.equal(d.draft.text, "5000", "user input preserved");
  assert.match(d.draft.err, /77\.000/, "shows the current server value");
  assert.equal(d.revisions[it.id], 2, "server data shown");
  assert.equal(mock.item(it.id).unitPrice, 77000, "no blind second write");
  // Explicit retry against the latest revision.
  const inp = page.locator(`#rows > tr[data-key="${it.id}"] input.ed-in`);
  await inp.press("Enter");
  await until(page, id => window.__inv.dump().revisions[id] === 3, it.id);
  assert.equal(mock.item(it.id).unitPrice, 5000);
  assert.equal(mock.timeline().filter(x => x.kind === "PATCH item").length, 2);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("two simultaneous writes to distinct IDs settle independently", async () => {
  const { page, ctx, errors } = await open();
  const [a, b] = [sorted()[3], sorted()[4]];
  mock.schedule([{ kind: "PATCH item", id: a.id, action: "hold", tag: "a" }, { kind: "PATCH item", id: b.id, action: "hold", tag: "b" }]);
  await edit(page, a.id, "Precio unitario", "1111");
  await edit(page, b.id, "Precio unitario", "2222");
  mock.release("b");
  await until(page, id => window.__inv.dump().revisions[id] === 2, b.id);
  mock.release("a");
  await until(page, id => window.__inv.dump().revisions[id] === 2, a.id);
  assert.equal(mock.item(a.id).unitPrice, 1111);
  assert.equal(mock.item(b.id).unitPrice, 2222);
  const value = [...data.items].reduce((s, x) => s + x.onHand * (x.id === a.id ? 1111 : x.id === b.id ? 2222 : x.unitPrice), 0);
  assert.match((await dump(page)).totals, new RegExp("Gs\\. " + g3(value).replace(/\./g, "\\.")));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("lost acknowledgement: committed write is confirmed by a re-read, never re-sent", async () => {
  const { page, ctx, errors } = await open();
  const it = sorted()[5];
  mock.schedule([{ kind: "PATCH item", action: "drop" }]);
  await edit(page, it.id, "Precio unitario", "3333");
  await until(page, id => window.__inv.dump().revisions[id] === 2, it.id);
  assert.equal(await cell(page, it.id, "Precio unitario"), "Gs. 3.333");
  const k = kinds();
  assert.equal(k.filter(x => x.startsWith("PATCH")).length, 1, "one PATCH only: " + k.join(", "));
  assert.ok(k.some(x => x.startsWith("GET item " + it.id)), "re-read before deciding");
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("connection reset after commit: a browser re-send is absorbed by expectedRevision, no false conflict", async (t) => {
  const { page, ctx, errors } = await open();
  const it = sorted()[8];
  mock.schedule([{ kind: "PATCH item", action: "reset" }]);
  await edit(page, it.id, "Precio unitario", "3434");
  await until(page, id => window.__inv.dump().revisions[id] === 2, it.id);
  await page.waitForTimeout(100);
  assert.equal(await cell(page, it.id, "Precio unitario"), "Gs. 3.434");
  assert.equal(mock.item(it.id).revision, 2, "applied once");
  const d = await dump(page);
  assert.equal(d.draft, null, "no conflict editor");
  const k = kinds();
  t.diagnostic("network timeline: " + k.join(", "));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("timeout without commit rolls back only that mutation", async () => {
  const { page, ctx, errors } = await open();
  const [it, other] = [sorted()[6], sorted()[7]];
  mock.schedule([{ kind: "PATCH item", id: it.id, action: "never" }]);
  await edit(page, it.id, "Precio unitario", "4444");
  await edit(page, other.id, "Precio unitario", "5555");
  await until(page, id => window.__inv.dump().revisions[id] === 2, other.id);
  await page.waitForFunction(([id, v]) => document.querySelector(`#rows > tr[data-key="${id}"] button.ed[aria-label^="Precio unitario "]`)?.textContent === v, [it.id, "Gs. " + g3(it.unitPrice)], { timeout: 9000 });
  assert.equal(mock.item(it.id).unitPrice, it.unitPrice);
  assert.equal(await cell(page, other.id, "Precio unitario"), "Gs. 5.555", "the other write is untouched");
  assert.equal(kinds().filter(x => x.startsWith("PATCH item " + it.id)).length, 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("definite failures (500, 422) roll back; deletion while editing does not resurrect", async () => {
  const { page, ctx, errors } = await open();
  const [a, b, c] = [sorted()[8], sorted()[9], sorted()[10]];
  mock.schedule([{ kind: "PATCH item", id: a.id, action: "http", status: 500 }]);
  await edit(page, a.id, "Precio unitario", "6666");
  await page.waitForFunction(([id, v]) => document.querySelector(`#rows > tr[data-key="${id}"] button.ed[aria-label^="Precio unitario "]`)?.textContent === v, [a.id, "Gs. " + g3(a.unitPrice)]);
  // 422: the server raised `reserved` after the client loaded.
  mock.mutate(b.id, { reserved: b.onHand + 50, onHand: b.onHand + 50 });
  await page.click("#refresh");
  await until(page, () => document.documentElement.dataset.load === "ready");
  mock.mutate(b.id, { reserved: b.onHand + 60, onHand: b.onHand + 60 });
  await edit(page, b.id, "Existencias", String(b.onHand + 55));
  await until(page, ([id, v]) => document.querySelector(`#rows > tr[data-key="${id}"] button.ed[aria-label^="Existencias "]`)?.textContent === v, [b.id, g3(b.onHand + 50)]);
  // Delete while editing, then an older snapshot arrives late.
  mock.schedule([{ kind: "GET list", action: "hold", tag: "late" }]);
  await page.click("#refresh");
  const pos = (await dump(page)).vis.indexOf(c.id);
  await page.evaluate(([i, p]) => __T.reveal(i, p), [c.id, pos]);
  await page.locator(`#rows > tr[data-key="${c.id}"] button.ed`).first().click();
  mock.remove(c.id);
  await page.click("#refresh");
  await until(page, id => !window.__inv.dump().vis.includes(id), c.id);
  assert.equal((await dump(page)).draft, null, "editor closed for a deleted record");
  mock.release("late");
  await page.waitForTimeout(150);
  assert.ok(!(await dump(page)).vis.includes(c.id), "no silent resurrection");
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("unmount during refresh aborts cleanly", async () => {
  const { page, ctx, errors } = await open();
  mock.schedule([{ kind: "GET list", action: "hold", tag: "x" }]);
  await page.click("#refresh");
  await until(page, () => document.documentElement.dataset.load === "refreshing");
  await page.goto("about:blank");
  mock.release("x");
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(errors, []);
  await ctx.close();
});
