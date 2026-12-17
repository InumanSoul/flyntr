// Screenshots of the three examples and the two inventory controls (local
// builds, synthetic data). Usage: node benchmarks/screenshots.mjs [--out results/v4/screenshots]
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { chromium } from "../browser/v4/pw.mjs";
import { serve } from "./server.mjs";
import { buildArm, ROOT } from "./arms.mjs";
const i = process.argv.indexOf("--out"), OUT = i < 0 ? join(ROOT, "results/v4/screenshots") : process.argv[i + 1];
mkdirSync(OUT, { recursive: true });
const B = join(ROOT, "tmp/v4/shots"); rmSync(B, { recursive: true, force: true });
const BIN = join(ROOT, "target/release/flyntr");
for (const e of ["catalog", "inventory", "documentation"]) execFileSync(BIN, ["build", join(ROOT, "examples", e, "app.json"), "--out", join(B, e)]);
const dirs = { catalog: join(B, "catalog"), inventory: join(B, "inventory"), documentation: join(B, "documentation"),
  vanilla: buildArm({ arm: "shot-vanilla", kind: "inventory-vanilla", data: "items-200" }).dist, react: buildArm({ arm: "shot-react", kind: "inventory-react", data: "items-200" }).dist };
const srv = await serve(dirs);
const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome" });
for (const [name, vp] of [["desktop", { width: 1280, height: 900 }], ["narrow", { width: 390, height: 844 }]]) {
  for (const v of Object.keys(dirs)) {
    if (name === "narrow" && (v === "vanilla" || v === "react")) continue;
    const page = await (await browser.newContext({ viewport: vp, deviceScaleFactor: 1 })).newPage();
    await page.goto(`${srv.base}/${v}/`, { waitUntil: "load" });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(OUT, `${v}-${name}.png`) });
    await page.close();
  }
}
await browser.close(); await srv.close();
console.log("screenshots in", OUT);
