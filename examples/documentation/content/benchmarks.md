# Benchmarks

> Every number here comes from one headless Linux VM (4 cores, no GPU, Chrome for Testing 158). The narrow profile is 390×844 at DPR 3 with a 4× CPU slowdown, which is emulation, not a phone. No physical device was tested.

## Method

Each sample runs in a fresh browser with exactly one renderer process. Renderer memory is proportional set size (PSS) from `/proc/<pid>/smaps_rollup`. JavaScript heap is reported separately and never added to PSS. Comparisons use paired blocks, 95% bootstrap intervals with 10,000 draws, and a stated tolerance; an interval that crosses the tolerance is reported as inconclusive.

## Results

The Phase 4 report in `results/v4/report.md` holds every measurement, the raw samples and the commands to reproduce them.
