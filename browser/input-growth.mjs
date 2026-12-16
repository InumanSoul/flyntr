// Isolates renderer growth caused by typing into an <input>, independent of
// any catalogue. Page: one <input> with NO listeners, nothing else.
// Arms (fresh browser each):
//   cdp-keys     CDP Input.insertText "Sopa" + 4 Backspace key events, N times
//   inpage-value el.value = ...; (no editing commands, no undo entries)
//   inpage-exec  document.execCommand("insertText") + delete (editing commands, like typing)
//   idle         same wall time, no input
// Records post-GC DOM nodes, JS heap, renderer PSS at 0/100/1000 cycles.
// Usage: node browser/input-growth.mjs <outFile> [--sessions 2]
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { chromium } from "playwright";
import { serve } from "./server.mjs";
import { ROOT } from "./variants.mjs";

const out = process.argv[2];
const SESSIONS = Number(process.argv[process.argv.indexOf("--sessions") + 1] || 2);
const dir = join(ROOT, "tmp/input-only");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "index.html"), "<!doctype html><html lang=\"es-PY\"><meta charset=\"utf-8\"><title>input</title><style>body{font:1rem system-ui}</style><input type=\"search\" id=\"q\" aria-label=\"q\">\n");
const ARGS = ["--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-extensions", "--disable-features=SpareRendererForSitePerProcess"];
const srv = await serve({ input: dir });
async function pss(browser) {
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo"); await cdp.detach();
  const r = processInfo.filter(p => p.type === "renderer");
  if (r.length !== 1) return null;
  return Number(readFileSync(`/proc/${r[0].id}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/m)[1]);
}
const arms = {
  async "cdp-keys"(page, cdp, n) {
    for (let i = 0; i < n; i++) {
      await cdp.send("Input.insertText", { text: "Sopa" });
      for (let k = 0; k < 4; k++) {
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      }
    }
  },
  async "inpage-value"(page, cdp, n) { await page.evaluate(n => { const q = document.getElementById("q"); for (let i = 0; i < n; i++) { q.value = "Sopa"; q.value = ""; } }, n); },
  async "inpage-exec"(page, cdp, n) { await page.evaluate(n => { const q = document.getElementById("q"); q.focus(); for (let i = 0; i < n; i++) { document.execCommand("insertText", false, "Sopa"); q.select(); document.execCommand("delete"); } }, n); },
  async idle(page, cdp, n) { await page.waitForTimeout(n * 5); },
};
const rows = [];
for (let s = 0; s < SESSIONS; s++) for (const arm of Object.keys(arms)) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ARGS });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const cdp = await page.context().newCDPSession(page);
  await page.goto(`${srv.base}/input/`); await page.click("#q");
  let done = 0;
  for (const target of [0, 100, 1000]) {
    await arms[arm](page, cdp, target - done); done = target;
    for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
    await page.waitForTimeout(100);
    const dom = await cdp.send("Memory.getDOMCounters"), heap = await cdp.send("Runtime.getHeapUsage");
    const row = { session: s, arm, cycles: target, domNodes: dom.nodes, heapUsedBytes: heap.usedSize, rendererPssKiB: await pss(browser), value: await page.inputValue("#q") };
    rows.push(row); console.log(JSON.stringify(row));
  }
  await browser.close();
}
await srv.close();
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ date: new Date().toISOString(), method: "post-GC (3x collectGarbage) DOM nodes, JS heap, single-renderer PSS", rows }, null, 1) + "\n");
