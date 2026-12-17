// Production build of the React control: esbuild, minified, NODE_ENV=production,
// one IIFE bundle (dist/app.js). Run: (cd benchmarks/inventory/react && npm ci) && node benchmarks/inventory/react/build.mjs
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
await build({
  entryPoints: [join(here, "src/main.jsx")], outfile: join(here, "dist/app.js"), bundle: true, minify: true, format: "iife",
  target: "es2022", jsx: "automatic", define: { "process.env.NODE_ENV": "\"production\"" }, legalComments: "none", logLevel: "info",
});
