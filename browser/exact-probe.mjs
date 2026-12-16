// Functional probes for the pinned Expo Exact builds vs matched pedilac
// builds (all features off: a static list of name + price).
// Usage: node browser/exact-probe.mjs <outDir> name=dir ...
// Records: elements, product names in initial HTML / DOM / AX tree,
// window.find() (proxy for Ctrl+F; real Find UI cannot be driven headless),
// script resources, listeners, and whether a scroll to the middle shows the
// middle product.
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "./server.mjs";

const [out, ...pairs] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const dirs = Object.fromEntries(pairs.map(p => p.split("=")));
const srv = await serve(dirs);
const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--disable-component-update", "--disable-background-networking"] });
const results = {};
for (const [name, dir] of Object.entries(dirs)) {
  const n = Number(name.match(/(\d+)$/)[1]);
  const html = readFileSync(join(dir, "index.html"), "utf8");
  const nameRe = i => new RegExp(`>(Lomito árabe|Jugo de piña|Sopa paraguaya) ${i}<`);
  let inHtml = 0; for (let i = 0; i < n; i++) if (nameRe(i).test(html)) inHtml++;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(String(e)));
  const requests = []; page.on("request", r => requests.push(r.url().replace(srv.base, "")));
  await page.goto(`${srv.base}/${name}/`, { waitUntil: "load" });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const cdp = await ctx.newCDPSession(page);
  const dom = await cdp.send("Memory.getDOMCounters");
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  const axNames = new Set(nodes.map(x => x.name?.value).filter(v => v && /^(Lomito árabe|Jugo de piña|Sopa paraguaya) \d+$/.test(v)));
  const mid = Math.floor(n / 2), last = n - 1;
  const label = i => `${["Lomito árabe", "Jugo de piña", "Sopa paraguaya"][i % 3]} ${i}`;
  const page1 = await page.evaluate(({ midName, lastName }) => {
    const texts = [...document.querySelectorAll("body *")].filter(e => e.children.length === 0).map(e => e.textContent);
    const inDom = new Set(texts.filter(t => /^(Lomito árabe|Jugo de piña|Sopa paraguaya) \d+$/.test(t))).size;
    const findMid = window.find(midName, false, false, true); getSelection().removeAllRanges();
    const findLast = window.find(lastName, false, false, true); getSelection().removeAllRanges();
    const scripts = [...document.scripts].map(s => ({ src: s.src || null, inlineBytes: s.src ? 0 : s.textContent.length, type: s.type || null }));
    return { elements: document.getElementsByTagName("*").length, inDom, findMid, findLast, scripts };
  }, { midName: label(mid), lastName: label(last) });
  // scroll the scrollable ancestor of the first product to the middle
  const scroll = await page.evaluate(async ({ midName }) => {
    const leaf = [...document.querySelectorAll("body *")].find(e => e.children.length === 0 && /^(Lomito árabe|Jugo de piña|Sopa paraguaya) 0$/.test(e.textContent));
    let el = leaf; while (el && !(el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
    const scroller = el || document.scrollingElement;
    const t = performance.now();
    scroller.scrollTop = scroller.scrollHeight / 2 - scroller.clientHeight / 2;
    for (let i = 0; i < 6; i++) await new Promise(r => requestAnimationFrame(r));
    const vis = [...document.querySelectorAll("body *")].filter(e => e.children.length === 0 && /^(Lomito árabe|Jugo de piña|Sopa paraguaya) \d+$/.test(e.textContent)).filter(e => {
      const r = e.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight; }).map(e => Number(e.textContent.split(" ").pop()));
    return { scroller: scroller === document.scrollingElement ? "document" : scroller.tagName.toLowerCase(), visibleMin: vis.length ? Math.min(...vis) : null, visibleMax: vis.length ? Math.max(...vis) : null, mountedAfter: document.getElementsByTagName("*").length, ms: performance.now() - t };
  }, { midName: label(mid) });
  results[name] = { products: n, namesInInitialHtml: inHtml, ...page1, axProductNames: axNames.size, jsEventListeners: dom.jsEventListeners, domNodes: dom.nodes,
    requests, pageErrors: errors, scrollToMiddle: scroll };
  await ctx.close();
  console.log(name, JSON.stringify({ inHtml, inDom: page1.inDom, ax: axNames.size, find: [page1.findMid, page1.findLast], el: page1.elements, listeners: dom.jsEventListeners, scroll, errors: errors.length }));
}
await browser.close(); await srv.close();
writeFileSync(join(out, "probe.json"), JSON.stringify({ chrome: browser.version(), date: new Date().toISOString(), method: "window.find(name,caseSensitive=false,backwards=false,wrap=true) is a proxy for native Find; AX names via CDP Accessibility.getFullAXTree", results }, null, 2) + "\n");
