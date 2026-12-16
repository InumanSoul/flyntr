# M4 decision table (compiler revision: layout `v2-list-80px-overscan4-ci-calc`)

Keyed by requirements × feature set × geometry × size band × profile. Only cells marked **validated** may be chosen by `auto`, and only through `--profile`. Every other cell resolves to `full` if it is feasible, and otherwise to `E_BUDGET_CONFLICT`.

| Profile | Features | Document requirements (allItemsInHtml / nativeFind / complete AX list) | Products | Choice | Status | Evidence |
|---|---|---|---|---|---|---|
| desktop 1280×900, Chromium 158 headless VM | all four | any `true` | any | full (windowed/packed rejected) | requirement elimination | `rejections()` |
| same | all four | all `false` | 1–999 (tested: 200) | full | default: C's gain at 200 is 4.6 MB, and its p95 search/click is +3.0/+2.1 ms vs A, right at the 2 ms guardrail | `confirmation/gates.json` |
| same | all four | all `false` | 1,000–10,000 | **windowed** | **validated** at 1k/5k/10k, holdout 2,000 and holdout long names | `confirmation/gates.json`, `holdout/gates.json` |
| same | all four | all `false` | >10,000 | full | not tested, so no extrapolation | — |
| same | all four | any `true` | 1,000–5,000 | deferred *would* pass (cold ≥15% faster, no PSS or UX regression) | **not enabled**: no holdout run for B; B's intrinsic-size estimate is hand-synced to the card CSS | `confirmation/gates.json` |
| same | all four | any `true` | 10,000 | full | B fails the guardrail (median 33 long frames in the wheel pass vs 0 for A) | sessions |
| same | any other feature set | — | any | full | not measured | — |
| 390×844 emulated (DPR 3, 4× CPU) | all four | all `false` | 2,000 long names | C **fails**: its card-height fallback mounts all 11,676 elements, first viewport 636 ms vs A's 239 ms, search 251 vs 92 ms | **no band**: emulation is not a device, and the predicted choice failed | `profiles/mobile-emulated/` |
| packed (D) | — | — | — | never auto | retired: not ≥10% lower incremental PSS than C | `screening/` |

Profile file: `desktop-chromium158-1280x900.json` (one band, 1,000–10,000, `prefer: ["windowed"]`). Its sha256 is pinned in every explain output (`explain-*.json`).

**Biggest limitation:** a build-time profile cannot know the runtime viewport. A site compiled with the desktop profile and opened on a narrow phone with long names hits the C fallback and is slower than A. The selector is only safe when the deployment's viewport is known to match the profile.
