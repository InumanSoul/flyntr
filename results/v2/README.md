# Phase 1.5/2 results (pedilac v2: rendering strategies)

Start with `report.md`. `decisions.md` records every deviation and decision, milestone by milestone. `manifest.json` lists every file here with its sha256, plus the toolchain and fixture hashes.

| Directory | Contents |
|---|---|
| `baseline/` | M0: the v1 reproduction (checks, golden IR, hashes, short benchmark) |
| `feature-matrix/` | M1: the 16 feature combinations at 3 and 200 products (`matrix.json`), plus Rust and browser test logs |
| `pilot/` | M2: behavior probes (`behavior/`: AX snapshots, Find proxy, window tests) and the 3-repetition pilot (`bench/`) |
| `screening/` | M3: 5 paired blocks, A/B/C/D plus the handwritten C, at 0/200/1k/5k/10k |
| `confirmation/` | M3: 20 cold blocks (`cold/`) and 80 interaction sessions (`sessions/`); `control-rerun/` repeats generated vs handwritten C after the control fix; `gates.json` |
| `holdout/` | M4: held-out 2,000 products and the long-name distribution, desktop |
| `profiles/` | memory attribution across drivers, input isolation, layout ablation, 390×844 emulated phone |
| `exact/` | Expo Exact investigation: apps, builds, probes, parity benchmarks, capability record |
| `raw/` | `INDEX.md`, which points to every long-format `samples.jsonl` (one row per metric; `null` = missing) |
| `selector/` | M4 decision table, desktop profile, explain snapshots |

## Setup (what was used)
- Rust stable 1.97 (`rustc --version` is in `baseline/versions.txt`), Node 22, Playwright 1.63 (`browser/package.json`).
- System Chrome for Testing 158 at `/usr/bin/google-chrome`. Install Playwright with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`.
- Linux `/proc/<pid>/smaps_rollup` is needed for PSS. Elsewhere PSS is recorded as `null`.
- No network access is needed at runtime. Everything is served from `127.0.0.1` by `browser/server.mjs` (gzip 9, `no-store`).

```sh
cargo build --release --locked
(cd browser && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci)
node fixtures/gen-scale.mjs                 # regenerates fixtures/scale/*, compare with checksums.json
cargo test --release --locked               # 7 unit + 27 v1 CLI + 17 v2 + 10 selector
node --test browser/v2-features.test.mjs    # 24 feature-matrix browser tests
node --test browser/window.test.mjs         # 36 windowing behavior probes
```

## Re-running or resuming measurements
Every harness appends to `samples.jsonl` and records its argv, seed and Chrome version in `meta.json`. To resume, rerun the remaining blocks with the same seed.

```sh
# pilot (3 reps)
node browser/bench-v2.mjs --out results/v2/pilot/bench --reps 3 --seed 2026
# screening (5 blocks)
for b in 0 1 2 3 4; do node browser/bench-v2.mjs --out results/v2/screening/bench --reps 1 --block $b --seed 3101 --sizes 0,200,1000,5000,10000; done
# confirmation (20 cold blocks + 5 sessions x 100 cycles); START=<block> resumes the cold part
START=0 results/v2/run-confirmation.sh
# control rerun, holdout, emulated phone
results/v2/run-followups.sh
# memory attribution
node browser/memory-drivers.mjs results/v2/profiles/memory-drivers --sessions 2 --variants A,C
node browser/input-growth.mjs results/v2/profiles/input-growth.json --sessions 2
# analysis
node results/v2/analyze.mjs <samples.jsonl> > summary.json
node results/v2/gates.mjs results/v2/confirmation/cold/samples.jsonl results/v2/confirmation/sessions/samples.jsonl > results/v2/confirmation/gates.json
node results/v2/make-manifest.mjs > results/v2/manifest.json
```

## Expo Exact (outside this repository)
```sh
git clone https://github.com/expo/exact /home/user/ext/exact && git -C /home/user/ext/exact checkout caaaea2f2e946a72007f3dfe2644328131530b21
(cd /home/user/ext/exact && cargo build -p exact-cli --bin exact)      # pinned toolchain 1.100.1, debug profile
# for each app in results/v2/exact/apps/<name>: copy app.contract + app.json into a folder,
# add items.json from `python3 results/v2/exact/apps/make-items.py <n>`, then:
/home/user/ext/exact/target/debug/exact --static-web build <folder> --out <fresh dir> --json > build.json
```
