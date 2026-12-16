# Pedila · Feature elimination and adaptive catalogue rendering

Claude Code implementation brief · 16 December 2026 · proposed v2 contract

## 0. Start here

Continue in the existing pedilac Rust repository. This document authorizes the next two experimental phases for this task. Preserve existing repository safeguards. The earlier Phase 1 stop point was a milestone. Read the local instructions, source, tests and results before editing. If the checkout is missing, request it instead of recreating a second compiler. Treat this file as a standalone brief. All required baseline facts are below.

**Decision to support.** For which catalogue sizes and browser requirements, if any, should Pedila change how it renders a list? Separately, does compiling that decision provide value over a small validator plus handwritten templates?

Work in order. Record the current commit, dirty files and baseline commands. Keep existing changes intact. Implement, run, measure and report. Use synthetic local data only. No production endpoints, deployments, device changes or external telemetry. Keep each milestone reviewable as a separate diff. Record deviations in results/v2/decisions.md. Never silently drop a requirement to meet a performance target.

| Milestone | Deliverable | Gate |
|---|---|---|
| M0 | Reproduced v1 and instrumentation controls | Explain any mismatches before comparing |
| M1 | v2 feature pruning and tests | All 16 combinations and v1 pass |
| M2 | Matched A/B/C prototypes and pilot | Correctness, bounded rows and credible memory attribution |
| M3 | D if justified, full runs, independent control | Report effects separately by device and size |
| M4 | Decision record and optional selector | Enable only validated choices. Default remains A |

Timebox M1 to one focused implementation day. If it grows into a language or general optimizer, simplify. If a gate fails, fix the smallest cause and rerun. If still blocked, preserve raw evidence, mark the affected claim inconclusive and continue independent work. No new DSL, framework rewrite, live API, images, checkout, WASM or GPU backend here.

## 1. Evidence carried forward

The supplied Phase 1 report describes a stable Rust package with source → validate → lower → typed IR → emit → write, CLI commands check, ir and build, a golden fixture, 27 CLI tests and 24 passing browser tests. Inspect the actual repository for current counts. The browser control used an independent Node expander and reference JS. The 200-product generated HTML and CSS matched the control byte for byte. Generated gzip JS was 827 B versus 763 B. Total gzip was 5,088 versus 5,024 B. Both had 1,181 DOM elements. Median cold LCP was 44 versus 48 ms and approximate interaction latency 12.1 versus 11.6 ms. These differences did not establish a speed advantage.

The shared headless Linux VM had no GPU or phone. Under Playwright a renderer grew from roughly 64 to 92–95 MB PSS. An in-page probe kept listeners and nodes stable and showed approximately 1.11 MB retained JS heap through 5,000 cycles. That evidence weakens a JS leak hypothesis. It leaves renderer growth unresolved. Never attribute every renderer byte to the catalogue. The 18.1 ms 10,000-product result measured compilation only.

M0 must archive the v1 golden IR, emitted hashes, control hashes, test summaries and a short benchmark using the original scripts. Freeze original fixtures. Use the local lockfiles and README. Start with cargo fmt --check, cargo clippy --all-targets -- -D warnings, cargo test --locked and cargo build --release --locked. Record actual tool versions. Keep historical results separate from fresh runs.

## 2. Exact 3 changes the research question

Expo describes Exact as a cross-platform app framework. Its typed Contract language covers UI, state and data dependencies. Its web output supports static documents, optional interactivity and DOM controls. It supports TypeScript and Rust and provides agent-oriented diagnostics and inspection. The project describes selective updates and avoiding a separate hydration pass. These are upstream design claims. No Exact benchmark was run for this brief.

| Dimension | Exact's documented direction | Pedila experiment |
|---|---|---|
| Scope | Author applications across web and native hosts | Optimize one browser catalogue with a known snapshot |
| Input | Contract plus optional application logic | Closed JSON choices, content and explicit obligations |
| Shared territory | Compile-time analysis, selective behavior, static output | Treat these as baseline capabilities |
| Decision under study | Inspect the pinned web implementation before claiming a gap | Reject incompatible strategies, measure incremental cost and explain the selected plan |
| Evidence | Upstream docs and examples | Reproducible matched controls, raw traces, budget failures and crossover sizes |

**Potential distinction.** Give an agent an auditable choice among equivalent list implementations using measured device profiles and hard requirements such as native Find. No claim of uniqueness. The reviewed pages do not establish whether Exact already implements this precise policy. Rust, zero JS, AI authorship and list virtualization alone provide no defensible distinction.

### Bounded Exact investigation

After M1, spend at most half a day on a separate optional checkout if available. Pin the commit and record toolchain, provenance and build flags. Inspect the web emitter, list/keyed-row code, tests and any performance budgets or windowing policies. Cite paths and line ranges at the pinned commit. Separate web behavior from native renderer claims. Record each capability as observed, documented only, unavailable in tested configuration, or unknown. If access fails, continue the Pedila experiments.

Try a static 200-item menu first. Follow the pinned documentation, starting from the upstream Hello example and the documented command below. Use a fresh output directory.

~~~sh
exact --static-web build APP --out dist --json > dist.json
~~~

Check actual served scripts, initial HTML, all product names, styles, gzip totals and native Find. Then attempt an equivalent interactive catalogue at 200 and 1,000 items if supported within the timebox. Disclose custom TypeScript and adapter code. Preserve required headers and list serving differences. Run identical behavioral checks before any performance ranking. Label static-only or partial parity separately. If Exact supports the same plan selection, evaluate a Pedila analysis tool that feeds Exact before building more infrastructure.

Primary references reviewed 2026-12-16, subject to change:

- [Exact overview](https://exact.expo.dev/) and [documentation index](https://exact.expo.dev/llms.txt)
- [Upstream README and source](https://github.com/expo/exact) for Contract, host architecture and project goals
- [First build](https://exact.expo.dev/docs/start.md) and [website guide](https://exact.expo.dev/docs/start-site) for static output and conditional features
- [Agent resources](https://exact.expo.dev/docs/agents.md)

## 3. Phase 1.5 · Compile only reachable features

### Input contract

Preserve v1 parsing, diagnostics, output and golden IR. Introduce a separate v2 shape. Reject unknown keys, missing flags, floats for integer fields and mixed v1/v2 view syntax. Retain v1 snapshot path, escaping, integer PYG, file safety and validation. Valid v2 example:

~~~json
{
  "version": 2,
  "title": "Pedila · Cocina del barrio",
  "lang": "es-PY",
  "currency": "PYG",
  "source": {"kind":"snapshot","file":"menu.json"},
  "view": {
    "kind":"catalogue",
    "features":{"search":true,"categories":true,"cart":true,"availability":true},
    "maxPerItem":9
  },
  "rendering": {
    "strategy":"full",
    "requirements":{"allItemsInHtml":true,"nativeFind":true,"completeListInAccessibilityTree":true},
    "budgets":{"maxJsGzipBytes":10240,"maxMountedElements":2000}
  }
}
~~~

For M1 accept full only. M2 adds deferred, windowed and packed. M4 may add auto. All requirements are mandatory booleans. Budgets are optional individual nonnegative integer caps. Count elements across the whole document including head and any spacers. Compare gzip payload bytes with a pinned deterministic compressor and fixed parameters. Report total script bytes including inline executable code. Count data payloads separately and in total transfer. Do not hide JS in HTML. For static set all flags false, omit maxPerItem, require full and set maxJsGzipBytes to 0. Require maxPerItem in 1..99 iff cart is enabled.

Availability controls the visible Agotado label only. Unavailable products can never be purchased. When the label is off, retain the product and omit purchase controls. Keep free products purchasable. Search and category combine with AND. An empty source always renders Sin resultados. Preserve the v1 search normalization and order. Keep snapshot validation even when a field is pruned from output.

### IR and pass order

Use a small typed enum set or bitset. Existing source and validation modules should remain recognizable. Add a pure optimize pass between lowering and emission. Build a dependency closure from enabled visible controls and required behavior. Eliminate unreachable slots, event fragments, DOM attributes, strings, style groups and outputs. Deterministic order matters. No general JS parser. Existing effect declarations are assertions about fragments, not proofs of their bodies. Verify emitted behavior separately.

| Root | Retain | Remove when unused |
|---|---|---|
| Base | Headings, names, formatted prices, static empty state | None |
| Search | q, query, input handler, normalization, filter | Search-only control and helper |
| Categories | group, options, change handler, category key, filter | Selector and row group metadata |
| Either filter | Visibility updates, empty feedback | Shared filter only when both are off |
| Cart | Quantity, count, total, guarded controls, adjust, formatting | Purchase data, summary, listeners and related CSS |
| Availability | Sold-out label | Label only |

Example optimized v2 IR projection for search only, full DOM. Rows and document metadata omitted here. Preserve full rows in the real golden file.

~~~json
{
  "irVersion":2,
  "strategy":"full",
  "slots":[["query","string",""]],
  "events":[["q","input","filter"]],
  "effects":{"filter":["row.hidden","empty.hidden"]},
  "fragments":["normalize","filterByName"],
  "styles":["base","search"],
  "outputs":["index.html","app.css","app.js"]
}
~~~

Expose the optimized plan through ir for v2. Add an explain command returning stable JSON with roots, kept and removed fragments, reasons, requirements, budget checks and selected strategy. No absolute paths or wall-clock timings in deterministic artifacts. Keep estimates, measured facts and unknowns distinct. Emission consumes the optimized plan. Prefer a few typed fragments over templates per combination. M2 windowing adds independent runtime roots for viewport, range and rebinding, even when business features are absent. Require full or deferred for a zero-JS budget.

### M1 test gate

Generate all 16 flag combinations from the same snapshot. For each compare optimized IR, DOM, requests, listeners, emitted files and relevant behavior. Test exact expected fragment sets and positive controls, not substring searches alone. Static variants have no script tag, inline handler, app.js request or JS file in a fresh build. Rebuild full → static in the same directory and remove only stale compiler-owned artifacts via a manifest. Preserve unrelated files and last good output on validation failure.

Check empty, one, free, unavailable, malicious text, reversed order and limits 1 and 99. Retain the 62,000 → 37,000 cart scenario. Check text-only invisible names and bidi overrides before real content is accepted. Document locale-aware handling rather than banning every Unicode format character. Test optimizer idempotence, deterministic builds and v1 regressions. Report bytes and implementation complexity against a simple conditional expander. Stop expanding M1 if branches in that expander provide the same benefits more simply.

## 4. Phase 2 · Compare rendering plans

Implement explicit strategies before automatic selection. Keep v1 untouched. Use two requirement profiles. **Document** requires all products in initial HTML, native Find for every unfiltered product and the whole unfiltered list in the accessibility tree. **Interactive window** explicitly allows all three requirements to be false, requires JS and provides in-app search for the main benchmark. Every profile still requires accessible controls, keyboard navigation and readable content. Compare A–D under the same permissive profile for performance. Report the document profile separately. Never market C or D as equivalent to a full document.

| ID | Implementation | Question |
|---|---|---|
| A full | Existing semantic HTML and direct bindings | Cost of all cards mounted |
| B deferred | Same markup with content-visibility auto and intrinsic reserve matching measured geometry | Does skipping offscreen work help with all cards retained? |
| C windowed | Plain JS product records, filtered index vector, bounded mounted range | What changes when the live DOM is bounded? |
| D packed | Same windowing code as C, strings plus typed columns | Does packing reduce retained memory after decoding? |

Keep a separate historical v1 track. For strategy comparisons use the same single-column list, card height, gap, typography, scroll container and controls for A–D. Record how this differs from the original responsive grid. Prototype with fixed geometry only. Verify long Spanish strings, zoom, text scaling and narrow widths. If a card overflows or clips, fall back to A with the same data and preserved state or fail the experimental case visibly. Log the fallback and exclude it from windowed success counts. Never truncate benchmark data to force fit.

### C · Range algorithm and lifetime

Use a labelled scrollable region with a semantic list, logical positions and total filtered size. Use noninteractive spacers hidden from assistive technology or equivalent padding. Do not place arbitrary div children directly in a ul. Set stride to the measured card height plus gap. Account for the last gap consistently. Start with four overscan rows on each side. With N matching records, viewport height H, positive stride S and scroll offset y relative to the list, compute a half-open interval:

~~~text
first = clamp(floor(y / S) - 4, 0, N)
end   = clamp(ceil((y + H) / S) + 4, first, N)
top   = first * S
bottom = (N - end) * S
~~~

For this formula use equal-height slots with internal bottom padding, including the last slot. Bound live cards by min(N, ceil(H / S) + 9) plus at most one deliberately pinned focused card. A pinned card must occupy its own logical slot without double-counting spacer height. Alternatively use a tested focus transfer design that preserves keyboard order. Never silently recycle the focused control into a different product.

- Keep stable product IDs and a source index. Quantities belong to source indexes, never visible slot numbers. Reset every reused node’s text, disabled state, labels, key, price, status and position. Set menu strings via textContent. Do not keep all card nodes in a detached cache.
- Filter all source records, reset scroll to the top on filter changes, preserve the cart, announce result count and keep focus on the filter. Resize must recompute the range. Clamp offsets before binding. Handle zero matches without stale controls.
- Coalesce scroll work into at most one pending animation frame. Avoid interleaving layout reads and writes. Use delegated events. Cancel pending work and disconnect observers on teardown. Cart changes alone must not replace unrelated cards.
- Keep one runtime dataset. For C and D start from identical inert JSON payloads, escaping literal less-than signs in serialized JSON to prevent script termination. Remove the payload node after parsing. Never embed untrusted text as executable code. Count HTML, data, JS and CSS. Do not retain parsed objects after packing D. Measure transient peak separately.
- Reject C/D when complete HTML, native Find or complete accessibility-tree exposure is required. Verify B in every target browser before declaring eligibility. Unknown capability means unverified. For a strict document build choose A if evidence for B is missing.

### D · Isolate representation cost

Proceed only when C passes behavior and the pilot indicates retained data matters at scale. Otherwise record why D was deferred. Use Uint32Array for unit prices, Uint16Array for category indexes, Uint8Array for availability and quantities. Keep ID and name strings separate. A 10,000-product numeric core with all fields costs 80,000 raw bytes. This excludes string storage, buffers' bookkeeping, filtered indexes, DOM, decoded input and transient allocations. Keep aggregate money as a checked safe JS integer. Use the same search normalization and index representation in C and D. Compare D against C directly. If D saves little or increases peak memory materially, retire D.

### Required behavior probes

For each eligible plan test empty and single product, 20, 200 and 10,000 records. Cover first/last item, rapid jumps, scrolling back, resizing mid-scroll, accented search, filter producing zero matches, reset, unavailable/free products, cart limit and malicious text. Add product X, scroll until its node is recycled, add Y in the same slot, return, verify both IDs and totals. Assert no duplicate keys or gaps, stable listener counts, bounded mounted cards and no stale labels. Test Tab and Shift+Tab across both window boundaries, Enter/Space, visible focus, focus after filtering, accessibility names and logical positions. Capture accessibility snapshots and manual screen reader observations separately. Unperformed manual checks remain open. A scripted search field is not native browser Find.

Test the four main features enabled for the full benchmark. For other flag combinations run small behavior smoke tests for every supported plan, or reject unsupported combinations explicitly. A filtered-out row may remain hidden in A/B. Compare user-visible state rather than raw DOM equality across strategies.

## 5. Benchmark protocol

### Controls and scale

Preserve the handwritten v1 control. Add a matched handwritten full list and, for the leading windowed plan, a small independent vanilla windowed implementation. Share fixture generator, geometry, CSS, server and behavioral tests. Do not import compiler-generated handlers into a handwritten control. A C-over-A gain demonstrates a rendering technique. Only a comparison with the matched handwritten technique can address code generation overhead. Also record authoring effort, shared helpers, maintained branches and concrete defects caught. No performance claim about Rust follows from a browser comparison.

Generate deterministic 0, 20, 200, 1,000, 5,000 and 10,000 product snapshots. Preserve the Phase 1 formula, prices, IDs and 20 categories. Publish checksums and distributions. Add a blank document, an empty catalogue shell per strategy, and a data-only parse/retain probe for C/D. Match the zero-product shell to its strategy including its handlers. Keep image-free. Include a separate 2,000-product holdout and a second name-length distribution for M4.

1. **Pilot.** Run 3 fresh repetitions at 0, 200 and 10,000 for A/B/C. Debug the driver and validate equivalence. Stop expanding any plan that breaks required behavior. Pilot numbers are exploratory.
2. **Screen.** Run 5 paired blocks for eligible plans across sizes. Record every rejection. Select finalists for confirmation using incremental PSS, task time and UX guardrails. Do not reuse screening samples as confirmation.
3. **Confirm.** Run at least 20 independent cold-load blocks and 5 independent memory and interaction sessions per finalist/control at 200, 1,000, 5,000 and 10,000, plus paired zero shells. Increase memory pairs to 10 or more before treating an uncertain effect as decisive. Randomize within blocks using a saved seed. Separate fresh browser launches for memory. Report actual sample counts. If time runs out, publish partial data and a resumable command.
4. **Devices.** Reproduce the original 1280×900 VM profile first. Add a 390×844 CSS-pixel viewport and record DPR, CPU settings and GPU status. Emulation is a separate profile. Prioritize real mid-range Android if already available. Never infer phone memory from desktop Chrome. No device means no mobile recommendation.

Use the original server with identical compression and no-store for cold comparisons. Label same-context reloads accurately. For cached tests use a separate cacheable configuration. Record browser revision, OS, hardware, power state where available, viewport, commits, gzip settings, order, seed and server headers. Separate timing, profiling and forced-GC runs.

### Workload

First validate identical initially visible products and a functioning last-item interaction. Measure navigation to first correct viewport, controls ready and first successful interaction as well as LCP. LCP alone can reward an empty shell. Use the same external readiness check on all variants. Keep timeouts as reported failures.

Run 100 cycles per interaction session. Type lomito one character at a time, select c3, clear filters, scroll to the last available product, add/remove it and return to top. For 200 items use p199. For other sizes derive the target from the fixture. Assert expected match counts, first and last visible IDs and zero final cart. Separate empty-source case. Add a repeatable wheel/touch scroll pass with matched distance and speed, rapid jumps and a full traversal. Record dropped or long frames, blank windows, layout shifts, search, category and click latency separately. Compare traces from the same event to the next presented update where available. Label approximations. Do not describe a synthetic proxy as field INP.

### Resolve memory attribution before interpreting slopes

Run idle blank, idle populated, Playwright-driven, direct CDP input and in-page synthetic cycles independently for A and C. Match wait periods, record event counts and disable unneeded tracing during memory collection. Observe idle, 10, 100 and 1,000 cycles, then 30 seconds quiescent. Extend suspect cases to 5,000. Track DOM counts, listeners, detached nodes, post-GC heap and array-buffer backing storage when available. Keep forced-GC snapshots separate from unforced peaks. Retained heap and renderer PSS overlap. Never sum them.

Map the tested page to the renderer PID with trace frame/process evidence. Record process swaps and all renderer PIDs. Where supported, sample Linux smaps_rollup PSS and private clean plus dirty bytes, with units and timestamps. If mapping fails, report isolated-browser aggregate renderer PSS separately and mark page attribution unknown. Record sampling interval and profiler overhead. If growth reproduces across drivers, inspect allocation and layout traces in separate runs. A flat JS heap does not establish flat renderer memory. Unexplained sustained growth blocks automatic selection for that profile.

### Analysis

For each paired block compute incremental cost as populated renderer PSS minus its own zero-product shell under identical conditions. Report absolute populated PSS alongside it. For candidate X, savings = 1 − median(increment X) / median(increment A). Only report percentages when the baseline increment is positive and distinguishable from paired noise. Keep negative observations. Show absolute deltas when ratios are unstable. Plot PSS versus N, live elements versus N and startup versus N. Report piecewise slopes in bytes/product across adjacent sizes. Do not force a linear model across allocation thresholds.

Report median, p95, raw data and paired 95% bootstrap intervals resampling independent session blocks, never individual keystrokes as independent runs. Record the resampling seed and number of draws. Treat small-sample p95 as descriptive. A target crossed only by a point estimate remains inconclusive if uncertainty spans the threshold. Report regressions by size instead of averaging them away.

## 6. Decision rules and explainable selection

These are proposed research gates, not measured outcomes. Freeze them before confirmation. Use A as the strategy baseline and the matching handwritten implementation as the compiler control.

| Question | Proposed decision |
|---|---|
| Is a plan eligible? | Zero functional failures. No known regression in required browser or accessibility behaviors. Manual checks pending means experimental only. |
| Is windowing worthwhile? | At two adjacent tested sizes ≥1,000 on the same profile, require ≥40% incremental PSS savings, ≥80% fewer mounted elements and ≥25% faster first correct viewport versus A. Report each criterion separately. |
| Does it preserve usability? | No blank frames in scripted checks, no unexplained sustained retention, and no confirmed p95 search, click or scroll-frame regression above max(10% of baseline, 2 ms). Include startup readiness under the same guardrail. |
| Does packing justify complexity? | Require ≥10% lower incremental PSS versus C at 10,000, with no >10% transient peak increase and the same UX gates. Otherwise prefer C. |
| What about B? | Retain as a document option if eligible and ≥15% faster to first correct viewport with no material PSS or UX regression. No claim of DOM reduction. |
| Payload and small menus | Aim for <10 KiB deterministic gzip JS. Enforce explicit spec caps even when stricter. Keep A for ≤200 absent confirmed benefit. Report total transfer as well as JS. |
| Does the compiler earn its keep? | Match the corresponding handwritten plan within 10% on median startup and interaction. Demonstrate a reproducible selection or validation advantage over the simpler generator. If absent, retain a validator and templates. |

### M4 policy

Do not implement a speculative cost model. First produce a decision table keyed by requirements, feature set, geometry, data size band, browser/device profile and compiler revision. Validate on the held-out 2,000 case and longer names. If the predicted choice fails, narrow the band or disable it. No extrapolation to larger sizes, other engines or unseen profiles.

If evidence supports auto, accept an explicit local profile through a CLI option. Pin profile hashes in the explain output. No runtime device sniffing. Eliminate incompatible plans first. Check deterministic byte caps against emitted candidates and enforce conservative element bounds over the declared viewport range. Distinguish build-time bounds from empirical memory estimates. Never promise a universal heap cap. No profile means A if feasible. No feasible plan means a diagnostic, never silent relaxation. An explicit strategy violating a requirement fails even if a fallback exists.

Example rejection for a 10,000-item snapshot with a 500-element cap and all items required in the document:

~~~json
{
  "code":"E_BUDGET_CONFLICT",
  "selected":null,
  "rejected":{
    "full":["each product needs at least one element, exceeding 500"],
    "deferred":["offscreen deferral retains product elements"],
    "windowed":["allItemsInHtml required"],
    "packed":["allItemsInHtml required"]
  },
  "suggestions":["raise maxMountedElements","review allItemsInHtml with the product owner"]
}
~~~

Reserve E_REQUIREMENT for explicit incompatible strategies. Preserve prior output on failures. Include tests for zero-byte caps, exact limits, one-byte over, stale profiles, no profile, unknown capabilities and incompatible document requirements. Keep runtime fallback telemetry in benchmark logs only.

## 7. Required handoff back to Anderson

Save results under results/v2/ with separate baseline, feature-matrix, exact, pilot, screening, confirmation, profiles and raw directories. Include runnable setup and resume commands in README.md. Store a machine-readable manifest, fixture hashes, traces or trace paths, raw samples, test logs, explain snapshots and report.md. Do not commit large traces blindly. Suggested long-format sample keys:

~~~json
{
  "run":"example-only","block":1,"profile":"linux-headless",
  "strategy":"windowed","implementation":"generated","products":1000,
  "driver":"cdp","stage":"post-cycle-100","metric":"renderer_pss",
  "value":null,"unit":"bytes","status":"unavailable","reason":"example missing PID mapping"
}
~~~

Every sample links to a manifest and carries measurement status. Missing values are null, never zero. Keep invalid runs and exclusion reasons. Report failures alongside successful samples.

End the report with answers to these questions:

1. Which bytes, listeners, slots and elements actually disappeared for each feature set?
2. Is renderer growth reproducible without Playwright? What remains unexplained?
3. Where does each strategy win, lose or remain inconclusive by device and catalogue size?
4. How much of the gain survives comparison with matching handwritten windowing?
5. What did the pinned Exact build demonstrate, and which comparisons lacked parity?
6. Should we keep the compiler, simplify to templates, build a planner alongside Exact, or stop? Give the smallest next experiment that would change the decision.

If no candidate qualifies, ship no selector. A well-supported negative finding completes the experiment.
