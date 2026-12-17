## Method

**Machine.** All results come from a Linux container VM: 4 cores, no GPU, Chrome 158 (`/usr/bin/google-chrome`), Node 22.23, Rust 1.97. The pedilac work clone was at the commits listed in `manifest.json`. The Mac copy at `~/Developer/pedilac` is the canonical repository; results were synced back as commits. No real phone was used.

**Profiles.**
- Desktop: 1280×900 at DPR 1.
- Narrow: 390×844 at DPR 3, with mobile and touch emulation and a 4× CPU throttle. This is emulation and never stands in for a device; the real-device row is `unavailable`.

**Cold sample.**
- One fresh browser per sample, with `--disable-features=SpareRendererForSitePerProcess`, so exactly one renderer exists. When the renderer count is not 1, PSS is `null`.
- Each sample measures:
  - First correct viewport: card 0 is first and the port is covered, checked on two consecutive frames.
  - DCL (= controls ready), LCP, element count and live rows.
  - Renderer PSS, private and RSS from `/proc/<pid>/smaps_rollup` at 2.5 s and 25 s, plus an unforced peak (250 ms poll).
  - JS heap unforced at 2.5 s and 25 s, then forced-GC heap and PSS.
  - Four interactions, each with timing, task and layout time, blank pixels and a correctness bit: search "Sopa", clear, jump to the middle, jump to the end.
- **Incremental PSS** is the arm's 25 s PSS minus the 25 s PSS of the same presentation's zero-product shell in the same block. Heap and PSS are never summed.

**Design.**
- Paired blocks. Every arm, its shell and a blank page run once per block, in a seeded shuffled order.
- Stages, all with recorded seeds:
  - Smoke: 1 block, 3 s late sample.
  - Pilot: 3 blocks.
  - Screening: 5 blocks.
  - Frozen manifest.
  - Confirmation: 20 blocks for the decision groups and the H repeat, 10 for the holdouts and Exact.
- Sessions: 10 per decision cell, 100 cycles each, one fresh browser per session.
- Retention: forced-GC checkpoints at 0, 10, 100 and 1,000 cycles, then after 30 s quiet, with seven input drivers.

**Statistics.**
- 95% percentile bootstrap, resampling whole blocks or sessions, 10,000 draws, seed 3301.
- Saving = 1 − median(candidate increment) / median(control increment).
- A gate **passes** only if the whole interval is on the passing side of the threshold. It **fails** if the whole interval is on the other side. Otherwise it is **inconclusive**.
- No percentage is reported when the control increment is under 2 MiB.
- UX guardrail: candidate − A1 must stay within max(10% of A1, 2 ms) at the upper bound.

**Fixtures.** Synthetic menus from the existing generator, with hashes frozen in `fixtures/*/checksums.json` and re-verified in `manifest.json`:
- Short names: 200, 1,000 and 5,000.
- `long2000` = `fixtures/scale/holdout-2000-long`, the Phase 2 failure.
- Mixed 1–5-line cards: `mixed-1000` (seed 33) and `mixed-2000` (seed 34).
- New-seed holdouts: `holdout-500` (seed 31) and `holdout-2000` (seed 32). The latter is not the Phase 2 file of the same name.
- `edge-48` and `one` for parity and probes.
