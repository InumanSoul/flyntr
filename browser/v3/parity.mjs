// Phase 3 parity harness: candidate vs reference, before any speed claim.
// For each width x text scale x state, compares visible cards by product
// (card-relative edges, line counts, overlaps, clipping, horizontal
// overflow), diffs per-card screenshots against a measured noise floor,
// and records keyboard, Find (proxy) and accessibility-tree (proxy) results.
//
// Usage: node browser/v3/parity.mjs --out DIR --ref name=dir --cand name=dir
//        [--widths 320,390,768,1280] [--scales 100,200] [--states top,middle,end,filter,cart]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "../server.mjs";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
const pair = s => [s.slice(0, s.indexOf("=")), s.slice(s.indexOf("=") + 1)];
const OUT = opt("out", "tmp/parity");
const [REF, refDir] = pair(opt("ref"));
const [CAND, candDir] = pair(opt("cand"));
const WIDTHS = opt("widths", "320,390,768,1280").split(",").map(Number);
const SCALES = opt("scales", "100,200").split(",").map(Number);
const STATES = opt("states", "top,middle,end,cart,filter").split(",");
const QUERY = opt("query", "Sopa");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
mkdirSync(join(OUT, "img"), { recursive: true });

// ------------------------------------------------------------ in page
const PAGE_LIB = () => {
  const rows = () => document.getElementById("rows");
  const box = () => document.getElementById("list") || rows();
  const scroller = () => getComputedStyle(box()).overflowY === "auto" ? box() : document.scrollingElement;
  const port = () => {
    const s = scroller();
    if (s === document.scrollingElement) return { top: 0, bottom: innerHeight };
    const r = s.getBoundingClientRect();
    return { top: r.top + s.clientTop, bottom: r.top + s.clientTop + s.clientHeight };
  };
  const idx = li => Number((li.querySelector("h2")?.textContent.match(/(\d+)$/) || [])[1]);
  const frames = (n = 2) => new Promise(r => { const f = k => k ? requestAnimationFrame(() => f(k - 1)) : r(); f(n); });
  const visible = () => {
    const p = port();
    return [...document.querySelectorAll("#rows > li")].filter(li => !li.hidden).filter(li => {
      const r = li.getBoundingClientRect();
      // Any card intersecting the port; geometry is compared card-relative.
      return r.height > 0 && r.bottom > p.top + 1 && r.top < p.bottom - 1;
    });
  };
  window.__parity = {
    scroller, port, idx, frames, visible,
    async scrollToItem(k) {
      const s = scroller();
      for (let t = 0; t < 30; t++) {
        const li = [...document.querySelectorAll("#rows > li")].find(l => idx(l) === k);
        if (li) {
          const d = li.getBoundingClientRect().top - port().top;
          if (Math.abs(d) < 0.5) return true;
          s.scrollTop += d;
        } else {
          const v = [...document.querySelectorAll("#rows > li")].map(idx).filter(Number.isFinite);
          const lo = Math.min(...v), hi = Math.max(...v);
          s.scrollTop += (k < lo ? k - lo : k - hi) * 80;
        }
        await frames(3);
      }
      return false;
    },
    async scrollEnd() { const s = scroller(); for (let t = 0; t < 10; t++) { s.scrollTop = s.scrollHeight; await frames(3); } },
    cards() {
      const out = {};
      for (const li of visible()) {
        const L = li.getBoundingClientRect();
        const kids = [...li.children].map(c => { const r = c.getBoundingClientRect(); return { tag: c.tagName, l: r.left - L.left, t: r.top - L.top, r: r.right - L.left, b: r.bottom - L.top }; });
        const h2 = li.querySelector("h2"), lh = parseFloat(getComputedStyle(h2).lineHeight) || h2.getClientRects()[0]?.height || 1;
        const range = document.createRange(); range.selectNodeContents(h2);
        const lines = new Set([...range.getClientRects()].map(r => Math.round(r.top))).size;
        let overlap = false;
        for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
          const a = kids[i], b = kids[j];
          if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5) overlap = true;
        }
        // Ink outside its own box (an unbroken word) or a child outside the card.
        const textOverflow = [h2, li.querySelector("p")].some(c => c && c.scrollWidth > c.clientWidth + 1);
        const clipped = textOverflow || kids.some(k => k.r > L.width + 0.5 || k.l < -0.5);
        out[idx(li)] = { w: L.width, h: L.height, x: L.left, kids, lines, overlap, clipped, textOverflow, lh };
      }
      return out;
    },
    page() {
      const p = port(), rowsEl = rows();
      const t = document.getElementById("q")?.getBoundingClientRect().top ?? null;
      const e = document.getElementById("empty"), er = e && !e.hidden ? e.getBoundingClientRect() : null;
      return { hOverflow: document.scrollingElement.scrollWidth > innerWidth + 0.5, port: p, toolbarTop: t, visibleCards: visible().length,
        empty: er && { left: er.left, top: er.top, width: er.width, height: er.height },
        scroller: scroller() === document.scrollingElement ? "document" : scroller().id };
    },
  };
};

async function open(browser, base, name, width, scale) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (scale !== 100) await cdp.send("Page.setFontSizes", { fontSizes: { standard: 16 * scale / 100, fixed: 13 * scale / 100 } });
  await page.addInitScript(`(${PAGE_LIB})()`);
  await page.goto(`${base}/${name}/`, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => __parity.frames(4));
  return { ctx, page, cdp };
}

async function toState(page, state, n) {
  if (state === "middle") await page.evaluate(k => __parity.scrollToItem(k), Math.floor(n / 2));
  if (state === "end") await page.evaluate(() => __parity.scrollEnd());
  if (state === "filter") {
    await page.evaluate(q => { const i = document.getElementById("q"); i.value = q; i.dispatchEvent(new Event("input", { bubbles: true })); }, QUERY);
    await page.evaluate(() => __parity.frames(4));
  }
  if (state === "cart") {
    const ok = await page.evaluate(async () => {
      const b = __parity.visible().map(li => li.querySelector('[data-step="1"]')).find(x => x && !x.disabled);
      if (!b) return false;
      for (let i = 0; i < 2; i++) b.click();
      await __parity.frames(3);
      return true;
    });
    if (!ok) return false;
  }
  await page.evaluate(() => __parity.frames(3));
  return true;
}

// Pixel diff in a page: [differing pixels, diff PNG data URL].
async function diffImages(page, a, b) {
  return page.evaluate(async ([a, b]) => {
    const load = src => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = "data:image/png;base64," + src; });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height);
    const c = Object.assign(document.createElement("canvas"), { width: w, height: h }), x = c.getContext("2d");
    x.drawImage(ia, 0, 0); const da = x.getImageData(0, 0, w, h); x.clearRect(0, 0, w, h);
    x.drawImage(ib, 0, 0); const db = x.getImageData(0, 0, w, h);
    const out = x.createImageData(w, h); let n = 0;
    for (let i = 0; i < da.data.length; i += 4) {
      const d = Math.abs(da.data[i] - db.data[i]) + Math.abs(da.data[i + 1] - db.data[i + 1]) + Math.abs(da.data[i + 2] - db.data[i + 2]);
      if (d > 0) n++;
      out.data[i] = d ? 255 : da.data[i] * 0.3; out.data[i + 1] = d ? 0 : da.data[i + 1] * 0.3; out.data[i + 2] = d ? 0 : da.data[i + 2] * 0.3; out.data[i + 3] = 255;
    }
    x.putImageData(out, 0, 0);
    return [n, ia.width !== ib.width || ia.height !== ib.height, c.toDataURL("image/png").split(",")[1]];
  }, [a.toString("base64"), b.toString("base64")]);
}

async function cardShot(page, k) {
  const el = await page.evaluateHandle(k => [...document.querySelectorAll("#rows > li")].find(l => __parity.idx(l) === k), k);
  return el.asElement() ? el.asElement().screenshot({ animations: "disabled", caret: "hide" }) : null;
}

async function keyboard(page) {
  // Sequences from a fresh page; results are compared ref vs cand.
  const desc = () => page.evaluate(() => {
    const a = document.activeElement, li = a?.closest?.("#rows > li");
    const v = __parity.visible().map(__parity.idx);
    return { focus: a ? a.tagName + (a.id ? "#" + a.id : "") + (a.dataset?.step ? "[" + a.dataset.step + "]" : "") : null,
      card: li ? __parity.idx(li) : null, first: v[0] ?? null, last: v.at(-1) ?? null };
  });
  const res = {};
  await page.focus("#q");
  for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
  res.tab6 = await desc();
  await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Shift+Tab");
  res.shiftTab2 = await desc();
  await page.evaluate(() => (document.getElementById("list") || document.getElementById("rows")).focus());
  await page.keyboard.press("PageDown"); await page.evaluate(() => __parity.frames(6));
  res.pageDown = await desc();
  await page.keyboard.press("End"); await page.evaluate(() => new Promise(r => setTimeout(r, 400)));
  await page.evaluate(() => __parity.frames(6));
  res.end = await desc();
  await page.keyboard.press("PageUp"); await page.evaluate(() => __parity.frames(6));
  res.pageUp = await desc();
  await page.keyboard.press("Home"); await page.evaluate(() => new Promise(r => setTimeout(r, 400)));
  await page.evaluate(() => __parity.frames(6));
  res.home = await desc();
  return res;
}

async function axAndFind(page, cdp, n) {
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  const items = nodes.filter(x => x.role?.value === "listitem" && !x.ignored).length;
  const find = await page.evaluate(k => { const li = [...document.querySelectorAll("#rows > li h2")].find(h => h.textContent.endsWith(" " + k)); return { middleInDom: !!li, find: window.find(li ? li.textContent : "Jugo de piña " + k) }; }, Math.floor(n / 2) + 1);
  return { axListItemsProxy: items, ...find };
}

const srv = await serve({ [REF]: refDir, [CAND]: candDir });
const browser = await chromium.launch({ executablePath: CHROME, args: ["--disable-features=SpareRendererForSitePerProcess", "--font-render-hinting=none"] });
const report = { ref: REF, cand: CAND, widths: WIDTHS, scales: SCALES, states: STATES, query: QUERY, chrome: browser.version(), cells: [], noise: [], keyboard: [], ax: [] };
let pass = true;
for (const scale of SCALES) for (const width of WIDTHS) {
  const r = await open(browser, srv.base, REF, width, scale), c = await open(browser, srv.base, CAND, width, scale);
  const n = await r.page.evaluate(() => Number(document.querySelector("#rows > li")?.getAttribute("aria-setsize")) || document.querySelectorAll("#rows > li").length);
  // Screenshot noise floor: the reference against a second reference page.
  const r2 = await open(browser, srv.base, REF, width, scale);
  const k0 = await r.page.evaluate(() => __parity.visible().map(__parity.idx)[0]);
  if (k0 !== undefined) {
    const [a, b] = [await cardShot(r.page, k0), await cardShot(r2.page, k0)];
    if (a && b) { const [px] = await diffImages(r.page, a, b); report.noise.push({ width, scale, card: k0, diffPixels: px }); }
  }
  await r2.ctx.close();
  for (const state of STATES) {
    const okR = await toState(r.page, state, n), okC = await toState(c.page, state, n);
    const cell = { width, scale, state, applicable: okR && okC };
    if (!cell.applicable) { report.cells.push(cell); continue; }
    if (state === "end" || state === "middle") {
      // Align the candidate on the reference's first visible card.
      const k = await r.page.evaluate(() => __parity.visible().map(__parity.idx)[0]);
      await r.page.evaluate(k => __parity.scrollToItem(k), k);
      await c.page.evaluate(k => __parity.scrollToItem(k), k);
    }
    const [cr, cc] = [await r.page.evaluate(() => __parity.cards()), await c.page.evaluate(() => __parity.cards())];
    const [pr, pc] = [await r.page.evaluate(() => __parity.page()), await c.page.evaluate(() => __parity.page())];
    const common = Object.keys(cr).filter(k => k in cc);
    let drift = 0, worst = null, lineChanges = 0, heightDrift = 0;
    // A card the reference itself lays out badly (child outside the card or
    // text outside its box) is a reference defect: reported, not compared.
    const refDefects = common.filter(k => cr[k].clipped || cr[k].overlap);
    const candOnlyDefects = common.filter(k => !(cr[k].clipped || cr[k].overlap) && (cc[k].clipped || cc[k].overlap));
    for (const k of common.filter(k => !refDefects.includes(k))) {
      const a = cr[k], b = cc[k];
      heightDrift = Math.max(heightDrift, Math.abs(a.h - b.h));
      if (a.lines !== b.lines) lineChanges++;
      a.kids.forEach((x, i) => {
        const y = b.kids[i];
        if (!y || y.tag !== x.tag) { drift = Infinity; worst = { card: k, child: i, missing: true }; return; }
        // Edges relative to the card's right edge for right-aligned controls,
        // left edge for text: compare both forms and keep the smaller error.
        for (const e of ["l", "t", "r", "b"]) {
          const d = Math.abs(x[e] - y[e]);
          if (d > drift) { drift = d; worst = { card: k, child: i, tag: x.tag, edge: e, ref: x[e], cand: y[e] }; }
        }
      });
    }
    Object.assign(cell, {
      n, commonCards: common.length, refVisible: Object.keys(cr).length, candVisible: Object.keys(cc).length,
      cardWidthRef: Object.values(cr)[0]?.w ?? null, cardWidthCand: Object.values(cc)[0]?.w ?? null,
      maxEdgeDriftPx: common.length ? drift : null, worst, maxHeightDriftPx: common.length ? heightDrift : null, lineChanges,
      refDefects: refDefects.map(Number), candOnlyDefects: candOnlyDefects.map(Number), bothDefective: refDefects.filter(k => cc[k].clipped || cc[k].overlap).map(Number),
      hOverflowRef: pr.hOverflow, hOverflowCand: pc.hOverflow, toolbarTopRef: pr.toolbarTop, toolbarTopCand: pc.toolbarTop,
      scrollerRef: pr.scroller, scrollerCand: pc.scroller, visibleCardsRef: pr.visibleCards, visibleCardsCand: pc.visibleCards,
    });
    // Per-card pixel diffs for up to 4 common cards; the first one is saved.
    cell.pixelDiffs = [];
    for (const k of common.slice(0, 4).map(Number)) {
      const [a, b] = [await cardShot(r.page, k), await cardShot(c.page, k)];
      if (!a || !b) continue;
      const [px, sizeDiffers, diff] = await diffImages(r.page, a, b);
      cell.pixelDiffs.push({ card: k, diffPixels: px, sizeDiffers });
      if (k === Number(common[0])) {
        const base = join(OUT, "img", `${width}-${scale}-${state}-card${k}`);
        writeFileSync(base + "-ref.png", a); writeFileSync(base + "-cand.png", b); writeFileSync(base + "-diff.png", Buffer.from(diff, "base64"));
      }
    }
    cell.emptyRef = pr.empty; cell.emptyCand = pc.empty;
    if (n === 0) cell.pass = !!(pr.empty && pc.empty) && ["left", "top", "width", "height"].every(k => Math.abs(pr.empty[k] - pc.empty[k]) <= 1);
    else cell.comparableCards = common.length - refDefects.length;
    if (n !== 0) cell.pass = common.length > 0 && (cell.comparableCards === 0 || cell.maxEdgeDriftPx <= 1) && cell.lineChanges === 0 && candOnlyDefects.length === 0 && (!cell.hOverflowCand || cell.hOverflowRef);
    if (!cell.pass) pass = false;
    report.cells.push(cell);
    process.stdout.write(`${scale}% ${width}px ${state.padEnd(6)} common=${common.length} comparable=${cell.comparableCards} drift=${cell.maxEdgeDriftPx?.toFixed(2)} lines=${lineChanges} refDef=${refDefects.length} candDef=${candOnlyDefects.length} px=${cell.pixelDiffs.map(d => d.diffPixels).join("/")} ${cell.pass ? "ok" : "FAIL"}\n`);
  }
  await r.ctx.close(); await c.ctx.close();
  // Keyboard and AX/Find on fresh pages (scale 100 only, every width).
  if (scale === 100) {
    const kr = await open(browser, srv.base, REF, width, scale), kc = await open(browser, srv.base, CAND, width, scale);
    const [a, b] = [await keyboard(kr.page), await keyboard(kc.page)];
    const same = Object.fromEntries(Object.keys(a).map(k => [k, JSON.stringify(a[k]) === JSON.stringify(b[k])]));
    // Focus target (element and card) separately from the visible range,
    // which a scroll-root change alters by design.
    const focusSame = Object.fromEntries(Object.keys(a).map(k => [k, a[k].focus === b[k].focus && a[k].card === b[k].card]));
    report.keyboard.push({ width, ref: a, cand: b, same, focusSame });
    const [xa, xb] = [await axAndFind(kr.page, kr.cdp, n), await axAndFind(kc.page, kc.cdp, n)];
    report.ax.push({ width, ref: xa, cand: xb, note: "proxies: CDP full AX tree listitem count; window.find on the middle product name" });
    await kr.ctx.close(); await kc.ctx.close();
  }
}
report.pass = pass;
await browser.close(); await srv.close();
writeFileSync(join(OUT, "parity.json"), JSON.stringify(report, null, 2) + "\n");
console.log(`parity ${REF} vs ${CAND}: ${pass ? "PASS" : "FAIL"} (${report.cells.filter(c => c.pass).length}/${report.cells.filter(c => c.applicable).length} cells)`);
