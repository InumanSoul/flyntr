# Flyntr Phase 4 report

**Question.** Can one compiler and one rendering runtime generate efficient applications for three different workloads: a catalog, an editable inventory table and a static documentation site?

**Short answer.** The shared *runtime* holds up. The same collection core and measured runtime drive both catalog cards and an inventory table, and the fragments are byte-identical between the two. The generated inventory is correct on every oracle step and uses 4–17% less incremental memory than an optimized vanilla build. It reaches the first correct viewport 14–47 ms sooner, and it beats React + TanStack Virtual on almost every metric.

The *compiler* earned much less than it cost:
- Its measurable wins are validation, feature pruning and one compile-time data transform (compact presorted rows and baked first rows). That transform is behind every large startup win, including 58 ms against vanilla's 464 ms to first viewport at 50,000 rows. A build script in front of a handwritten app could do the same.
- After 100 interaction cycles, the inventory's memory advantage over vanilla shrinks to 0–3%. It is a cold-start property.
- The table view needed about 1,000 lines of view-specific code, nearly three times the whole vanilla control.
- The catalog did not get better than the frozen Phase 3 renderer. On narrow emulation it got measurably worse: first search is +8.8 ms and anonymous memory is +26%.
- The documentation site ships zero JavaScript, but it paints later than a bare handwritten page because of its theme.

Nothing was tested on real hardware. The recommendation is on the last page.

**Where this was measured.** One 4-core Linux VM, Chrome 158 (headless, Playwright 1.63). "Narrow" means Chrome mobile emulation (390×844, DPR 3, 4× CPU throttle), never a phone. Every raw sample is in this directory as long-format JSONL, and `README.md` has the commands that recompute every number below. Time tolerance is max(10%, 2 ms) and memory tolerance is +10%. Each test uses a 95% bootstrap interval of the paired median, 10,000 draws over whole blocks, seed 3301. A **pass** means the whole interval is inside the tolerance, a **fail** means it is wholly outside, and anything else is **inconclusive**.

## 1. Migration and historical reproducibility (4.0)

**What changed.** `flyntr` is the new binary. `pedilac` is the same program and keeps its old usage text, and the Cargo package id stays `pedilac` (D1). Version-1 and version-2 inputs take the old code path unchanged (D2, D18). All Phase 1–3 tests still pass, unmodified: 12 unit, 27 v1, 17 v2, 11 selector and 4 experiment. Phase 4 adds 2 CLI-identity tests and 7 v3 tests. `checks.log` has the runs. Old fixtures, goldens and `results/v1–v3` are untouched. The historical title survives only inside benchmark comparison arms (D16).

**Can the old benchmarks still run?** Yes. The frozen Phase 3 harness (`browser/v3/bench-v3.mjs`) re-ran the Phase 3 cells for 5 blocks (`baseline/`). `baseline/compare.json` sets it against the Phase 3 confirmation data:

| Cell | Phase 3 | Phase 4 repro | Ratio |
|---|---|---|---|
| V-1000 incremental PSS | 8,706 KiB | 8,365 KiB | 0.96 |
| A1-1000 incremental PSS | 38,795 KiB | 38,764 KiB | 1.00 |
| V-5000 incremental PSS | 15,409 KiB | 15,978 KiB | 1.04 |
| narrow V-long2000 incremental PSS | 10,726 KiB | 10,784 KiB | 1.01 |
| V-1000 first correct viewport | 31.0 ms | 43.1 ms | 1.39 |
| blank page first correct viewport | 13.4 ms | 16.8 ms | 1.26 |
| narrow blank page | 47 ms | 82 ms | 1.75 |

Memory reproduces within ±6%. **Absolute timings do not.** Even a blank page is 26–75% slower than in Phase 3, on the same Chrome version. That is drift in the VM, not in the code. Only paired, same-run comparisons are valid; Phase 3 and Phase 4 milliseconds must never be compared directly.

One unexplained repro difference is narrow C0-long2000. Its first correct viewport was 828 ms in Phase 3 and is 165 ms now, while its memory is unchanged (it still mounts every row). C is retired, so this was not chased. The s41 search check in the repro reads 0 because the Phase 3 query does not occur in the neutral fixture (L6).

## 2. Startup, readiness and the DCL regression (4.0)

**DCL trace** (`diag/dcl/`, 10 traced loads per arm, medians):

| | DCL | HTML parse | app.js evaluation | style | layout |
|---|---|---|---|---|---|
| A1-1000 (full) | 52.6 | 14.9 | 2.8 | 0.1 | 0.0 |
| V-1000 | 48.9 | 2.6 | 17.1 | 4.0 | 8.1 |
| F-1000 | 51.1 | 2.3 | 17.5 | 4.2 | 8.5 |

The measured renderers do not pay in parsing. They pay in one forced synchronous layout inside the deferred script: `geoNow` reads `clientWidth` and `offsetWidth`, costing about 10–13 ms (U5). Phase 3 recommended lazy parsing to fix the DCL regression. The trace shows that would not help. **The regression is not fixed.** In the confirmation data, DCL at 1,000 rows on desktop is A1 38.0, V 50.2 and F 46.7 ms. F is 3.6 ms better than V (G3 pass), but it is still about 9 ms behind full HTML. The fix is to defer the geometry read until after the first frame. It was not attempted because it changes the frozen runtime's first-frame contract.

**A startup regression that was found and fixed.** In the pilot, F was 4–10 ms slower than V to first correct viewport in all 3 blocks. The cause was one synchronous frame at start (D28). After the fix, F is level with V: confirm difference +0.55 ms, interval [−5.7, 8.6], inconclusive against a 4 ms tolerance. The pilot data are kept as recorded, from the pre-fix builds.

**First successful interaction** (`diag/readiness-*`, trusted Playwright input issued the moment the control is attached, 10 runs per probe, ms from navigation):

| Probe | A1 desktop | V desktop | F desktop | A1 narrow | V narrow | F narrow |
|---|---|---|---|---|---|---|
| category, correct at | 209 | 137 | 131 | 1,646 | 380 | 367 |
| cart +, correct at | 253 | 158 | 156 | 1,655 | 420 | 433 |
| search (typing a full name), correct at | 361 | 282 | 226 | 5,931 | 2,577 | 1,389 |

No first action failed, and no page errors occurred. Against full HTML, first successful interaction improved a lot. Against V it is equal for category and cart. It is better for typed search because the shared collection core caches each record's normalized text, while V re-normalizes every name on every keystroke. Limitation: on desktop, Playwright's own latency means the first action lands after `readyState` is already `complete` (L2). These probes measure "correct after the first input", not "the earliest moment input could work".

**C0 row copy** (`diag/c0-rowcopy/`, 5,000 rows, 10 runs). Removing the startup row-to-object copy lowers PSS by about 2.4 MiB (late 70,704 → 68,289 KiB). The map callback allocates about 214 KB of sampled memory, and the post-GC heap is about 60 KB *higher* without the copy, because the arrays are kept. This confirms the Phase 3 finding. C stays retired, so it was not shipped.

**Images** (`diag/images/`, 1,000 cards, 300 ms image delay, 10 runs). A reserved box (declared width and height) gives zero anchor drift and returns to the same card. Natural sizing drifts up to 261 px and never returns to the same card. That is why the sidecar reserves boxes by default (D20). Reserved images cost about 6 MiB more peak PSS than none during scroll-through. "Natural" costs about 37 MiB more, because every decoded image stays resident.

## 3. Shared collection model (4.1)

The v3 input is typed and closed: 7 field types, two derived operators, and no expressions (D4). It produces a golden IR (`tests/golden/v3-*.ir.json`) and a fragment manifest (`dist/fragments.json`) that lists each script fragment's name, bytes and SHA-256.

**What is truly shared** (from `parity.json` and the fragment manifests):

| Fragment | Bytes | Catalog | Inventory |
|---|---|---|---|
| collection-core (records, filters, sort, visible order) | 4,972 | ✓ | ✓ same hash |
| measured-core (geometry math, frozen from Phase 3) | 1,516 | ✓ | ✓ same hash |
| measured-runtime (window, observers, anchoring, focus pin) | 12,920 | ✓ | ✓ same hash |
| view-cards | 4,915 | ✓ | |
| view-table | 14,580 | | ✓ |
| **script total** | | **24,884** (9,073 gz) | **36,180** (12,639 gz) |

Shared code is 78% of the catalog script and 54% of the inventory script (G2 pass). The catalog's `index.html` and `app.css` are byte-identical to frozen V, so only the script differs.

**What required custom code** (`effort.json`, non-comment lines):

| Area | Lines |
|---|---|
| compiler: v3 input, validation, IR, emission | 1,179 |
| shared JS: collection core + measured runtime + transport | 582 |
| catalog view adapter (Rust + JS) | 692 |
| **inventory view adapter (Rust + JS)** | **1,004** |
| documentation site | 613 |
| *control: whole vanilla inventory app* | *346* |
| *control: whole React + TanStack inventory app* | *272* |

The table view needed column layout, one-active-editor rules, Tab and Escape semantics, validation of edits, selection, totals and sticky headers. It also needed a different pin strategy (rows stay in flow, D9), a minimum table width to stop column collapse (D26) and its own font-change handling. **The second workload is three times larger in view-specific code than the entire handwritten app with the same behavior.** That fails the brief's test of "a smaller second-workload change than the equivalent template solution".

**Spec-only mutations** (`tests/v3.rs`). Making `name` unsortable and removing the warehouse filter needs only configuration. The UI and the emitted dependencies change, and every fragment hash stays the same. Determinism (byte-identical builds, and `flyntr` equal to `pedilac`), stable error codes with JSON pointers, the 50-diagnostic cap (D19), stale-file cleanup and the refusal to overwrite inputs are all tested and pass.

**Third, unseen mutation after the freeze.** The change was written into `browser/v4/unseen.test.mjs` before any confirmation run and was run only after the freeze:
- `reserved` becomes sortable;
- the default sort becomes `available` descending;
- selection is turned off;
- the totals label is renamed.

It passed on its first run with no compiler or runtime change (`unseen.log`). The fragment hashes are identical to the frozen build, the initial order and a new sort match the independent oracle, select-all and row checkboxes are gone, and the renamed totals stay correct after an edit. That is evidence the configuration surface is real for *this kind* of change. It says nothing about changes outside the closed vocabulary. A new column type or a new interaction would need code.

**7,500-row holdout** (new seed and longer names, never used for tuning). Flyntr was correct on every oracle step in all 20 cold blocks and 10 sessions. Against vanilla it was 33 ms faster to first correct viewport, 30 ms faster to DCL, 4.5 ms faster to search, and 15% lighter in incremental PSS. Sort and scroll-end were inconclusive (section 4). The holdout behaved like the seen sizes; nothing degraded.

## 4. Inventory (4.2) against vanilla and React (4.5)

All three implementations use the same fixtures (seeds 7001–7004, holdout 7105 with a longer name distribution), the same CSS (`benchmarks/inventory/shared/app.css` is Flyntr's table CSS) and the same independent oracle (`benchmarks/inventory/oracle.mjs`). The oracle checks search, clear, sort, scroll to middle, scroll to end and an edit, on every cold sample. Before the comparison was fair, both controls got the same scroll contract as Flyntr: pinning the end of the list and estimating row height from the font (D24, D25). Without that, they failed the oracle.

**Confirmation, 20 paired cold blocks, desktop.** Each value is the Flyntr − control difference in medians, with its 95% interval.

| | vs vanilla 1k | vs vanilla 10k | vs vanilla 7.5k holdout | vs React 1k | vs React 10k | vs React 7.5k |
|---|---|---|---|---|---|---|
| first correct viewport | **−13.6** [−20.1, −5.2] | **−47.0** [−56.8, −40.0] | **−33.3** [−41.4, −28.0] | −46.6 | −63.9 | −57.6 |
| DCL | +1.2 (inc.) | **−45.1** | **−29.7** | +2.3 (inc.) | +2.2 (inc.) | +3.6 (inc.) |
| search task | +1.5 (inc.) | +1.7 (inc.) | **−4.5** | −4.1 | −3.9 | −9.1 |
| sort task | +3.4 [1.8, 4.3] (inc.) | **−1.7** | +0.8 (inc.) | +0.3 | −8.4 | −3.9 |
| scroll-end task | **−1.6** | **−3.0** | +0.5 (inc.) | −4.9 | −6.2 | −6.0 |
| edit | **−0.4** | **−1.0** | **−1.0** | −16.7 | −19.5 | −17.6 |
| incremental PSS ratio | **0.96** [0.91, 1.01] | **0.83** [0.82, 0.84] | **0.85** [0.83, 0.86] | 0.83 | 0.83 | 0.81 |
| incremental anonymous PSS ratio | 0.83 | 0.75 | 0.76 | | | |

G4 (inventory vs vanilla) has 15 passes, 6 inconclusive and 0 fails. React is reported, not gated: 18 passes and 3 inconclusive, all of them DCL, where React's deferred bundle evaluates after DCL. Every cold sample of every arm was oracle-correct (G1 pass).

The worst case for Flyntr is sort at 1,000 rows: +3.4 ms against a 2 ms tolerance. It is inconclusive because the interval [1.8, 4.3] straddles the tolerance. It is still a probable small regression: the general comparator walks a key list, where the vanilla app hard-codes one comparison.

**Where the advantage comes from, honestly.** The startup and memory wins at 7.5k and 10k come mostly from D12. Flyntr inlines records as compact arrays of declared fields, already sorted, and bakes 17 rows into the HTML. The controls inline the canonical fixture objects and sort at runtime. The HTML is 1.05 MB for Flyntr against 1.98 MB for vanilla at 10k. This is a real compile-time benefit, but it is a data-preprocessing step. A 30-line build script in front of the vanilla app would capture most of it. Script size goes the other way: Flyntr ships 12.6 KB gzip of JS against vanilla's 6.4 KB and React's 86 KB. The shipped fragments also include their source comments (L9).

**50k stress** (measured lists only, 5 cold blocks and 3 sessions, reported and not gated, `stress/`). All arms were oracle-correct.

| 50,000 rows | Flyntr | vanilla | React |
|---|---|---|---|
| first correct viewport | 58 ms | 464 ms | 394 ms |
| DCL | 167 ms | 456 ms | 203 ms |
| PSS at 25 s | 122.9 MiB | 145.4 MiB | 137.0 MiB |
| post-GC PSS after 100 cycles | 118.6 MiB | 122.1 MiB | 131.3 MiB |
| edit | 7.6 ms faster than vanilla, 84 ms faster than React | | |

Flyntr paints its baked rows *before* its own DCL. This is the clearest win of the phase, and it is entirely D12 (presorted compact data and baked rows). After 100 cycles the cold-start memory advantage over vanilla shrinks from 30% to 3%.

## 5. Local API and races (4.3)

The API tests (`browser/v4/api.test.mjs`, 10 tests, all pass) use a local mock server with scripted delays, holds, drops, resets, malformed bodies and HTTP errors. They cover:
- the loading, ready, empty and failure-with-retry states (last good data kept);
- a slow old read arriving after a fast new read (the newer snapshot wins);
- a refresh during a PATCH (the optimistic value is kept, then the server's);
- a rejected edit after a newer server update (the input and draft are kept, and retry is explicit);
- two simultaneous writes to different IDs;
- a lost acknowledgement (the write is confirmed by a re-read and never re-sent);
- a connection reset after commit;
- a timeout without commit (only that mutation rolls back);
- 500 and 422 errors (both roll back);
- a deletion while editing (the record is not resurrected);
- unmounting during a refresh.

Drafts, focus, selection and totals are asserted in each case where they apply.

**Two real bugs this found.** First, Chrome transparently re-sends a PATCH after a connection reset (U1). The first copy is applied, the retry gets a 409, and a naive client shows a false conflict. The client now treats a 409 that echoes its own write as committed (D22), and the mock separates "drop" (never answer) from "reset" (D23). Second, two fragments declared the same top-level name, which broke the API build with a syntax error (D21). Nothing in the Rust tests would have caught it (L8).

**Memory under API cycles.** The cycle sessions run snapshot data, not the API; the API races are covered by the deterministic tests above, not by a long-running benchmark. **The memory behaviour of the API transport under sustained load is therefore unmeasured** (null, not zero).

## 6. Documentation site (4.4)

The default build ships **zero executable JavaScript**: no script elements, no hydration payload, no collection runtime. Requests are 1 HTML and 1 stylesheet, with or without scripting (`browser/v4/docs.test.mjs`, 10 tests, all pass). The tests also cover broken links and anchors, keyboard traversal, 390 px overflow, the dark theme, deterministic hashes, and removal of search artifacts when rebuilding without search.

Against the minimal handwritten page (`diag/docs-*`, 20 alternating samples, medians):

| | Flyntr default | handwritten | Flyntr + search |
|---|---|---|---|
| transfer | 3,013 B | 2,241 B | 4,199 B (758 B script) |
| FCP desktop | 60 ms | 52 ms | 68 ms |
| FCP narrow | 172 ms | 154 ms | 184 ms |
| PSS | 61.9 MiB | 59.4 MiB | 64.2 MiB |
| first search hit | | | 51 ms desktop, 208 ms narrow |

**G5 fails.** Zero JS passes, but FCP is outside max(10%, 2 ms). A split run (`diag/docs-css-split/`) shows that Flyntr's markup with the handwritten stylesheet paints exactly as fast as the handwritten page (64 vs 64 ms). The cost is Flyntr's 2.4 KB theme (sidebar grid, dark palette), not the generator (D29). No single CSS rule explains it at the resolution of this method.

## 7. Catalog preservation (G3)

Confirmation, 20 paired cold blocks. Each value is F − V.

| | desktop 1k | narrow long 2,000 |
|---|---|---|
| first correct viewport | +0.6 [−5.7, 8.6] inconclusive | +0.5 [−10.1, 10.1] **pass** |
| DCL | −3.6 [−8.9, 4.6] **pass** | +2.8 inconclusive |
| LCP | +2.0 inconclusive | −2.0 **pass** |
| search task | +1.5 [−0.4, 2.2] inconclusive | **+8.8 [4.9, 16.5] fail** |
| scroll-end task | −0.4 **pass** | +1.4 inconclusive |
| incremental PSS ratio | 1.01 [0.96, 1.25] inconclusive | 1.10 [1.09, 1.15] inconclusive |
| incremental anonymous PSS ratio (reported) | 1.07 [1.03, 1.14] | **1.26 [1.24, 1.28]** |
| app.js gzip | 9,073 B < 10,240 **pass** | |

Results: 5 passes, 1 fail and 7 inconclusive. **The shared runtime did not preserve the catalog on narrow emulation.** The first search over 2,000 long names is 8.8 ms slower. That keystroke builds the normalized-text cache and goes through the general matcher, which loops over exact filters and calls `String()` per field. That is the price of the cache that makes later keystrokes faster (section 2). Anonymous memory is about 0.8 MiB (+26%) higher, from the record-ID map, the slot and order arrays, and the larger script.

On desktop the total-PSS gate is noisy. The interval reaches 1.25 because renderer PSS has a ~5 MiB bimodal step in shared Chrome code pages (D30, `diag/smaps-split/`), which lands unevenly across blocks. The anonymous measure is steadier and says F costs 7% more than V.

## 8. Repeated interaction (10 sessions × 100 cycles per arm)

Every session of every arm had 0 incorrect steps and 0 page errors (130 sessions in confirm, 9 in stress). The cycle pacing is fixed at 500 ms, so cycle time is not a performance result. Medians over sessions:

| | PSS at cycle 0 | unforced PSS at cycle 100 | post-GC PSS | post-GC anonymous PSS | post-GC JS heap |
|---|---|---|---|---|---|
| catalog desktop V-1000 | 78.9 MiB | 147.9 | 83.5 | 20.7 | 1.81 MB |
| catalog desktop F-1000 | 79.2 | 147.1 | 85.3 | 22.7 | 1.90 MB |
| catalog narrow V long-2000 | 73.9 | 144.2 | 79.1 | 21.2 | 2.03 MB |
| catalog narrow F long-2000 | 75.1 | 142.8 | 80.8 | 23.2 | 2.35 MB |
| inventory 10k vanilla | 107.6 | 154.0 | 98.1 | 30.5 | 5.84 MB |
| inventory 10k Flyntr | 101.6 | 157.0 | 97.6 | 30.3 | 5.54 MB |
| inventory 10k React | 110.7 | 190.0 | 102.0 | 34.0 | 8.05 MB |
| inventory 7.5k vanilla | 103.3 | 153.4 | 96.3 | 29.4 | 5.57 MB |
| inventory 7.5k Flyntr | 98.7 | 155.2 | 95.4 | 29.0 | 5.57 MB |

Unforced PSS roughly doubles over 100 cycles in every implementation, including frozen V, and returns to within ~6 MiB of the start after a forced GC. That is uncollected garbage, not a leak. After use, Flyntr's inventory is level with vanilla, so its cold-start memory advantage is a startup property. React holds 4–5 MiB more.

**Memory that remains unexplained.** After 100 cycles, F's catalog keeps about 2 MiB more anonymous memory than V, but only 0.1–0.3 MB more JS heap. Roughly 1.7 MiB of non-heap anonymous memory (allocator, DOM or layout objects) is not attributed. The per-mapping split cannot name it, because Chrome's anonymous regions are unnamed on this kernel.

## 9. Regressions, discoveries and limitations

Regressions found during Phase 4:
- the startup frame (D28, fixed);
- first search on narrow catalog (+8.8 ms, not fixed);
- narrow catalog anonymous memory (+26%, not fixed);
- the docs theme FCP cost (D29, not fixed);
- the DCL gap to full HTML (about 9 ms, inherited from Phase 3, not fixed).

Discoveries:
- U1: Chrome re-sends a PATCH after a reset.
- U2: native scroll anchoring ignores table rows, and the full table drifts 3,650 px on a font change.
- U3: TanStack Virtual does not keep the list end by default.
- U4: React plus TanStack Virtual is 86 KB gzip.
- U5: the measured renderers' DCL cost is a forced layout, not parsing.
- Phase 3 and Phase 4 timings on "the same" VM differ by up to 75% for a blank page.
- Renderer PSS swings ~5 MiB in shared code pages, so total-PSS gates near ±10% are fragile.

Limitations L1–L9 are in `decisions.md`. The most important are L1 (no physical device, so every narrow number is emulation) and L7 (one machine, one browser).

## 10. Recommendation

*One page. Every claim points to a section above or a raw file.*

**1. What did the Flyntr migration change, and can the historical CLI and benchmarks still run?**
The change was a name, a second binary and a new v3 input path. `pedilac` still works byte for byte, and v1/v2 inputs never touch the new code. Every Phase 1–3 test passes unmodified. The frozen Phase 3 harness re-ran, and its memory numbers reproduce within ±6%. Absolute timings do not reproduce: even a blank page is 26–75% slower on today's VM. Historical milliseconds cannot be compared with new ones, only paired same-run results (§1).

**2. Did first successful interaction improve, and what happened to the original DCL regression?**
Against full HTML, yes, by a lot: category correct at 131 vs 209 ms on desktop, and 367 vs 1,646 ms narrow. Against V it is equal, except typed search, which is faster thanks to the cached normalized text. **The DCL regression is not fixed.** The trace shows it is a forced layout (`geoNow`), not parsing, so Phase 3's "lazy parse" advice was wrong. F sits ~9 ms behind full HTML. A startup-frame regression introduced in this phase was caught in the pilot and fixed before the freeze (§2, D28).

**3. Which parts did catalog and inventory truly share? What behavior required custom code?**
They shared the collection core, the measured geometry and the windowing runtime: 19.4 KB of byte-identical fragments, 78% of the catalog script and 54% of the inventory script. The table required 1,004 lines of its own code: editing rules, Tab and Escape, validation, selection, totals, sticky headers, an in-flow pin, a minimum table width and font handling. That is 3× the entire vanilla control. Generalizing the view layer did not pay (§3).

**4. What happened on the unseen configuration change and the 7,500-row holdout?**
Both passed without touching code. The unseen change (new sortable field, new default sort, selection off, renamed totals) built with frozen fragment hashes and matched the oracle. The holdout was correct in every sample, and as fast and as light as the seen sizes (§3, §4).

**5. How did generated inventory compare with optimized vanilla and React under equal behavior?**
Equal behavior was enforced by one oracle and one CSS file, and both controls were brought up to the same scroll contract first.
- **Vanilla:** G4 has 15 passes, 6 inconclusive and 0 fails. Flyntr is 14–47 ms faster to first viewport, and its incremental PSS ratio is 0.83–0.96. One probable small loss: sort at 1k, +3.4 ms.
- **React:** Flyntr is faster on almost everything, uses ~17% less memory and ships 12.6 KB of JS against 86 KB.

The wins come from presorted compact data and baked rows (D12), not from the runtime, and they mostly disappear after 100 cycles. Flyntr's JS is twice vanilla's (§4, §8).

**6. Did API updates preserve drafts, focus, selection and totals under races? What memory remains unexplained?**
Yes, in all 10 scripted race tests, including the browser's silent PATCH re-send, which a naive client gets wrong (U1, D22). Two gaps remain. First, API memory under sustained load was never benchmarked (null). Second, about 1.7 MiB of non-heap anonymous memory that F's catalog keeps over V after 100 cycles, and a ~5 MiB bimodal PSS step in shared Chrome code pages that makes total-PSS gates fragile, are both unattributed (§5, §8, D30).

**7. Did documentation ship zero JS? Which checks used actual hardware?**
Yes, zero JS: no script, no hydration, two requests, and it works with scripting off. Its first paint is 8–20 ms slower than the minimal handwritten page because of the 2.4 KB theme, so G5 fails (D29). **No check used actual hardware.** Every number is from one Linux VM; every "narrow" number is emulation. No phone was available or authorized (L1).

**8. Which path should continue?**
**Continue the shared runtime plus validator. Stop investing in the compiler as a code generator, and do not build application-specific templates.**

The runtime is the part that measurably works across two different views. The validator (closed input vocabulary, stable errors, feature pruning) is the compiler's only clearly reusable contribution. Code generation itself bought nothing that a data build step could not buy. It cost a 1,004-line second view, a heavier script than handwritten, and catalog regressions on narrow emulation. Concretely, the next shape is:
- `flyntr check` and `flyntr build-data` (validate the spec, then emit compact presorted data, baked rows and the fragment list);
- a hand-maintained runtime library;
- one hand-written view per application kind.

That is a simplification, and per the brief it counts as a successful outcome. The weakest point of this conclusion is that it rests on emulation and on one machine.

**The smallest experiment that could overturn it:** take the vanilla inventory control and put a ~30-line data step in front of it that emits the same compact presorted data and the same 17 baked rows, with no other change. Run the confirm cell (inventory 10k and 7.5k desktop, 20 blocks), plus the same cells on one real mid-range Android phone if one can be authorized.
- If the hand-written app with that data step **does not** recover Flyntr's startup and memory lead (within the G4 tolerances), the generated runtime is doing real work and the compiler path deserves another phase.
- If it **does**, which is what D12 predicts, the decision above stands.

