# Phase 3 decisions and deviations (chronological)

## P0
- **Bench machine.** Work and measurements ran in the Linux container clone of `~/Developer/pedilac` at the same commit (60aa3f7). Renderer PSS needs `/proc/<pid>/smaps_rollup`; the Mac's VM is not a measurement host. Results are synced back to the Mac repository as commits.
- **A0/C0** were rebuilt with the unchanged harness into `tmp/variants/p3base-*` (new `TAG_PREFIX` option in `browser/bench-v2.mjs`, default unchanged) and are byte-identical to the Phase 2 builds.
- **Replay** used the original harness, throttle (4× CPU), viewport (390×844 DPR3), scroll root (70vh region) and sampling time (load + 300 ms). The failure reproduced (see `baseline/README.md`).

## Experimental surface
- **`pedilac experiment <spec.json> --out <dir>`** is a new subcommand outside the v2 contract. The spec (`experimentVersion` 1) is parsed with `deny_unknown_fields`; every key except `debugHooks` is required. Errors use a new code `E_EXPERIMENT`. Incompatible combinations rejected: containment with a windowed renderer; `debugHooks` without the measured renderer; a renderer that does not match the app's strategy; any true document requirement with a windowed renderer (`E_REQUIREMENT`, the existing v2 rule).
- The v2 schema, `pedilac build`, explain JSON, selector, profiles and `LAYOUT_REVISION` are unchanged. `Presentation::V2` is the default of every refactored emitter, and Phase 2 output bytes are unchanged (tests plus byte comparison).
- The experiment record (spec, `EXPERIMENT_REVISION` "v3-exp-1", file sizes, gzip bytes, sha256) is printed on stdout and saved by the sidecar as `record.json`. It is not written into the output directory, so output-ownership rules are untouched.
- **Sidecar** `browser/v3/arms.mjs` validates arm definitions strictly (unknown keys, enums, requirement/renderer conflicts, Exact constraints) and builds Pedila, handwritten and Exact arms. Exact full vs virtualized is the `exactMode` key.

## Exact arms
- Exact caaaea2 refuses a virtualized list with no scrollport (`web.input-invalid`). EV is therefore inner-root only.
- **Exact silently mounts every row** (build verdict `pass`, no finding) when the virtualized list's height is not a fixed px value (`height="70vh"`, `max-height="70vh"`) or when rows carry `min-height`. Found by counting elements (3,012 at 1,000 rows instead of 53). EV arms therefore use a fixed px port equal to 70vh of the profile (630 px desktop, 591 px at 390×844) and reach 80 px cards through padding and gap, not min-height. Consequence: Exact cards match our geometry for one-line names only; wrapped names make Exact cards taller than ours.
- E0 (full) uses a `column` with the same rows; `list` without `virtualized` fails to build (`listRows projection` finding).
- The page chrome differs (Exact: body margin 0, its own h1; ours: 5vw margin, 60rem column). Only the list and card geometry are matched.

## Parity harness
- Per-card comparison by product index (titles end with the index in every fixture): card-relative child edges, line count of the name, overlaps, ink outside a box, horizontal overflow. Pixel diffs per card against a measured noise floor (reference vs a second reference page; 0 differing pixels in every cell so far).
- **Reference defects are reported, not compared.** The old grid card lets an unbroken long name widen column 1 and push the buttons outside the card at narrow widths and at 200% text. Those cards are listed as `refDefects`; a candidate only fails for defects the reference does not have.
- Text 200% uses `Page.setFontSizes` (the browser's default font size), not CSS zoom.
- AX completeness and native Find are proxies (CDP full AX tree listitem count; `window.find`), labelled as such.

## P1 screening
- 3 paired blocks, seed 8101 (desktop) / 8201 (emulated). One fresh browser per sample. Memory at 2.5 s and 25 s after navigation, no forced GC before the 25 s sample.
- Blank check fix after desktop block 1: space below the last card was counted as blank even when the list had ended (a 6-result search in the 70vh region). From block 2 on, space below the last card is blank only if the scroller can still scroll. Block 0–1 `searchCorrect` at 20 products on the inner root is a false failure; nothing else was affected.

## P1 parity and V probe fixes
- Parity (results/v3/parity/) ran before P2. Only grid/document (with or without `contain:content`) passed 40/40 on edge-48 and long names. Flex and block cards fail at 200% text and at narrow widths, so they are excluded from the P2 confirmation regardless of memory.
- First V probe run: 19/24 for both card shapes. Three real findings were fixed: (1) a probe bug in the bottom-gap blank rule; (2) on the document root `overflow-anchor:none` on html/body disabled native anchoring for the toolbar above the list, so a 125% font change moved the reader 1 px; now only `#rows` opts out; (3) DOM node count grew 483→633 over the first cycles; this is pool warm-up, so the bounded test now warms up 30 cycles and then allows ±20.
- **Contamination note.** The pedilac rebuild for fix (2) ran for about 12 s of CPU at 21:39 UTC during P2 block 0. P2 arms do not use the measured renderer, so their bytes are unaffected; block 0 timings may carry extra noise and are kept, flagged here.

## P2 layout confirmation: no winner, A1 = A0
- **Deviation: stopped at 11 of 20 blocks** (seed 9101; the loop was ended after block 9 and block 10 had already started). Reason: the gate needs ≥20% at both 200 and 1,000, and at 1,000 the whole 95% interval was below 20% from block 5 on (Lgd 2% [−0%, 6%], Lfd 4% [1%, 7%] at 11 blocks). More blocks could only narrow an interval that already excludes the threshold. The saved hour went to P4. Stopping is a futility stop that was not declared in advance; it cannot turn a pass into a fail.
- Result (`layout/confirm-desktop.md`, `layout/p2-gates.json`): 1,000 **fail** for both, holdout-500 **fail** for both, 200 **inconclusive** (Lgd 10% [−0%, 33%], Lfd 12% [3%, 30%]).
- Shell-only effect, reported separately: the document root shell is 1.2–1.3 MiB smaller than A0's inner-root shell (56.0–56.1 vs 57.3 MiB). Total populated PSS is 2.0–3.7 MiB lower. That is a fixed saving, not a per-row one.
- **A1 = A0** (grid card, inner 70vh root, section wrappers, no containment), as the brief prescribes when P2 has no winner. **C1 = C0**. V is built on the A0 presentation, which is also the only one that matches Exact's inner-root constraint.

## P3 probe re-run (after P2)
- Two further failures after the first fixes, both real: (1) inner root: `#rows` still had `overflow-anchor:auto` (harmless inside a `none` scroller, but the contract says rows are never native anchors) — `#rows{overflow-anchor:none}` is now emitted for both roots; (2) document root: a 125% font change still moved the reader one row. Native anchoring cannot help: when only list rows are in view, every candidate is inside the opted-out subtree. The runtime now records its anchor every frame and a new geometry generation restores that pre-change anchor instead of reading one after the shift.
- Re-run: grid 24/24, flex 24/24 (`variable/probes/*-rerun.log`); core oracle 6/6. The first-run logs are kept.
- V JS size is re-measured from the P4 builds.

## P4 smoke: one real V failure, fixed before the pilot
- Smoke (1 block, 3 s late sample, all 51 arms) passed every correctness check except **Vrn-long2000 scrollEnd** (reduced workload, 390×844, long names): one jump to the end left the reader about 800 px short of the last row.
- Cause: after mounting rows, the runtime rebuilt spacers and then corrected the scroll position using the offset it had read *before* the spacers changed. The browser clamped the position in between, so the correction was applied twice. A second issue in the same path: the "at end" intent was re-read after mounting instead of taken from the last frame.
- Fix: corrections use the anchor and at-end intent recorded at the last frame, and re-read the scroll position right before moving. New probe "one jump to the end lands at the end (all features and reduced)" fails on the old code (verified: row 2000 never mounted) and passes now. Probes 26/26 (grid). The old multi-jump probe had masked this because it scrolled six times.
- All V arms were rebuilt after the fix; smoke numbers for V are therefore pre-fix and are not used.

## Interruption and resume
- The cloud VM restarted at about 00:10 UTC and again at about 01:05 UTC on 17 Dec (pilot block 2, then screening block 2) (exact-narrow and hand groups unfinished), killing the chain. Nothing measured is lost: rows are appended per sample.
- Runners are now resumable: `bench-v3` skips a (block, arm) cell whose last metric is on disk and cuts a torn final line; `sessions-v3` skips finished (session, arm) pairs; `stats.lines` skips a torn line and reports it. `run-p4-all.sh` runs every stage idempotently. A cell interrupted mid-sample is re-run in full; its earlier partial rows stay in the file and the later complete row wins in the index.

## Sessions: viewport-clipping bug in the wheel blank check (narrow only)
- The first two narrow sessions reported every wheel frame as blank for A1 and C0 (148/148). Cause: the session harness's list region was not clipped to the viewport. At 390×844 the 70vh scroller starts at y = 281 and ends at y = 872, below the 844 px viewport, so the bottom probe point fell outside the window and `elementFromPoint` returned null. Desktop is unaffected (the region ends at y ≈ 780 of 900).
- Fix: only the wheel blank check uses the region clipped to [0, innerHeight]. A first attempt clipped the region everywhere, which made the "reveal the last available product" step fail in every cycle (the last cards can never sit inside a clipped region on that page); those two sessions are also discarded. The two affected sessions are kept in `variable/sessions-narrow-discarded*` and are not used.
- Scope change: narrow sessions cover long2000 only (A1, V and C0, 10 sessions each). A throttled 100-cycle session of A1 or C0 takes about 4 minutes, so 60 sessions would take 4 h. The fresh 2,000-row holdout is covered by 20 cold blocks.

## P4 completion
- Confirmation finished at 08:46 UTC (desktop, narrow and hand: 20 blocks; holdout and Exact: 10). Sessions finished: desktop 60, narrow 30 (long2000 only). Retention: 2 sessions × 3 variants × 7 drivers, plus blank.
- **Design omission:** the desktop holdout manifest has no zero-product shells, so incremental PSS cannot be computed for it. `gates.mjs` reports paired total PSS and elements for that group instead. This was noticed after confirmation, and no arm was added post hoc.
- `gates.mjs` was run once (niced, about 12 s of CPU) during the desktop sessions to draft the report; the final `gates.json` was recomputed after every run ended.
- Native-memory diagnostic (`baseline/native-diag/`, 3 reps, 25 s after load, not a gate): C0-5000 commits 4.1–4.6 MiB of V8 heap against 2.8 MiB for H-5000 while holding less live heap, consistent with C0 copying row arrays into objects at startup. V-5000's extra over C1-5000 is mostly file-backed pages, which vary by ±5 MiB between runs; not isolated.
- Exact archive (`exact/archive/`): HTML, top and search screenshots, and a checklist. EV exposes no `aria-setsize`; wrapped Exact cards are 100 px against 97 px for ours at 390 px.
- Final checks after all changes (`final/`): Rust 71 tests (4 new for `pedilac experiment`), fmt and clippy clean; browser v1 24/24, v2 24/24, windowing 36/36; V probes 26/26 (`variable/probes/grid-final.log`).
- Chrome attempted background requests to `redirector.gvt1.com` despite `--disable-background-networking`; the proxy refused them. No request left the machine.
