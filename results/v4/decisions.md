# Phase 4 decisions log

Every architectural decision, limitation, regression and surprise is recorded here when it was made, with the reason. Later sections may supersede earlier ones; superseded entries are marked, never deleted.

## Identity and contracts

- **D1. One CLI, two binaries.** `flyntr` and the legacy `pedilac` binary are thin `main`s over `src/cli.rs`. The Cargo package id stays `pedilac` (automation, bundle names, history). The legacy usage text is byte-for-byte unchanged, and `tests/flyntr.rs` asserts both binaries produce identical outputs, IR, check output and exit codes on the v1 and v2 fixtures.
- **D2. v1 and v2 are frozen readers.** A file whose top-level `version` is 3 goes to `src/compiler/`; every other file takes the old path untouched. The v2 output manifest keeps its name `.pedilac-manifest.json`. Version-3 builds use `.flyntr-manifest.json`, which also supports nested paths.
- **D3. No `Lang` change for v1/v2.** The site kind has its own `lang` enum (`en`, `es-PY`). That keeps the v1/v2 goldens byte-identical.

## Version-3 input (4.1)

- **D4. Typed records and closed enums only.** Field types are id, text, enum, int, money, bool and timestamp. Derived fields use exactly two closed operators, `sub` and `mul`. There is no expression language. `sub` requires an `atMost` relation, so that `available = onHand - reserved` cannot go negative. Every numeric field declares bounds. The compiler rejects a spec whose derived maximum times `maxRecords` could exceed 2^53−1, so totals stay exact in JS doubles.
- **D5. Stable errors with JSON-pointer field paths.** These reuse the v2 diagnostic codes. The compiler never evaluates input and never emits raw HTML from data. Text is always set through `textContent`, or escaped at build time.
- **D6. Requirements are checked, not advisory.** `renderer: measured` is rejected when `allItemsInHtml`, `nativeFind` or `completeListInAccessibilityTree` is true, the same rule as v2.
- **D7. Ownership boundaries** follow the brief. The compiler owns validation, IR and emission. The collection core (`src/runtime/collection.js`) owns records, filters, sort and the visible order. The measured runtime (`src/experiment/measured-core.js` plus `src/runtime/measured.js`) owns the window, the anchor and the pin. View adapters own markup and commands (`view-cards.js`, `view-table.js`). The transport adapter (`transport.js`) owns reads, writes, generations and conflicts. The fragment manifest (`fragments.json`) lists every fragment with its path, role, bytes, sha256 and the reason it was included.
- **D8. Catalog cards lower to v2 sources.** The markup and CSS come from the v2 emitter, so card geometry is byte-identical to frozen V. Only the script differs. `renderer: full` is the v2 A1 build unchanged.
- **D9. The pin is adapter-chosen.** Cards pin absolutely at their true offset, which the Phase 3 probe audit requires. Table rows stay in flow at the range edge and the spacer shrinks by one row, because absolutely positioned `<tr>` breaks table layout and column widths.
- **D10. Text sort** uses normalized text (lowercase, no diacritics) in code-unit order, with the record ID as the final tie-break. This is deterministic and matches the oracle. It is not locale collation (limitation L3).
- **D11. One active editor.** Tab commits and moves to the next editable cell, Escape cancels, and an invalid value keeps the editor open with its draft. The draft is keyed by record ID, so it survives sorting, filtering and unmounting.
- **D12. Inventory data is compact and presorted.** Flyntr inlines arrays of declared fields in presorted order and bakes 17 cold rows into the HTML. The controls inline the canonical fixture objects and sort at runtime. This is a compiler advantage, reported as such and not hidden.
- **D13. Deletion tombstones are capped at 1024.** That bounds memory. A record deleted more than 1024 deletions ago could in theory be resurrected by a very stale snapshot. Each snapshot also carries a revision, and older snapshot revisions are ignored, so the window for this is narrow (limitation L4).

## Benchmarks

- **D14. The Phase 3 method is unchanged.** One fresh browser per sample. PSS is recorded only when exactly one renderer exists, otherwise null. Memory is sampled unforced at 2.5 s and 25 s, with the peak polled every 250 ms. Incremental PSS is the arm minus its own zero shell. The bootstrap uses 10,000 draws over whole blocks, seed 3301. Heap and PSS are never summed.
- **D15. The frozen harness is untouched.** `browser/v3/bench-v3.mjs` and `browser/v3/measured.test.mjs` only gained opt-in paths: an extra fixture directory, `neutral/<set>` names and `IMPL=flyntr`. Phase 4 cells run through `benchmarks/bench.mjs`, whose catalog INIT and STEP code is copied verbatim from bench-v3.
- **D16. Catalog comparison arms keep the Phase 3 document title.** That keeps frozen-V HTML byte-identical, so only `app.js` differs. The new catalog example uses the neutral title "Catálogo". The historical title survives only inside benchmark comparison arms.
- **D17. Neutral fixtures for new runs, historical fixtures for reproduction.** The 4.0 baseline repro uses the historical fixtures. The Phase 4 cells use `fixtures/neutral/*`, which keeps the same word lengths and accents. The Phase 3 query "Sopa" maps to "Gris", and the match counts are identical on the scale fixtures (333/1,000, 1,666/5,000, 666/2,000-long). On mixed-2000 they differ (244 vs 455) because of word collisions.
