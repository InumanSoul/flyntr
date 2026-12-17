// Phase 4.4: the documentation site built by `flyntr build`. Artifact
// inspection plus real request logs, scripting off, links, keyboard,
// narrow overflow, determinism and stale-output removal.
//   node --test --test-concurrency=1 browser/v4/docs.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { serve } from "../../benchmarks/server.mjs";
import { ROOT } from "../../benchmarks/arms.mjs";
import { launch } from "./lib.mjs";

const BIN = join(ROOT, "target/release/flyntr");
const OUT = join(ROOT, "tmp/v4/docs-test");
const build = (app, out) => execFileSync(BIN, ["build", join(ROOT, "examples/documentation", app), "--out", out]);
const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p).map(x => n + "/" + x) : [n]; }).sort();
const hashes = d => Object.fromEntries(walk(d).map(f => [f, createHash("sha256").update(readFileSync(join(d, f))).digest("hex")]));
const PAGES = ["", "getting-started/", "architecture/", "benchmarks/", "cli/"];
let srv, browser;
before(async () => {
  rmSync(OUT, { recursive: true, force: true });
  build("app.json", join(OUT, "default"));
  build("app.json", join(OUT, "default2"));
  build("app-search.json", join(OUT, "search"));
  srv = await serve({ d: join(OUT, "default"), s: join(OUT, "search") });
  browser = await launch();
});
after(async () => { await browser?.close(); await srv?.close(); });

test("default build: zero executable JS, no hydration payload, no collection runtime", () => {
  const files = walk(join(OUT, "default"));
  assert.deepEqual(files.filter(f => /\.(m?js)$/.test(f)), []);
  for (const f of files.filter(f => f.endsWith(".html"))) {
    const h = readFileSync(join(OUT, "default", f), "utf8");
    assert.doesNotMatch(h, /<script/i, f);
    assert.doesNotMatch(h, /\son[a-z]+=/i, f + ": inline handler");
    assert.doesNotMatch(h, /https?:\/\/(?!127\.0\.0\.1)/, f + ": external URL in markup");
  }
  const m = JSON.parse(readFileSync(join(OUT, "default/fragments.json"), "utf8"));
  assert.deepEqual(m.fragments, []);
  assert.equal(m.collectionRuntime, false);
});

test("deterministic: two builds are byte-identical", () => {
  assert.deepEqual(hashes(join(OUT, "default")), hashes(join(OUT, "default2")));
});

test("request log: only HTML and one stylesheet, with and without scripting", async () => {
  for (const js of [true, false]) {
    const ctx = await browser.newContext({ javaScriptEnabled: js });
    const page = await ctx.newPage();
    const reqs = [];
    page.on("request", r => reqs.push(new URL(r.url()).pathname + " " + r.resourceType()));
    for (const p of PAGES) await page.goto(`${srv.base}/d/${p}`, { waitUntil: "load" });
    assert.ok(reqs.every(r => /\.css stylesheet$|\/ document$|\.html document$/.test(r)), reqs.join("\n"));
    assert.ok(!reqs.some(r => r.includes("search")), "no search index request");
    await ctx.close();
  }
});

test("scripting off: navigation, skip link and heading anchors work", async () => {
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const page = await ctx.newPage();
  await page.goto(`${srv.base}/d/`);
  for (const [label, path] of [["Getting started", "/d/getting-started/"], ["Architecture", "/d/architecture/"], ["CLI reference", "/d/cli/"], ["Home", "/d/"]]) {
    await page.click(`nav >> text="${label}"`);
    assert.equal(new URL(page.url()).pathname, path);
    assert.equal(await page.getAttribute(`nav a[aria-current=page]`, "href") !== null, true);
  }
  await page.goto(`${srv.base}/d/getting-started/`);
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.className), "skip");
  await page.keyboard.press("Enter");
  assert.equal(new URL(page.url()).hash, "#main");
  const anchors = await page.$$eval("h2[id] a.anchor", as => as.map(a => [a.getAttribute("href"), a.closest("h2").id]));
  assert.ok(anchors.length >= 3);
  for (const [href, id] of anchors) assert.equal(href, "#" + id);
  await ctx.close();
});

test("no broken links or anchors", async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const seen = new Set();
  for (const p of PAGES) {
    await page.goto(`${srv.base}/d/${p}`);
    const links = await page.$$eval("a[href]", as => as.map(a => a.href));
    for (const l of links) {
      const u = new URL(l);
      if (u.origin !== srv.base) continue;
      const key = u.pathname + u.hash;
      if (seen.has(key)) continue;
      seen.add(key);
      const r = await ctx.request.get(u.origin + u.pathname);
      assert.equal(r.status(), 200, "broken link " + l + " on " + p);
      if (u.hash && u.hash !== "#main") {
        const html = await r.text();
        assert.ok(html.includes(`id="${decodeURIComponent(u.hash.slice(1))}"`), "missing anchor " + l);
      }
    }
  }
  assert.ok(seen.size >= PAGES.length);
  await ctx.close();
});

test("keyboard traversal reaches every nav link with visible focus", async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${srv.base}/d/`);
  const reached = new Set();
  for (let k = 0; k < 30; k++) {
    await page.keyboard.press("Tab");
    const r = await page.evaluate(() => { const a = document.activeElement, s = getComputedStyle(a); return [a.closest("nav") ? a.textContent : null, s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0]; });
    if (r[0]) { reached.add(r[0]); assert.ok(r[1], "focus outline on " + r[0]); }
  }
  assert.deepEqual([...reached].sort(), ["Architecture", "Benchmarks", "CLI reference", "Getting started", "Home"]);
  await ctx.close();
});

test("narrow 390 px: no horizontal page overflow; code blocks scroll inside", async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true });
  const page = await ctx.newPage();
  for (const p of PAGES) {
    await page.goto(`${srv.base}/d/${p}`);
    const o = await page.evaluate(() => [document.scrollingElement.scrollWidth, innerWidth, [...document.querySelectorAll("pre")].every(e => getComputedStyle(e).overflowX === "auto")]);
    assert.ok(o[0] <= o[1], `${p}: page overflows (${o[0]} > ${o[1]})`);
    assert.ok(o[2]);
  }
  await ctx.close();
});

test("dark theme follows the system setting", async () => {
  const ctx = await browser.newContext({ colorScheme: "dark" });
  const page = await ctx.newPage();
  await page.goto(`${srv.base}/d/`);
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(bg, "rgb(22, 18, 31)");
  await ctx.close();
});

test("search variant: index fetched on first use only; results link to pages", async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const reqs = [];
  page.on("request", r => reqs.push(new URL(r.url()).pathname));
  await page.goto(`${srv.base}/s/architecture/`, { waitUntil: "load" });
  assert.ok(reqs.includes("/s/search.js"));
  assert.ok(!reqs.includes("/s/search-index.json"), "no index before use");
  await page.fill("#sq", "resizeobserver");
  await page.waitForSelector("#hits a");
  assert.ok(reqs.includes("/s/search-index.json"));
  const href = await page.getAttribute("#hits a", "href");
  assert.match(href, /architecture\//);
  await ctx.close();
});

test("rebuilding without search into the same directory removes the search artifacts", () => {
  const dir = join(OUT, "rebuild");
  build("app-search.json", dir);
  assert.ok(existsSync(join(dir, "search.js")) && existsSync(join(dir, "search-index.json")));
  build("app.json", dir);
  assert.ok(!existsSync(join(dir, "search.js")) && !existsSync(join(dir, "search-index.json")));
  assert.deepEqual(hashes(dir), Object.fromEntries(Object.entries(hashes(join(OUT, "default")))));
});
