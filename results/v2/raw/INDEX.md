# Raw long-format samples (one JSON row per metric; null = missing)

- `confirmation/cold/samples.jsonl` — 15960 rows
- `confirmation/control-rerun/cold/samples.jsonl` — 8360 rows
- `confirmation/control-rerun/sessions/samples.jsonl` — 1240 rows
- `confirmation/sessions/samples.jsonl` — 2480 rows
- `exact/bench-search/samples.jsonl` — 2736 rows
- `exact/bench/samples.jsonl` — 3420 rows
- `holdout/cold/samples.jsonl` — 2660 rows
- `pilot/bench/samples.jsonl` — 1824 rows
- `profiles/layer/samples.jsonl` — 2432 rows
- `profiles/memory-drivers/samples.jsonl` — 828 rows
- `profiles/mobile-emulated/samples.jsonl` — 3040 rows
- `profiles/shell/samples.jsonl` — 2128 rows
- `screening/bench/samples.jsonl` — 4940 rows
- `profiles/input-growth.json`, `exact/probe.json`, `exact/search-probe.json` (row lists)

First-run confirmation sessions for hand-windowed (defective control) are kept in `confirmation/sessions/` as raw evidence; only `confirmation/control-rerun/` is used for compiler-vs-handwritten claims.
