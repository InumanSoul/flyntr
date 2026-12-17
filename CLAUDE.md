# Flyntr: agent guide

Flyntr (formerly pedilac; the Cargo package and the legacy `pedilac` binary keep that id) is an experimental Rust ahead-of-time compiler and rendering runtime for restricted web applications. It has four contracts:
- **v1** (Phase 1): a fixed-layout catalogue, golden IR in `expected.ir.json`, reference output in `reference/`.
- **v2** (Phase 1.5/2): feature flags, rendering strategies (`full` | `deferred` | `windowed` | `packed` | `auto`), hard requirements, budgets, an `explain` command and a profile-driven selector.
- **experiment** (Phase 3, benchmark-only): see below.
- **v3** (Phase 4): `"version": 3` plus `"kind": "collection" | "site"` → `src/compiler/`. Collections (catalog cards, inventory table) share one collection core and one measured runtime; sites (documentation) ship no JS by default. Golden IR in `tests/golden/v3-*.ir.json`, fragment manifest in `dist/fragments.json`.

Read `results/v4/report.md`, then `docs/reports/phase-3.md` (and `phase-2.md`), before proposing new work. They explain what the evidence does and does not support.
- **experiment** (Phase 3, benchmark-only, outside the v2 contract): `pedilac experiment <spec.json> --out <dir>` builds presentation and renderer variants (card grid|flex|block, scroll root, section, containment, renderer full|fixed|measured). The default presentation reproduces `pedilac build` byte for byte.

## Commands
```sh
cargo build --release --locked
cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings   # pedantic, unsafe forbidden
cargo test --release --locked                                            # 12 unit + 27 v1 + 17 v2 + 11 selector + 4 experiment
target/release/pedilac check|ir|explain <app.json> [--profile <file>]
target/release/pedilac build <app.json> --out <dir> [--profile <file>]
target/release/pedilac experiment <spec.json> --out <dir>               # Phase 3 variants, no --profile
node browser/v3/arms.mjs --check|--build <arms.json>                     # strict arm manifests -> tmp/v3/arms/<arm>/
CARD=grid node --test --test-concurrency=1 browser/v3/measured.test.mjs  # 26 probes for the measured renderer V
node --test browser/v3/measured-core.test.mjs                            # V geometry oracle
results/v3/run-p4-all.sh                                                 # Phase 3 benchmark matrix, resumable (~15 h on 4 cores)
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
src/experiment/ Phase 3 experiment spec + measured renderer V (measured-core.js, measured-dom.js)
tests/          cli.rs (v1), v2.rs, select.rs, experiment.rs, golden/
fixtures/       v2 example app, deterministic scale fixtures 0..10k + holdouts
control/        handwritten controls (v1 expander, v2 expander, independent windowed list), never generated
browser/        static server, Playwright tests, benchmark harnesses (bench-v2, interaction-session, memory-drivers, ...)
profiles/       measured selector profiles (pinned by layout revision + sha256)
results/        Phase 1 results; results/v2/ and results/v3/ hold all Phase 2 and Phase 3 data (decisions.md, report.md, manifest.json, gates)
docs/briefs/    original briefs (keep unchanged); docs/reports/ phase reports
```

## Rules for changes
- **Determinism:** the same inputs give byte-identical outputs. Never add timestamps, absolute paths or hash-order iteration to emitted files.
- **Never relax a requirement or budget silently.** Explicit strategies that violate requirements fail with `E_REQUIREMENT`. `auto` with no feasible plan fails with `E_BUDGET_CONFLICT`. A bad profile fails with `E_PROFILE`.
- **Changing emitted CSS, geometry or the window runtime invalidates measurements.** Bump `LAYOUT_REVISION` in `src/v2/select.rs` (this makes existing profiles stale on purpose), and re-measure before shipping a new profile.
- Keep the handwritten controls independent. Do not import generated handlers into `control/`.
- Write a test first for each behavior change. Browser behavior belongs in `browser/*.test.mjs`.
- Benchmarks: use fresh browsers, seeded order, long-format samples (missing = `null`, never 0). Never sum JS heap and PSS. Record deviations in the phase's `decisions.md` (`results/v3/decisions.md` for Phase 3). Never run two Chrome instances during a memory run (PSS splits shared pages).
- Synthetic data only. No production endpoints, deployments or telemetry. Do not run `exact feedback send` when working with Expo Exact.

## Where the evidence points (Phase 3, then Phase 2)
- No simpler layout cuts per-row cost: at most 2–4% at 1,000 rows. A1 = A0. The document root only saves a fixed ~1.2 MiB shell.
- The measured renderer V passes the memory (78–89%), element and startup gates against A1 and fixes the narrow long-name failure, with no fallback, blank pixels or focus loss on 390 px emulation. One frozen UX guardrail fails: DCL is +7.8 ms at 1,000. Fix that before any release.
- C is 1–5 MiB lighter than V on uniform desktop rows but fails on variable heights. The recommendation is to retire C and keep one measured renderer.
- Exact's virtualized list is equal or lighter in memory, but 10–22 ms slower to first viewport, silently mounts every row without a fixed px port, and exposes no setsize.
- Generated C0 costs ~1.9 MiB more than handwritten H at 5,000 rows (startup row-to-object copy). The Phase 2 residual growth is the browser's text-input path, not the app.
- No real phone has been tested yet.

### Phase 2
- C (windowed) is the only strategy that clearly pays off, at 1k–10k products on desktop. A handwritten equivalent matches it, so codegen itself adds nothing.
- Below about 1k products, CSS and layout (the inner scroller and grid cards) cost more renderer memory than any strategy saves.
- D is retired. B fails at 10k. C falls back badly on narrow viewports with long names.
- Recommended next experiment: use pedilac's selector as a planner over Expo Exact's virtualized list, on a real Android phone. Do not grow pedilac into a framework.
