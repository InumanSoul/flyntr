# Pedila Phase 3.0/3.1: results report

**Scope.** Phase 3 asked three questions:
1. Does a simpler layout reduce rendering cost?
2. Can a bounded *measured* list (V) survive narrow screens, wrapped text, font changes and delayed content, without mounting everything, moving the reader or losing focus?
3. Does our own list earn its cost against a matched Exact implementation?

Automatic selection, the v2 contract, package names and the production UI are unchanged. Nothing was published. No device was used. No external telemetry ran.

**Where things are.**
- Raw data: `*/samples.jsonl`.
- Gate verdicts: `gates.json`, recomputed by `node results/v3/gates.mjs`.
- Every deviation, bug and fix, in order: `decisions.md`.
- Reproduction: `README.md`.

---

## 1. Method

**Machine.** Every result comes from a Linux container VM: 4 cores, no GPU, Chrome 158, Node 22.23 and Rust 1.97. No phone was used. The pedilac work clone was at the commits listed in `manifest.json`. The canonical repository on the Mac (`~/Developer/pedilac`) was synced from that clone as commits.

**Profiles.**
- **Desktop:** 1280×900 at DPR 1.
- **Narrow:** 390×844 at DPR 3, with mobile and touch emulation and 4× CPU throttle. This is *emulation*. It models width, wrapping and a slow main thread. It does not model a phone's memory pressure, GPU, thermals or touch scrolling.

**Cold sample.**
- One fresh browser per sample, with `--disable-features=SpareRendererForSitePerProcess`, so exactly one renderer exists. If more than one renderer exists, PSS is `null`.
- **First correct viewport:** card 0 is first and the port is covered, on two consecutive frames.
- **Controls ready:** DCL.
- Also recorded: LCP, element count and live rows.
- **Renderer memory:** PSS, private and RSS from `/proc/<pid>/smaps_rollup` at 2.5 s and 25 s, plus an unforced peak polled every 250 ms.
- **JS heap:** unforced at 2.5 s and 25 s, then forced-GC heap and PSS.
- **Four interactions,** each timed with task and layout time, blank pixels and a correctness bit: search "Sopa", clear, jump to the middle, jump to the end.
- **Incremental PSS:** the arm's 25 s PSS minus the 25 s PSS of the same presentation's zero-product shell in the same block. Heap and PSS are never added together.

**Design.**
- **Blocks:** paired blocks. Every arm, its shell and a blank page run once per block, in seeded shuffled order.
- **Run stages:**
  - Smoke: 1 block.
  - Pilot: 3 blocks.
  - Screening: 5 blocks.
  - Frozen manifest (`manifest.json`, frozen at 02:22 UTC on 17 Dec).
  - Confirmation: 20 blocks for the decision groups and the handwritten repeat, 10 for the holdouts and Exact.
- **Sessions:** 10 per decision cell, each 100 cycles in one fresh browser.
- **Retention:** forced-GC checkpoints at 0, 10, 100 and 1,000 cycles, then after 30 s of quiet, across seven input drivers.

**Statistics.**
- **Intervals:** 95% percentile bootstrap, resampling whole blocks or sessions. 10,000 draws, seed 3301.
- **Saving:** 1 − median(candidate increment) / median(control increment).
- **Verdicts:**
  - **Pass** only if the whole interval is on the passing side of the threshold.
  - **Fail** if the whole interval is on the other side.
  - **Inconclusive** otherwise.
- **UX guardrail:** candidate − A1 ≤ max(10% of A1, 2 ms), judged at the upper bound.

**Fixtures.**

| Fixture | Contents |
|---|---|
| 200, 1,000, 5,000 | Short one-line names |
| `long2000` | The Phase 2 failure (`fixtures/scale/holdout-2000-long`) |
| `mixed-1000`, `mixed-2000` | 1–5-line cards, seeds 33 and 34 |
| `holdout-500`, `holdout-2000` | Fresh seeds 31 and 32 |
| `edge-48`, `one` | Parity and probes |

All hashes are frozen and re-verified in `manifest.json`. MiB = KiB / 1024. Phase 2's "MB" was also MiB.

---

## 2. P0 baseline

Results are in `baseline/README.md`.
- **Checks:** fmt, clippy (pedantic) and all Rust tests pass. Browser suites pass: v1 24/24, v2 features 24/24, windowing 36/36.
- **Rebuilt A0/C0:** byte-identical to Phase 2 (24/24 files).
- **Narrow failure reproduced** with the original harness:
  - C on long names at 390 px: ready in 653 ms, 11,676 elements, search 282 ms, fallback `card-height`.
  - Diagnostics: real card heights are 97, 117 and 137 px against an 80 px stride. The fallback fires at 579 ms and then mounts all 2,000 cards.

---

## 3. Layout (P1, P2): no

**Screening.** 55 desktop arms and 20 narrow arms (`layout/screen-*.md`).
- Desktop at 1,000: no candidate saved more than about 5% incremental PSS.
- Narrow: every candidate was 29–40% *worse* at 200 rows and within ±5% at 1,000.

**Parity** (`parity/README.md`).
- Only grid/document passed every cell, with or without `contain:content`: 40/40 on edge-48 and on long names.
- Flex and block cards fail at 200% text and at narrow widths.
- The passing candidates have identical geometry but still differ in pixels on most cards. This is probably sub-pixel antialiasing, but that was not verified.

**Confirmation** (desktop). Stopped at 11 of 20 blocks because the result could not change; see `decisions.md`.

| vs A0 | 200 | holdout-500 | 1,000 | Verdict |
|---|---|---|---|---|
| Lgd (grid/document): incremental saving | 10% [−0%, 33%] | 4% [1%, 7%] | 2% [−0%, 6%] | **fail** (needs ≥ 20% at 200 and 1,000) |
| Lfd (flex/document): incremental saving | 12% [3%, 30%] | 4% [2%, 9%] | 4% [1%, 7%] | **fail** |
| Shell difference (n = 0) | −1.3 / −1.2 MiB | | | fixed, not per row |
| Total PSS difference | −2.4 / −3.7 MiB | −2.3 / −2.6 MiB | −2.1 / −2.7 MiB | |

**A1 = A0, and C1 = C0.** The Phase 2 belief that our CSS was the small-menu problem does not hold once each shell is subtracted. The document root saves a fixed 1.2–1.3 MiB of shell, and nothing more.

---

## 4. Measured renderer V (P3)

`src/experiment/measured-{core,dom}.js`, embedded by `pedilac experiment`.

**How it works.**
- **Layout model:** prefix sums over the filtered positions, and a height cache keyed by source index and geometry generation.
- **Observation:** a ResizeObserver watches mounted rows only. A geometry observer (list width plus an "M" probe) starts a new generation on width or font changes.
- **Anchoring:** the anchor is restored from the last frame. Rows never act as native anchors.
- **Focus:** a focused row is pinned as one absolutely positioned logical slot.
- **Bounded mount:** a hard cap of ceil((H + 2·overscan) / minHeight) + 2 rows, plus one for the pin.
- **Fallbacks:**
  - Stale and invalid measurements are rejected. More than 8 invalid heights degrade to accessible pages of 50.
  - With no ResizeObserver, the list mounts fully before init and is flagged with a console warning.

**Probes.** `browser/v3/measured.test.mjs`: 26/26 on both scroll roots. `measured-core.test.mjs`, an oracle with 2,000 random brute-force cases: 6/6. The probes cover:
- empty and one-row lists, narrow long, mixed and edge names at 320 and 390 px
- jump to the end and back, upward anchoring within 2 px
- Tab and Shift+Tab focus through the pin, recycle rebinding
- font 125%, delayed content, orientation, zoom, a real delayed image
- rapid scroll plus filter with zero matches, missing ResizeObserver
- invalid, stale and flooded measurements, and 100 bounded cycles

**Five real bugs found and fixed during Phase 3** (in `decisions.md`, each with a regression probe):
1. The document root lost native anchoring for content above the list.
2. A font change on the document root moved the reader by one row.
3. `#rows` was a native anchor candidate inside the inner root.
4. Smoke run: **one jump to the end left the reader about 800 px short** on the narrow reduced workload. Spacers made the browser clamp the scroll position between the runtime reading it and correcting it. The old multi-jump probe had masked this.
5. Pool warm-up was misread as growth. This was a probe issue, not a renderer bug.

**Payload** (gzip 9, `raw/sizes.json`).
- V executable JS: **5,734 B** including recovery and paged-mode code, with debug hooks compiled in but gated off.
- Data is separate (10,786 B at 1,000).
- C1: 2,525 B. A1: 824 B. The gate is < 10 KiB, so **pass**.

---

## 5. V vs A1 (P4 confirmation)

### Desktop, 20 blocks

| Rows | A1 incremental MiB | V incremental MiB | V saving | Elements A1 → V | First viewport A1 → V (ms) | Peak PSS A1 → V (MiB) |
|---|---|---|---|---|---|---|
| 200 | 11.7 | 5.4 | 53% [47%, 62%] | 1,201 → 133 | 41.1 → 33.2 | lower (pass) |
| 1,000 | 37.9 | 8.5 | **78% [69%, 80%]** | 5,857 → 133 (−97.7%) | 95.1 → 31.0 (−67%) | lower (pass) |
| mixed 1,000 | 38.5 | 9.2 | 76% [70%, 79%] | 5,857 → 133 | 109 → 29.0 | lower (pass) |
| 5,000 | 137.3 | 15.0 | **89% [89%, 89%]** | 29,129 → 133 (−99.5%) | 182.7 → 39.9 (−78%) | lower (pass) |
| C1 (fixed stride) for reference | | 7.6 at 1k, 10.2 at 5k | 80% / 93% | 108 | 31.1 / 36.1 | |

**Gates at 1,000 and 5,000.**
- Memory ≥ 40%: **pass**.
- Elements ≥ 80%: **pass**.
- Startup win ≥ 25%: **pass**.
- Fallbacks: none.
- Blank pixels after search, mid jump and end jump: 0 in every sample.

**UX guardrails (cold).**
- **Fail:** *controls ready* (DCL) at 1,000 rows is 37.1 ms for V against 29.3 ms for A1 (+7.8 ms, interval [+3.2, +10.7] ms, tolerance 2.9 ms). V's deferred script parses the data and mounts before DCL fires.
- In the same samples, A1's *first correct viewport* is 64 ms later than V's, so a reader sees a usable list earlier with V.
- The rule is frozen, so this is recorded as a fail. Section 9 has the remedy.
- At 5,000 rows V's DCL is 356 ms earlier. At 200 and mixed 1,000 the DCL comparison is inconclusive.

**Total PSS.**
- V costs 1–8% more total PSS than C1 on desktop with short names (1,000: +1.7 MiB; 5,000: +5.4 MiB, interval −8.3% to −7.2%).
- The native-memory diagnostic (`baseline/native-diag/`) puts V's extra mostly in file-backed pages, which are noisy across runs, plus about 0.7 MiB of anonymous memory. The cause is not isolated.

### Narrow 390×844 (emulated), 20 blocks: the Phase 2 failure

| Fixture | A1 inc. MiB | C0 inc. MiB | V inc. MiB | V saving vs A1 | First viewport A1 / C0 / V (ms) | Clear A1 / V (ms) | C0 fallback |
|---|---|---|---|---|---|---|---|
| long2000 | 67.7 | 66.9 | 10.5 | 85% [84%, 86%] | 245 / 828 / 124 | see `gates.json` | **every sample** |
| holdout-2000 (fresh) | 65.0 | 63.9 | 10.3 | 84% [83%, 85%] | 229 / 797 / 118 | 669 / 24 | every sample |
| mixed-2000 | 65.1 | 65.2 | 10.3 | 84% [83%, 85%] | 218 / 855 / 129 | | every sample |

V on narrow screens:
- **No fallback** in any sample.
- **No blank pixels.**
- 105–121 elements, against 11,675 for A1.
- Every narrow UX guardrail passes: first viewport, controls ready, search and clear, on long names and on the fresh holdout.

Desktop holdouts (10 blocks): V passes first viewport and search. Total PSS is 20% lower at holdout-500 and 41% lower at holdout-2000. That group had no zero shells, a design omission, so only total PSS is reported for it.

### Sessions

Ten sessions per cell, 100 cycles each. A cycle types "lomito" key by key, picks a category, clears, reveals the last product, adds and removes it, and returns to the top. Each session ends with a 60-step wheel pass and a focus probe.

| Cell | Search p95 ms | Category p95 ms | Click p95 ms | Peak PSS MiB | Dropped focus | Wheel blank frames | Failures |
|---|---|---|---|---|---|---|---|
| A1-1000 / V-1000 / C1-1000 | 36.8 / **24.0** / 24.3 | 24.6 / **14.7** / 13.8 | 17.3 / 18.7 / 17.6 | 177.6 / 109.8 / 106.0 | 0 / 0 / 0 | 0 | 0 |
| A1-5000 / V-5000 / C1-5000 | 182.3 / **25.9** / 22.3 | 121.4 / **15.4** / 14.2 | 32.8 / **18.9** / 17.7 | 309.5 / 119.5 / 113.2 | 0 | 0 | 0 |
| narrow long2000: A1 / V / C0 | 408.8 / **54.8** / 1,121 | 261.4 / **22.5** / 244.9 | 70.9 / **24.1** / 67.8 | 189.0 / 113.5 / 349.6 | 0 | 0 | 0 |

- V's interaction p95 passes the guardrail against A1 in 8 of 9 cells. Click at 1,000 is inconclusive (+1.4 ms, interval [−5.1, +3.4] ms).
- No session in any arm dropped focus, fell back, threw a page error or failed a step.
- C0's narrow search p95 of 1,121 ms is the Phase 2 fallback, seen from the user's side.
- Two harness bugs found while running the narrow sessions were fixed before measuring; see `decisions.md`.

---

## 6. Retention: A's residual growth is explained, and it is the browser

Source: `variable/retention.md`. Two sessions per cell, forced GC before every checkpoint. Values are the change in renderer PSS from cycle 0.

| A1-200 driver | c10 | c100 | c1000 | after 30 s quiet | DOM nodes c1000 |
|---|---|---|---|---|---|
| idle (no input, same wall time) | +5.3 | +5.5 | +0.3 | +0.5 | 0 |
| value assignment, no event | +5.4 | +5.5 | +7.4 | +2.6 | 0 |
| CDP clicks only (+ / −) | +6.5 | +7.4 | +10.2 | +4.9 | 0 |
| **CDP text into an injected field the app never listens to** | +8.7 | +12.5 | **+22.7** | +12.7 | +503 |
| CDP text into the search field | +13.1 | +21.8 | +32.9 | +29.8 | +500 |
| full CDP cycle (Phase 2 driver) | +14.4 | +23.7 | +35.3 | +31.0 | +500 |
| in-page (`el.click()`, value + event) | +10.3 | +13.1 | +15.1 | +10.1 | 0 |

What this shows:
- About two thirds of the growth under the Phase 2 CDP driver comes from text input arriving through the browser's input and editing path. A field with **no listeners** grows by 22.7 MiB and adds about 500 DOM nodes.
- The app's own work adds the rest. V shows the same pattern: +26.1 MiB with listener-free CDP text, +28.7 MiB with the full CDP cycle.
- The +5 MiB at c10 with no input is time-based renderer warm-up, and it returns to +0.3 MiB.
- The exact browser mechanism was not identified. An editing undo history is a plausible hypothesis, but it is unverified.
- **The residual is not an app leak.** The JS heap after GC grows by 44 KiB for A1 and plateaus at about 270 KiB for V by cycle 100 (pool and JIT warm-up). No event listeners grow.

---

## 7. Exact (caaaea2) on the shared reduced workload (list + search)

**Arms and matching.**
- **E0:** a plain `column`, which mounts every row.
- **EV:** `list virtualized=true`, 80 px estimate, fixed px port.
- Our matching arms are **A1r** (full) and **Vr** (measured).
- Shared across all four:
  - source rows, names and prices
  - substring search on the lowercased name
  - an inner 70vh-equivalent port (630 px desktop, 591 px narrow)
  - the same server
- Card geometry is matched for one-line names.
- Exact cannot take `min-height`, so wrapped cards are 100 px in Exact against 97 px in ours. The long-name cells are similar, not identical.
- Exact was built with its own CLI outside the repository. There is no dependency.

### Desktop, 10 blocks

| Rows | E0 inc. | EV inc. | A1r inc. | Vr inc. | First viewport E0 / EV / A1r / Vr (ms) | Total PSS EV vs Vr |
|---|---|---|---|---|---|---|
| 1,000 | 33.1 | **6.9** | 23.7 | 8.4 | 101 / 35.6 / 58.6 / **26.1** | EV −4.4 MiB [−6.6, −2.3] |
| 5,000 | 134.7 | 15.5 | 83.4 | **13.0** | 275 / 51.8 / 197 / **29.5** | −0.4 MiB [−0.9, +1.3] |

### Narrow long2000, 10 blocks

- EVn: 7.4 MiB incremental, 153 ms first viewport.
- Vrn: 8.9 MiB, 110 ms.
- A1rn: 35.9 MiB, 412 ms.

### Does EV match V within the guardrails?

Not fully, though it comes close.
- **Memory:** a tie or a small EV win. EV is lighter in total PSS at 1,000 (its shell is 2.7 MiB smaller) and level at 5,000.
- **First viewport:** **fails**. EV is +9.5 ms at 1,000 (interval [+7.1, +14.3], tolerance 2.6) and +22 ms at 5,000 (interval [+17.9, +32.2]).
- **Search:** inconclusive.
- **Clear:** passes.

### Capability and maintenance findings

Reproducible, with details in `decisions.md` and `exact/archive/`.
1. **Silent full mount.** EV only virtualizes with a fixed px height. With `70vh`, `max-height` or row `min-height`, the build passes without a finding and mounts every row (3,012 elements at 1,000 rows). A Pedila adapter would have to own and test this, because Exact will not report it.
2. No virtualization on the document root: Exact refuses it (`web.input-invalid`).
3. EV exposes no `aria-setsize`/`aria-posinset`. Vr announces the result count and positions.
4. Exact ships rows inside its JS. EV-1000 is 20.1 KiB of gzip JS, against Vr's 5.7 KiB of JS plus 7.9 KiB of inert data. Data cannot be split from code, cached separately or read without executing script.
5. Only the reduced workload was matched. Cart, categories and availability were not built for Exact, so the full-feature comparison is unavailable.

---

## 8. The 5,000-row handwritten repeat (H vs C0, 20 blocks)

- **Startup:** the Phase 2 "16% slower" claim did **not** reproduce beyond noise. C0 first viewport was 40.4 ms against 37.9 ms for H, +2.5 ms, interval [−2.0, +6.1], inconclusive against a 3.8 ms tolerance.
- **Memory:** a difference did appear. **C0 uses 1.9 MiB more incremental PSS than handwritten H** (10.2 against 8.3 MiB, −23% [−35%, −12%]).
- **Diagnostic** (`baseline/native-diag/`, 3 reps):
  - C0's live JS heap is *smaller* (1.70 against 1.80 MiB).
  - But C0 commits 1.3–1.8 MiB more V8 heap (4.1–4.6 against 2.8 MiB), and its anonymous PSS is about 1.0 MiB higher.
  - The generated C0 copies every parsed row array into an object at startup (`raw.map(r => ({…}))`). H keeps the arrays. The transient double representation is the likely cause; the committed heap is not returned.
  - This is a codegen cost of about 2 MiB per 5,000 rows, found and explained but not yet fixed.

---

## 9. Limitations

- **No real phone.** Every narrow result is desktop Chrome emulation on a VM. The device row is `unavailable` in `device/rows.jsonl`. Android renderer limits, GPU, thermals and touch scrolling are untested.
- **One machine, one browser** (Chrome 158). No Safari or Firefox, so no WebKit or Gecko layout engine was tested.
- **The VM restarted twice** mid-run. Runners were made resumable, and no sample was lost or double counted (see `decisions.md`).
- **Early stop.** P2 stopped at 11 of 20 blocks for futility. The stop was not declared in advance.
- **Missing shells.** The desktop holdout group has no zero shells, so only total PSS is reported for it.
- **Fewer narrow sessions.** Narrow sessions cover long2000 only (30 sessions). The fresh holdout has 20 cold blocks.
- **No image stress matrix.** The v2 schema has no image field, and adding one would change the v2 contract. A real delayed image is covered only by a V probe.
- **Proxy metrics.** Interaction latency is an in-page approximation, not field INP. Controls ready is DCL, which is a weak proxy for "usable" when paint comes later. AX and Find are proxies.
- **Exact coverage.** The Exact comparison covers the reduced workload only, at one Exact commit.

---

## 10. Recommendations and next steps

**Per workload.**

| Workload | Keep | Why |
|---|---|---|
| ≤ ~200 rows, any screen | **A1 (full)** | It keeps native Find, a complete AX tree and all items in HTML. V saves 6 MiB here (53%), but that does not justify dropping those properties by default. Offer V only behind an explicit "no full-document requirements" opt-in. |
| 1,000–5,000 rows, desktop, uniform one-line rows | **V** (C1 is 1–5 MiB lighter) | Running two windowed runtimes to save 1–5 MiB is not worth the maintenance. V covers every case C covers, and C has a reproducible failure mode. |
| Narrow, long names or mixed card heights | **V** | C0 is disqualified (full fallback in every sample). V passes every functional and UX gate. |
| Search-only page where Exact is already the stack | **EV is acceptable** | The memory is equivalent. Pin the fixed px port, add the setsize/posinset gap to the adapter, and accept 10–20 ms slower first paint. |

**Retire C and keep one measured renderer.** That is the main architectural change this phase supports.

**Next steps, in order:**
1. **Fix V's DCL regression.** It is the only frozen-gate failure for V. Parse the data lazily, after first paint, for the rows outside the first viewport. Then re-run the 1,000 desktop cell. If that does not work, propose retiring DCL as the controls-ready proxy at review, rather than redefining it now.
2. **Remove the C0 startup row copy**, worth about 2 MiB at 5,000 rows. Keep the row arrays, as H does. That turns the H-vs-C0 finding into a codegen improvement instead of an unexplained loss. Apply the same review to V.
3. **One real mid-range Android phone,** narrow cells only (A1, V, and EV where possible, on long2000, holdout-2000 and mixed-2000). This is the one result that could overturn the narrow conclusion. Expect 1–2 days.
4. **Decide Exact integration on a full-feature arm.** If Exact can express cart and categories without per-app adapter code, and the silent-mount trap can be caught by a build-time check, the reuse argument gets stronger.
5. **Keep the compiler as an optimization planner,** not a framework. Phase 3's wins come from the runtime technique, measured honestly. The one codegen-specific finding (C0 vs H) was a *loss*.

---

## One-page decision summary

**Decisions.**

| Question | Answer | Evidence |
|---|---|---|
| Does a simpler layout reduce rendering cost? | **No.** 2–4% at 1,000 rows (needs 20%). The document root saves a fixed 1.2 MiB of shell. A1 = A0. | §3, `layout/`, `parity/` |
| Can V handle narrow screens, wrapped text, fonts and delayed content, bounded and without moving the reader or losing focus? | **Yes, on emulation.** No fallback, no blank pixels, no focus loss, cap respected. 84–85% lower incremental PSS, about 2× faster first viewport than A1 and 6–7× faster than C0. | §4–5, probes 26/26, `gates.json` |
| Does our list earn its cost against Exact? | **Partly.** EV is equal or lighter in memory. Vr paints 10–22 ms sooner and announces positions. Exact silently mounts every row unless the port has a fixed px height. Neither clearly dominates. | §7, `exact/` |
| Automatic selection | Unchanged, out of scope | |

**Gates.**

| Gate | Verdict |
|---|---|
| Layout (≥ 20% at 200 and 1,000) | **fail** |
| V memory ≥ 40% (1k, 5k) | **pass** (78%, 89%) |
| V elements ≥ 80% | **pass** (97.7%, 99.5%) |
| V startup ≥ 25% | **pass** (67%, 78%) |
| Narrow: no fallback, blanks, focus loss or cap violation | **pass** |
| UX guardrails | **fail**: 1 of 16 cold desktop (DCL +7.8 ms at 1,000). 4 inconclusive, rest pass. Narrow 12/12 pass. Interaction 8 pass, 1 inconclusive. |
| JS < 10 KiB gzip | **pass** (5.6 KiB) |
| Peak ≤ A1 + 10% | **pass** (well below) |
| Prefer Exact reuse if EV matches V | **not met** (first viewport fails) |

**The six questions.**
1. **Savings sources and visual changes.** Almost all savings come from mounting fewer rows (V and C). Layout changes give a fixed 1.2 MiB of shell and no per-row saving. Flex and block cards break parity at 200% text. Grid/document is geometry-identical but pixel-different, probably antialiasing, unverified.
2. **Did V avoid the mobile failure and keep focus?** Yes, on 390×844 emulation: 0 fallbacks across 60 cold samples and 10 sessions, 0 dropped focus, 0 blank wheel frames. One real end-of-list bug was found by the smoke run and fixed before measurement.
3. **Real-phone results.** Unavailable. No device was attached or authorized. Emulation was not substituted.
4. **Did the 5,000 handwritten difference reproduce, and is residual PSS growth explained?** The startup time difference did not reproduce. A 1.9 MiB memory difference did, explained by C0's startup row copy, which commits about 1.5 MiB more V8 heap. The residual growth is explained: about two thirds of it is the browser's text-input path, since a field with no listeners grows by 22.7 MiB per 1,000 CDP cycles. It is not an app leak.
5. **Exact comparability and maintenance cost.** Comparable on list plus search only. Reuse needs an adapter that pins a fixed px port and checks that rows are actually virtualized, accepts code-embedded data, and lives without setsize/posinset or document-root virtualization. Full-feature parity is unmeasured.
6. **Which implementation to keep.**
   - ≤ 200 rows: A1.
   - Larger lists on any screen: V, with C retired.
   - Exact's EV is a credible alternative for search-only pages.
   - Before any release: fix V's DCL guardrail, remove the C0 row copy, and run one real Android phone.
