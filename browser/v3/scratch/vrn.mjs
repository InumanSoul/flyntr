import { chromium } from "playwright";
import { serve } from "/home/user/pedila/browser/server.mjs";
const arm = process.argv[2] || "Vrn-long2000";
const srv = await serve({ [arm]: `/home/user/pedila/tmp/v3/arms/${arm}/dist` });
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const p = await ctx.newPage(); const cdp = await ctx.newCDPSession(p);
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
await p.goto(`${srv.base}/${arm}/`); await p.waitForTimeout(500);
for (let k = 0; k < 3; k++) {
const r = await p.evaluate(async () => {
  const s = document.getElementById("list"); const fr = n => new Promise(r => { const f = k => k ? requestAnimationFrame(() => f(k - 1)) : r(); f(n); });
  s.scrollTop = s.scrollHeight; const out = [];
  for (let i = 0; i < 12; i++) { await fr(1); const lis = [...document.querySelectorAll("#rows > li")]; const st = window.__pedilaV?.state(); out.push([JSON.stringify(st && {vs: st.vs|0, H: st.H, total: st.total|0, est: st.est|0, minH: st.minH, first: st.first, end: st.end, fx: __pedilaV.stats.anchorFixes}), s.scrollTop|0, s.scrollHeight, s.clientHeight, lis.at(-1)?.querySelector("h2")?.textContent.match(/\d+$/)?.[0], lis.at(-1)?.getBoundingClientRect().bottom|0, s.getBoundingClientRect().bottom|0]); }
  return out;
});
console.log(r.map(x => x.join(",")).join("\n")); console.log("--");
}
await b.close(); await srv.close();
