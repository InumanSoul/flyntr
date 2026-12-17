// Browser probes and failure injection for the measured renderer (V).
// Every test runs on both scroll roots. Builds use debugHooks (never the
// benchmark builds). Run: node --test --test-concurrency=1 browser/v3/measured.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { serve } from "../server.mjs";
import { buildArm as buildV3 } from "./arms.mjs";
// IMPL=flyntr runs the same probes against the Phase 4 extracted renderer
// (flyntr v3 cards build; grid cards, inner root only).
const IMPL = process.env.IMPL || "frozen";
const buildArm = a => {
  if (IMPL !== "flyntr") return buildV3(a);
  if (a.card !== "grid" || a.scrollRoot !== "inner") throw new Error("IMPL=flyntr needs CARD=grid ROOTS=inner");
  return flyntr.buildArm({ arm: "p-" + a.arm, kind: "catalog-flyntr", fixture: a.fixture, renderer: a.renderer, features: a.features, debugHooks: true, title: "Pedila · Cocina del barrio", ...(a.limit ? { limit: a.limit } : {}) });
};
const flyntr = IMPL === "flyntr" ? await import("../../benchmarks/arms.mjs") : null;

const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ROOTS = (process.env.ROOTS || "document,inner").split(",");
const CARD = process.env.CARD || "flex";
const FIX = { "0": "0", one: "one", s200: "200", s1000: "1000", long: "holdout-2000-long", mixed: "mixed-2000", edge: "edge-48", s5000: "5000" };
let srv, browser;
const dirs = {};
before(async () => {
  for (const root of ROOTS) for (const [k, fixture] of Object.entries(FIX)) {
    const arm = `t-V-${root}-${k}`;
    dirs[arm] = buildArm({ arm, fixture, renderer: "measured", features: "all", card: CARD, scrollRoot: root, section: true, containment: "none", debugHooks: true, limit: 12 }).dist;
  }
  // Reduced workload (list + search), the shape used against Exact.
  for (const root of ROOTS) dirs[`t-V-${root}-rlong`] = buildArm({ arm: `t-V-${root}-rlong`, fixture: "holdout-2000-long", renderer: "measured", features: "list-search", card: CARD, scrollRoot: root, section: true, containment: "none", debugHooks: true }).dist;
  srv = await serve(dirs);
  browser = await chromium.launch({ executablePath: CHROME, args: ["--disable-features=SpareRendererForSitePerProcess"] });
});
after(async () => { await browser?.close(); await srv?.close(); });

const LIB = () => {
  window.__T = {
    frames: (n = 3) => new Promise(r => { const f = k => k ? requestAnimationFrame(() => f(k - 1)) : r(); f(n); }),
    sc: () => { const l = document.getElementById("list"); return getComputedStyle(l).overflowY === "auto" ? l : document.scrollingElement; },
    portTop: () => { const s = __T.sc(); return s === document.scrollingElement ? 0 : s.getBoundingClientRect().top + s.clientTop; },
    portH: () => { const s = __T.sc(); return s === document.scrollingElement ? innerHeight : s.clientHeight; },
    lis: () => [...document.querySelectorAll("#rows > li")],
    // Every mounted row agrees with its record and sits at its prefix-sum offset.
    audit: () => {
      const v = window.__pedilaV, st = v.state(), ul = document.getElementById("rows"), top = ul.getBoundingClientRect().top;
      const bad = [];
      for (const li of __T.lis()) {
        const pos = Number(li.getAttribute("aria-posinset")) - 1;
        const y = li.getBoundingClientRect().top - top;
        if (Math.abs(y - v.offset(pos)) > 1) bad.push({ pos, y, want: v.offset(pos) });
        if (Number(li.getAttribute("aria-setsize")) !== st.M) bad.push({ pos, setsize: li.getAttribute("aria-setsize") });
        const t = li.querySelector("h2").textContent;
        if (!t.endsWith(" " + li.dataset.key.slice(1))) bad.push({ pos, title: t, key: li.dataset.key });
        const b = li.querySelector('[data-step="1"]');
        if (b && b.getAttribute("aria-label") !== "Agregar " + t) bad.push({ pos, label: b.getAttribute("aria-label") });
      }
      return { bad, st, live: __T.lis().length, stats: { ...v.stats } };
    },
    blank: () => {
      const s = __T.sc(), pt = __T.portTop(), pb = pt + __T.portH(), ul = document.getElementById("rows").getBoundingClientRect();
      const top = Math.max(pt, ul.top), bottom = Math.min(pb, ul.bottom);
      const rs = __T.lis().map(l => l.getBoundingClientRect()).filter(r => r.bottom > top && r.top < bottom).sort((a, b) => a.top - b.top);
      let y = top, gap = 0;
      for (const r of rs) { if (r.top > y + 1) gap = Math.max(gap, r.top - y); y = Math.max(y, r.bottom); }
      // Space below the last row is blank only if the list continues.
      const more = s.scrollTop + __T.portH() < s.scrollHeight - 1;
      if (more && bottom > y + 1) gap = Math.max(gap, bottom - y);
      return rs.length || bottom <= top ? gap : bottom - top;
    },
    anchor: () => { const pt = __T.portTop(); const li = __T.lis().map(l => [l, l.getBoundingClientRect()]).filter(([, r]) => r.bottom > pt + 1).sort((a, b) => a[1].top - b[1].top)[0]; return li ? { pos: li[0].getAttribute("aria-posinset"), top: li[1].top - pt } : null; },
  };
};
async function open(arm, { width = 390, height = 844, init = "" } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  const logs = [], errors = [];
  page.on("console", m => logs.push(m.text()));
  page.on("pageerror", e => errors.push(String(e)));
  await page.addInitScript(init + `;(${LIB})()`);
  await page.goto(`${srv.base}/${arm}/`);
  await page.evaluate(() => __T.frames(6));
  return { ctx, page, logs, errors };
}
const audit = page => page.evaluate(() => __T.audit());
async function healthy(page, msg) {
  const a = await audit(page);
  assert.deepEqual(a.bad, [], msg + ": rows disagree with records or offsets");
  assert.ok(a.live <= a.st.cap, `${msg}: live ${a.live} > cap ${a.st.cap}`);
  assert.equal(a.st.mode, "measured", msg + ": unexpected fallback");
  assert.ok(await page.evaluate(() => __T.blank()) <= 1, msg + ": blank region in the viewport");
  return a;
}
const scrollTo = (page, y) => page.evaluate(async y => { __T.sc().scrollTop = y; await __T.frames(4); }, y);

for (const root of ROOTS) {
  const A = k => `t-V-${root}-${k}`;
  test(`${root}: empty and one-row lists`, async () => {
    let { ctx, page } = await open(A("0"));
    assert.equal(await page.evaluate(() => document.getElementById("empty").hidden), false);
    assert.equal((await audit(page)).live, 0);
    await ctx.close();
    ({ ctx, page } = await open(A("one")));
    const a = await healthy(page, "one");
    assert.equal(a.live, 1);
    await ctx.close();
  });

  test(`${root}: narrow long names mount a bounded window with no fallback`, async () => {
    for (const k of ["long", "mixed", "edge"]) for (const width of [320, 390]) {
      const { ctx, page, logs } = await open(A(k), { width });
      await healthy(page, `${k}@${width} top`);
      for (const f of [0.25, 0.5, 0.999]) {
        await page.evaluate(async f => { const s = __T.sc(); s.scrollTop = (s.scrollHeight - s.clientHeight) * f; await __T.frames(6); }, f);
        await healthy(page, `${k}@${width} at ${f}`);
      }
      assert.equal(await page.evaluate(() => document.documentElement.dataset.windowFallback ?? null), null);
      assert.ok(!logs.some(l => l.includes("pedila:")), "no fallback warning");
      assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth > innerWidth + 0.5), false, "no page overflow");
      await ctx.close();
    }
  });

  test(`${root}: jump to last, then top; the end is reachable and stable`, async () => {
    const { ctx, page } = await open(A("long"));
    for (let i = 0; i < 6; i++) await page.evaluate(async () => { const s = __T.sc(); s.scrollTop = s.scrollHeight; await __T.frames(4); });
    const titles = await page.evaluate(() => __T.lis().map(l => l.querySelector("h2").textContent));
    assert.ok(titles.some(t => t.endsWith(" 1999")), "last product mounted");
    const last = await page.evaluate(() => { const l = __T.lis().find(x => x.getAttribute("aria-posinset") === "2000").getBoundingClientRect(); return l.bottom - (__T.portTop() + __T.portH()); });
    assert.ok(last <= 1, `last row inside the port (${last})`);
    await healthy(page, "end");
    await scrollTo(page, 0);
    const a = await healthy(page, "top");
    assert.equal(await page.evaluate(() => __T.anchor().pos), "1");
    assert.ok(a.stats.maxLive <= a.st.cap);
    await ctx.close();
  });

  test(`${root}: one jump to the end lands at the end (all features and reduced)`, async () => {
    // Regression: new spacers made the browser clamp the scroll position
    // between reading it and correcting it, leaving the reader ~800 px short.
    for (const k of ["long", "rlong"]) {
      const { ctx, page } = await open(k === "long" ? A("long") : `t-V-${root}-rlong`, { width: 390, height: 844 });
      const gap = await page.evaluate(async () => {
        const s = __T.sc(); s.scrollTop = s.scrollHeight; await __T.frames(8);
        const l = __T.lis().find(x => x.getAttribute("aria-posinset") === "2000");
        return l ? l.getBoundingClientRect().bottom - (__T.portTop() + __T.portH()) : Infinity;
      });
      assert.ok(gap <= 1, `${k}: last row ends ${gap}px below the port after one jump`);
      await ctx.close();
    }
  });

  test(`${root}: upward scrolling over unmeasured rows keeps the anchor (<= 2 px)`, async () => {
    const { ctx, page } = await open(A("long"));
    await page.evaluate(async () => { const s = __T.sc(); s.scrollTop = s.scrollHeight * 0.6; await __T.frames(6); });
    let worst = 0;
    for (let i = 0; i < 25; i++) {
      const d = await page.evaluate(async () => {
        const s = __T.sc(), a = __T.anchor(), y0 = s.scrollTop;
        if (y0 < 400) return 0;
        s.scrollTop = y0 - 150;
        await __T.frames(5);
        const b = [...document.querySelectorAll("#rows > li")].find(l => l.getAttribute("aria-posinset") === a.pos);
        if (!b) return Infinity;
        // The user asked for 150 px: the old top row must sit exactly 150 px
        // lower on screen, whatever rows above were measured meanwhile.
        return Math.abs((b.getBoundingClientRect().top - __T.portTop()) - (a.top + 150));
      });
      worst = Math.max(worst, d);
    }
    assert.ok(worst <= 2, `anchor displacement ${worst}px`);
    await healthy(page, "after upward pass");
    const css = await page.evaluate(() => [getComputedStyle(document.getElementById("rows")).overflowAnchor, getComputedStyle(__T.sc() === document.scrollingElement ? document.getElementById("rows") : __T.sc()).overflowAnchor]);
    assert.deepEqual(css, ["none", "none"], "rows are never native anchors, so there is no double compensation");
    await ctx.close();
  });

  test(`${root}: focus survives far scrolling; Tab and Shift+Tab continue from the pin`, async () => {
    const { ctx, page } = await open(A("long"));
    await page.focus('#rows > li[aria-posinset="3"] [data-step="1"]');
    for (let i = 0; i < 5; i++) await page.evaluate(async () => { const s = __T.sc(); s.scrollTop = s.scrollHeight; await __T.frames(4); });
    const kept = await page.evaluate(() => { const a = document.activeElement; return { pos: a.closest("li")?.getAttribute("aria-posinset"), step: a.dataset.step, inDoc: document.contains(a) }; });
    assert.deepEqual(kept, { pos: "3", step: "1", inDoc: true });
    const a = await audit(page);
    assert.deepEqual(a.bad, []);
    assert.ok(a.live <= a.st.cap, "pin counted within the cap");
    await page.keyboard.press("Shift+Tab");
    await page.evaluate(() => __T.frames(4));
    const back = await page.evaluate(() => { const a = document.activeElement; const r = a.getBoundingClientRect(); return { pos: a.closest("li")?.getAttribute("aria-posinset"), step: a.dataset.step, visible: r.bottom > __T.portTop() && r.top < __T.portTop() + __T.portH() }; });
    // The minus button is disabled at quantity 0, so focus goes to card 2's plus.
    assert.deepEqual(back, { pos: "2", step: "1", visible: true });
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
    const fwd = await page.evaluate(() => { const a = document.activeElement; return { pos: a.closest("li")?.getAttribute("aria-posinset"), step: a.dataset.step }; });
    assert.equal(fwd.pos, "4", "Tab moves to the next card");
    await healthy(page, "after Tab");
    await ctx.close();
  });

  test(`${root}: recycle X -> Y -> X rebinds every field and keeps quantities`, async () => {
    const { ctx, page } = await open(A("s1000"), { width: 1280, height: 900 });
    await page.click('#rows > li[aria-posinset="2"] [data-step="1"]');
    await page.click('#rows > li[aria-posinset="2"] [data-step="1"]');
    const snap = () => page.evaluate(() => __T.lis().map(l => [l.getAttribute("aria-posinset"), l.querySelector("h2").textContent, l.querySelector("p").textContent, l.querySelector("span")?.textContent ?? null]).sort((a, b) => a[0] - b[0]));
    const x = await snap();
    await scrollTo(page, 40000);
    await healthy(page, "Y");
    await scrollTo(page, 0);
    assert.deepEqual(await snap(), x);
    assert.equal(await page.evaluate(() => document.querySelector('#rows > li[aria-posinset="2"] span').textContent), "2");
    assert.match(await page.evaluate(() => document.getElementById("summary").textContent), /· 2 ·/);
    await ctx.close();
  });

  test(`${root}: font change, delayed content, orientation and zoom re-measure`, async () => {
    const { ctx, page } = await open(A("long"));
    await page.evaluate(async () => { const s = __T.sc(); s.scrollTop = s.scrollHeight * 0.4; await __T.frames(6); });
    const g0 = (await audit(page)).st.gen;
    const before = await page.evaluate(() => __T.anchor());
    await page.evaluate(async () => { document.documentElement.style.fontSize = "125%"; await __T.frames(8); });
    let a = await healthy(page, "font 125%");
    assert.ok(a.st.gen > g0, "font change started a new generation");
    assert.ok(a.st.minH > 80, "minimum height re-read");
    const after1 = await page.evaluate(() => __T.anchor());
    assert.equal(after1.pos, before.pos, "same anchor row after a font change");
    // Delayed content above the anchor: a card above the viewport grows by 60 px.
    const d = await page.evaluate(async () => {
      const pt = __T.portTop();
      const above = __T.lis().filter(l => l.getBoundingClientRect().bottom < pt - 5).at(-1);
      const a = __T.anchor();
      if (!above) return null;
      const x = document.createElement("div"); x.style.height = "60px"; above.append(x);
      await __T.frames(6);
      const b = [...document.querySelectorAll("#rows > li")].find(l => l.getAttribute("aria-posinset") === a.pos);
      const r = Math.abs(b.getBoundingClientRect().top - pt - a.top);
      x.remove(); await __T.frames(4);
      return r;
    });
    if (d !== null) assert.ok(d <= 2, `delayed growth moved the anchor ${d}px`);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.evaluate(() => __T.frames(8));
    a = await healthy(page, "landscape");
    await page.setViewportSize({ width: 195, height: 422 });
    await page.evaluate(() => __T.frames(8));
    await healthy(page, "zoom 200% (half CSS width)");
    await ctx.close();
  });

  test(`${root}: a real delayed image grows a card without moving the anchor`, async () => {
    const { ctx, page } = await open(A("s1000"));
    await page.route(u => u.pathname.startsWith("/img/"), async r => { await new Promise(t => setTimeout(t, 300)); await r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="70"/>' }); });
    await page.evaluate(async () => { __T.sc().scrollTop = 4000; await __T.frames(6); });
    const r = await page.evaluate(async () => {
      const pt = __T.portTop();
      const ups = __T.lis().filter(l => l.getBoundingClientRect().bottom < pt - 5);
      const a = __T.anchor();
      for (const l of ups) { const i = new Image(); i.src = "/img/x.svg?" + l.dataset.key; i.alt = ""; l.append(i); }
      await new Promise(t => setTimeout(t, 900)); await __T.frames(6);
      const b = [...document.querySelectorAll("#rows > li")].find(l => l.getAttribute("aria-posinset") === a.pos);
      return { n: ups.length, d: Math.abs(b.getBoundingClientRect().top - pt - a.top) };
    });
    assert.ok(r.n > 0, "cards above the viewport received images");
    assert.ok(r.d <= 2, `anchor moved ${r.d}px`);
    await ctx.close();
  });

  test(`${root}: rapid scroll + filter + zero matches`, async () => {
    const { ctx, page } = await open(A("long"));
    await page.evaluate(async () => {
      const s = __T.sc(), q = document.getElementById("q");
      const set = v => { q.value = v; q.dispatchEvent(new Event("input", { bubbles: true })); };
      for (let i = 0; i < 40; i++) { s.scrollTop = (i * 7919) % 200000; set(["sopa", "", "zzzz", "jugo", "piña"][i % 5]); if (i % 3 === 0) await __T.frames(1); }
      set("zzzz"); await __T.frames(4);
    });
    let a = await audit(page);
    assert.equal(a.st.M, 0); assert.equal(a.live, 0);
    assert.equal(await page.evaluate(() => document.getElementById("empty").hidden), false);
    assert.equal(await page.evaluate(() => document.getElementById("rows").style.paddingBottom), "0px");
    await page.evaluate(async () => { const q = document.getElementById("q"); q.value = ""; q.dispatchEvent(new Event("input", { bubbles: true })); await __T.frames(6); });
    a = await healthy(page, "cleared");
    assert.equal(await page.evaluate(() => __T.anchor().pos), "1");
    await ctx.close();
  });

  test(`${root}: missing ResizeObserver falls back to full before init, flagged`, async () => {
    const { ctx, page, logs } = await open(A("s200"), { init: "delete window.ResizeObserver" });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.windowFallback), "full:no-resize-observer");
    assert.equal(await page.evaluate(() => document.querySelectorAll("#rows > li").length), 200);
    assert.ok(logs.some(l => l.includes("ResizeObserver unavailable")), "not silent");
    await ctx.close();
  });

  test(`${root}: invalid heights and stale callbacks are rejected; a flood degrades to pages`, async () => {
    const { ctx, page, logs } = await open(A("long"));
    await page.evaluate(() => { window.__pedilaV.inject("stale"); window.__pedilaV.inject("invalid", 3); });
    let a = await healthy(page, "after 3 invalid + 1 stale");
    assert.equal(a.stats.invalid, 3); assert.ok(a.stats.stale >= 1);
    await page.evaluate(() => window.__pedilaV.inject("invalid", 20));
    await page.evaluate(() => __T.frames(3));
    assert.match(await page.evaluate(() => document.documentElement.dataset.windowFallback), /^paged:invalid-height/);
    assert.ok(logs.some(l => l.includes("showing pages of 50")));
    const pg = await page.evaluate(() => ({ live: __T.lis().length, nav: document.querySelector("nav[aria-label]")?.getAttribute("aria-label"), status: document.querySelector("nav [role=status]")?.textContent }));
    assert.ok(pg.live <= 50 && pg.live > 0, "bounded page");
    assert.equal(pg.nav, "Páginas");
    await page.click("nav button:last-of-type");
    assert.match(await page.evaluate(() => document.querySelector("nav [role=status]").textContent), /^\d+–\d+ \/ 2000$/);
    await ctx.close();
  });

  test(`${root}: 100 mount/unmount cycles stay bounded (DOM nodes, pool, live rows)`, async () => {
    const { ctx, page } = await open(A("s5000"), { width: 1280, height: 900 });
    const cdp = await ctx.newCDPSession(page);
    const nodes = async () => { for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage"); return (await cdp.send("Memory.getDOMCounters")).nodes; };
    // Warm-up fills the row pool to its bound; after that, cycles must not grow it.
    const cycles = k => page.evaluate(async k => { const s = __T.sc(); for (let i = 0; i < k; i++) { s.scrollTop = i % 2 ? 0 : s.scrollHeight * ((i % 7) + 1) / 8; await __T.frames(3); } s.scrollTop = 0; await __T.frames(4); }, k);
    await cycles(30);
    const n0 = await nodes();
    await cycles(100);
    const n1 = await nodes();
    const a = await healthy(page, "after 100 cycles");
    assert.ok(a.stats.maxLive <= a.st.cap, `max live ${a.stats.maxLive} <= cap ${a.st.cap}`);
    assert.ok(Math.abs(n1 - n0) <= 20, `DOM nodes ${n0} -> ${n1} after warm-up`);
    await ctx.close();
  });
}
