// Exact comparability archive: HTML, screenshots, payload sizes and a parity
// checklist for E0/EV vs A1r/Vr on the reduced workload (list + search).
// Usage: node browser/v3/exact-archive.mjs --out results/v3/exact/archive
import { mkdirSync, writeFileSync, copyFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { serve } from "../server.mjs";
import { ROOT } from "./arms.mjs";

const argv = process.argv.slice(2);
const OUT = argv[argv.indexOf("--out") + 1];
mkdirSync(OUT, { recursive: true });
const CELLS = [
  ["desktop", ["E0-1000", "EV-1000", "A1r-1000", "Vr-1000", "EV-5000", "Vr-5000"]],
  ["mobile-emulated", ["EVn-long2000", "A1rn-long2000", "Vrn-long2000"]],
];
const dirs = {};
for (const [, arms] of CELLS) for (const a of arms) dirs[a] = join(ROOT, "tmp/v3/arms", a, "dist");
const srv = await serve(dirs);
const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--disable-features=SpareRendererForSitePerProcess"] });
const PROBE = () => {
  const cards = [...document.querySelectorAll("#rows > li:not([hidden]), [data-testid^='p-p']")];
  const box = document.getElementById("list") || document.querySelector("[data-testid='list']");
  const sc = box && ["auto", "scroll"].includes(getComputedStyle(box).overflowY) ? box : document.scrollingElement;
  const h = cards.slice(0, 12).map(c => Math.round(c.getBoundingClientRect().height * 10) / 10);
  const first = cards[0], cs = first && getComputedStyle(first);
  const name = first && (first.querySelector("h2") || first.firstElementChild);
  const ncs = name && getComputedStyle(name);
  const csp = document.querySelector("meta[http-equiv='Content-Security-Policy']")?.content ?? null;
  return { mounted: cards.length, firstHeights: h, port: sc === document.scrollingElement ? { root: "document", h: innerHeight } : { root: "inner", h: sc.clientHeight },
    scrollHeight: sc.scrollHeight, card: cs && { paddingTop: cs.paddingTop, paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, borderBottom: cs.borderBottomWidth },
    nameFont: ncs && { family: ncs.fontFamily, size: ncs.fontSize, weight: ncs.fontWeight, lineHeight: ncs.lineHeight },
    csp, scripts: [...document.scripts].map(s => (s.src ? "src" : "inline") + ":" + (s.type || "classic")) };
};
const rows = [];
for (const [profile, arms] of CELLS) for (const arm of arms) {
  const mobile = profile !== "desktop";
  const ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const resp = await page.goto(`${srv.base}/${arm}/`, { waitUntil: "load" });
  await page.waitForTimeout(400);
  const headers = resp.headers();
  const top = await page.evaluate(PROBE);
  await page.screenshot({ path: join(OUT, `${arm}-top.png`) });
  const q = await page.$("#q, [data-testid='q']");
  await q.fill("Sopa"); await page.waitForTimeout(300);
  const search = await page.evaluate(() => { const c = [...document.querySelectorAll("#rows > li:not([hidden]), [data-testid^='p-p']")]; const s = c[0]?.getAttribute("aria-setsize"); return { visibleCards: c.length, setsize: s === null || s === undefined ? null : Number(s) }; });
  await page.screenshot({ path: join(OUT, `${arm}-search.png`) });
  await q.fill(""); await page.waitForTimeout(300);
  const menu = JSON.parse(readFileSync(join(ROOT, "tmp/v3/arms", arm, "menu.json"), "utf8")).products;
  const expected = menu.filter(p => p.name.toLowerCase().includes("sopa")).length;
  if (existsSync(join(dirs[arm], "index.html"))) copyFileSync(join(dirs[arm], "index.html"), join(OUT, `${arm}.html`));
  rows.push({ profile, arm, contentEncoding: headers["content-encoding"] ?? null, cacheControl: headers["cache-control"] ?? null, top, search: { ...search, expected } });
  console.log(arm, JSON.stringify({ mounted: top.mounted, h: top.firstHeights.slice(0, 4), port: top.port, search, expected }));
  await ctx.close();
}
await browser.close(); await srv.close();
writeFileSync(join(OUT, "checklist.json"), JSON.stringify({ note: "Same server (gzip 9, no-store) for every arm. Search: Exact matches name.includes(lowercased query); Pedila matches a normalized (accent-folded) name. Counts are compared against the plain includes count.", rows }, null, 1) + "\n");
