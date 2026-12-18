# Flyntr Phase 4 results

Phase 4 asked whether one compiler and one rendering runtime can generate efficient applications for three different workloads: a catalog, an editable inventory, and a static documentation site. Everything here was measured on one 4-core Linux VM with headless Chrome. Narrow cells are emulation (390×844, DPR 3, 4× CPU throttle). **No phone was used.** Read `report.md` for the findings and the one-page recommendation.

## Layout

| Path | What it holds |
|---|---|
| `report.md` | Full report, ending with the one-page recommendation |
| `decisions.md` | Every architectural decision, limitation, regression and surprise |
| `manifest.json` | Environment, cells, arms, seeds, gate rules and an index of the raw files |
| `gates.json`, `gates.txt` | Machine-readable gate results, recomputed from raw samples |
| `baseline/` | The 4.0 reproduction of the Phase 3 cells, run with the frozen Phase 3 harness |
| `diag/` | 4.0 diagnostics: DCL traces, readiness probes, C0 row copy, image sidecar, docs |
| `pilot/`, `screen/`, `confirm/` | Cold blocks and cycle sessions, as JSONL in long format, one metric per row |
| `stress/` | 50k measured lists |
| `frozen/` | Confirmation manifests and sha256 of every input (`manifest.sha256`) |
| `manifests/` | Arm definitions per cell |
| `screenshots/` | The examples and controls, desktop and narrow |
| `parity.json` | Flyntr catalog vs frozen V: HTML and CSS byte equality, script sizes |
| `effort.json` | Implementation-effort metrics |
| `checks.log` | fmt, clippy, Rust and browser suites, as they were run |
| `unseen.log` | The post-freeze unseen configuration change |
| `diag/startup-ab/`, `diag/smaps-split/`, `diag/docs-css-split/` | Pre-freeze investigations (D28-D30) |

Each raw file has one JSON object per line. A missing value is `null`, never `0`. Renderer PSS is recorded only when exactly one renderer process exists. Heap and PSS are never added together.

## Commands (tested on this VM)

Setup, from a clean checkout:

```sh
# Rust 1.97 (edition 2024), Node 22, Chrome at /usr/bin/google-chrome (or CHROME=...)
(cd browser && npm ci)                                # Playwright 1.63, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
(cd benchmarks/inventory/react && npm ci)             # React 19.3.1, TanStack Virtual 3.15.3, esbuild 0.28.2
node examples/inventory/gen.mjs                       # inventory data (seeds 7001-7004, holdout 7105)
node fixtures/neutral/gen-neutral.mjs                 # neutral catalog fixtures (hashes in checksums.json)
cargo build --release --locked
node benchmarks/inventory/react/build.mjs
```

Build the examples (both binaries share one CLI; `pedilac` keeps its old usage text):

```sh
target/release/flyntr build examples/catalog/app.json --out dist/catalog
target/release/flyntr build examples/inventory/app.json --out dist/inventory
target/release/flyntr build examples/documentation/app.json --out dist/docs            # zero JavaScript
target/release/flyntr build examples/documentation/app-search.json --out dist/docs-search
target/release/flyntr explain examples/inventory/app.json                                # fragment manifest
```

Tests:

```sh
cargo fmt --check && cargo clippy --release --all-targets --locked -- -D warnings
cargo test --release --locked
node --test --test-concurrency=1 browser/v4/inventory.test.mjs browser/v4/api.test.mjs browser/v4/docs.test.mjs
IMPL=flyntr CARD=grid ROOTS=inner node --test --test-concurrency=1 browser/v3/measured.test.mjs
node --test --test-concurrency=1 browser/behavior.test.mjs browser/v2-features.test.mjs browser/window.test.mjs browser/v3/measured-core.test.mjs browser/v3/measured.test.mjs
node --test --test-concurrency=1 browser/v4/unseen.test.mjs                               # after freeze only
```

Benchmarks. Run one stage at a time, with nothing else running. Every stage resumes after an interruption: re-run the same command, or set `START=<block>`.

```sh
STAGE=smoke  results/v4/baseline/run.sh       # 4.0 reproduction (Phase 3 harness), then STAGE=repro
STAGE=diag   results/v4/run.sh                # DCL trace, readiness, C0 row copy, images, docs
STAGE=pilot  results/v4/run.sh                # 3 blocks
STAGE=screen results/v4/run.sh                # 5 blocks
node results/v4/freeze.mjs                    # freeze manifests, rebuild arms, hash every input
STAGE=confirm results/v4/run.sh               # 20 paired cold blocks + 10 sessions x 100 cycles
STAGE=stress results/v4/run.sh                # 50k, measured lists only
node results/v4/gates.mjs                     # recompute gates.json / gates.txt from raw samples
node results/v4/summarize.mjs [--stage stress] # summary tables (summary.json, summary.md, SHA256SUMS)
node results/v4/effort.mjs > results/v4/effort.json; node results/v4/parity.mjs > results/v4/parity.json
node benchmarks/screenshots.mjs                # screenshots/
node results/v4/make-manifest.mjs             # manifest.json (raw file index with sha256)
```

## What is not here

- **No physical device.** No Android phone was reachable from this session, so phone approval stays open. All narrow results are emulation.
- **No logo.** The pixel-bird SVG was not available locally, so the documentation site uses a text wordmark.
- **Nothing published.** No packages were published, no names registered, nothing deployed, and no license was chosen.
