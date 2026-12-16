# M0: v1 reproduction (fresh run, kept separate from the historical results/raw)

- The starting commit is in `versions.txt`. There were 0 dirty files.
- `cargo fmt --check`, `cargo clippy --all-targets --locked -D warnings`, `cargo test --locked` (5 + 27 pass) and `cargo build --release --locked` all pass (`rust-checks.log`).
- The v1 IR is equal to `expected.ir.json` (`v1-ir.json`).
- The browser suite passes 24/24 (`browser-tests.log`).
- `hashes.txt`: fixture, reference and bench-input hashes are identical to the historical `results/input-hashes.txt`. The v1 small build is byte-identical to `reference/index.html`, and the 200-item build is identical to the control HTML.
- Short benchmark with the original scripts (`LOAD_RUNS=5 CYCLES=20`, `bench/`):
  - median cold LCP: control 48 ms, generated 44 ms
  - script time: 1.2 ms vs 1.1 ms
  - approximate latency: 11.4 ms vs 11.5 ms
  - JS heap after 20 Playwright cycles: about 2.60 MB for both
- These are consistent with the historical run. **No mismatches to explain.**
- The noise is instrumentation, not the page. The browser test harness (not the benchmark) triggers Chrome component-updater traffic to `redirector.gvt1.com`, which the proxy blocks. The benchmarks pass `--disable-component-update`.
