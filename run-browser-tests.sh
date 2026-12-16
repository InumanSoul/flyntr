#!/usr/bin/env bash
# Build everything the browser suite needs, then run it.
set -euo pipefail
cd "$(dirname "$0")"
cargo build --quiet
cargo build --quiet --release
node bench.mjs
node control/expand.mjs bench/menu.json control/dist
./target/release/pedilac build bench/app.json --out dist-bench
(cd browser && [ -d node_modules ] || PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --no-audit --no-fund)
cd browser && node --test --test-concurrency=1 --test-reporter=spec behavior.test.mjs
