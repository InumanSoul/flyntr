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

## Decisions made during implementation and smoke

- **D18. A file is version 3 only if it says so twice.** `version: 3` and a string `kind` are both required. Anything else takes the legacy path and gets the legacy `E_VERSION`, which keeps the Phase 1–3 CLI test `rejects_unsupported_version` byte-identical. `--profile` (a v2 measurement flag) is refused for v3 input instead of being silently ignored.
- **D19. Diagnostics are capped at 50.** A malformed 10,000-record file produced one error per record. The compiler stops after 50 and says "stopped after 50 problems at record N of M". Error order is stable, so the cap is deterministic.
- **D20. Images are a sidecar, not a field type.** `images.json` maps record ID to a local `img/` file with optional width and height. Paths must be relative PNG, WebP or JPEG files; the sidecar is capped at 4 MiB, each image at 2 MiB and the total at 64 MiB. Images are allowed only with the measured renderer and snapshot data. A reserved box (declared width and height) is the default because the smoke showed anchor drift of up to 208 px without it.
- **D21. The write map is called `writes`.** The transport's map of in-flight writes first shared the name `pending` with the measured runtime, which is a duplicate declaration once fragments are concatenated. Fragments share one script scope by design (no module wrapper, no bundler), so names are a real contract. Nothing in the Rust tests checks this; the browser API tests caught it as a page syntax error. A `node --check` over every generated `app.js` would be a cheap guard and is not in place (limitation L8).
- **D22. A 409 that echoes our own write counts as committed.** When the server's current record has revision expected+1 and the value we sent, the client treats the write as accepted. This exists because Chrome silently re-sends a PATCH after a connection reset (see U1): the first copy is applied, the retry gets a 409, and without this rule a successful edit would be shown as a conflict.
- **D23. The mock server distinguishes "drop" from "reset".** `drop` applies the write and never answers. `reset` destroys the socket. Before this split, a drop test passed for the wrong reason (Chrome's retry).
- **D24. The controls got the same scroll contract as Flyntr, not less.** Both vanilla and React now keep the end of the list pinned when the user is at the end, and estimate row height from the root font instead of a fixed pixel value. Without this they failed the scroll-end and font-change oracle steps. These fixes make the comparison fair; they are not tuning in Flyntr's favour, and the vanilla fix is 14 lines.
- **D25. React uses `shouldAdjustScrollPositionOnItemSizeChange`** with an end flag set by a capture-phase scroll listener and a layout effect that scrolls to the end. TanStack Virtual does not keep the list end by default. This is roughly 20 lines of React code that a TanStack user would also have to write.
- **D26. The table uses `min-width: 92rem; table-layout: fixed`.** Without a minimum width, the eleven columns collapsed and rows grew to 289 px. The full renderer additionally gets `overflow-anchor: auto` on the list.
- **D27. API data is never presorted.** The presort (D12) applies to snapshot data only. In API mode the server's order is not the view order, and the first build presorted it anyway, which broke the oracle.
- **D28. The shared runtime no longer runs a synchronous frame at start** when the HTML already holds baked rows; like V, the first frame comes from the initial ResizeObserver callback. Found in the pilot: F-1000 was 4.1–9.4 ms slower than V-1000 to first correct viewport in all 3 blocks. A 25-sample A/B at the bench viewport (results/v4/diag/startup-ab/) moved F from +4.0 ms to −1.4 ms against V. This is a pre-freeze fix of a regression, made before the screen stage; the pilot data stay as recorded (pre-fix builds).

## Limitations

- **L1. No physical device.** Every narrow result is Chrome mobile emulation on the 4-core Linux VM. No Android device was authorized, so none was used, and nothing here is labelled as hardware.
- **L2. Playwright latency.** On desktop, the readiness probe's first trusted input lands after `readyState` is already `complete`, so "first successful interaction" measures when a correct response appears after the first input, not the earliest possible input time.
- **L3. Text sort is not locale collation** (D10). It is deterministic and matches the oracle, but "Ñ" sorts as "N".
- **L4. Tombstones are capped** (D13).
- **L5. The full table loses position on font change.** Native scroll anchoring does not anchor inside tables in Chrome 158; the full renderer drifts about 3,650 px. Recorded as a diagnostic, not asserted, because the full renderer is a reference arm.
- **L6. The 4.0 baseline repro's s41 search correctness is 0.** The Phase 3 query "Sopa" does not occur in the neutral s41 fixture. Memory and startup metrics are unaffected; the historical-fixture repro is the comparison that counts.
- **L7. One machine, one browser.** Chrome 158 on Linux only. No Safari, no Firefox.
- **L8. Fragment name collisions are caught only by browser tests** (D21).

## Unexpected discoveries

- **U1. Chrome re-sends a PATCH after a connection reset**, transparently to page code. A client that assumes "no response means not applied" will show false conflicts.
- **U2. Native scroll anchoring does not work for table rows** (L5).
- **U3. TanStack Virtual does not keep the end of the list** on item size changes by default (D25).
- **U4. React 19 + TanStack Virtual is about 86 KB gzip** for this table, against Flyntr's and vanilla's single-digit KB.
- **U5. The DCL cost of the measured renderer is one forced layout**, not parsing (`geoNow`, about 10 ms inside the deferred script). The full renderer's cost is parse (14–16 ms). Lazy parsing alone would not have fixed V.
