# Phase 3.0 and 3.1 · Layout cost and variable-height rendering

Implementation brief for Claude Code · 16 December 2026 · Pedila catalogue benchmark · existing Rust package pedilac

## Start here

Continue in the existing repository that contains the Phase 2 selector and results/v2. Read local instructions and inspect the implementation, fixtures, profiles and raw run index first. Record git status, the baseline commit and any local changes. Preserve unrelated work. If the checkout is missing, request it. Do not recreate the compiler from this document.

Implement both phases, run the available benchmarks and deliver a decision report. Start with a short plan and proceed. Work locally with synthetic data. Keep the production UI, deployment, package names and v1/v2 contracts unchanged. Treat the naming appendix as discussion only. No publishing, new framework, general optimizer, API integration, WASM, new language or package split. Use existing tooling and lockfiles where practical. No physical device access or configuration changes without authorization.

**Decision 1.** Can a simpler layout reduce total rendering cost for ordinary menus without compromising presentation or behavior?

**Decision 2.** Can a bounded list handle wrapped text, font changes and delayed content on narrow screens without mounting the whole catalogue, moving the reader or losing focus?

**Decision 3.** Does maintaining our own list earn its cost against a matched implementation using Exact? A useful negative result is acceptable. Leave automatic selection unchanged during this experiment.

| Order | Work | Exit evidence |
|---|---|---|
| P0 | Reproduce the old layout and failure | Manifest, baseline hashes, narrow-screen reproduction |
| P1 | Isolate layout factors, select candidates | Parity checks, screening table, frozen choices |
| P2 | Confirm layout on independent samples | Separate card and scroll effects, approved full-list baseline |
| P3 | Implement measured rows behind an explicit experiment flag | Unit, browser and failure-injection tests |
| P4 | Compare full, fixed, measured and Exact | Paired results, real-device status, limitations |
| P5 | Recommend retain, integrate or retire | Reproduction commands and evidence-linked decision |

Keep each step independently reviewable. If P2 yields no winner, use the unchanged full baseline for P3. If an external comparison or device is unavailable, continue every independent task and mark that result unavailable. Never silently substitute emulation for a device.

## Evidence inherited from Phase 2

These are reported historical observations, not fresh measurements. Verify against the checkout. A is the full DOM, B is deferred rendering, C is fixed-height windowing, D is the retired packed representation. The old desktop profile covered all four features on headless Chromium 158 at 1280×900, DPR 1. It cannot authorize a new layout, renderer or mobile choice.

| Observation | Consequence |
|---|---|
| A at 200 products used 76.2 MiB renderer PSS versus 71.5 for C. At 10,000 the figures were 271.8 and 77.5. | Report absolute process cost and incremental catalogue cost separately. The 95% claim at 10,000 refers to the increment above each shell. |
| A layout comparison suggested roughly 1.9 MiB for an inner scroll region on an empty shell and roughly 2 MiB per 200 grid cards. | Reproduce these as hypotheses. The previous Exact comparison mixed layout, markup and functionality. |
| At 390×844, DPR 3, 4× CPU slowdown, long names broke C's fixed stride. A reached the first viewport in 239 ms versus 636 ms for C. Search task time was 92 versus 251 ms. | Recover the actual fixture and measurement code. The reported 11,676 mounted elements are an observation, not a product count. |
| A handwritten control once retained 9,996 cards after focusing the last product and returning to the top. | Inspect mounted rows throughout the interaction, including transient peaks. |
| Generated C was reported 16% slower than handwritten C at 5,000, with a 5–24% interval. | Repeat this cell. A different size showing the opposite sign cannot dismiss the result. |
| Roughly 6 MiB of A growth remained unexplained under sustained CDP input. | Preserve raw-input and listener-free controls. Do not assume undo history explains every retained byte. |

The previous brief used MB for KiB divided by 1024. Use bytes in raw samples and MiB in tables. Confirm unit conversions before comparing historical values.

## P0 · Baseline and experiment boundary

Run the existing commands from README and results/v2. Begin with the checks below. Locate current browser commands in the repo instead of guessing.

~~~sh
git status --short
git rev-parse HEAD
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
cargo build --release --locked
~~~

Verify prior goldens, all 16 feature combinations, the static zero-script build, legacy browser tests, selector rejection cases and stale-artifact ownership. Rebuild the exact old A and C fixtures in separate directories. Preserve old profiles, raw results and controls. Replay desktop 200 and 1,000, then the exact narrow long-name failure with original throttle, scroll root and sampling times. Save a screenshot, viewport dimensions, longest row, stride, first fallback reason, product count, DOM peak and timing trace. If reproduction fails, record the environment differences and create a deterministic overflow fixture as a separate stress case.

Keep new settings in a benchmark-only sidecar, outside the strict v2 schema. Use a separate runner or experimental subcommand. Reject unknown keys and incompatible combinations. An illustrative runner input follows.

~~~json
{
  "experiment": "phase3",
  "fixture": "long-2000",
  "features": "all",
  "card": "block",
  "scrollRoot": "document",
  "renderer": "measured",
  "profile": "narrow-emulated",
  "seed": 3107,
  "requirements": {
    "allItemsInHtml": false,
    "nativeFind": false,
    "completeListInAccessibilityTree": false
  }
}
~~~

Allowed renderers are full, fixed, measured and exact. Distinguish Exact full and virtualized in the manifest. Any true document requirement disqualifies windowed variants. Use full HTML for the document profile. False allows partial mounting only. Keyboard access, screen reader semantics and reachability remain mandatory. Benchmark the same permissive requirements when comparing runtime strategies. Never enable a strategy just because a fixture is large.

## Phase 3.0 · Layout cost analysis

### P1. Isolate changes

Use the all-feature menu, existing data generator and identical Spanish labels, prices, controls, assets, font files and event semantics. Start without images. Keep the original full list as A0. A card's internal layout and the outer list's layout are separate factors. Freeze the outer list. Use a single column for controlled tests and keep any responsive production grid as a separate follow-up.

| Test | Change | Hold constant | Purpose |
|---|---|---|---|
| L0 | None | Phase 2 full | Historical anchor |
| L1 | Grid, column flex, ordinary block | Same nodes, root, padding, widths and spacing | Estimate card layout cost |
| L2 | Document scroll versus the original 70vh inner region | Cross both roots with all three card layouts | Identify scroll cost and interaction with layout |
| L3 | Remove one redundant wrapper level | Best eligible layout, same semantics | Separate DOM savings from CSS changes |
| L4 | Explicit containment or content-visibility auto, separately | Same structure and intrinsic sizes | Optional if P2 leaves a material issue |

Run the six L1 × L2 cells for 0, 20, 200, 1,000 and 5,000 products. Use zero for the matching shell. Include a blank document as an instrument check. Treat L3 and L4 as separate interventions. Do not combine their gains arithmetically. Retest the combined winner. Keep B opt-in given the prior 10,000-row scroll regression. Verify any intrinsic reserve includes padding and borders.

**Scroll-root changes are UX changes.** Compare card layout within each root first. Keep the same usable list viewport for an isolated diagnostic where possible. In the natural document-flow comparison report visible card count, toolbar position, keyboard scrolling, scroll restoration and the ability to reach following content. Never call two different scrolling experiences visually equivalent. If one requires product approval, report it as an alternative and retain the approved root for the primary comparison.

### Parity comes before speed

- Capture the same ready state after fonts settle on 320, 390, 768 and 1280 CSS-pixel widths. Test 100% and 200% text scaling, long names, accents, free and unavailable products, empty state, a two-digit quantity and a long price. Validate layout at top, middle and end, after filtering and after cart updates.
- Compare text, wrapping, reading order, accessibility roles and names, keyboard order, focus indicators and target geometry. For equivalent candidates allow at most 1 CSS px edge drift and no changed line breaks, overlaps, clipping, missing controls or horizontal overflow. Check first/last card and cumulative drift through the list.
- Capture repeat screenshots of the same baseline to establish noise. Freeze font, DPR, animations and masking rules before comparison. Save reference, candidate and diff for failures. Any unexplained visible change disqualifies a candidate. Do not mask the list.
- Check native Find and accessibility-tree completeness on full-document builds. Label window.find and automation tree snapshots as proxies. Record manual checks separately. Verify Tab, Shift+Tab, Page Up/Down, Home/End and focus after returning from an item.
- Instrument a diagnostic run for style recalculation, layout, paint, raster where available, element count, scroll frames and listener count. Use clean runs for performance. Verify the Cascade and margin behavior explicitly when replacing grid gap with block spacing.

### P2. Select the new baseline

Screen on desktop and narrow emulation. Prioritize 200 and 1,000. Freeze one implementation per permitted root before confirmation. Recheck a holdout with different name lengths and 500 items. A simpler layout may be kept for maintainability even if performance ties, but label that decision accurately.

Target at least 20% lower incremental renderer PSS versus the corresponding old layout at both 200 and 1,000 with the confidence rule below. Report total populated PSS and shell PSS as well. A fixed shell saving can vanish when subtracting shells. Preserve it as a separate result. If increments are near measurement noise, report absolute paired differences and no percentage verdict. A benefit seen only at 5,000 does not establish an ordinary-menu win.

Use the best verified full implementation as A1. Re-run fixed C on the same permissible presentation as C1. Keep A0 and original C for historical context. Never compare a redesigned measured list only against the slower historical baseline.

## Phase 3.1 · Variable-height rendering

### P3. Runtime contract

Implement one experimental measured renderer, V. Keep ordinary records and existing cart semantics. Start with a single vertical list. Reuse the Phase 2 event delegation and stable IDs. Separate pure range math from DOM bindings. Add measured-height handling to an existing renderer only if that keeps the fixed control independently reproducible.

**State.** Keep immutable records indexed by source index, a filtered ordered index vector, quantity by source index, a bounded live map keyed by product ID and a measurement cache keyed by ID plus current geometry generation. Keep only current relevant measurements, never one cache per width. Include available width, font metrics and card layout in invalidation. Use deterministic initial height estimates derived from the training fixture. Do not inspect every hidden row or create an invisible full list.

**Coordinate system.** Use content-relative scroll offsets. For document scrolling subtract the list origin and account for any sticky header. Read the actual scroll root for nested mode. Define positive slot heights including spacing exactly once. Prefer padding inside a measured wrapper to collapsing margins. Let P[0] = 0 and P[i+1] = P[i] + height[i]. Use fractional CSS pixels internally. Do not round each row independently.

~~~text
N = number of filtered records
if N == 0: clear spacers and mounted rows, show empty state, return
lo = max(0, viewportStart - overscanPx)
hi = min(P[N], viewportEnd + overscanPx)
if hi <= lo: mount no range except a valid focus pin
otherwise:
    first = clamp(upper_bound(P, lo) - 1, 0, N)
    end   = clamp(lower_bound(P, hi), first, N)
    mount logical indexes [first, end)
    topGap = P[first]
    bottomGap = P[N] - P[end]
~~~

Use one viewport of overscan on each side initially and freeze it before confirmation. Verify exact-boundary cases. When the list is wholly offscreen, preserve total spacer height. Start with a prefix array rebuilt once per measurement batch. Measure rebuild cost at 10,000 before introducing a Fenwick tree. Keep filtering O(N) initially. A prefix structure accelerates height changes, not text matching.

**Example unit oracle.** For heights [80,120,60,140], P is [0,80,200,260,400]. With zero overscan and viewport [80,260), mount indexes 1 and 2 with gaps 80 and 140. If row 0 grows to 110, preserve row 1 at the same visual position by adjusting the logical start from 80 to 110. Include the end-of-list clamp case.

### Measurement and focus protocol

1. On scroll, resize, filter, font change or observed size change, schedule at most one pending animation frame. Batch reads before writes. Observe mounted rows only. Disconnect recycled nodes, cancel pending callbacks on teardown and reject stale observations by binding generation and ID. Do not write layout in the observer callback.
2. Before applying measurements, capture the first visible stable ID and its pixel offset. Update affected heights, recompute the range and restore that offset when the ID still exists. Prevent native anchoring and manual correction from compensating twice. Do not fight active user scrolling. Record adjustments and oscillations. Filtering intentionally resets the list to its start while focus remains in the filter.
3. Invalidate estimates on width or font changes, including late web fonts. Retain cart state across filtering and resizing. Use proportional image placeholders with known dimensions where possible. Inject delayed changes separately to exercise corrections. Never read geometry for every record on each frame.
4. Bound live rows using a verified minimum slot height m for measured and estimated rows. For visible list height H and overscan O per side, a conservative cap is min(N, ceil((H + 2O) / m) + 2 + 1). The final one is a focus pin. If m is violated, record a failed invariant. Include transiently attached nodes when checking the cap. Bound any detached pool separately. Require zero references to obsolete datasets after teardown.
5. A focused card outside the active interval occupies one logical slot. Split the spacer around it, subtract its height once and keep logical DOM order. Never extend a contiguous range to reach it. Never rebind focus to another product. Support keyboard traversal across the window, including backward navigation, without trapping focus. When filtering removes a focused item, move focus predictably to the initiating control and announce the result count.
6. Rebind current ID, title, price, stock, quantity, button state, accessible names and logical position on reuse. Expose list size and position where supported. State the limitations of partial accessibility-tree exposure. Full-list requirements always select a complete document.
7. If measurement is unavailable at startup, choose an eligible full plan before window initialization and log the reason. If measurement becomes unstable mid-session, bound retries, retain a usable current view and provide an explicit accessible recovery path such as paginated navigation preserving cart and position. Never silently mount N cards on overflow. A recovery run counts as a failed optimization. Budget and test any extra recovery code.

### Failure-oriented test suite

| Probe | Required observation |
|---|---|
| Empty, one, exact boundaries, fractional rows and last partial viewport | Correct coverage and total height. No negative spacers or duplicate IDs |
| Randomized height and filter changes | Compare range and offsets to a brute-force oracle using saved seeds |
| Long Spanish names and unbroken strings | Wrap without clipping. All controls remain usable at narrow widths |
| Jump to last, focus Add, return to top, then Shift+Tab | No contiguous bridge, bounded peak, correct keyboard destination |
| Add X, recycle its slot for Y, return to X | Both quantities and labels stay bound to the correct IDs |
| Font swap, delayed image, orientation change, text zoom | Stable anchor after settling. No persistent observer loop |
| Rapid scrolling plus filtering and zero matches | No stale rows, blank viewport over valid content or unbounded pending tasks |
| Missing observer, invalid height, stale callback | Deterministic recovery and explicit reason. Never report as success |
| 100 mount/unmount cycles | No growing active observer, listener, detached pool or retained record count |

Add regression probes for controls disabled at quantity limits and unavailable items. Measure stationary anchor drift after two settled frames. Target ≤2 CSS px when the same anchor remains and no boundary clamp or user scroll applies. Log excluded cases. Detect visible gaps using expected row coverage and sampled filmstrips, not only final screenshots. Measure the peak during each transition with a diagnostic build and recheck clean-build behavior.

## P4 · Fair comparisons

### Arms

| Arm | Purpose |
|---|---|
| A0, C0 | Reproduce historical layout and fixed-height failure |
| A1 | Best approved full-list control on the same content |
| C1 | Fixed-height control using matched presentation |
| V | New measured-height candidate |
| H | Existing handwritten fixed control at 5,000 and, if feasible, an independent measured control |
| E0, EV | Exact full and virtualized list at the same pinned revision |

Use Exact commit prefix caaaea2 from the earlier report if available. Resolve and save the full SHA, toolchain, build mode and relevant source paths. Reproduce the existing example before changing it. Check whether measured heights and focus handling actually apply to this web configuration. Do not infer behavior from native code. If the checkout is unavailable, retain a reproducible adapter plan and label the comparison blocked.

Compare E0 versus EV and A1 versus V on a shared reduced workload first. Match source, text widths, fonts, card geometry, scroll root and height, search semantics, visible state, image policy, headers and compression. If the only common case is list plus search, run exactly that case for all four. Separately run all-feature Pedila. Do not rank a search-only page against a working cart. Distinguish adapter JS and upstream bundles. Preserve required CSP. Archive HTML, screenshots, payload sizes and the parity checklist. No claim of compiler advantage without an independent matched control.

### Fixtures and profiles

- **Primary cases.** Phase 2 deterministic short names at 200, 1,000, 5,000 and 10,000. Reuse the exact historical long-name failure. Add deterministic mixed 1–5-line cards. Keep accents, unavailable products and changing quantities.
- **Holdouts.** Use a new seed at 500 and 2,000, mixed descriptions and reordered outliers. The historical 2,000 fixture is now a regression case. Freeze new fixture hashes before tuning and withhold results until choices are frozen.
- **Images.** Keep the primary matrix text-only. In a separate stress run use identical local assets, deterministic delays, identical decode and loading policy. Include one late size correction above the anchor. Record decoded-image impact separately. No remote requests.
- **Profiles.** Reproduce desktop and the historical 390×844 emulation. For real Android use an already authorized mid-range device and record model, RAM, OS, browser revision, viewport, font scale, thermal state, connection, cache and power conditions. Never apply desktop throttling to the physical phone. Include rotation and repeated flicks. Desktop PSS and Android measurements are separate series.
- **Manual parity.** Verify native browser Find on document arms, keyboard traversal, screen reader navigation and focus recovery. Capture the method and remaining gaps. Without hardware or manual coverage leave mobile release approval pending.

### Run order and stopping rules

1. Smoke-test all required cases once with assertions. Pilot three paired blocks per candidate at 200 and the failing narrow fixture. Stop candidates that clip content, lose focus or exceed the mount cap. Fix and rerun before timing.
2. Screen with five paired blocks per size and profile. Run the six layout cells first. Screen V, A1 and C1 at 200, 1,000, 5,000 and 10,000. Treat known-broken C1 as a diagnostic arm. Skip unsafe repeats if it explodes. Keep failures visible.
3. Freeze candidate hashes, thresholds, sample plan, seed and exclusion rules in a manifest. Confirm layout finalists at 200 and 1,000. Confirm A1 versus V at 1,000, 5,000 and the historical long-name failure, plus 200 as a guardrail. Repeat the historical 5,000 H versus C comparison separately. Confirm 10,000 if claiming support there. Run Exact on the shared parity subset at 1,000 and the failure size. Keep different feature sets separate.
4. Use 20 independent paired cold-load blocks and at least 10 independent paired interaction/memory sessions for decision cells. Each interaction session runs 100 cycles. Treat five-session phone screening as exploratory until confirmed. Randomize order within blocks, log seed, isolate browsers, use one worker for measurements and prevent concurrent test jobs. Never pool screening with confirmation. Run held-out sizes after freezing. Record all exclusions and rerun entire affected blocks.
5. If time or hardware runs out, prioritize narrow long-name correctness, A1/V comparisons, and layout at 200. Save a resumable manifest with completed cells and exact commands. Do not turn a partial matrix into a universal recommendation.

### Measurements

- **Cold load.** Record navigation to first correct viewport, controls ready, first successful input, DCL and LCP separately. Define first correct viewport using the same external readiness assertion across arms. Require correct visible IDs, text, geometry and controls over two frames. A screenshot or trace may validate presentation. Keep proxy metrics labelled. A blank shell is never ready.
- **Interactions.** Type lomito, select c3, clear, jump to the last available product, add/remove, return to top and verify the cart. Include incremental input, fast flicks, continuous traversal, return jumps and resize. Record p50/p95 for search, category, click, scroll frame time, long frames, blank windows, anchor displacement, dropped focus, peak live rows and fallback count. Keep search task duration separate from event-to-frame latency. Neither is field INP.
- **Memory.** Record absolute renderer proportional set size (PSS), paired zero-shell increment, private bytes where supported, unforced peak and post-GC JS heap. Never sum heap and PSS. Use equal post-navigation sample times including 2.5 and 25 seconds. Predeclare the 25-second settled sample as primary and report early peaks separately. Attribute PIDs by frame mapping or a documented single-renderer isolation check. If uncertain label process aggregates. On Android use available nonprivileged measurements only. Missing PSS means the device memory claim is unavailable.
- **Retention.** Run idle, input-only listener-free, real input through CDP and synthetic value assignment separately at 0, 10, 100 and 1,000 cycles plus 30 seconds quiet. Trace the residual growth on A if reproducible. Record whether V behaves differently. Keep heap profiling, forced GC, layout traces and clean timing in separate runs.
- **Statistics.** Report paired absolute differences, medians, p95 and 95% bootstrap intervals resampling whole blocks or sessions, 10,000 draws and recorded seed. For incremental PSS subtract each arm's shell in its own block. Savings = 1 − median(candidate increment) / median(control increment). Do not divide by noisy or nonpositive denominators. Always include total populated cost. Publish sample counts, failures and timeouts. Treat intervals crossing a gate as inconclusive. Avoid claims outside the measured profiles.

## P5 · Decision rules

These are proposed experimental gates. Freeze before confirmation. Measure independently per profile. No release is authorized by this brief.

| Decision | Evidence required |
|---|---|
| Accept a layout optimization | Pass parity and P2 memory target. No regression outside the guardrails below. Report shell-only wins separately |
| Retain V for large lists | At 1,000 and 5,000 versus A1, at least 40% lower incremental renderer PSS and 80% fewer mounted elements. At least 25% faster first correct viewport for a startup win |
| Resolve the narrow failure | No full-list fallback, blank windows, clipping, lost focus or cap violation. First correct viewport and search must meet guardrails against A1 on the long-name fixture and fresh holdout |
| Protect small menus | At 200 keep A1 by default unless V shows a confirmed material benefit and full requirements permit it |
| Protect UX | No confirmed regression beyond max(10% of baseline, 2 ms) for viewport readiness, control readiness and interaction p95. Require the upper confidence bound within tolerance for a pass. Unknown is inconclusive |
| Protect payload and peak | Aim below 10 KiB gzip total executable JS for Pedila. Include adapters and recovery code. Report data separately. No >10% unforced peak regression versus A1 |
| Choose build versus reuse | If EV matches V on the same required behavior and cost within the guardrails, prefer reuse unless adapter burden or a reproducible missing capability justifies maintenance |
| Enable automatic selection | Out of scope. New profiles require separate review, supported device evidence and no unresolved critical regressions |

Reject functional failures even if averages improve. If V fails, isolate one cause and rerun the smallest reproducer. If still unreliable, retain A1 and document a bounded alternative such as pagination. Retire experimental complexity that provides no repeatable gain. If layout wins explain most ordinary-menu savings, prioritize that finding.

## Return package

Write under results/v3 with README.md, manifest.json, decisions.md, baseline/, layout/, variable/, exact/, device/, raw/, parity/ and report.md. Keep large traces outside source control where appropriate and provide hashes and retrieval paths. Include one-command smoke, confirmation and resume instructions actually tested in the checkout. Preserve a machine-readable row for every requested cell, including unavailable or failed runs.

~~~json
{
  "run":"example",
  "block":1,
  "profile":"android-physical",
  "arm":"V",
  "fixture":"mixed-2000",
  "metric":"renderer_pss_settled",
  "value":null,
  "unit":"bytes",
  "status":"unavailable",
  "reason":"example only, device unavailable"
}
~~~

End report.md with a one-page decision summary, followed by reproducible details. Answer these questions:

1. Which savings came from card CSS, wrappers, shell and scrolling? What changed visually?
2. Did V avoid the historical mobile failure and preserve focus under rapid navigation?
3. Which results came from an actual phone? What remains uncertain?
4. Did the 5,000-product handwritten difference reproduce? Was the residual PSS growth explained?
5. What was comparable with Exact, and what would maintaining each path cost?
6. Which implementation should we keep by workload, and what evidence would change that choice?

## Appendix · Working names for discussion

Pedila remains the first workload. Keep pedilac as the current executable. The umbrella name should also make sense for a future inventory table, static site and planner. These are creative candidates without trademark, domain or package clearance.

| Candidate | Rationale | Trade-off |
|---|---|---|
| Telar | Spanish for loom. One system combines several inputs into a finished result. Fits a compiler and a family of tools. | Common noun, likely search ambiguity |
| Pliegue | Spanish for fold. Suggests layout and revealing only the relevant portion of a surface. | Less intuitive to pronounce in English |
| Urdia | Coined from urdimbre, the warp threads in weaving. Connects to structural work beneath a UI. | Needs a pronunciation guide and explanation |
| Trama | Spanish for weave or structure. Fits dependencies and data flow. | Broad meaning and search ambiguity |
| Veta | Spanish for a vein or grain. Short and suitable for profiling or analysis. | The connection to rendering is less obvious |

Preferred working family for review: Telar, Telar Compiler, Telar Planner and Telar Bench. Keep Pedila Catalogue as the benchmark name. Do not rename crates, commands, repositories or domains during Phase 3.
