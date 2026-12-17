# Raw data index

Every file is long format: one JSON object per line, `metric` + `value` (bytes, KiB or ms as named; `null` when missing). Seeds and argv are in each run's `meta.json`.

| Path | Stage | Profile | Unit of resampling |
|---|---|---|---|
| `baseline/replay-desktop/`, `baseline/replay-narrow/` | P0 replay, original harness | both | block |
| `layout/screen-desktop/`, `layout/screen-narrow/` | P1 screening, 3 blocks | both | block |
| `layout/confirm-desktop/` | P2 confirmation, 11 blocks | desktop | block |
| `parity/*/parity.json` | P1 parity | 320–1280 px, 100/200% text | cell |
| `*/smoke-*/`, `*/pilot-*/`, `*/screen-*/` | P4 smoke, pilot, screening | as named | block |
| `variable/confirm-desktop/`, `variable/confirm-narrow/`, `variable/confirm-holdout/` | P4 confirmation | desktop / mobile-emulated / desktop | block |
| `exact/confirm-exact-desktop/`, `exact/confirm-exact-narrow/` | P4 Exact confirmation | desktop / mobile-emulated | block |
| `baseline/confirm-hand/` | H vs C0 repeat at 5,000 | desktop | block |
| `variable/sessions-desktop/`, `variable/sessions-narrow/` | 100-cycle sessions | desktop / mobile-emulated | session |
| `variable/sessions-narrow-discarded/` | harness-bug sessions, not used | mobile-emulated | – |
| `variable/retention/` | retention drivers | desktop | session |
| `baseline/native-diag/` | heap committed and smaps by mapping kind | desktop | rep |
| `raw/sizes.json` | payload sizes, gzip 9 | – | – |
| `device/rows.jsonl` | real device, all `unavailable` | – | – |
