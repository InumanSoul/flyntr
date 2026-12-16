// M2 behavior probes for B (deferred), C (windowed), D (packed) and the
// handwritten windowed control. Compare user-visible state, not raw DOM.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "./server.mjs";
import { variant, ROOT } from "./variants.mjs";

const OUT = join(ROOT, "results/v2/pilot/behavior");
mkdirSync(OUT, { recursive: true });
const WINDOWED = [["gen-C", "generated", "windowed"], ["gen-D", "generated", "packed"], ["hand-C", "handwritten", "windowed"]];
const dirs = {};
for (const [name, impl, s] of WINDOWED) for (const size of ["0", "20", "200", "10000"]) dirs[`${name}-${size}`] = variant(impl, s, size);
dirs["gen-C-1"] = variant("generated", "windowed", { menu: { categories: [{ id: "c0", label: "C" }], products: [{ id: "p0", name: "Único", category: "c0", price: 1000, available: true }] } }, { tag: "gen-C-1" });
dirs["gen-C-free"] = variant("generated", "windowed", { menu: { categories: [{ id: "c0", label: "C" }], products: [
  { id: "a", name: "Agua", category: "c0", price: 0, available: true }, { id: "b", name: "Sopa", category: "c0", price: 8000, available: false }] } }, { tag: "gen-C-free" });
dirs["gen-C-evil"] = variant("generated", "windowed", { menu: { categories: [{ id: "c0", label: "C" }], products: [
  { id: "x", name: `</script><img src=x onerror="window.__pwned=1"> & 'q' "z" <!--`, category: "c0", price: 1000, available: true }] } }, { tag: "gen-C-evil" });
dirs["gen-C-limit1"] = variant("generated", "windowed", "200", { tag: "gen-C-limit1", limit: 1 });
dirs["gen-C-long"] = variant("generated", "windowed", "holdout-2000-long");
dirs["gen-B-200"] = variant("generated", "deferred", "200");
dirs["gen-A-200"] = variant("generated", "full", "200");

let browser, srv;
before(async () => {
  srv = await serve(dirs);
  browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--disable-component-update", "--disable-background-networking"] });
});
after(async () => { await browser?.close(); await srv?.close(); });

async function open(name, viewport = { width: 1280, height: 900 }, opts = {}) {
  const ctx = await browser.newContext({ viewport, ...opts });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await page.goto(`${srv.base}/${name}/`, { waitUntil: "load" });
  await frames(page);
  return { ctx, page, errors };
}
const frames = (page, n = 2) => page.evaluate(n => new Promise(r => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);

/** Invariants of the mounted window; returns a summary. */
async function invariants(page, expectedKey) {
  const s = await page.evaluate(() => {
    const list = document.getElementById("list"), ul = document.getElementById("rows");
    const lis = [...ul.children];
    const pos = lis.map(li => Number(li.getAttribute("aria-posinset")));
    const size = lis.map(li => Number(li.getAttribute("aria-setsize")));
    const keys = lis.map(li => li.dataset.key);
    const labelsOk = lis.every(li => { const t = li.querySelector("h2").textContent, b = li.querySelectorAll("button");
      return b.length === 0 || (b[0].getAttribute("aria-label") === "Quitar " + t && b[1].getAttribute("aria-label") === "Agregar " + t); });
    const S = lis[0] ? lis[0].getBoundingClientRect().height : 80;
    const r = list.getBoundingClientRect();
    const visible = lis.filter(li => { const b = li.getBoundingClientRect(); return b.bottom > r.top + 1 && b.top < r.bottom - 1; });
    const firstVisible = visible[0] ? Number(visible[0].getAttribute("aria-posinset")) - 1 : -1;
    const expectFirst = Math.floor(list.scrollTop / S);
    return { n: lis.length, pos, size, keys, labelsOk, H: list.clientHeight, S, scrollTop: list.scrollTop, scrollHeight: list.scrollHeight,
      firstVisible, expectFirst, visibleCount: visible.length, fallback: document.documentElement.dataset.windowFallback || null,
      titles: lis.map(li => li.querySelector("h2").textContent) };
  });
  for (let i = 1; i < s.pos.length; i++) assert.equal(s.pos[i], s.pos[i - 1] + 1, `gap/duplicate in positions ${s.pos.slice(Math.max(0, i - 2), i + 2)}`);
  assert.equal(new Set(s.keys).size, s.keys.length, "duplicate keys");
  assert.ok(s.labelsOk, "stale labels");
  if (s.n) assert.ok(s.size.every(v => v === s.size[0]), "setsize consistent");
  if (!s.fallback) assert.ok(s.n <= Math.min(s.size[0] || 0, Math.ceil(s.H / s.S) + 9) + 1, `bounded: ${s.n} cards for H=${s.H} S=${s.S}`);
  if (s.n && !s.fallback) assert.ok(Math.abs(s.firstVisible - s.expectFirst) <= 1, `viewport shows right rows: ${s.firstVisible} vs ${s.expectFirst}`);
  if (expectedKey) for (let i = 0; i < s.n; i++) assert.equal(s.keys[i], expectedKey(s.pos[i] - 1), "key matches logical position");
  return s;
}
const scrollTo = async (page, y) => { await page.evaluate(y => { document.getElementById("list").scrollTop = y; }, y); await frames(page); };
const summary = page => page.locator("#summary").textContent();
const identity = p => "p" + p;

for (const [name] of WINDOWED) {
  describe(`windowed behavior: ${name}`, () => {
    test("empty source and zero matches", async () => {
      const { ctx, page, errors } = await open(`${name}-0`);
      assert.equal(await page.locator("#rows > li").count(), 0);
      assert.ok(await page.locator("#empty").isVisible());
      await page.fill("#q", "x");
      assert.ok(await page.locator("#empty").isVisible());
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    test("10,000: first/last item, rapid jumps, scroll back, bounded cards, stable listeners", async () => {
      const { ctx, page, errors } = await open(`${name}-10000`);
      const cdp = await ctx.newCDPSession(page);
      const l0 = (await cdp.send("Memory.getDOMCounters")).jsEventListeners;
      let s = await invariants(page, identity);
      assert.equal(s.titles[0], "Lomito árabe 0");
      await scrollTo(page, 1e9);
      s = await invariants(page, identity);
      assert.equal(s.titles.at(-1), "Lomito árabe 9999"); // 9999 % 3 === 0
      assert.equal(s.pos.at(-1), 10000);
      for (const y of [400000, 3, 799000, 120, 555555, 0, 640000, 80 * 5000 + 37]) {
        await page.evaluate(y => { document.getElementById("list").scrollTop = y; }, y); // no wait: rapid
      }
      await frames(page);
      await invariants(page, identity);
      await scrollTo(page, 0);
      s = await invariants(page, identity);
      assert.equal(s.titles[0], "Lomito árabe 0");
      const l1 = (await cdp.send("Memory.getDOMCounters")).jsEventListeners;
      assert.equal(l1, l0, "listener count stable across scrolling");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    test("resize mid-scroll recomputes the range", async () => {
      const { ctx, page } = await open(`${name}-10000`);
      await scrollTo(page, 80 * 4321);
      await page.setViewportSize({ width: 900, height: 500 });
      await frames(page, 3);
      let s = await invariants(page, identity);
      await page.setViewportSize({ width: 1280, height: 1400 });
      await frames(page, 3);
      s = await invariants(page, identity);
      assert.ok(s.visibleCount >= Math.floor(s.H / s.S));
      await ctx.close();
    });

    test("accented search, category, zero matches, reset; focus stays in the filter", async () => {
      const { ctx, page } = await open(`${name}-200`);
      await page.locator("#q").focus();
      await page.keyboard.type("piña 19");
      await frames(page);
      let s = await invariants(page);
      assert.deepEqual(s.titles, ["Jugo de piña 19", "Jugo de piña 190", "Jugo de piña 193", "Jugo de piña 196", "Jugo de piña 199"]);
      assert.equal(await page.evaluate(() => document.activeElement.id), "q");
      assert.equal(await page.locator("#count").textContent(), "5 resultados");
      await page.fill("#q", "  PINA 19 ");
      s = await invariants(page);
      assert.equal(s.n, 5);
      await page.fill("#q", "lomito");
      await page.selectOption("#group", "c3");
      s = await invariants(page);
      assert.deepEqual(s.titles, ["Lomito árabe 3", "Lomito árabe 63", "Lomito árabe 123", "Lomito árabe 183"]);
      assert.deepEqual(s.size, [4, 4, 4, 4]);
      await page.fill("#q", "zzz");
      s = await invariants(page);
      assert.equal(s.n, 0);
      assert.ok(await page.locator("#empty").isVisible());
      await page.fill("#q", ""); await page.selectOption("#group", "");
      s = await invariants(page, identity);
      assert.equal(s.size[0], 200);
      assert.equal(s.scrollTop, 0, "filter resets scroll to top");
      await ctx.close();
    });

    test("recycling: X and Y share a node, both quantities and totals survive", async () => {
      const { ctx, page } = await open(`${name}-200`);
      await page.getByRole("button", { name: "Agregar Jugo de piña 1", exact: true }).click();
      await page.evaluate(() => document.activeElement.blur()); // a focused card is pinned by design
      const node = await page.evaluateHandle(() => document.querySelector('#rows > li[data-key="p1"]'));
      await scrollTo(page, 80 * 120);
      const recycled = await page.evaluate(n => n.isConnected ? n.dataset.key : null, node);
      assert.notEqual(recycled, "p1", "X's node no longer shows X");
      let y = recycled ? recycled : await page.evaluate(() => document.querySelector("#rows > li button")?.closest("li").dataset.key);
      const yName = await page.evaluate(k => document.querySelector(`#rows > li[data-key="${k}"] h2`).textContent, y);
      const yUnit = Number(y.slice(1)) * 100 + 8000;
      await page.getByRole("button", { name: `Agregar ${yName}`, exact: true }).click();
      await page.evaluate(() => document.activeElement.blur());
      assert.equal(await summary(page), `Carrito · 2 · Gs. ${(8100 + yUnit).toLocaleString("de-DE")}`);
      await scrollTo(page, 0);
      assert.equal(await page.locator('#rows > li[data-key="p1"] span').textContent(), "1");
      await scrollTo(page, 80 * 120);
      assert.equal(await page.locator(`#rows > li[data-key="${y}"] span`).textContent(), "1");
      await invariants(page, identity);
      await ctx.close();
    });

    test("cart limit, underflow guard, last available item", async () => {
      const { ctx, page } = await open(`${name}-200`);
      await scrollTo(page, 1e9);
      const add = page.getByRole("button", { name: "Agregar Jugo de piña 199", exact: true });
      for (let i = 0; i < 9; i++) await add.click();
      assert.ok(await add.isDisabled());
      await page.evaluate(() => { const b = document.querySelector('#rows > li[data-key="p199"] [data-step="1"]'); b.disabled = false; b.click(); });
      assert.equal(await page.locator('#rows > li[data-key="p199"] span').textContent(), "9");
      assert.equal(await summary(page), "Carrito · 9 · Gs. 251.100");
      await page.evaluate(() => { const b = document.querySelector('#rows > li[data-key="p198"] button'); if (b) b.click(); });
      assert.equal(await page.locator('#rows > li[data-key="p198"] button').count(), 0, "unavailable p198 has no controls");
      await ctx.close();
    });

    test("keyboard: Tab and Shift+Tab across both window boundaries, Enter/Space, visible focus", async () => {
      const { ctx, page } = await open(`${name}-200`);
      await page.getByRole("button", { name: "Agregar Lomito árabe 1", exact: false }).first().focus().catch(() => {});
      await page.locator('#rows > li[data-key="p1"] [data-step="1"]').focus();
      const seen = [];
      for (let i = 0; i < 60; i++) {
        await page.keyboard.press("Tab");
        seen.push(await page.evaluate(() => { const a = document.activeElement; const li = a.closest("#rows > li"); return li ? Number(li.getAttribute("aria-posinset")) : a.id || a.tagName; }));
      }
      const nums = seen.filter(x => typeof x === "number");
      for (let i = 1; i < nums.length; i++) assert.ok(nums[i] >= nums[i - 1] && nums[i] - nums[i - 1] <= 2, `forward order ${nums.slice(i - 3, i + 1)}`);
      assert.ok(nums.at(-1) > 25, `crossed the lower boundary (reached ${nums.at(-1)})`);
      await invariants(page, identity);
      const back = [];
      for (let i = 0; i < 70 && back.at(-1) !== "list"; i++) {
        await page.keyboard.press("Shift+Tab");
        back.push(await page.evaluate(() => { const a = document.activeElement; const li = a.closest("#rows > li"); return li ? Number(li.getAttribute("aria-posinset")) : a.id || a.tagName; }));
      }
      const bn = back.filter(x => typeof x === "number");
      for (let i = 1; i < bn.length; i++) assert.ok(bn[i] <= bn[i - 1] && bn[i - 1] - bn[i] <= 2, `backward order ${bn.slice(i - 3, i + 1)}`);
      assert.ok(back.includes("list"), "Shift+Tab reaches the list region above the first card");
      await page.locator('#rows > li[data-key="p2"] [data-step="1"]').focus();
      await page.keyboard.press("Enter"); await page.keyboard.press("Space");
      assert.equal(await page.locator('#rows > li[data-key="p2"] span').textContent(), "2");
      const f = await page.evaluate(() => { const e = document.activeElement; return { fv: e.matches(":focus-visible"), o: getComputedStyle(e).outlineStyle }; });
      assert.ok(f.fv && f.o !== "none");
      await ctx.close();
    });

    test("focused card is pinned while scrolled away, Tab returns in order", async () => {
      const { ctx, page } = await open(`${name}-200`);
      await page.locator('#rows > li[data-key="p2"] [data-step="1"]').focus();
      await scrollTo(page, 80 * 100);
      const s = await page.evaluate(() => ({ focusedKey: document.activeElement.closest("li")?.dataset.key, connected: document.activeElement.isConnected,
        n: document.querySelectorAll("#rows > li").length }));
      assert.equal(s.focusedKey, "p2", "focused card not recycled into another product");
      await invariants(page).catch(() => {}); // pinned card is deliberately non-contiguous
      await page.keyboard.press("Tab");
      const next = await page.evaluate(() => document.activeElement.closest("li")?.dataset.key);
      assert.equal(next, "p3", "Tab continues in logical order from the pinned card");
      await ctx.close();
    });
  });
}

describe("generated windowed edge cases", () => {
  test("single product, free product, unavailable", async () => {
    let { ctx, page } = await open("gen-C-1");
    assert.equal(await page.locator("#rows > li").count(), 1);
    await ctx.close();
    ({ ctx, page } = await open("gen-C-free"));
    await page.getByRole("button", { name: "Agregar Agua", exact: true }).click();
    assert.equal(await summary(page), "Carrito · 1 · Gs. 0");
    assert.equal(await page.locator('#rows > li[data-key="b"] em').textContent(), "Agotado");
    await ctx.close();
  });

  test("limit 1", async () => {
    const { ctx, page } = await open("gen-C-limit1");
    const add = page.getByRole("button", { name: "Agregar Jugo de piña 1", exact: true });
    await add.click();
    assert.ok(await add.isDisabled());
    await ctx.close();
  });

  test("malicious text in the payload stays inert", async () => {
    const { ctx, page, errors } = await open("gen-C-evil");
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.equal(await page.locator("img").count(), 0);
    assert.match(await page.locator("#rows h2").first().textContent(), /^<\/script><img/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test("long names at 390 px overflow the stride: visible fallback to all rows", async () => {
    const { ctx, page, errors } = await open("gen-C-long", { width: 390, height: 844 }, { deviceScaleFactor: 3 });
    await frames(page, 3);
    const fb = await page.evaluate(() => document.documentElement.dataset.windowFallback);
    assert.equal(fb, "card-height");
    assert.equal(await page.locator("#rows > li").count(), 2000, "fallback mounts every row (not counted as windowed success)");
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test("short names at 390 px keep the window (no fallback)", async () => {
    const { ctx, page } = await open("gen-C-10000", { width: 390, height: 844 }, { deviceScaleFactor: 3 });
    await frames(page, 3);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.windowFallback), undefined);
    await invariants(page, identity);
    await ctx.close();
  });

  test("text scaling and zoom: stride re-measured, window holds or falls back visibly", async () => {
    const { ctx, page } = await open("gen-C-10000");
    await page.evaluate(() => { document.documentElement.style.fontSize = "125%"; });
    await frames(page, 4);
    await scrollTo(page, 100 * 300);
    const s = await invariants(page, identity);
    assert.ok(s.fallback === null && Math.abs(s.S - 100) < 1, `stride at 125%: ${s.S}`);
    await ctx.close();
  });
});

describe("accessibility snapshots (A, B, C at 200)", () => {
  test("capture AX listitem counts and an aria snapshot", async () => {
    const out = {};
    for (const name of ["gen-A-200", "gen-B-200", "gen-C-200"]) {
      const { ctx, page } = await open(name);
      const cdp = await ctx.newCDPSession(page);
      const { nodes } = await cdp.send("Accessibility.getFullAXTree");
      const items = nodes.filter(n => n.role?.value === "listitem" && !n.ignored);
      out[name] = { axListItems: items.length, ariaSnapshotHead: (await page.locator("#list").ariaSnapshot()).split("\n").slice(0, 12) };
      await ctx.close();
    }
    writeFileSync(join(OUT, "ax-snapshots.json"), JSON.stringify(out, null, 2) + "\n");
    assert.equal(out["gen-A-200"].axListItems, 200);
    assert.equal(out["gen-B-200"].axListItems, 200, "content-visibility:auto keeps every card in the AX tree");
    assert.ok(out["gen-C-200"].axListItems < 30, "windowed exposes only mounted cards");
  });

  test("window.find() proxy for native Find (not real Ctrl+F)", async () => {
    const out = {};
    for (const name of ["gen-A-200", "gen-B-200", "gen-C-200"]) {
      const { ctx, page } = await open(name);
      out[name] = await page.evaluate(() => window.find("Jugo de piña 199"));
      await ctx.close();
    }
    writeFileSync(join(OUT, "find-proxy.json"), JSON.stringify({ note: "window.find() is a scripted proxy; manual Ctrl+F not performed", ...out }, null, 2) + "\n");
    assert.equal(out["gen-A-200"], true);
    assert.equal(out["gen-B-200"], true);
    assert.equal(out["gen-C-200"], false, "unmounted products are not findable");
  });
});

describe("B geometry", () => {
  test("placeholder size matches the rendered card: same scroll geometry as A", async () => {
    const out = {};
    for (const name of ["gen-A-200", "gen-B-200"]) {
      const { ctx, page } = await open(name);
      out[name] = await page.evaluate(async () => {
        const list = document.getElementById("list");
        const sh0 = list.scrollHeight;
        list.scrollTop = 100 * 80;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const l = list.getBoundingClientRect();
        const first = [...document.querySelectorAll("#rows > li")].find(li => li.getBoundingClientRect().bottom > l.top + 1);
        return { sh0, first: first.querySelector("h2").textContent };
      });
      await ctx.close();
    }
    assert.equal(out["gen-B-200"].sh0, out["gen-A-200"].sh0, "unrendered B cards must reserve the rendered height");
    assert.equal(out["gen-B-200"].first, out["gen-A-200"].first);
  });
});

describe("pinned focus stays bounded (M3 session defect)", () => {
  for (const name of ["gen-C", "gen-D", "hand-C"]) {
    test(`${name}: focus a far card, return to top, mounted cards stay bounded`, async () => {
      const { ctx, page } = await open(`${name}-10000`);
      await page.evaluate(async () => { document.getElementById("list").scrollTop = 80 * 9990; for (let i = 0; i < 4; i++) await new Promise(r => requestAnimationFrame(r)); });
      await page.locator('#rows > li[data-key="p9995"] [data-step="1"]').click();
      await page.evaluate(async () => { document.getElementById("list").scrollTop = 0; for (let i = 0; i < 4; i++) await new Promise(r => requestAnimationFrame(r)); });
      const s = await page.evaluate(() => ({ mounted: document.querySelectorAll("#rows > li").length, focused: document.activeElement.closest("li")?.dataset.key }));
      assert.equal(s.focused, "p9995", "focus is kept on the pinned card");
      assert.ok(s.mounted <= 30, `mounted ${s.mounted} cards`);
      await ctx.close();
    });
  }
});
