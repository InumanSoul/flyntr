# pedilac: Pedila Phase 1 compiler

A restricted ahead-of-time compiler: `app.json` + `menu.json` → `index.html`, `app.css`, `app.js`.
Brief: `CLAUDE.md`, `Pedila-Phase-1.md`. Results and decisions: **`REPORT.md`**.

## Commands

```sh
cargo run -- check app.json                     # validate only; exit 0 / 2 (input) / 1 (I/O)
cargo run -- ir app.json                        # pretty IR JSON on stdout
cargo run -- build app.json --out dist          # emit index.html, app.css, app.js
node bench.mjs                                  # generate bench/app.json + bench/menu.json (200 items)
cargo run --release -- build bench/app.json --out dist-bench
```

Diagnostics go to stderr, one per line: `CODE file[:line:col] /json/pointer message`.

## Reproduce everything

Requires stable Rust (tested 1.97.0), Node 22, and a Chrome/Chromium binary (`CHROME=/path`, default `/usr/bin/google-chrome`).

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test                                      # 32 tests
./run-browser-tests.sh                          # builds control + generated, runs 24 Playwright tests
node browser/bench.mjs all results/raw          # sizes, load (20×2), interaction (100 cycles ×2 sessions ×2), heap
node browser/heap-probe.mjs                     # heap-growth investigation without Playwright driving
results/compiler-timing.sh > results/raw/compiler-timing.txt   # needs GNU time (/usr/bin/time)
```

Browser deps install with `cd browser && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci` (the system Chrome is used).

## Layout

```
src/            source → validate → lower → ir → emit, plus diagnostics; main.rs is the thin CLI
assets/app.css  fixed CSS asset
tests/cli.rs    end-to-end compiler tests
browser/        Playwright contract tests, static server, benchmark scripts
control/        independent handwritten 200-item control (Node expander + reference JS)
reference/      handwritten reference output (unchanged)
results/        environment, input hashes, raw samples, logs
```
