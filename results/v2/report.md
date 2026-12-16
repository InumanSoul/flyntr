# pedilac Phase 1.5/2: rendering strategies, Exact, and what to fund next

**Bottom line.** Windowing (C) cuts real renderer memory for catalogues of 1,000–10,000 products: 74–95% less incremental PSS, 98% fewer elements, and a first correct viewport 56–82% sooner. That held under 20 paired cold blocks, 80 interaction sessions and a held-out 2,000 catalogue. The gain comes from the **technique**, not the compiler. A 130-line handwritten windowed list matches the generated one within noise. Expo Exact already ships a more mature windowing runtime. At ≤1,000 items, plain CSS and markup choices moved memory more than any strategy did. Recommendation: **stop investing in pedilac as a code generator. Keep the requirements-gated selection and explain record as a small planner/validator, and test it on top of an existing renderer such as Exact or templates.** The smallest next experiment is at the end.

Environment for every number below: Chrome for Testing 158, headless, through Playwright 1.63, on a 4-core Linux VM with no GPU. Desktop is 1280×900 at DPR 1. All pages are served from 127.0.0.1 with gzip 9 and `no-store`. Each sample runs in a fresh browser, and renderer PSS comes from `/proc/<pid>/smaps_rollup` only when exactly one renderer process existed (it always did). Medians are given with 95% percentile-bootstrap CIs that resample whole blocks or sessions. Raw long-format samples are in `raw/INDEX.md`. Missing values are `null`. Heap and PSS are never summed.

## What was built (milestones, each a separate commit)
| Milestone | Commit | Result |
|---|---|---|
| M0 reproduce v1 | 4185d23 | All checks, the golden IR and the hashes match. The short benchmark matches history (`baseline/`) |
| M1 contract v2 + pruning | 7ccd878, b91092d | 16 combinations; explain; `E_REQUIREMENT`/`E_BUDGET`; manifest-guarded stale-output removal. **Stop rule hit:** an 86-line conditional expander is byte-identical for all 16 |
| M2 strategies | e60b5cb, 127f95c | B `content-visibility`, C windowed, D packed, plus an independent handwritten C. Behavior probes: 36/36 now |
| Exact investigation | b578772 | `exact/README.md` |
| M3 | 4e84008 + this commit | Memory attribution, screening, confirmation, control rerun, holdout, emulated phone |
| M4 | 57be50d + this commit | `auto` via `--profile`, `E_BUDGET_CONFLICT`, `E_PROFILE`; one validated desktop band |

Tests at handoff: Rust 7 unit + 27 v1 CLI + 17 v2 + 11 selector; browser: v1 24/24, v2 feature matrix 24/24, windowing 36/36. fmt and clippy pedantic with `-D warnings` are clean.

## Confirmation data (desktop, all features, 20 cold blocks)
Medians are shown, with the bootstrap CIs in `confirmation/gates.json` and `summary-cold.json`. "Inc" is incremental PSS: populated minus the same strategy's zero-product shell in the same block.

| N | Strategy | Elements | Transfer B | First viewport ms | DCL ms | Renderer PSS MB | Inc PSS MB | Savings vs A (CI) | Post-GC JS heap MB |
|---|---|---|---|---|---|---|---|---|---|
| 200 | A full | 1,201 | 6,516 | 34.2 | 21.4 | 76.2 | 9.5 | — | 1.27 |
| 200 | B deferred | 1,201 | 6,560 | 25.3 | 29.7 | 75.2 | 8.2 | 13% (8–19) | 1.27 |
| 200 | C windowed | 108 | 7,608 | 26.2 | 29.3 | 71.5 | 5.1 | 47% (42–55) | 1.33 |
| 1,000 | A | 5,857 | 18,781 | 70.5 | 25.2 | 93.3 | 26.2 | — | 1.28 |
| 1,000 | B | 5,857 | 18,825 | 38.9 | 25.6 | 81.7 | 15.3 | 42% (40–43) | 1.28 |
| 1,000 | C | 108 | 16,440 | 27.9 | 30.6 | 74.1 | 6.9 | **74% (73–76)** | 1.41 |
| 5,000 | A | 29,129 | 78,898 | 165.0 | 300.7 | 180.0 | 113.0 | — | 1.35 |
| 5,000 | B | 29,129 | 78,942 | 69.0 | 139.5 | 124.0 | 58.0 | 49% (47–52) | 1.35 |
| 5,000 | C | 108 | 59,406 | 29.8 | 31.6 | 74.8 | 8.3 | **93% (92–93)** | 1.88 |
| 10,000 | A | 58,219 | 153,702 | 172.3 | **642.8** | 271.8 | 205.5 | — | 1.43 |
| 10,000 | B | 58,219 | 153,746 | 81.0 | 306.6 | 172.7 | 105.4 | 49% (48–49) | 1.43 |
| 10,000 | C | 108 | 112,754 | 45.4 | 43.0 | 77.5 | 10.7 | **95% (95–95)** | 2.46 |

(PSS in MB is KiB/1024, from `summary-cold.json`.) Piecewise incremental-PSS slopes, in KiB per product, for 200→1k / 1k→5k / 5k→10k: **A 21.4 / 22.2 / 18.9**, B 9.0 / 10.9 / 9.7, **C 2.3 / 0.36 / 0.48**. A's JS heap is flat (1.27→1.43 MB) while its renderer PSS rises by 196 MB. Any heap-based metric would have hidden the entire effect.

Interaction sessions (5 per cell, 100 cycles of the brief's workload, in-page event→next-frame approximation, **not field INP**). Values are p95 in ms:

| N | Strategy | Search | Category | Click | Wheel long frames (median) | Forced-GC PSS start→end MB | Unforced peak MB |
|---|---|---|---|---|---|---|---|
| 1,000 | A / B / C | 37.0 / 24.8 / 22.4 | 35.4 / 17.9 / 14.0 | 18.7 / 18.4 / 17.5 | 0 / 0 / 0 | 91→128 / 80→113 / 73→95 | 189 / 154 / 117 |
| 5,000 | A / B / C | 189.5 / 71.4 / 23.1 | 226.8 / 82.6 / 14.0 | 42.0 / 38.3 / 17.6 | 0 / 0 / 0 | 178→219 / 124→160 / 74→96 | 438 / 316 / 111 |
| 10,000 | A / B / C | 411.5 / 134.7 / 21.0 | 464.0 / 156.7 / 14.3 | 80.2 / 79.6 / 17.4 | 0 / **33** / 0 | 270→332 / 171→209 / 76→98 | **750** / 509 / 118 |

There were zero functional failures (match counts, first and last IDs, cart back to zero) and zero page errors in all 80 sessions, and zero blank windows. Holdout (10 blocks): at 2,000 short names, C saves 86% (84–87) of incremental PSS, has 99% fewer elements, and is 76% (73–79) faster to first viewport. With long names the figures are 85% / 99% / 77%, with no fallback at 1280px.

## Answers to the six questions

### 1. Which bytes, listeners, slots and elements disappeared per feature set?
At 200 products (pinned gzip, `feature-matrix/matrix.json`):

| Features (search, categories, cart, availability) | Elements | JS gzip | Total gzip | Listeners | Slots | Catalogue items removed |
|---|---|---|---|---|---|---|
| none (static) | 611 | **0** | 1,755 | 0 | 0 | 35 |
| search | 615 | 359 | 2,263 | 1 | 1 | 26 |
| categories | 636 | 276 | 2,550 | 1 | 1 | 26 |
| search + categories | 638 | 410 | 2,716 | 2 | 2 | 20 |
| cart | 1,156 | 585 | 4,571 | 1 | 3 | 24 |
| all four | 1,201 | 833 | 5,322 | 3 | 5 | 10 |

Cart is the expensive feature: about 545 elements at 200 (two buttons and a counter per card) and +585 B of JS. Availability only adds the "Agotado" labels (+19 elements). The browser element counts matched the compiler's exact counts in all 16 combinations. **But the pruning is not a compiler achievement.** A naive conditional expander produced byte-identical output, and Exact's P9 "pay for what you use" ratchets already do the same thing in production.

### 2. Is renderer growth reproducible without Playwright? What remains unexplained?
Yes. Over 1,000 stationary cycles, raw CDP input grew A's renderer PSS by 30–32 MB and C's by 23 MB. Playwright grew them by about the same amount, plus 1.1 MB of JS heap and 13 listeners for its injected script. The sustained part follows **text-editing commands**. A page holding only a listener-free `<input>` grows about 9 MB per 1,000 typing cycles and keeps one DOM node per editing command after GC. Setting `.value` programmatically grows nothing. This is consistent with the browser's undo history, an inference I did not confirm in Chromium's source. Our own handlers (in-page synthetic cycles) cause a one-time step of about 10 MB in the first 10 cycles, which then plateaus, and 7–10 MB of it remains after 30 s quiet. **Unexplained:** about 6 MB of extra growth in A (not C) between 100 and 1,000 CDP cycles. Allocation traces were not run. Also, idle populated pages rise by about 5 MB at 0.25–2.5 s after load and fall back by 25 s, so the time of sampling matters. Details are in `profiles/README.md`.

### 3. Where does each strategy win, lose or stay inconclusive, by device and catalogue size?
- **Desktop, 200:** C saves 4.6 MB of incremental PSS (47%) and paints about 8 ms sooner. Its p95 search and click are +3.0 and +2.1 ms vs A, right at the "max(10%, 2 ms)" guardrail. The verdict is a marginal technical win with no practical value, so **A stays**.
- **Desktop, 1,000–10,000:** **C wins every gate.** It saves 74–95% of incremental PSS (CI lower bounds ≥73%), mounts 98–99.8% fewer elements, reaches first viewport 56–82% sooner, has flat interaction latency and no guardrail regressions, and its unforced peak is 6× lower at 10k. It needs all three document requirements to be false: C loses native Find (`window.find` false for unmounted items) and the complete AX list (12 list items vs 200).
- **B (content-visibility):** keeps every item in the HTML, the AX tree and Find. It is 42–49% cheaper than A and 45–58% faster to first viewport at 1k–5k. **It fails at 10k** (a median of 33 long frames in the wheel pass vs 0 for A). It also had a real bug (an intrinsic-size estimate that ignored padding, found and fixed in M2) that nothing in the platform warns about. It is eligible as an explicit option at 1k–5k under document requirements, but not auto-selected because no holdout covered it.
- **D (packed):** **retired.** Its JS heap was 0.28 MB lower than C's at 10k, but incremental PSS was not ≥10% lower (11.3 vs 10.9 MB in screening).
- **390×844 emulated phone (DPR 3, 4× CPU, desktop Chrome; not a device):** C still wins on the fixture's short names (10k: PSS 74 vs 272 MB, first viewport 138 vs 202 ms). With **long names, card heights exceed the stride, C falls back to mounting all 11,676 elements, and it is worse than A** (first viewport 636 vs 239 ms, search task 251 vs 92 ms). **No mobile recommendation.** No real device was available.

### 4. How much of the gain survives comparison with matching handwritten windowing?
**All of the strategy gain survives, and none of it is attributable to the compiler.** After the control fix (below), 20 paired cold blocks and 40 sessions put generated C vs handwritten C within ±10% on first viewport at 200, 1k and 10k, with CIs spanning zero. At 5k, generated was 16% slower (CI 5–24%), but the earlier run had shown the reverse sign at 10k, so this is noise at a 30–40 ms scale. Renderer PSS differed by −1.4% to +1.6%. Session latencies were identical to 0.3 ms. The "compiler earns its keep" gate fails on its second clause: there is no reproducible selection or validation advantage over the simpler generator *for the emitted bytes*. Authoring effort: the generated runtime (`src/v2/window.rs`) and the handwritten control (`control/windowed/app.js`, now about 150 lines) took comparable effort, and both share the CSS and fixtures.

A **concrete defect** was found in the *handwritten* control by the brief's workload, not by the compiler. It kept one contiguous run of cards and refused to recycle the focused card. After "add the last product, return to top" it mounted 9,996 cards at 10k, which produced 484 ms clicks and a 775 MB peak. 32 behavior probes had passed. The generated C pinned focus outside its range from the start. That is a design difference between two implementations by the same author, not a property of compilation. It was fixed and re-measured, and a regression probe now covers it.

### 5. What did the pinned Exact build demonstrate, and which comparisons lacked parity?
At commit `caaaea2` (toolchain 1.100.1, debug CLI), Exact compiled our 200- and 1,000-product catalogue from `data items: Item[] from "./items.json"`.
- **Static list:** zero script, all names in the HTML, DOM and AX tree, Find works, 2,115 B gzip at 200.
- **Virtualized list:** `list virtualized=true` mounts 10 rows, keeps data inline in the script, and is not findable (the same trade-off as C).
- **Search, unvirtualized and virtualized:** all searches were correct. Hydrated Exact costs more bytes and JS than pedilac A: at 1k, 24.1 vs 7.9 KB transfer, 30 vs 2 ms script, 3.8 vs 1.3 MB heap. Its renderer PSS was nevertheless lower (82.1 vs 85.6 MB).
- **Memory gap from layout:** Exact's static list used **7 MB less renderer PSS than our A at the same element count.** A layout ablation traced this to our CSS, not to either strategy. The 70vh inner scroller costs about 1.9 MB on an empty shell, and grid cards cost about 2 MB per 200 cards.
- **Selection:** Exact has no requirements-gated or measured strategy selection. Its only logic is `list_hint.rs`, a fixed 200-row advisory that suggests content-visibility.

Comparisons that **lacked parity**:
- card markup and CSS (grid with an inner scroller vs flex with document scroll)
- list height (600px vs 70vh)
- search removes nodes in Exact but hides them in pedilac
- no cart, categories or availability on the Exact side
- a different toolchain (no effect on output)

Native platforms were not tested.

### 6. Keep the compiler, simplify to templates, build a planner alongside Exact, or stop?
**Simplify to templates for codegen. Keep a thin planner. Do not grow pedilac into a framework.** The evidence:
- Codegen: an expander matched the compiler byte for byte (M1), a handwritten C matched generated C (M3), and Exact already has a better windowing runtime with recycling, measured heights and focus pins.
- Strategy: windowing is worth up to 200 MB of renderer memory at 10k on desktop. That value lives in *choosing it correctly*: requirements first, then budgets, then a measured band, with a refusal otherwise. Nobody in this comparison, including Exact, ships that choice with an explain record.
- The planner has a hard ceiling. It is build-time, so it cannot see the runtime viewport, and the long-name phone case shows a desktop-validated choice going wrong. It is only safe where the deployment's viewport class is known, or where the runtime keeps a fallback that is *cheaper* than A rather than worse.
- Layout matters more than strategy below about 1k. The 7 MB we leave on the table at 200 through CSS is larger than anything windowing buys there.

**Smallest next experiment that would change the decision:** run the existing planner over **Exact's virtualized list** instead of our emitter. Build the same 1k/10k catalogue in Exact with and without `virtualized=true`, chosen by pedilac's selector from the app's requirements, and measure on **one real mid-range Android phone** with the long-name holdout. If Exact's measured-height windowing avoids our card-height fallback on the phone *and* the planner's choice beats Exact's default (no virtualization, or the 200-row hint) on PSS without breaking Find or AX requirements, a planner on Exact is worth building. If Exact's default already matches the planner's choice, or the phone shows the same fallback cliff, stop. Cost: about 1–2 days plus device access.

## Limitations (read before quoting a number)
- One headless browser build on one VM. No GPU, no real phone, no Safari or Firefox. B's eligibility is "Chromium 158 headless only".
- Native Find was proxied with `window.find()` and was not driven through the UI. AX completeness came from the CDP AX tree, with no screen reader.
- Latency is an in-page approximation (event timestamp → frame + task), not INP. The headless compositor runs at about 60 Hz, so frame-quantized timings have a 33 ms floor and were only used as checks.
- PSS was attributed by "exactly one renderer in a fresh browser", not by trace-frame PID mapping. It always held, but that is the method.
- Timing of PSS sampling matters (a ±5 MB transient in the first seconds). All arms sampled at matched times.
- The data-only parse/retain probe was replaced by heap-over-shell on real pages.
- The unexplained ~6 MB A growth under CDP input was not traced.
- `auto` is validated for exactly one profile and feature set (all four features, desktop 1280×900, 1k–10k). Everything else falls back to `full` by design.
- Harness events that were corrected and recorded: an initial Playwright selector made the 10k sessions measure the harness, so the first two sessions were discarded. The handwritten-control defect was fixed and the comparison rerun. The `gates.mjs` holdout shell mapping was fixed before reading. Window tests once overlapped a holdout run, and the holdout was rerun cleanly.

## Recommendation for the next investment, prioritized
1. **Run the Exact + planner + real-phone experiment above** (1–2 days). It is the only result that can justify further spending.
2. **Fix the layout before any strategy work.** Drop the inner scroller and grid card for a document-scrolled block card, then re-measure A at 200/1k. This is likely a 5–7 MB win for free.
3. **Freeze pedilac** as a validator plus planner. Do not add strategies, a DSL or codegen features. Retire D. Keep B as an explicit opt-in only after a holdout run.
4. If the planner survives step 1, make its output a JSON decision record that another renderer consumes, not HTML that pedilac emits.
