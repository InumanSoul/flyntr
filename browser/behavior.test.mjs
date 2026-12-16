// Behavioral contract tests. The SAME suite runs against the handwritten
// reference and the compiler output; variant tests run the compiler on
// modified inputs to expose hardcoding.
//
// Prereqs: `cargo build` (debug binary) and `node bench.mjs` + control build
// are done by run-browser-tests.sh.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { serve } from "./server.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "target/debug/pedilac");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const SCRATCH = join(ROOT, "tmp/browser");

const readJson = p => JSON.parse(readFileSync(join(ROOT, p), "utf8"));

/** Compile app/menu values with pedilac into a fresh dir; return dist path. */
function compile(tag, app, menu) {
  const dir = join(SCRATCH, tag);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.json"), JSON.stringify(app));
  writeFileSync(join(dir, "menu.json"), JSON.stringify(menu));
  execFileSync(BIN, ["build", join(dir, "app.json"), "--out", join(dir, "dist")]);
  return join(dir, "dist");
}

const APP = readJson("app.json"), MENU = readJson("menu.json");
const clone = v => structuredClone(v);

const variants = {
  reference: join(ROOT, "reference"),
  generated: compile("generated", APP, MENU),
  limit1: compile("limit1", { ...clone(APP), view: { ...clone(APP.view), cart: { maxPerItem: 1 } } }, MENU),
  reordered: compile("reordered", { ...APP, title: "Otra cocina & \"bar\"" }, { ...MENU, products: [...MENU.products].reverse() }),
  free: compile("free", APP, { ...MENU, products: [...MENU.products, { id: "agua", name: "Agua de cortesía", category: "drink", price: 0, available: true }] }),
  empty: compile("empty", APP, { categories: [], products: [] }),
  evil: compile("evil", APP, { ...MENU, products: [{ id: "x", name: `<img src=x onerror="window.__pwned=1"> & 'q' "z" </li><script>window.__pwned=2</script>`, category: "food", price: 1000, available: true }, ...MENU.products] }),
  control: join(ROOT, "control/dist"),
  "generated-bench": join(ROOT, "dist-bench"),
};

let browser, srv;
before(async () => {
  srv = await serve(variants);
  browser = await chromium.launch({ executablePath: CHROME });
});
after(async () => { await browser?.close(); await srv?.close(); });

async function open(variant, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts });
  const page = await ctx.newPage();
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  const errors = [];
  page.on("pageerror", e => errors.push(e));
  await page.goto(`${srv.base}/${variant}/`, { waitUntil: "load" });
  return { ctx, page, requests, errors };
}

const summary = page => page.locator("#summary").textContent();
const visibleTitles = page => page.$$eval("#rows > li:not([hidden]) h2", hs => hs.map(h => h.textContent));
const add = (page, name) => page.getByRole("button", { name: `Agregar ${name}`, exact: true }).click();
const remove = (page, name) => page.getByRole("button", { name: `Quitar ${name}`, exact: true }).click();

// ------------------------------------------------ shared contract suite

for (const variant of ["reference", "generated"]) {
  describe(`contract: ${variant}`, () => {
    test("initial rows, summary zero, no control on sop", async () => {
      const { ctx, page, errors } = await open(variant);
      assert.deepEqual(await visibleTitles(page), ["Lomito árabe", "Sopa paraguaya", "Jugo de piña"]);
      assert.equal(await summary(page), "Carrito · 0 · Gs. 0");
      const sop = page.locator("#rows > li").nth(1);
      assert.equal(await sop.locator("button").count(), 0);
      assert.equal(await sop.getAttribute("data-unit"), null);
      assert.match(await sop.textContent(), /Agotado$/);
      assert.equal(await page.locator("#empty").isHidden(), true);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    test("readable prices with JS disabled", async () => {
      const { ctx, page, requests } = await open(variant, { javaScriptEnabled: false });
      const prices = await page.$$eval("#rows > li > p", ps => ps.map(p => p.textContent));
      assert.deepEqual(prices, ["Gs. 25.000", "Gs. 8.000", "Gs. 12.000"]);
      assert.equal(await page.locator("#rows > li").count(), 3);
      assert.ok(await page.locator("#rows > li").first().isVisible());
      assert.ok(requests.length >= 1);
      await ctx.close();
    });

    test("accessible labels, keyboard operation and visible focus", async () => {
      const { ctx, page } = await open(variant);
      assert.equal(await page.getByLabel("Buscar").getAttribute("id"), "q");
      assert.equal(await page.getByLabel("Categoría").getAttribute("id"), "group");
      assert.equal(await page.getByRole("status").count(), 1, "only summary is exposed while empty is hidden");
      // Tab order: search, select, then the first enabled button (+ lom; − is disabled).
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement.id), "q");
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement.id), "group");
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Agregar Lomito árabe");
      const focus = await page.evaluate(() => {
        const el = document.activeElement, cs = getComputedStyle(el);
        return { fv: el.matches(":focus-visible"), style: cs.outlineStyle, width: parseFloat(cs.outlineWidth) };
      });
      assert.ok(focus.fv && focus.style !== "none" && focus.width > 0, JSON.stringify(focus));
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      assert.equal(await summary(page), "Carrito · 2 · Gs. 50.000");
      // Keyboard filtering through the native select.
      await page.locator("#group").focus();
      await page.keyboard.press("ArrowDown"); // food
      assert.deepEqual(await visibleTitles(page), ["Lomito árabe", "Sopa paraguaya"]);
      await ctx.close();
    });

    test("spec scenario: add, filter, empty state, clear, remove", async () => {
      const { ctx, page } = await open(variant);
      await add(page, "Lomito árabe");
      await add(page, "Lomito árabe");
      await add(page, "Jugo de piña");
      assert.equal(await summary(page), "Carrito · 3 · Gs. 62.000");
      await page.selectOption("#group", "drink");
      await page.fill("#q", "  PINA ");
      assert.deepEqual(await visibleTitles(page), ["Jugo de piña"]);
      assert.equal(await page.locator("#empty").isHidden(), true);
      await page.selectOption("#group", "food");
      assert.deepEqual(await visibleTitles(page), []);
      assert.equal(await page.locator("#empty").isVisible(), true);
      assert.equal(await page.locator("#empty").textContent(), "Sin resultados");
      assert.equal(await summary(page), "Carrito · 3 · Gs. 62.000", "filtering never changes totals");
      await page.fill("#q", "");
      await page.selectOption("#group", "");
      assert.equal((await visibleTitles(page)).length, 3);
      await remove(page, "Lomito árabe");
      assert.equal(await summary(page), "Carrito · 2 · Gs. 37.000");
      await page.reload();
      assert.equal(await summary(page), "Carrito · 0 · Gs. 0", "fresh load starts empty");
      await ctx.close();
    });

    test("search hides a selected row but keeps its quantity", async () => {
      const { ctx, page } = await open(variant);
      await add(page, "Lomito árabe");
      await page.fill("#q", "piña");
      assert.deepEqual(await visibleTitles(page), ["Jugo de piña"]);
      await page.fill("#q", "");
      assert.equal(await page.locator("#rows > li").first().locator("span").textContent(), "1");
      assert.equal(await summary(page), "Carrito · 1 · Gs. 25.000");
      await ctx.close();
    });

    test("prevents underflow and additions above the limit", async () => {
      const { ctx, page } = await open(variant);
      const lom = page.locator("#rows > li").first();
      assert.ok(await lom.locator('[data-step="-1"]').isDisabled());
      for (let i = 0; i < 9; i++) await add(page, "Lomito árabe");
      assert.ok(await lom.locator('[data-step="1"]').isDisabled());
      // Tamper: re-enable both buttons and click; the JS guard must hold.
      await page.evaluate(() => {
        const li = document.querySelector("#rows > li");
        li.querySelectorAll("button").forEach(b => (b.disabled = false));
        li.querySelector('[data-step="1"]').click();
      });
      assert.equal(await lom.locator("span").textContent(), "9");
      assert.equal(await summary(page), "Carrito · 9 · Gs. 225.000");
      for (let i = 0; i < 9; i++) await remove(page, "Lomito árabe");
      await page.evaluate(() => {
        const b = document.querySelector('#rows > li [data-step="-1"]');
        b.disabled = false; b.click();
      });
      assert.equal(await lom.locator("span").textContent(), "0");
      assert.equal(await summary(page), "Carrito · 0 · Gs. 0");
      await ctx.close();
    });

    test("add mutates only that row and the summary; row identity unchanged", async () => {
      const { ctx, page } = await open(variant);
      await page.evaluate(() => {
        window.__rows = [...document.getElementById("rows").children];
        window.__muts = [];
        new MutationObserver(ms => window.__muts.push(...ms)).observe(document.body, {
          subtree: true, childList: true, attributes: true, characterData: true,
        });
      });
      await add(page, "Lomito árabe");
      const r = await page.evaluate(async () => {
        await new Promise(res => setTimeout(res, 50));
        const rows = [...document.getElementById("rows").children];
        const lom = rows[0], summary = document.getElementById("summary");
        const where = m => (lom.contains(m.target) ? "row0" : summary.contains(m.target) ? "summary" : "other:" + (m.target.id || m.target.nodeName));
        return {
          same: rows.length === window.__rows.length && rows.every((x, i) => x === window.__rows[i]),
          places: window.__muts.map(where),
          types: window.__muts.map(m => m.type + (m.attributeName ? ":" + m.attributeName : "")),
        };
      });
      assert.ok(r.same, "row elements must be the same objects");
      assert.ok(r.places.length > 0);
      assert.deepEqual(r.places.filter(p => p.startsWith("other")), [], JSON.stringify(r));
      assert.ok(r.places.includes("row0") && r.places.includes("summary"));
      await ctx.close();
    });

    test("no requests for menu JSON, IR, third-party JS or fonts", async () => {
      const { ctx, page, requests } = await open(variant);
      await add(page, "Jugo de piña");
      await page.waitForTimeout(100);
      const paths = requests.map(u => new URL(u)).map(u => (u.origin === srv.base ? u.pathname : u.href));
      assert.deepEqual(paths.sort(), [`/${variant}/`, `/${variant}/app.css`, `/${variant}/app.js`].sort());
      await ctx.close();
    });
  });
}

// ------------------------------------------- variants (compiler only)

describe("variants: generated from modified inputs", () => {
  test("limit 1 caps quantity at 1", async () => {
    const { ctx, page } = await open("limit1");
    await add(page, "Jugo de piña");
    const jug = page.locator("#rows > li").nth(2);
    assert.ok(await jug.locator('[data-step="1"]').isDisabled());
    await page.evaluate(() => { const b = document.querySelectorAll('#rows [data-step="1"]')[1]; b.disabled = false; b.click(); });
    assert.equal(await jug.locator("span").textContent(), "1");
    assert.equal(await summary(page), "Carrito · 1 · Gs. 12.000");
    await ctx.close();
  });

  test("reordered products and new title (with & and quotes)", async () => {
    const { ctx, page } = await open("reordered");
    assert.deepEqual(await visibleTitles(page), ["Jugo de piña", "Sopa paraguaya", "Lomito árabe"]);
    assert.equal(await page.title(), 'Otra cocina & "bar"');
    assert.equal(await page.locator("h1").textContent(), 'Otra cocina & "bar"');
    await add(page, "Lomito árabe");
    assert.equal(await page.locator("#rows > li").nth(2).locator("span").textContent(), "1");
    assert.equal(await summary(page), "Carrito · 1 · Gs. 25.000");
    await ctx.close();
  });

  test("free product is purchasable and adds Gs. 0", async () => {
    const { ctx, page } = await open("free");
    await add(page, "Agua de cortesía");
    await add(page, "Agua de cortesía");
    assert.equal(await summary(page), "Carrito · 2 · Gs. 0");
    assert.equal(await page.locator("#rows > li").nth(3).locator("p").textContent(), "Gs. 0");
    await ctx.close();
  });

  test("empty menu shows empty state, with and without JS", async () => {
    for (const javaScriptEnabled of [true, false]) {
      const { ctx, page, errors } = await open("empty", { javaScriptEnabled });
      assert.equal(await page.locator("#rows > li").count(), 0);
      assert.equal(await page.locator("#empty").isVisible(), true);
      assert.deepEqual(errors, []);
      if (javaScriptEnabled) {
        await page.fill("#q", "x");
        assert.equal(await page.locator("#empty").isVisible(), true);
      }
      await ctx.close();
    }
  });

  test("malicious name renders literally, no elements or handlers", async () => {
    const { ctx, page, errors } = await open("evil");
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.equal(await page.locator("#rows img, #rows script, body > script").count(), 0);
    assert.equal(await page.locator("#rows > li").count(), 4);
    const name = `<img src=x onerror="window.__pwned=1"> & 'q' "z" </li><script>window.__pwned=2</script>`;
    assert.equal(await page.locator("#rows > li h2").first().textContent(), name);
    await add(page, name);
    assert.equal(await summary(page), "Carrito · 1 · Gs. 1.000");
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
});

// ------------------------------------- large fixture: control vs generated

describe("200-item fixture: handwritten control vs generated", () => {
  test("identical DOM after load", async () => {
    const dom = async v => {
      const { ctx, page } = await open(v);
      const html = await page.evaluate(() => document.documentElement.outerHTML);
      await ctx.close();
      return html;
    };
    assert.equal(await dom("generated-bench"), await dom("control"));
  });

  for (const variant of ["control", "generated-bench"]) {
    test(`${variant}: benchmark cycle yields expected state`, async () => {
      const { ctx, page } = await open(variant);
      await page.fill("#q", "lomito");
      assert.equal((await visibleTitles(page)).length, 67);
      await page.selectOption("#group", "c3");
      assert.deepEqual(await visibleTitles(page), ["Lomito árabe 3", "Lomito árabe 63", "Lomito árabe 123", "Lomito árabe 183"]);
      await page.fill("#q", "");
      await page.selectOption("#group", "");
      assert.equal((await visibleTitles(page)).length, 200);
      await add(page, "Jugo de piña 199");
      assert.equal(await summary(page), "Carrito · 1 · Gs. 27.900");
      await remove(page, "Jugo de piña 199");
      assert.equal(await summary(page), "Carrito · 0 · Gs. 0");
      await ctx.close();
    });
  }
});
