# Phase 3.0/3.1 results

Start with `report.md`. It ends with the one-page decision summary. `decisions.md` is the chronological log of every deviation, bug and fix. Gate verdicts are in `gates.json`, produced by `gates.mjs` from the raw samples.

## Layout

| Path | What it holds |
|---|---|
| `manifest.json` | Frozen manifest: fixture hashes, arm definitions, seeds, thresholds, exclusions, toolchain |
| `baseline/` | P0: Rust and browser suites, A0/C0 byte identity, the replay of the narrow failure, diagnostics, and the 5,000-row handwritten (H) repeat |
| `layout/` | P1 screening (desktop and narrow) and P2 confirmation, L-arm definitions |
| `parity/` | Per-card geometry, pixel and keyboard parity for each layout candidate |
| `variable/` | P3/P4 for the measured renderer V: probes, cold runs, sessions, retention |
| `exact/` | Exact caaaea2 E0/EV against Pedila A1r/Vr on the shared reduced workload (list and search) |
| `device/` | Real-device rows, all `unavailable`, with the reason |
| `raw/` | Payload sizes and `INDEX.md`, the index of raw sample files |
| `final/` | Test logs after the last code change |
| `report-parts/` | Drafts the report was assembled from |

Each run directory has `samples.jsonl` (one row per sample and metric, long format, bytes or KiB as named, `null` when missing), `meta.json` (Chrome, Node, argv, seed, arm order), and a `.log` next to it. Tables use MiB = KiB / 1024. Phase 2's "MB" was the same MiB.

## Reproduce

All commands run from the repository root, on Linux, with Chrome at `/usr/bin/google-chrome`, Node 22, `npm ci` done in `browser/`, and `cargo build --release`. Exact arms need the Exact CLI at commit caaaea2 (`EXACT=/path/to/exact`). Without it, those arms fail to build and every other group still runs. Run nothing else on the machine during memory runs, and never run two at once, because PSS splits shared pages between Chrome instances.

```sh
node results/v3/make-p4-arms.mjs                # regenerate the P4 manifests (A1 = grid, inner, section)
results/v3/run-p4-all.sh                        # every P4 stage in order; re-run it to resume after an interruption
STAGE=smoke   results/v3/run-p4.sh              # 1 block, 3 s late sample, every group (~8 min)
STAGE=confirm results/v3/run-p4.sh              # 20 blocks (holdout and Exact groups: 10), about 7 h
STAGE=confirm results/v3/run-p4.sh              # re-running skips every finished (block, arm) cell
STAGE=confirm START=7 results/v3/run-p4.sh      # or start at block 7
STAGE=confirm SETS="desktop narrow" results/v3/run-p4.sh   # only some groups
results/v3/run-sessions.sh                      # 10 x 100-cycle sessions per decision cell; START= resumes
results/v3/run-retention.sh                     # retention drivers, 0/10/100/1,000 cycles + 30 s
node results/v3/gates.mjs                       # recompute every gate -> results/v3/gates.json (+ gates.txt)
node results/v3/retention.mjs > results/v3/variable/retention.md
node results/v3/sizes.mjs > results/v3/raw/sizes.json
node browser/v3/exact-archive.mjs --out results/v3/exact/archive
node browser/v3/native-diag.mjs --out results/v3/baseline/native-diag --reps 3 H-5000 C0-5000 V-5000 C1-5000
node results/v3/table.mjs results/v3/variable/confirm-desktop/samples.jsonl --ref A1
CARD=grid node --test --test-concurrency=1 browser/v3/measured.test.mjs   # V probes
node --test browser/v3/measured-core.test.mjs   # V geometry oracle
```

The P0 to P2 runners are `run-p0.sh`, `run-p1.sh`, `run-parity.sh` and `run-p2.sh`.
