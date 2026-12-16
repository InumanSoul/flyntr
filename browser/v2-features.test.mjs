// M1 browser gate: all 16 v2 feature combinations (strategy full), plus
// edge cases. Each combination is compiled fresh by pedilac.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { serve } from "./server.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "target/debug/pedilac");
const SCRATCH = join(ROOT, "tmp/browser-v2");
const APP = JSON.parse(readFileSync(join(ROOT, "fixtures/v2/app.json"), "utf8"));
const MENU = JSON.parse(readFileSync(join(ROOT, "menu.json"), "utf8"));

export function specFor({ search, categories, cart, availability }, extra = {}) {
  const app = structuredClone(APP);
  app.view.features = { search, categories, cart, availability };
  if (cart) app.view.maxPerItem = extra.limit ?? 9; else delete app.view.maxPerItem;
  if (!(search || categories || cart)) app.rendering.budgets.maxJsGzipBytes = 0;
  if (extra.title) app.title = extra.title;
  return app;
}

function compile(tag, app, menu) {
  const dir = join(SCRATCH, tag);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.json"), JSON.stringify(app));
  writeFileSync(join(dir, "menu.json"), JSON.stringify(menu));
  execFileSync(BIN, ["build", join(dir, "app.json"), "--out", join(dir, "dist")]);
  const explain = JSON.parse(execFileSync(BIN, ["explain", join(dir, "app.json")]));
  return { dist: join(dir, "dist"), explain };
}

const combos = [...Array(16).keys()].map(b => ({
  bits: b, search: !!(b & 1), categories: !!(b & 2), cart: !!(b & 4), availability: !!(b & 8),
}));
const builds = {};
for (const c of combos) builds["c" + c.bits] = compile("c" + c.bits, specFor(c), MENU);
const all = { search: true, categories: true, cart: true, availability: true };
const extra = {
  limit1: compile("limit1", specFor(all, { limit: 1 }), MENU),
  limit99: compile("limit99", specFor(all, { limit: 99 }), MENU),
  empty: compile("empty", specFor(all), { categories: [], products: [] }),
  one: compile("one", specFor(all), { categories: MENU.categories, products: [MENU.products[0]] }),
  free: compile("free", specFor(all), { ...MENU, products: [...MENU.products, { id: "agua", name: "Agua", category: "drink", price: 0, available: true }] }),
  reversed: compile("reversed", specFor(all, { title: 'Otra & "cocina"' }), { ...MENU, products: [...MENU.products].reverse() }),
  evil: compile("evil", specFor(all), { ...MENU, products: [{ id: "x", name: `<img src=x onerror="window.__pwned=1"> & 'q' </li><script>window.__pwned=2</script>`, category: "food", price: 1000, available: true }, ...MENU.products] }),
};

let browser, srv;
before(async () => {
  const dirs = Object.fromEntries([...Object.entries(builds), ...Object.entries(extra)].map(([k, v]) => [k, v.dist]));
  srv = await serve(dirs);
  browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--disable-component-update", "--disable-background-networking"] });
});
after(async () => { await browser?.close(); await srv?.close(); });

async function open(name, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts });
  const page = await ctx.newPage();
  const requests = [], errors = [];
  page.on("request", r => requests.push(new URL(r.url()).pathname));
  page.on("pageerror", e => errors.push(String(e)));
  await page.goto(`${srv.base}/${name}/`, { waitUntil: "load" });
  return { ctx, page, requests, errors };
}
const visible = page => page.$$eval("#rows > li", ls => ls.filter(l => l.checkVisibility()).map(l => l.querySelector("h2").textContent));
const summary = page => page.locator("#summary").textContent();
const add = (page, n) => page.getByRole("button", { name: `Agregar ${n}`, exact: true }).click();
const remove = (page, n) => page.getByRole("button", { name: `Quitar ${n}`, exact: true }).click();

describe("16 feature combinations", () => {
  for (const c of combos) {
    const name = "c" + c.bits;
    const label = Object.entries(c).filter(([k, v]) => k !== "bits" && v).map(([k]) => k).join("+") || "static";
    test(`${name} ${label}`, async () => {
      const { ctx, page, requests, errors } = await open(name);
      const cdp = await ctx.newCDPSession(page);
      const counters = await cdp.send("Memory.getDOMCounters");
      const expectedListeners = (c.search ? 1 : 0) + (c.categories ? 1 : 0) + (c.cart ? 1 : 0);
      assert.equal(counters.jsEventListeners, expectedListeners, "listeners");
      const elements = await page.evaluate(() => document.getElementsByTagName("*").length);
      assert.equal(elements, builds[name].explain.facts.initialDocumentElements, "element count matches explain");
      const scripted = c.search || c.categories || c.cart;
      const want = [`/${name}/`, `/${name}/app.css`, ...(scripted ? [`/${name}/app.js`] : [])];
      assert.deepEqual(requests.filter(p => p !== "/favicon.ico").sort(), want.sort(), "requests");
      assert.equal(existsSync(join(builds[name].dist, "app.js")), scripted);
      assert.equal(await page.locator("script, [onclick], [onerror], [oninput]").count(), scripted ? 1 : 0);
      assert.deepEqual(await visible(page), ["Lomito árabe", "Sopa paraguaya", "Jugo de piña"]);
      const sop = page.locator("#rows > li").nth(1);
      assert.equal(await sop.locator("em").count(), c.availability ? 1 : 0, "sold-out label");
      assert.equal(await sop.locator("button").count(), 0, "sop never purchasable");
      assert.equal(await page.locator("#q").count(), c.search ? 1 : 0);
      assert.equal(await page.locator("#group").count(), c.categories ? 1 : 0);
      assert.equal(await page.locator("#summary").count(), c.cart ? 1 : 0);
      if (c.search) {
        await page.fill("#q", "  PINA ");
        assert.deepEqual(await visible(page), ["Jugo de piña"]);
        await page.fill("#q", "lom");
        assert.deepEqual(await visible(page), ["Lomito árabe"]);
        await page.fill("#q", "");
      }
      if (c.categories) {
        await page.selectOption("#group", "drink");
        assert.deepEqual(await visible(page), ["Jugo de piña"]);
        if (c.search) {
          await page.fill("#q", "lom"); // AND with category
          assert.deepEqual(await visible(page), []);
          assert.ok(await page.locator("#empty").isVisible());
          await page.fill("#q", "");
        }
        await page.selectOption("#group", "");
      }
      if (c.cart) {
        await add(page, "Lomito árabe"); await add(page, "Lomito árabe"); await add(page, "Jugo de piña");
        assert.equal(await summary(page), "Carrito · 3 · Gs. 62.000");
        await remove(page, "Lomito árabe");
        assert.equal(await summary(page), "Carrito · 2 · Gs. 37.000");
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
});

describe("edge cases (all features, full)", () => {
  test("spec scenario 62.000 -> 37.000 with filters and fresh load", async () => {
    const { ctx, page } = await open("c15");
    await add(page, "Lomito árabe"); await add(page, "Lomito árabe"); await add(page, "Jugo de piña");
    assert.equal(await summary(page), "Carrito · 3 · Gs. 62.000");
    await page.selectOption("#group", "drink"); await page.fill("#q", "  PINA ");
    assert.deepEqual(await visible(page), ["Jugo de piña"]);
    await page.selectOption("#group", "food");
    assert.deepEqual(await visible(page), []);
    assert.equal(await page.locator("#empty").textContent(), "Sin resultados");
    await page.fill("#q", ""); await page.selectOption("#group", "");
    await remove(page, "Lomito árabe");
    assert.equal(await summary(page), "Carrito · 2 · Gs. 37.000");
    await page.reload();
    assert.equal(await summary(page), "Carrito · 0 · Gs. 0");
    await ctx.close();
  });

  test("JS disabled: prices readable", async () => {
    const { ctx, page } = await open("c15", { javaScriptEnabled: false });
    assert.deepEqual(await page.$$eval("#rows p", ps => ps.map(p => p.textContent)), ["Gs. 25.000", "Gs. 8.000", "Gs. 12.000"]);
    await ctx.close();
  });

  for (const [name, lim] of [["limit1", 1], ["limit99", 99]]) {
    test(`limit ${lim}`, async () => {
      const { ctx, page } = await open(name);
      for (let i = 0; i < lim; i++) await add(page, "Jugo de piña");
      const jug = page.locator("#rows > li").nth(2);
      assert.ok(await jug.locator('[data-step="1"]').isDisabled());
      await page.evaluate(() => { const b = document.querySelectorAll('#rows [data-step="1"]')[1]; b.disabled = false; b.click(); });
      assert.equal(await jug.locator("span").textContent(), String(lim));
      await ctx.close();
    });
  }

  test("empty source renders Sin resultados", async () => {
    for (const javaScriptEnabled of [true, false]) {
      const { ctx, page, errors } = await open("empty", { javaScriptEnabled });
      assert.ok(await page.locator("#empty").isVisible());
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  test("single product, free product, reversed order", async () => {
    let { ctx, page } = await open("one");
    assert.deepEqual(await visible(page), ["Lomito árabe"]);
    await ctx.close();
    ({ ctx, page } = await open("free"));
    await add(page, "Agua"); await add(page, "Agua");
    assert.equal(await summary(page), "Carrito · 2 · Gs. 0");
    await ctx.close();
    ({ ctx, page } = await open("reversed"));
    assert.deepEqual(await visible(page), ["Jugo de piña", "Sopa paraguaya", "Lomito árabe"]);
    assert.equal(await page.title(), 'Otra & "cocina"');
    await ctx.close();
  });

  test("malicious name is inert", async () => {
    const { ctx, page, errors } = await open("evil");
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.equal(await page.locator("#rows img, #rows script").count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test("keyboard and visible focus", async () => {
    const { ctx, page } = await open("c15");
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.id), "group");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.id), "list", "scroll region is focusable");
    await page.keyboard.press("Tab");
    const f = await page.evaluate(() => { const e = document.activeElement, cs = getComputedStyle(e); return { label: e.getAttribute("aria-label"), fv: e.matches(":focus-visible"), style: cs.outlineStyle }; });
    assert.equal(f.label, "Agregar Lomito árabe");
    assert.ok(f.fv && f.style !== "none");
    await page.keyboard.press("Enter");
    assert.equal(await summary(page), "Carrito · 1 · Gs. 25.000");
    await ctx.close();
  });
});
