// Phase 4.2 inventory correctness: the independent oracle replays seeded
// command streams against every implementation (Flyntr measured, Flyntr
// full, handwritten vanilla, React + TanStack Virtual) through real UI
// interactions, comparing visible IDs, order, selection, drafts, totals and
// revisions after every step; then targeted scenarios.
//   IMPLS=flyntr,vanilla,react STEPS=60 node --test --test-concurrency=1 browser/v4/inventory.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serve } from "../../benchmarks/server.mjs";
import { buildArm, inventoryData } from "../../benchmarks/arms.mjs";
import { Oracle, stream } from "../../benchmarks/inventory/oracle.mjs";
import { launch, LABEL, FILTER_ID, PAGE_LIB } from "./lib.mjs";

const IMPLS = (process.env.IMPLS || "flyntr,flyntr-full,vanilla,react").split(",");
const STEPS = Number(process.env.STEPS || 60);
const KIND = { flyntr: "inventory-flyntr", "flyntr-full": "inventory-flyntr", vanilla: "inventory-vanilla", react: "inventory-react" };
let srv, browser;
const data200 = JSON.parse(readFileSync(inventoryData("items-200"), "utf8"));
before(async () => {
  const dirs = {};
  for (const impl of IMPLS) {
    for (const d of ["items-200", "items-1000"]) {
      const arm = `t-${impl}-${d}`;
      dirs[arm] = buildArm({ arm, kind: KIND[impl], data: d, debugHooks: true, ...(impl.startsWith("flyntr") ? { renderer: impl === "flyntr-full" ? "full" : "measured" } : {}) }).dist;
    }
  }
  srv = await serve(dirs);
  browser = await launch();
});
after(async () => { await browser?.close(); await srv?.close(); });

async function open(impl, d = "items-200", viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  // The browser asks for /favicon.ico (404, no app request): not an app error.
  page.on("console", m => { if (m.type() === "error" && !/\/favicon\.ico$/.test(m.location()?.url ?? "")) errors.push(m.text()); });
  await page.goto(`${srv.base}/t-${impl}-${d}/`);
  await page.waitForFunction(() => window.__inv && document.querySelector("#rows > tr[data-key]"));
  await page.evaluate(PAGE_LIB);
  return { page, ctx, errors };
}
const dump = page => page.evaluate(() => window.__inv.dump());
async function rowFor(page, o, id) {
  const pos = o.vis().indexOf(id);
  if (pos < 0) return null;
  const ok = await page.evaluate(([i, p]) => __T.reveal(i, p), [id, pos]);
  return ok ? page.locator(`#rows > tr[data-key="${id}"]`) : null;
}
// Drive one oracle command through the UI.
async function drive(page, o, c) {
  if (c.op === "query") { await page.fill("#q", c.text); return; }
  if (c.op === "filter") { await page.selectOption(FILTER_ID[c.field], c.value); return; }
  if (c.op === "sort") { await page.locator("#grid thead button", { hasText: new RegExp("^" + LABEL[c.field] + "$") }).click(); return; }
  if (c.op === "selectAll") { await page.click("#all"); return; }
  if (c.op === "select") { const r = await rowFor(page, o, c.id); if (r) await r.locator("input[type=checkbox]").click(); else return "skip"; return; }
  if (c.op === "cancel") { const i = page.locator("#rows input.ed-in"); if (await i.count()) { await i.first().focus(); await page.keyboard.press("Escape"); } return; }
  if (c.op === "server") { await page.evaluate(([id, p]) => window.__inv.apply(id, p), [c.id, { ...c.patch, revision: o.recs.get(c.id).revision + 1 }]); return; }
  if (c.op === "edit") {
    const r = await rowFor(page, o, c.id);
    if (!r) return "skip";
    const cell = r.locator(`td:has(button.ed[aria-label^="${LABEL[c.field]} "]), td:has(input.ed-in[aria-label^="${LABEL[c.field]} "])`).first();
    if (!(await cell.locator("input.ed-in").count())) await cell.locator("button.ed").click();
    const inp = cell.locator("input.ed-in");
    if (!(await inp.count())) return "blocked";
    await inp.fill(c.text);
    await inp.press("Enter");
    return;
  }
  throw new Error("op " + c.op);
}
const norm = d => ({ ...d, draft: d.draft ? { id: d.draft.id, field: d.draft.field, text: d.draft.text, err: d.draft.err || "" } : null });

for (const impl of IMPLS) {
  test(`${impl}: oracle replay (${STEPS} seeded steps x 2 seeds)`, async () => {
    for (const seed of [8101, 8102]) {
      const { page, ctx, errors } = await open(impl);
      const o = new Oracle(data200);
      const cmds = stream(data200, seed, STEPS);
      for (let k = 0; k < cmds.length; k++) {
        const c = cmds[k];
        // Commands that need a mounted row the oracle cannot see are skipped identically.
        if ((c.op === "select" || c.op === "edit") && !o.vis().includes(c.id)) continue;
        const r = await drive(page, o, c);
        if (r === "skip") continue;
        o.apply(c);
        await page.evaluate(() => __T.frames(2));
        const got = norm(await dump(page)), want = norm(o.dump());
        assert.deepEqual(got.vis, want.vis, `seed ${seed} step ${k} ${JSON.stringify(c)}: visible order`);
        assert.equal(got.totals, want.totals, `seed ${seed} step ${k} ${JSON.stringify(c)}: totals`);
        assert.deepEqual(got.selected, want.selected, `seed ${seed} step ${k}: selection`);
        assert.deepEqual(got.draft, want.draft, `seed ${seed} step ${k} ${JSON.stringify(c)}: draft`);
        assert.deepEqual(got.revisions, want.revisions, `seed ${seed} step ${k}: revisions`);
        const a = await page.evaluate(v => __T.audit(v), want.vis);
        assert.deepEqual(a.bad, [], `seed ${seed} step ${k}: mounted rows disagree with order`);
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  test(`${impl}: sort by price, edit last visible to move it first, reverse`, async () => {
    const { page, ctx, errors } = await open(impl);
    const o = new Oracle(data200);
    for (const c of [{ op: "sort", field: "unitPrice" }]) { await drive(page, o, c); o.apply(c); }
    const vis = o.vis(), last = vis[vis.length - 1];
    const c = { op: "edit", id: last, field: "unitPrice", text: "0" };
    await drive(page, o, c); o.apply(c);
    await page.evaluate(() => __T.frames(3));
    assert.equal(o.vis()[0] === last || o.recs.get(o.vis()[0]).unitPrice === 0, true);
    let d = await dump(page);
    assert.deepEqual(d.vis, o.vis());
    // Focus stays on the same logical record and column.
    const focused = await page.evaluate(() => { const a = document.activeElement; return [a.closest("tr")?.dataset.key, a.getAttribute("aria-label")]; });
    assert.equal(focused[0], last, "focus stays on the edited record");
    assert.match(focused[1], /^Precio unitario /);
    for (const x of [{ op: "sort", field: "unitPrice" }]) { await drive(page, o, x); o.apply(x); }
    d = await dump(page);
    assert.deepEqual(d.vis, o.vis());
    assert.equal(d.totals, o.dump().totals);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${impl}: hidden selection, edit hidden record via server update, clear filters`, async () => {
    const { page, ctx, errors } = await open(impl);
    const o = new Oracle(data200);
    const cat = data200.categories[2].id;
    for (const c of [{ op: "filter", field: "category", value: cat }, { op: "selectAll" }, { op: "query", text: o.recs.get(o.vis()[0]) ? "" : "" }]) { await drive(page, o, c); o.apply(c); }
    const sel = o.dump().selected;
    assert.ok(sel.length > 3);
    const q = { op: "query", text: o.recs.get(sel[0]).sku.slice(3) };
    await drive(page, o, q); o.apply(q);
    const hiddenId = sel[sel.length - 1];
    assert.ok(!o.vis().includes(hiddenId), "target must be hidden");
    const s = { op: "server", id: hiddenId, patch: { onHand: o.recs.get(hiddenId).reserved + 7, unitPrice: 12345 } };
    await drive(page, o, s); o.apply(s);
    let d = await dump(page);
    assert.equal(d.totals, o.dump().totals);
    assert.match(d.totals, /ocultos por el filtro/);
    for (const c of [{ op: "query", text: "" }, { op: "filter", field: "category", value: "" }]) { await drive(page, o, c); o.apply(c); }
    d = await dump(page);
    assert.deepEqual(d.vis, o.vis());
    assert.equal(d.totals, o.dump().totals);
    assert.deepEqual(d.selected, o.dump().selected);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${impl}: jump from final to first row while editing keeps cap, focus, draft`, async () => {
    const { page, ctx, errors } = await open(impl, "items-1000");
    const d0 = await dump(page);
    const lastId = d0.vis[d0.vis.length - 1];
    await page.evaluate(() => { const l = document.getElementById("list"); l.scrollTop = l.scrollHeight; });
    await page.evaluate(() => __T.frames(4));
    await page.evaluate(([i, p]) => __T.reveal(i, p), [lastId, d0.vis.length - 1]);
    const cell = page.locator(`#rows > tr[data-key="${lastId}"] button.ed[aria-label^="Existencias "]`);
    await cell.click();
    const inp = page.locator(`#rows > tr[data-key="${lastId}"] input.ed-in`);
    await inp.fill("77x");
    await page.evaluate(() => { document.getElementById("list").scrollTop = 0; });
    await page.evaluate(() => __T.frames(4));
    const st = await page.evaluate(() => ({ focusKey: document.activeElement.closest("tr")?.dataset.key, val: document.activeElement.value, live: window.__inv.live(),
      first: [...document.querySelectorAll("#rows > tr[data-key]")].map(t => Number(t.getAttribute("aria-rowindex"))).sort((a, b) => a - b)[0] }));
    assert.equal(st.focusKey, lastId, "focused editor stays mounted");
    assert.equal(st.val, "77x", "draft text kept");
    assert.equal(st.first, 2, "first row mounted at the top");
    // The full renderer mounts every row by design; the cap applies to windowed implementations.
    if (impl !== "flyntr-full") assert.ok(st.live < 80, `mount cap: ${st.live} live rows`);
    const a = await page.evaluate(v => __T.audit(v), d0.vis);
    assert.deepEqual(a.bad, []);
    // Neighbors of the pinned row are not mounted (no hidden full-list cache).
    const neigh = await page.evaluate(id => !!document.querySelector(`#rows > tr[data-key="${id}"]`), d0.vis[d0.vis.length - 2]);
    if (impl !== "flyntr-full") assert.equal(neigh, false);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${impl}: zero matches, invalid edits, large numbers`, async () => {
    const { page, ctx, errors } = await open(impl);
    const o = new Oracle(data200);
    for (const c of [{ op: "query", text: "zzzz-no-match" }]) { await drive(page, o, c); o.apply(c); }
    let d = await dump(page);
    assert.deepEqual(d.vis, []);
    assert.equal(await page.isVisible("#empty"), true);
    assert.equal(d.totals, o.dump().totals);
    for (const c of [{ op: "query", text: "" }]) { await drive(page, o, c); o.apply(c); }
    const id = o.vis()[3];
    for (const text of ["-5", "3.5", "1e3", "100001", " 42 "]) {
      const c = { op: "edit", id, field: "onHand", text };
      await drive(page, o, c); o.apply(c);
      d = norm(await dump(page));
      assert.deepEqual(d.draft, norm(o.dump()).draft, "draft after " + JSON.stringify(text));
    }
    const big = { op: "edit", id: o.vis()[5], field: "unitPrice", text: "1000000" };
    await drive(page, o, big); o.apply(big);
    const big2 = { op: "edit", id: o.vis()[5], field: "onHand", text: "100000" };
    if (o.recs.get(o.vis()[5]).reserved <= 100000) { await drive(page, o, big2); o.apply(big2); }
    d = await dump(page);
    assert.equal(d.totals, o.dump().totals);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${impl}: rapid keyboard movement and Tab order`, async () => {
    const { page, ctx, errors } = await open(impl);
    const d0 = await dump(page);
    await page.locator(`#rows > tr[data-key="${d0.vis[0]}"] button.ed`).first().focus();
    for (let k = 0; k < 40; k++) await page.keyboard.press("ArrowDown");
    await page.evaluate(() => __T.frames(3));
    let f = await page.evaluate(() => [document.activeElement.closest("tr")?.dataset.key, document.activeElement.getAttribute("aria-label")?.split(" ")[0]]);
    assert.deepEqual(f, [d0.vis[40], "Existencias"]);
    await page.keyboard.press("Tab");
    f = await page.evaluate(() => [document.activeElement.closest("tr")?.dataset.key, document.activeElement.getAttribute("aria-label")?.split(" ")[0]]);
    assert.deepEqual(f, [d0.vis[40], "Precio"]);
    await page.keyboard.press("Tab");
    f = await page.evaluate(() => [document.activeElement.closest("tr")?.dataset.key, document.activeElement.getAttribute("aria-label")?.split(" ")[0]]);
    assert.deepEqual(f, [d0.vis[41], "Existencias"]);
    for (let k = 0; k < 41; k++) await page.keyboard.press("ArrowUp");
    f = await page.evaluate(() => document.activeElement.closest("tr")?.dataset.key);
    assert.equal(f, d0.vis[0]);
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains("ed-in")), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains("ed")), true);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${impl}: resize and delayed font change keep the anchor`, async (t) => {
    const { page, ctx, errors } = await open(impl, "items-1000");
    const d0 = await dump(page);
    await page.evaluate(([i, p]) => __T.reveal(i, p), [d0.vis[300], 300]);
    // Anchor = first row whose top is at or below the sticky header. Its
    // distance from the header's bottom edge must survive the resize and the
    // font change (rows and header both grow; only the anchor is preserved).
    const ANCHOR = () => { const l = document.getElementById("list"), h = document.querySelector("#grid thead th").getBoundingClientRect().bottom;
      const tr = [...document.querySelectorAll("#rows > tr[data-key]")].map(t => [t, t.getBoundingClientRect()]).filter(([, r]) => r.top >= h - 0.5 && r.top < l.getBoundingClientRect().bottom).sort((x, y) => x[1].top - y[1].top)[0];
      return tr ? { id: tr[0].dataset.key, off: tr[1].top - h } : null; };
    const OFF = id => { const h = document.querySelector("#grid thead th").getBoundingClientRect().bottom, tr = document.querySelector(`#rows > tr[data-key="${id}"]`); return tr ? tr.getBoundingClientRect().top - h : null; };
    const before = await page.evaluate(ANCHOR);
    await page.setViewportSize({ width: 900, height: 900 });
    await page.evaluate(() => __T.frames(6));
    const mid = await page.evaluate(OFF, before.id);
    await page.evaluate(() => { document.documentElement.style.fontSize = "125%"; });
    await page.evaluate(() => __T.frames(8));
    const after = await page.evaluate(OFF, before.id);
    assert.notEqual(mid, null, "anchor row still mounted after resize");
    assert.notEqual(after, null, "anchor row still mounted after font change");
    // Width change: columns are fixed (min-width), so the anchor must not move at all.
    assert.ok(Math.abs(mid - before.off) <= 2, `resize anchor drift ${mid - before.off}px`);
    // Font change: rows and the header grow 1.25x and implementations anchor
    // either below the header or at the scroll edge; the anchor row must stay
    // within one (new) row height of where it was.
    const rowPx = await page.evaluate(() => 3.25 * parseFloat(getComputedStyle(document.documentElement).fontSize));
    // Finding (Phase 4): the full table keeps no anchor of its own and Chrome's
    // native scroll anchoring does not hold table rows, so the full reference
    // loses position on a font change. Recorded, not asserted.
    if (impl === "flyntr-full") t.diagnostic(`full renderer font-change drift ${(after - before.off).toFixed(1)}px (native anchoring)`);
    else assert.ok(Math.abs(after - before.off) <= rowPx, `font anchor drift ${(after - before.off).toFixed(1)}px (row ${rowPx}px)`);
    const a = await page.evaluate(v => __T.audit(v), d0.vis);
    assert.deepEqual(a.bad, []);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${impl}: burst of 100 stock changes across mounted and unmounted rows`, async () => {
    const { page, ctx, errors } = await open(impl, "items-1000");
    const data = JSON.parse(readFileSync(inventoryData("items-1000"), "utf8"));
    const o = new Oracle(data);
    const ids = o.vis();
    const mountedBefore = await page.evaluate(() => [...document.querySelectorAll("#rows > tr[data-key]")].map(t => { t.__mark = 1; return t.dataset.key; }));
    const burst = [];
    for (let k = 0; k < 100; k++) { const id = ids[(k * 37) % ids.length]; const patch = { onHand: Math.max(1000 + k, o.recs.get(id).reserved) }; burst.push([id, { ...patch, revision: o.recs.get(id).revision + 1 }]); o.apply({ op: "server", id, patch }); }
    const t = await page.evaluate(async burst => {
      const t0 = performance.now();
      for (const [id, p] of burst) window.__inv.apply(id, p);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return performance.now() - t0;
    }, burst);
    const d = await dump(page);
    assert.equal(d.totals, o.dump().totals);
    // Stock (onHand) is not a sort/filter field under SKU order: order unchanged.
    assert.deepEqual(d.vis, ids);
    const kept = await page.evaluate(keys => keys.filter(k => document.querySelector(`#rows > tr[data-key="${k}"]`)?.__mark === 1).length, mountedBefore);
    assert.equal(kept, mountedBefore.length, "unrelated mounted rows keep their identity");
    console.log(`# ${impl} burst: ${t.toFixed(1)} ms to correct UI; mounted ${mountedBefore.length}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${impl}: 100 mount/dispose cycles leave no errors`, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(String(e)));
    for (let k = 0; k < 100; k++) await page.goto(`${srv.base}/t-${impl}-items-200/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.querySelector("#rows > tr[data-key]"));
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}
