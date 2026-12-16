# P0 baseline (Phase 3)

## Checks (all pass)
| Check | Result | Log |
|---|---|---|
| `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` | clean | `rust-checks.log` |
| Rust tests: 7 unit + 27 v1 CLI (goldens, stale-artifact ownership) + 11 selector (profile rejection cases) + 17 v2 (16 feature combinations, static zero-script) | 62 pass | `rust-checks.log` |
| v2 feature-matrix browser tests | 24/24 | `v2-features.log` |
| windowing behaviour probes (Phase 2) | 36/36 | `window.log` |
| v1 behaviour suite | 24/24 | `v1-behavior.log` |
| Toolchain and HEAD | 60aa3f7, rustc 1.97, Node 22, Chrome 158 | `versions.txt` |

## A0 / C0 rebuilt in separate directories
`tmp/variants/p3base-*` (rebuilt with `TAG_PREFIX=p3base`) is byte-identical to the Phase 2 builds `tmp/variants/bench-*` for every file (24/24, `a0-c0-identity.txt`). After the Phase 3 refactor (presentation-aware emitters), `pedilac build` still produces identical bytes for A and C (checked at 0, 200, 1,000 and the long-name holdout).

## Replay with the original harness (`browser/bench-v2.mjs`, 3 blocks)
Medians. "ready" is the Phase 2 rAF visibility check. PSS in KiB (Phase 2 tables labelled these "MB"; they were KiB/1024 = MiB).

| Profile | Variant | Ready ms | Elements | Renderer PSS KiB | Search task ms | Fallback |
|---|---|---|---|---|---|---|
| desktop 1280×900 | A 200 | 28.2 | 1,201 | 77,808 | 4.8 | – |
| | C 200 | 24.2 | 108 | 73,934 | 3.7 | – |
| | A 1,000 | 67.5 | 5,857 | 95,113 | 13.5 | – |
| | C 1,000 | 23.3 | 108 | 75,461 | 4.7 | – |
| 390×844 DPR3, 4× CPU (emulated, not a device) | A long 2,000 | 175.9 | 11,675 | 120,447 | 102.1 | – |
| | **C long 2,000** | **652.9** | **11,676** | 120,482 | **281.5** | **card-height** |

Phase 2 reported C long 2,000 at 636 ms ready, 11,676 elements, search 251 ms; A at 239 ms and 92 ms. The failure reproduces.

## Diagnostic replay (`diag-narrow/`, `diag-desktop/`; tracing on, not a clean run)
- Viewport 390×844 at DPR 3; the 70vh list region is 349×591 CSS px; products 2,000.
- Configured stride 80 px. Real card heights on this fixture at 390 px: **97 px (182 cards), 117 px (1,215), 137 px (603)**. No card is 80 px, so the first measured card (97 px) already differs from the stride.
- Longest row: 137 px, "Lomito árabe completo con papas fritas, huevo y ensalada de la casa 12".
- First fallback reason: `card-height`, set at 579 ms after navigation; the runtime then mounts all 2,000 cards (DOM peak 11,676 elements, same as A).
- Screenshots: `diag-narrow/A0-long.png`, `diag-narrow/C0-long.png`. Timing traces: `*.trace.json` (Chrome trace format).
- Desktop 1,000 for comparison: C mounts 12 cards, DOM peak 121 elements, no fallback.

Side note: the Phase 2 `scrollJump` correctness check assumes an 80 px stride, so it reports 0 for both A and C on long names. It is a harness assumption, not a renderer bug. The Phase 3 harness checks the viewport for blank space and the end of the list instead.
