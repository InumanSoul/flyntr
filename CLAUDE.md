# pedilac: agent guide

pedilac is an experimental Rust ahead-of-time compiler for one restricted kind of app: a static restaurant catalogue (`app.json` + `menu.json` → `index.html`, `app.css`, optional `app.js`). It has two contracts:
- **v1** (Phase 1): fixed layout, golden IR in `expected.ir.json`, reference output in `reference/`.
- **v2** (Phase 1.5/2): feature flags, rendering strategies (`full` | `deferred` | `windowed` | `packed` | `auto`), hard requirements, budgets, an `explain` command and a profile-driven selector.

Read `docs/reports/phase-2.md` before proposing new work. It explains what the evidence does and does not support.

## Commands
```sh
cargo build --release --locked
cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings   # pedantic, unsafe forbidden
cargo test --release --locked                                            # 7 unit + 27 v1 + 17 v2 + 11 selector
target/release/pedilac check|ir|explain <app.json> [--profile <file>]
target/release/pedilac build <app.json> --out <dir> [--profile <file>]
(cd browser && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci)
CHROME=/path/to/chrome node --test browser/v2-features.test.mjs           # 24 tests
CHROME=/path/to/chrome node --test browser/window.test.mjs                # 36 windowing probes
./run-browser-tests.sh                                                    # v1 suite, 24 tests
node fixtures/gen-scale.mjs                                               # regenerate fixtures/scale/* (check checksums.json)
```
On macOS, set `CHROME` to a Chrome or Chrome for Testing binary, e.g. `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`. The harnesses default to `/usr/bin/google-chrome`. Renderer PSS needs Linux `/proc/<pid>/smaps_rollup`. On macOS the harnesses record PSS as `null` by design, so run memory benchmarks on Linux.

## Layout
```
src/            v1 pipeline: source → validate → lower → ir → emit; diagnostics; main.rs is the thin CLI
src/v2/         plan.rs (catalogue + closure optimizer), emit.rs, window.rs (C/D runtime), explain.rs, select.rs (auto)
tests/          cli.rs (v1), v2.rs, select.rs, golden/
fixtures/       v2 example app, deterministic scale fixtures 0..10k + holdouts
control/        handwritten controls (v1 expander, v2 expander, independent windowed list), never generated
browser/        static server, Playwright tests, benchmark harnesses (bench-v2, interaction-session, memory-drivers, ...)
profiles/       measured selector profiles (pinned by layout revision + sha256)
results/        Phase 1 results; results/v2/ holds all Phase 2 data, decisions.md, report.md, manifest.json
docs/briefs/    original briefs (keep unchanged); docs/reports/ phase reports
```

## Rules for changes
- **Determinism:** the same inputs give byte-identical outputs. Never add timestamps, absolute paths or hash-order iteration to emitted files.
- **Never relax a requirement or budget silently.** Explicit strategies that violate requirements fail with `E_REQUIREMENT`. `auto` with no feasible plan fails with `E_BUDGET_CONFLICT`. A bad profile fails with `E_PROFILE`.
- **Changing emitted CSS, geometry or the window runtime invalidates measurements.** Bump `LAYOUT_REVISION` in `src/v2/select.rs` (this makes existing profiles stale on purpose), and re-measure before shipping a new profile.
- Keep the handwritten controls independent. Do not import generated handlers into `control/`.
- Write a test first for each behavior change. Browser behavior belongs in `browser/*.test.mjs`.
- Benchmarks: use fresh browsers, seeded order, long-format samples (missing = `null`, never 0). Never sum JS heap and PSS. Record deviations in `results/v2/decisions.md`.
- Synthetic data only. No production endpoints, deployments or telemetry. Do not run `exact feedback send` when working with Expo Exact.

## Where the evidence points (summary of Phase 2)
- C (windowed) is the only strategy that clearly pays off, at 1k–10k products on desktop. A handwritten equivalent matches it, so codegen itself adds nothing.
- Below about 1k products, CSS and layout (the inner scroller and grid cards) cost more renderer memory than any strategy saves.
- D is retired. B fails at 10k. C falls back badly on narrow viewports with long names.
- Recommended next experiment: use pedilac's selector as a planner over Expo Exact's virtualized list, on a real Android phone. Do not grow pedilac into a framework.
