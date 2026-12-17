// Phase 4 static + local API server (loopback only). Same policy as
// browser/server.mjs for every variant: files read and gzip-compressed once
// at start (level 9), Cache-Control: no-store, gzip when accepted. Adds
// nested directories, more content types, a request log with timings, and
// an optional mock API (benchmarks/api/mock.mjs) mounted at /<variant>/v1/.
import http from "node:http";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { gzipSync, constants } from "node:zlib";

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };
const COMPRESS = new Set([".html", ".css", ".js", ".json", ".svg"]);

export function loadTree(dir, prefix = "") {
  const files = new Map();
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const p = join(dir, name), st = statSync(p);
    if (st.isDirectory()) { for (const [k, v] of loadTree(p, prefix + "/" + name)) files.set(k, v); continue; }
    const ext = extname(name);
    if (!st.isFile() || !TYPES[ext]) continue;
    const raw = readFileSync(p);
    files.set(prefix + "/" + name, { raw, gz: COMPRESS.has(ext) ? gzipSync(raw, { level: constants.Z_BEST_COMPRESSION }) : null, type: TYPES[ext] });
  }
  return files;
}

/** variants: {name: dir}; apis: {name: mock} (optional); delays: {name: [regex, ms]} holds matching responses. */
export async function serve(variants, { port = 0, apis = {}, delays = {} } = {}) {
  const roots = new Map(Object.entries(variants).map(([k, dir]) => [k, loadTree(dir)]));
  const log = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    log.push({ t: performance.now(), method: req.method, path: url.pathname });
    const [, variant, ...rest] = url.pathname.split("/");
    const api = apis[variant];
    if (api && rest[0] === "v1") return api.handle(req, res, "/" + rest.join("/"));
    const files = roots.get(variant);
    let key = "/" + rest.join("/");
    if (key.endsWith("/")) key += "index.html";
    const file = files?.get(key);
    if (!file || req.method !== "GET") { res.writeHead(404, { "Cache-Control": "no-store" }); res.end(); return; }
    const gz = file.gz && /\bgzip\b/.test(req.headers["accept-encoding"] || "");
    const d = delays[variant];
    if (d && d[0].test(key)) { setTimeout(() => send(res, file, gz), d[1]); return; }
    send(res, file, gz);
  });
  function send(res, file, gz) {
    const body = gz ? file.gz : file.raw;
    res.writeHead(200, { "Content-Type": file.type, "Content-Length": body.length, "Cache-Control": "no-store", ...(gz ? { "Content-Encoding": "gzip" } : {}) });
    res.end(body);
  }
  server.keepAliveTimeout = 1000;
  await new Promise(r => server.listen(port, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, log, roots, close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }) };
}
