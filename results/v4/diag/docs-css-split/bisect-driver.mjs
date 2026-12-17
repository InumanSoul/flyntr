import { chromium } from "/home/user/pedila/browser/v4/pw.mjs";
import { serve } from "/home/user/pedila/benchmarks/server.mjs";
const names = ["full", "w700", "nogrid", "nodark", "mincss"];
const srv = await serve(Object.fromEntries(names.map(n => [n, "/tmp/css/" + n])));
const res = Object.fromEntries(names.map(n => [n, []]));
for (let i = 0; i < 16; i++) for (const a of i % 2 ? [...names].reverse() : names) {
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-first-run", "--disable-features=SpareRendererForSitePerProcess"] });
  const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
  await p.goto(`${srv.base}/${a}/`, { waitUntil: "load" }); await p.waitForTimeout(300);
  res[a].push(await p.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null));
  await b.close();
}
const med = xs => { xs = xs.filter(x => x != null).sort((a, b) => a - b); return xs[xs.length >> 1]; };
for (const a of names) console.log(a.padEnd(7), "fcp", med(res[a]), JSON.stringify(res[a]));
process.exit(0);
