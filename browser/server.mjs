// Minimal static server used identically for every variant.
// - Files are read once and gzip-compressed once (level 9) at start, so
//   compression cost never varies between variants or runs.
// - Same headers for every variant: Cache-Control: no-store (cold loads),
//   Content-Encoding: gzip when the client accepts it.
// - Every request is logged so tests can assert no JSON/IR/third-party loads.
import http from "node:http";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { gzipSync, constants } from "node:zlib";

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };

export function loadDir(dir) {
  const files = new Map();
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (!statSync(p).isFile() || !TYPES[extname(name)]) continue;
    const raw = readFileSync(p);
    files.set("/" + name, { raw, gz: gzipSync(raw, { level: constants.Z_BEST_COMPRESSION }), type: TYPES[extname(name)] });
  }
  return files;
}

/** Serve several variants side by side: /<variant>/<file>. */
export async function serve(variants, port = 0) {
  const roots = new Map(Object.entries(variants).map(([k, dir]) => [k, loadDir(dir)]));
  const log = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    log.push(url.pathname);
    const [, variant, ...rest] = url.pathname.split("/");
    const files = roots.get(variant);
    const file = files?.get("/" + (rest.join("/") || "index.html"));
    if (!file) { res.writeHead(404, { "Cache-Control": "no-store" }); res.end(); return; }
    const gz = /\bgzip\b/.test(req.headers["accept-encoding"] || "");
    const body = gz ? file.gz : file.raw;
    res.writeHead(200, {
      "Content-Type": file.type,
      "Content-Length": body.length,
      "Cache-Control": "no-store",
      ...(gz ? { "Content-Encoding": "gzip" } : {}),
    });
    res.end(body);
  });
  await new Promise(r => server.listen(port, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, log, roots, close: () => new Promise(r => server.close(r)) };
}
