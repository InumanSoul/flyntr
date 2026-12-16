# Results index

All numbers come from the same machine (see `environment.txt`). The summary and interpretation are in `../docs/reports/phase-1.md` §5.

| File | Content |
|---|---|
| `environment.txt` | Hardware, OS, toolchain and browser versions |
| `input-hashes.txt` | sha256 of the fixtures, the generated bench inputs and the reference files |
| `raw/rust-checks.txt` | fmt, clippy and cargo test output |
| `raw/browser-tests.txt` | Playwright suite output (24 tests) |
| `raw/determinism-sha256.txt` | Two fresh builds of the 200-item fixture, identical hashes |
| `raw/sizes.json` | raw / gzip-9 / brotli-11 bytes per file and variant |
| `raw/load.json` | 20 cold + 20 warm loads per variant, alternating order, raw samples + median/p95 |
| `raw/interaction.json` | 100-cycle sessions (C, G, G, C), every latency sample, Event Timing entries |
| `raw/heap.json` | forced-GC heap, DOM counters, detached nodes, renderer PSS at idle / cycle 10 / cycle 100 |
| `raw/heap-probe.json` | in-page-driven heap probe up to 5,000 cycles (instrumentation vs app retention) |
| `raw/compiler-timing.txt` | compiler wall time and peak RSS (3 / 200 / 10,000 items) |
| `raw/bench-run.log`, `raw/bench-load-rerun.log` | Logs of the benchmark runs |
| `compiler-timing.sh` | Script that produces `compiler-timing.txt` |

Run order: load alternates control and generated per iteration (`runOrder` in `load.json`). Interaction and heap run in C, G, G, C order.
Not measured: real mobile device, mobile emulation, trace-derived paint timing, headful/GPU rendering.
