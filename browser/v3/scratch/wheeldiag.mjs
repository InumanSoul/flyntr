import { chromium } from "playwright";
import { serve } from "../../server.mjs";
const arm = process.argv[2] || "A1-holdout-2000";
const srv = await serve({ [arm]: `/home/user/pedila/tmp/v3/arms/${arm}/dist` });
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const p = await ctx.newPage();
await p.goto(`${srv.base}/${arm}/`); await p.waitForTimeout(500);
const r = await p.evaluate(() => {
  const box = document.getElementById("list"); const sc = ["auto","scroll"].includes(getComputedStyle(box).overflowY) ? box : document.scrollingElement;
  const s = sc.getBoundingClientRect(), b = box.getBoundingClientRect();
  const [t, bt] = sc === document.scrollingElement ? [0, innerHeight] : [s.top + sc.clientTop, s.top + sc.clientTop + sc.clientHeight];
  const top = Math.max(t, b.top), bot = Math.min(bt, b.bottom), l = b.left, rr = b.right;
  const pts = [top + 4, (top + bot) / 2, bot - 4].map(y => { const el = document.elementFromPoint((l + rr) / 2, y); return [Math.round(y), el?.tagName, el?.id, !!el?.closest("#rows > li")]; });
  return { innerWidth, innerHeight, vv: [visualViewport.width, visualViewport.height, visualViewport.scale], top, bot, l, rr, pts, scroller: sc.id || sc.tagName };
});
console.log(JSON.stringify(r));
const before = await p.evaluate(() => document.getElementById("list").scrollTop);
await p.mouse.move(195, 500); for (let i = 0; i < 5; i++) { await p.mouse.wheel(0, 200); await p.waitForTimeout(30); }
console.log("scrollTop", before, await p.evaluate(() => document.getElementById("list").scrollTop));
await b.close(); await srv.close();
