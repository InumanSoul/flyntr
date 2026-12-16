# Pedila catalogue • Rust compiler experiment

Phase 1 · proposed contract v1 · synthetic data · browser target

**Question.** Can a restricted compiler reproduce a carefully handwritten catalogue with comparable browser cost while enforcing predictable data and UI lifetimes? A tie is useful only if the compiler also catches errors or reduces repeated implementation work. This test cannot establish superiority over frameworks or prove an advantage from Rust itself.

**Start in Claude Code.** Extract the bundle into an empty project and ask Claude to follow CLAUDE.md. With this document alone, recreate each file from the appendix using its heading as the relative path. The reference files are handwritten examples of expected output. No Rust implementation or performance results are included.

## One route, two inputs

The application specification describes behavior. The snapshot supplies public content. Changing a price requires a rebuild. This is appropriate for the controlled experiment. A real ordering system must revalidate availability, quantities and prices on the server. No orders, sessions, persistence, payments, product options or images in this slice. Images return in a separate matched test so decode cost does not obscure the first comparison.

The spec deliberately offers one view and very few choices. Accept only the exact keys, types and constant values in app.json except for title and maxPerItem. Require a nonblank title and an integer limit from 1 through 99. Version is integer 1. Resolve the literal menu.json beside the spec, independent of working directory. Reject other paths. No script, HTML or expressions in input. Reject unknown fields throughout. Use typed serde structs, enums and serde_json. Avoid untyped maps for source records.

Categories and products are arrays in display order. Allow empty arrays. Limit each to 10,000 records. IDs are unique within each array and match [a-z][a-z0-9_-]{0,63}. Product category must resolve. Labels and names are nonblank UTF-8 strings. Reject control characters in display strings. Prices are integers in whole guaraníes from 0 through 1,000,000,000. Availability is boolean. Check aggregate maximum with checked u64 arithmetic and require it to fit a JS safe integer. Never use floating point for money. Format 0 as Gs. 0 and 12000 as Gs. 12.000.

## Compiler boundary

Use stable Rust, commit Cargo.lock, keep one library plus a thin CLI. Suggested modules are source, validate, lower, ir, emit and diagnostics. Parse into owned records, resolve references with temporary indexes, preserve source order, then drop indexes. No unsafe code or custom allocator. The emitter consumes only validated IR. Neither the IR nor source JSON ships to the browser.

| Command | Result |
|---|---|
| cargo run -- check app.json | Validate both files without writing output |
| cargo run -- ir app.json | Write pretty JSON to stdout only |
| cargo run -- build app.json --out dist | Emit index.html, app.css and app.js |
| node bench.mjs | Generate bench/app.json and bench/menu.json |
| cargo run --release -- build bench/app.json --out dist-bench | Compile the 200-item case |

Success exits 0. Input errors exit 2, I/O errors exit 1. Diagnostics go to stderr, e.g. E_REF menu.json /products/2/category unknown category "other". Use E_PARSE for syntax or shape errors with line/column where possible, E_VERSION, E_DUP, E_REF or E_RANGE for semantic failures. Validate before writing. Refuse to overwrite input files. Never clear unrelated files. No timestamps or absolute paths in outputs.

## Intermediate representation

expected.ir.json is the golden serialized form. Compare parsed JSON values, preserving array order. Use typed Rust records internally. Keep addresses symbolic until emission.

| Source | Lowered plan | Browser representation |
|---|---|---|
| title, lang | document | title, h1, html lang |
| categories | options with leading all choice | native select |
| product | row keyed by stable ID | li in snapshot order |
| price, available | display string and optional unit | text plus data-unit only for purchasable rows |
| search, filter | query and group slots | native input and select values |
| cart | zero-filled qty of length N, count and total | Uint8Array plus two numbers |
| events and effects | handler and allowed writes | three listeners and direct DOM updates |

Example lowering of sop preserves its displayed price but drops the purchasable unit. Zero is a valid unit. Never use truthiness to infer availability. The third element of the qty slot is the array length. Other slots carry initial values. The row index is valid only while order is immutable. Filtering hides rows without reordering. A later live refresh must reconcile quantities by key.

Emit the handlers specified by events. Verify allowed writes against effects. A fixed CSS asset and specialized JS template with a validated numeric limit are sufficient. Do not copy reference/index.html, load reference files at build time or ship a generic interpreter. Keep external scripts deferred. Escape HTML text and quoted attributes contextually, including ampersands and quotes. Never interpolate menu strings into JS. Use textContent for updates.

## Trace one action

With the small snapshot, pressing + on lom resolves row 0, reads unit 25000, checks the limit and increments qty[0], count and total. Only that row’s quantity and button states plus the summary may change. Searching for piña then hides the selected row while retaining its quantity. Searching never changes totals. The reference uses a linear index lookup on click and normalizes names on demand. Profile before adding indexes or cached strings. One candidate optimization is emitting numeric row offsets, trading extra HTML for constant-time lookup.

## Acceptance tests

- Run cargo fmt --check, cargo clippy --all-targets -- -D warnings and cargo test. Compile twice into fresh directories and compare output bytes. Compare IR with the golden fixture.
- Browser tests can use Playwright as a dev dependency. Serve over localhost. Confirm three initial rows in order, summary zero, no control on sop and readable prices with JS disabled. With JS enabled test keyboard operation, accessible labels and visible focus.
- Add lom twice and jug once. Expect 3 and Gs. 62.000. Select drink, enter "  PINA " and expect only jug. Change to food and expect Sin resultados. Clear both filters and remove one lom. Expect 2 and Gs. 37.000. After a fresh load cart starts empty. Prevent underflow and additions above limit.
- Change limit to 1, reorder products, change title, add a free product and test an empty menu. Verify quantity cap, labels, new order, zero-price add and empty state. A malicious name containing angle brackets, ampersand and quotes must render literally without introducing elements or handlers.
- Reject duplicate IDs, unknown categories, incorrect types, unsupported version, unknown keys, negative or fractional price, invalid limit and alternate file paths. Failed validation leaves previous output untouched.
- Observe DOM mutations on add. Assert unchanged row identity and no unrelated row writes. No requests for menu JSON, IR, third-party JS or fonts.

## Measurement and decision

Build a separate handwritten static HTML + vanilla JS control for 200 products with identical CSS, content, accessibility, behavior and delivery. A simple independent fixture expander is fine. Give both versions the same caching and compression. Compare production artifacts on the same machine, viewport and browser build. Use a real mobile device if available, and label emulation separately.

1. Record hardware, OS, browser, commit, server settings and run order. Alternate variants across 20 fresh contexts each. Keep warm runs separate. Capture compressed HTML/CSS/JS and total bytes, DOM nodes, navigation-to-LCP before interaction and main-thread scripting time. Report median and p95 with raw samples.
2. In a separate run, repeatedly type lomito, select c3, clear filters and add/remove p199. Wait for each visible update. Record input-to-next-paint from browser traces or label any approximation. Repeat 100 cycles per variant. Check final counts and visible rows. Avoid mixing profiling overhead into latency samples.
3. Separately measure retained JS heap after forced GC at idle, cycle 10 and cycle 100 using the same instrumentation. Inspect detached nodes and retained objects if growth persists. Capture isolated renderer memory where possible and report it separately. Record unsupported metrics as unavailable.
4. Treat zero correctness failures as mandatory. Provisional targets are under 10 KiB gzip JS and median LCP and interaction times within 10% of the control. Investigate repeatable retained heap growth and any renderer regression before expanding scope. Repeat noisy comparisons. Small differences below measurement resolution are inconclusive. Report compiler build time separately.

If generated code merely duplicates a fixed template, say so. Before generalizing, show that a second spec can remove an unused feature and its code, or that compile-time checks prevent concrete defects. Otherwise keep the simpler generator.

## Next experiment

Add a read-only API snapshot with the same schema, explicit loading, empty, failure and retry states. Compare against a matched client-fetch control. Decide how to handle stale prices and removed products. Then introduce identical image assets, product options and a static-only mode that emits no JS. Defer custom syntax and alternative renderers until measured costs justify them.
