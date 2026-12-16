# Pedila Phase 1: results report

Status: Phase 1 complete. All data is synthetic. Nothing was deployed. Scope stopped at Phase 1.

## 1. Verdict first

**It's a tie, and the tie comes from emitting the same code.** On the 200-item fixture the compiler and the handwritten control produce byte-identical `index.html` and the same CSS. Their JavaScript differs by 64 B gzip. All browser metrics fall within measurement resolution of each other. The generated JS is a fixed template with two integers filled in (`LIMIT`, `N`). In the spec's words, *the generated code merely duplicates a fixed template.*

So Phase 1 does **not** show that codegen adds value. What it does show:

1. **The compiler catches concrete defects at compile time** that the handwritten page cannot. Examples: duplicate IDs, dangling category references, negative or fractional prices, an out-of-range limit, a cart total above `Number.MAX_SAFE_INTEGER`, unknown keys, alternate snapshot paths, control characters in names. Each is covered by a test.
2. **A tie is fine.** Routing the page through a typed IR cost nothing measurable in the browser. The build takes about 4 ms for 200 items and 18 ms for 10,000.
3. **A 40-line Node expander (`control/expand.mjs`) produces the same HTML.** Generating HTML is not the hard part. Validation and lifetimes are where a compiler earns its keep.

Recommendation (§8): keep the generator simple. Don't generalize it. Move to the "next experiment" only with a pass/fail criterion that a template cannot meet.

## 2. What was built

| Path | Purpose |
|---|---|
| `Cargo.toml`, `Cargo.lock` | Single package `pedilac`, stable Rust 1.97, edition 2024, `unsafe_code = "forbid"`, clippy pedantic. Deps: `serde`, `serde_json`, `serde_path_to_error` |
| `src/source.rs` | Typed closed-world serde records (`deny_unknown_fields`, single-variant enums for constants). The only code that reads input files: size cap, no symlinks, `menu.json` resolved beside app.json |
| `src/validate.rs` | Semantic checks. Collects all errors, resolves categories through a temporary `HashMap` that is dropped before lowering |
| `src/lower.rs` | Validated records to IR. Integer-only `Gs.` formatting. Fixed es-PY vocabulary |
| `src/ir.rs` | Typed IR (enums for slots, events, handlers, writes). Serializes to the golden shape |
| `src/emit.rs` | IR to HTML (contextual escaping), fixed CSS asset, specialized JS template, effects check, safe writes |
| `src/diagnostics.rs` | `E_PARSE/E_VERSION/E_DUP/E_REF/E_RANGE` (+ `E_IO`, `E_USAGE`), JSON pointers, line:col, exit codes |
| `src/main.rs` | Thin CLI: `check`, `ir`, `build --out` |
| `assets/app.css` | Fixed CSS asset (same bytes as the reference, which the matched comparison requires) |
| `tests/cli.rs` | 27 end-to-end tests: golden IR, determinism, negative cases, output safety |
| `browser/behavior.test.mjs` | 24 Playwright tests. One contract suite runs against **reference** and **generated**, plus variant and 200-item tests |
| `browser/server.mjs` | One static server for every variant: gzip-9 precompressed, `no-store`, request log |
| `browser/bench.mjs`, `browser/heap-probe.mjs` | Benchmark protocol and heap-growth investigation |
| `control/expand.mjs`, `control/app.js` | Independent handwritten 200-item control (reference JS, Node expander; no Rust) |
| `results/` | Environment, commands, raw samples, logs |

Pipeline: `source::load → validate → lower → Ir → emit → write_out`. Nothing is written until every stage succeeds.

## 3. Architectural decisions

* **Constants are enums, ranges are numbers.** `lang`, `currency`, `source.kind`, `source.file`, `view.*` and `card` are single-variant enums (and a 2-tuple for `card`), so a wrong constant or extra key is an `E_PARSE` with line:col from serde. `version`, `price` and `maxPerItem` are read as `serde_json::Number`, so that "negative", "fractional" or "too big" become `E_RANGE`/`E_VERSION` with a clear message. A string in those fields is still `E_PARSE`. There are no untyped maps for source records.
* **Path policy is a type.** `source.file` can only be `MenuPath::MenuJson`. It resolves to `dirname(app.json)/menu.json`, whatever the working directory. A decoy `menu.json` in the working directory is ignored (tested). Symlinked inputs are refused.
* **Validation collects, lowering trusts.** Every semantic error is reported in one pass. Lowering receives only `Validated` records with resolved indexes, so there are no `Option`s left to check.
* **The IR is typed internally and golden on the wire.** The golden test compares parsed JSON values (`serde_json::Value` equality, array order preserved). Addresses stay symbolic (`q`, `rows`, `row.hidden`). Only `emit.rs` maps them to DOM ids and selectors.
* **Effects are checked by declaration.** Each JS handler fragment declares the writes it performs, and emission fails if `ir.effects` does not allow them (unit-tested). This checks a declaration. It is **not** static analysis of the JS text.
* **No menu string ever reaches JS.** JS interpolates only `ir.limit` (u8, validated 1..=99) and `ir.rows.len()`, plus compiler-owned constants. A test asserts that menu text is absent from `app.js`. Updates use `textContent`.
* **Escaping is contextual.** Text escapes `& < >`. Double-quoted attributes also escape `" '`.
* **Output safety.** All target checks run before the first write: no write through a symlink, no overwriting an input (same dev+inode, so hard links are caught). Each file is written to a temp file and then renamed. Unrelated files are never touched. Output contains no timestamps or absolute paths, and diagnostics show bare file names.
* **Hostile text in diagnostics.** Control characters echoed from input (such as in serde's "unknown variant") are escaped in diagnostics so they cannot drive the terminal.
* **One small, deliberate improvement over the reference.** With zero rows, the compiler emits `#empty` without `hidden`, so the empty state is correct even without JS. The reference relies on its JS `filter()` call for this. Every other HTML byte matches the reference.

## 4. Correctness results

| Check | Result |
|---|---|
| `cargo fmt --check` | pass |
| `cargo clippy --all-targets -- -D warnings` (pedantic) | pass |
| `cargo test` | **32 passed, 0 failed** (5 unit + 27 CLI) |
| IR vs `expected.ir.json` | equal (parsed values) |
| Two builds into fresh dirs | byte-identical (`results/raw/determinism-sha256.txt`) |
| Generated small `index.html` vs `reference/index.html` | byte-identical (generated from the IR, not copied) |
| Generated 200-item `index.html` vs handwritten control | byte-identical; live DOM `outerHTML` identical |
| Browser suite | **24 passed, 0 failed** (`results/raw/browser-tests.txt`) |

The browser contract suite runs the same tests against `reference/` and the generated output. It checks:

* initial order and a zero summary
* no control on `sop`
* prices readable with JS off
* labels, Tab order, `:focus-visible` with a non-zero outline, and Enter/Space operation
* the spec scenario (3 items / Gs. 62.000, then `"  PINA "` + drink shows only jug, then food shows Sin resultados, then 2 / Gs. 37.000)
* fresh load starts empty
* underflow and limit guards, including a tampered re-enabled button
* a MutationObserver confirms only row 0 and the summary change and row identity is preserved
* the only requests are `/`, `app.css` and `app.js`

The hardcoding probes use limit 1, reversed products plus a title with `&` and `"`, a free product (Gs. 0, purchasable), an empty menu with and without JS, and a malicious name (`<img onerror>`, `</li><script>`, `& ' "`) that renders literally and never executes. **Sanity check of the suite:** pointing the limit-1 test at the reference (hardcoded 9) makes it fail, as it should.

The negative tests cover:

* duplicate product and category IDs
* unknown category (exact example line `E_REF menu.json /products/2/category unknown category "other"`)
* wrong types (string price, numeric `available`, numeric title, string limit or version, object as products, null name)
* versions 0, 2 and 1.5
* unknown keys at every level
* wrong constants and card order
* price −1, 1.5, 25000.0, 1e9+1 and 1e30
* limit 0, 100, −1 and 2.5
* six alternate paths (`./menu.json`, `../menu.json`, `/etc/passwd`, `bench/menu.json`, `MENU.json`, trailing space)
* bad IDs (uppercase, leading digit, 65 chars, empty) and a 64-char ID accepted
* blank title or label, C0 and C1 control characters
* 10,001 products, a syntax error with line:col, duplicate JSON keys, multi-error collection
* missing menu (exit 1), usage errors (exit 2)
* failed validation leaving previous output and unrelated files untouched, no temp leftovers
* hard-link and symlink overwrite refusal, symlinked menu refusal

## 5. Measurements (same machine, alternating order)

Environment: 4 vCPU Intel Xeon @ 2.30 GHz VM, 15 GiB, Ubuntu 24.04, Linux 6.18, **headless** Chrome for Testing 158.0.8127.88, no GPU, viewport 1280×900, Node 22.23.5, Playwright 1.63.0. Server: `browser/server.mjs` on 127.0.0.1, gzip level 9 precompressed, `Cache-Control: no-store`, same for both variants. No mobile device. **No mobile emulation was run.**

### 5.1 Bytes (`results/raw/sizes.json`)

| | HTML raw / gz | CSS gz | JS raw / gz | **Total gz** | Total brotli-11 |
|---|---|---|---|---|---|
| control | 49,109 / 3,926 | 335 | 1,536 / 763 | **5,024** | 3,253 |
| generated | 49,109 / 3,926 | 335 | 1,664 / 827 | **5,088** | 3,313 |

Generated JS is 827 B gzip, against a target of under 10 KiB (pass). The extra 64 B comes from named constants and a named `adjust` function.

### 5.2 Load: 20 fresh contexts each, alternating (`results/raw/load.json`)

Values are median / p95 in ms. Script and task times are CDP `Performance.getMetrics` main-thread durations (threadTicks).

| | LCP cold | LCP warm | script cold | script warm | task cold | DOM elements | transfer bytes |
|---|---|---|---|---|---|---|---|
| control | 48 / 60 | 44 / 60 | 1.0 / 1.5 | 0.4 / 0.6 | 36.2 / 48.6 | 1,181 | 5,924 |
| generated | 44 / 56 | 44 / 56 | 1.1 / 1.4 | 0.4 / 0.7 | 33.9 / 51.2 | 1,181 | 5,988 |

LCP is reported in 4 ms steps here, and the spread within each variant (32 to 76 ms) is far larger than the gap between them. **Inconclusive, which is equivalent for practical purposes**: the gap is within the 10% target and below resolution. "Warm" means a reload in the same context. With `no-store` the bytes are re-fetched and only browser-internal caches help. The load run was repeated once after fixing the warm-metric method (CDP durations reset on navigation). Cold numbers matched the first pass.

### 5.3 Interaction: 100 cycles × 2 sessions per variant, order C, G, G, C (`results/raw/interaction.json`)

Each cycle types `lomito` key by key, selects `c3`, clears both filters, then adds and removes p199. The harness waits for each visible update. The final state was checked (200 visible rows, `Carrito · 0 · Gs. 0`) and was correct in all sessions.

| ms, median / p95 | all (n≈2,600) | input (1,800) | change (400) | click (≈400) |
|---|---|---|---|---|
| control | 11.6 / 23.5 | 9.5 / 22.6 | 13.1 / 23.0 | 16.8 / 32.9 |
| generated | 12.1 / 25.1 | 10.0 / 23.1 | 13.1 / 24.5 | 16.6 / 33.6 |

**Method, stated plainly:** these numbers are an **approximation** of input-to-next-paint. The in-page probe takes `event.timeStamp`, then the next `requestAnimationFrame`, then a MessageChannel task. They are **not** trace-derived paint times. The browser's own Event Timing API (≥16 ms threshold, 8 ms granularity, so censored) gives identical medians for both variants (keydown/input 16 / 24, pointerdown/click 24 / 24). Both measures are dominated by frame cadence (about 16.7 ms), so differences under one frame are below resolution. **Equivalent.**

### 5.4 Memory (`results/raw/heap.json`, `results/raw/heap-probe.json`)

The heap run used forced GC (3× `HeapProfiler.collectGarbage`), then `Runtime.getHeapUsage`. Each run used a fresh browser, in order C, G, G, C.

| JS heap used | idle | cycle 10 | cycle 100 |
|---|---|---|---|
| control (2 runs) | 701,884 | 2.56 MB | 2.68 MB |
| generated (2 runs) | 702,316 | 2.56 MB | 2.68 MB |

The growth from idle to cycle 100 under Playwright is the same in both variants. DOM counters went from 2,841 to 2,948 nodes and from 3 to 29 listeners. I investigated this with `browser/heap-probe.mjs`, which drives the same cycle from inside the page with no Playwright selector engine. There, nodes stay at 2,841 and listeners at 3, and the heap plateaus at about 1.11 MB up to 5,000 cycles (1,000 to 5,000 cycles adds about 3 KB, which is JIT/IC warm-up). Conclusion: **the growth comes from the instrumentation. The app shows no retention.** `DOM.getDetachedDomNodes` returned 0 at every point.

Renderer memory comes from CDP `SystemInfo.getProcessInfo` pids plus `/proc/<pid>/smaps_rollup`. Two renderer processes are visible: one at about 20.5 MB PSS and flat, one going from about 64 to 92–95 MB PSS during the Playwright-driven cycles. The numbers are within run noise across variants, so there is **no regression between variants**. I did **not** find what the absolute growth in the second renderer is. It appears under Playwright driving in both variants and is not attributable to app code by this method.

### 5.5 Compiler (`results/raw/compiler-timing.txt`), reported separately

Release build, wall time per process (including spawn, 50 runs):

| | median | p95 |
|---|---|---|
| `check`, 200 items | 3.1 ms | 4.5 ms |
| `build`, 3 items | 3.6 ms | 4.6 ms |
| `build`, 200 items | 4.2 ms | 5.4 ms |
| `build`, 10,000 items | 18.1 ms | 23.1 ms |

Peak RSS (GNU time) was 2.5 MB for 3 items, 2.6 MB for 200 and 8.4 MB for 10,000 (`/bin/true` is 1.3 MB). The binary is 776 KB. Building the crate takes 5.3 s with dependencies cached. A first attempt at RSS via a Python fork was discarded because it counted the pre-exec fork. Bundle bytes were **never** used as a stand-in for memory.

### 5.6 Unavailable or not done

* Real mobile device: none available. Mobile emulation: not run.
* Trace-derived input-to-next-paint: not done. The approximation is labelled above.
* Headful or GPU rendering: not available. All runs are headless.
* Chrome made its own `/favicon.ico` request (404) in both variants. The browser tried `redirector.gvt1.com` (component updater) during the test run; the proxy blocked it, and the benchmarks pass `--disable-component-update`. The page itself made no third-party requests.

## 6. Deviations and judgment calls

* `version: 1.5` gives `E_VERSION` rather than `E_PARSE`. `25000.0` is rejected as a non-integer price.
* Refusing an output target (it is an input, or a symlink) gives `E_USAGE`, exit 2. The spec has no code for this. Missing or unreadable files give `E_IO`, exit 1. Files over 8 MiB give `E_RANGE`.
* The generated JS differs in text from `reference/app.js` (it uses named `LIMIT`/`N`/`CART`/`PREFIX` constants and moves the click handler into a named function) but behaves the same. One guard was reordered so `qty[i]` is never read with `i < 0`.
* The CSS asset has the same bytes as the reference CSS, because the matched comparison requires identical CSS. It is compiled into the binary and is not loaded from `reference/` at build time.
* `#empty` has no `hidden` attribute when there are zero rows (§3).
* The handwritten control reuses `reference/app.js` unchanged as its JS, which is the handwritten baseline. Its HTML comes from an independent Node expander.

## 7. Limitations (honest list)

* **No proof yet that the compiler is worth having.** Phase 1's spec has no choices, so I could not run the brief's test of "a second spec removes an unused feature and its code". All three handlers are always emitted.
* **Effects verification is declarative.** A wrong fragment body that keeps a correct declaration would pass. The browser MutationObserver test catches that at runtime for `adjust`, but not at compile time.
* **Text rules follow the brief literally.** `char::is_control` rejects C0, DEL and C1, but Unicode **format** characters are allowed (bidi overrides U+202E, zero-width U+200B). A name made only of zero-width spaces passes the "nonblank" check. This is a spoofing risk for a real ordering UI.
* **The click lookup is `indexOf`**, which is O(n) per click. At 200 rows it is far below frame resolution (§5.3), so following "profile before adding indexes" I did **not** add row offsets.
* **Search normalization** (NFD plus stripping U+0300–036F) suits Spanish. It is not general case folding.
* **Measurement environment.** A shared 4 vCPU VM running headless Chrome. Absolute numbers are not representative of phones. Only the relative comparison is meaningful, and it is a tie.

## 8. Recommendation for the next phase

1. **Don't generalize the emitter.** Phase 1 shows no codegen advantage. A template plus a validator would do the same job, so keep `emit.rs` as it is until a spec choice actually removes code.
2. **Define a failure condition before building the API-snapshot experiment.** Claim that is falsifiable: *the compiler statically guarantees the loading/empty/failure/retry states and stale-price reconciliation by key, and the matched client-fetch control needs more handwritten code or ships a defect the compiler rejects.* If the handwritten control matches it with similar effort and zero defects, stop investing in the compiler path.
3. **Tighten text rules before any real menu**: reject Unicode `Cf` format characters and names that are only zero-width or invisible. This is cheap and closes a real spoofing vector.
4. **Upgrade the measurements before trusting any small difference**: trace-derived INP (`Tracing` / `EventTiming` without the 16 ms cutoff), a real mid-range Android over USB, and a non-Playwright driver (CDP `Input.dispatch*` only) for memory runs.
5. **Next order:** API snapshot with explicit states, then the client-fetch control, then images and options, then a static-only mode with no JS. The static-only mode is the cheapest real test of "a spec choice removes code", so consider doing it first.

Reproduce: see `README.md`.
