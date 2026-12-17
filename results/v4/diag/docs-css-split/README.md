# Documentation FCP: markup or CSS? (D29)

`docs-css-split.log` / `docs.jsonl`: `node benchmarks/docs-bench.mjs --out results/v4/diag/docs-css-split --reps 20 --css-split`.
Arms: Flyntr default build, the handwritten page, and the Flyntr build with
the handwritten page's 539-byte stylesheet (`flyntr-mincss`). Medians, desktop, 20 alternating fresh-browser samples:

| arm | FCP ms | DCL ms | transfer B | elements |
|---|---|---|---|---|
| flyntr | 84 | 23.3 | 3,013 | 50 |
| handwritten | 64 | 23.9 | 2,241 | 47 |
| flyntr-mincss | 64 | 22.7 | 2,335 | 50 |

Flyntr's markup paints as fast as the handwritten page; the gap is the
2,378-byte stylesheet. A bisect (`bisect-driver.mjs`, throwaway, 16 samples
per variant, medians: full 68, weights 700 68, no grid 68, no dark scheme 64,
handwritten CSS 60) found no single rule that explains it; FCP is
quantized to 4 ms steps here and the sample spread is 30-50 ms, so the
per-rule effects are below what this method resolves. Note the size of the
gap itself moved between runs (+8 ms in diag/docs-desktop, +20 ms here).
