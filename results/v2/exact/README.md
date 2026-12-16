# Expo Exact investigation (bounded, about half a day)

## Provenance
- Repository: Expo Exact, cloned at commit `caaaea2f2e946a72007f3dfe2644328131530b21` (committed 2026-12-16T06:32:38-08:00), into `/home/user/ext/exact` (outside this repository).
- Toolchain from its `rust-toolchain.toml`: rustc 1.100.1 / cargo 1.100.1. It is not the 1.97 toolchain pedilac uses.
- Build: `cargo build -p exact-cli --bin exact`, a **debug** profile (`opt-level = 0`, `debug = "line-tables-only"`). This took 4m35s and produced a 593 MB binary. Debug only changes compile speed (0.07–0.24 s per app). Emitted bytes do not depend on the CLI's build profile.
- Build command, per its README: `exact --static-web build APP --out <fresh dir> --json > build.json`, a fresh output directory per app.
- The docs site `exact.expo.dev` is blocked by this container's network policy. Only the repository's own docs were read (`README.md`, `web/AUTHORING.md`, `security-philosophy.md`, `AGENTS.md`).
- No feedback diaries were submitted. `exact feedback send` was never run.
- The apps are in `apps/`: the contract, app.json and build receipt for each. `apps/make-items.py` regenerates `items.json` from our scale fixtures. Prices are preformatted exactly as pedilac formats them, so the visible text matches.

## What was built
| App | Contract shape | Result |
|---|---|---|
| static-0 / 200 / 1000 | `data items: Item[] from "./items.json"`, then `for p in items` with a column of two texts | **Zero script.** All names are in the initial HTML, the DOM and the AX tree. `window.find` succeeds. 0 listeners. |
| window-200 / 1000 | same, inside `list virtualized=true estimated-item-height=80 height=600` | One inline script (29 KB raw at 200, 63 KB at 1000; **all data inlined in the JS**). 9 names in the HTML, 10 mounted. Not findable. AX tree has 10 items. A scroll to the middle shows the middle items. |
| searchfull-200 / 1000 | `state query` + `derive shown = items.filter(...)` + `input`, unvirtualized | Hydrated runtime. Search works (5/5 correct). Filtering **removes** nodes (212 elements remain at 200) rather than hiding them. |
| searchwin-200 / 1000 | same, virtualized | Search works (5/5). 53 elements. |

pedilac comparisons are built with matching features: all features off, or search only. Card markup is not identical: pedilac uses `li` > `h2` + `p` in a CSS-grid card inside a 70vh scroll region, while Exact uses `div` > two `div`s in a flex column with document scroll.

## Measurements (Chromium 158 headless, 1280×900; medians with 95% bootstrap CI in `summary*.json`)
Static list, 10 fresh-browser samples each (`bench/`):

| Variant | Elements | Transfer B | Ready ms | Renderer PSS KiB | JS heap post-GC |
|---|---|---|---|---|---|
| Exact static-200 | 610 | 2,407 | 24.8 | **65,539** | 1.25 MB |
| pedilac A static-200 | 611 | 2,659 | 25.8 | 72,496 | 1.25 MB |
| Exact static-1000 | 3,010 | 9,377 | 44.4 | **70,518** | 1.25 MB |
| pedilac A static-1000 | 3,011 | 7,059 | 46.4 | 83,370 | 1.25 MB |
| Exact window-1000 | 52 | 17,301 | 25.2 | 69,507 | 1.71 MB |
| pedilac C static-1000 | 49 | 11,988 | 23.8 | 72,446 | 1.38 MB |

Search only, 8 samples each (`bench-search/`, `search-probe.json`):

| Variant | Transfer B | Ready ms | Script ms (load) | PSS KiB | JS heap | Search task ms |
|---|---|---|---|---|---|---|
| Exact searchfull-1000 | 24,076 | 79.0 | 30.3 | 82,106 | 3.76 MB | 37.5 |
| pedilac A search-1000 | 7,893 | 45.9 | 2.0 | 85,625 | 1.28 MB | 26.3 |
| Exact searchwin-1000 | 19,435 | 29.6 | 7.1 | 70,426 | 1.75 MB | 24.0 |
| pedilac C search-1000 | 12,310 | 26.6 | 3.1 | 74,356 | 1.39 MB | 20.1 |

The search task time includes Playwright `fill` overhead, which is the same for every variant.

### Why Exact uses less renderer memory at the same element count (ablation, `../profiles/shell` and `../profiles/layer`)
- A text-only page (h1 in system-ui) costs 63.1 MB PSS. A blank page with no text costs 60.0 MB. Most of the difference is font machinery, and it should not be charged to any catalogue.
- Exact's zero-item shell costs 62.8 MB, the same as text-only. **pedilac's zero-item shell costs 66.1 MB.** Removing only the 70vh `overflow:auto` scroller brings it to 64.2 MB.
- 200 cards cost **2.7 MB** in Exact (65.6 − 62.8) and **6.4 MB** in pedilac A (72.5 − 66.1). Switching our card from `display:grid` to block saves about 2 MB. Using document scroll instead of the inner scroller saves about 1.2 MB. Inlining the CSS and removing the border radius change nothing measurable.
- Conclusion: at 200–1,000 items, **CSS and layout choices move renderer memory more than the rendering strategy does.** At 200 items, windowing saves 1.5 MB (static) to 3.4 MB (all features) over our A. Exact's plain markup is 7 MB cheaper than our A with *no* windowing.

## Capability record
| Capability | Status | Evidence |
|---|---|---|
| Zero-script static pages ("pay for what you use", P9) | **observed** | static-200/1000: no `<script>`. `security-philosophy.md:29`, `README.md:82` |
| Byte ratchets against size growth | documented only | `web/ratchets/*.toml`, `AGENTS.md:33` |
| Author-selected virtualized list (windowing, pools, recycling) | **observed** | window-* builds. `web/src/list_window.rs` (1,400 lines), `list_window_lazy.rs`, `viewport_list.rs`, 15 `web/src/list-window*.js` / `window-pins.js` |
| Cold window size | documented in source | `list_window.rs:35-36`: `port.unwrap_or(960)/pitch` |
| Measured row heights | documented in source | `list_window.rs:16,333,506` (`measured` when no fixed height) |
| aria-posinset/setsize on windowed rows | documented in source | `projection.rs:1407`, `list_window.rs:1097` |
| Focus pins | documented in source | `list_window.rs:1134` (`order-pins`), `window-pins.js` |
| content-visibility rows (B-like), author-written, with the clipping caveat | documented only | `web/AUTHORING.md:195` |
| **Automatic strategy selection** | **unavailable** | Only an advisory: `web/src/list_hint.rs:1-2,16,82-83` emits `long_list_hints` in release builds, suggesting content-visibility for page-scrolled lists of ≥200 rows that declare literal heights. It uses a fixed threshold, no measurement, and changes no output. It did not fire for our apps, whose rows declare no height. |
| Requirements such as native Find / complete AX list gating a strategy | unavailable | No equivalent found in the authoring docs or the list sources |
| Budgets on mounted elements / JS gzip per app | unknown | Ratchets exist for Exact's own fixtures. No per-app author budget was found |
| Native Find on a virtualized list | **observed: not supported** | `window.find` false for the middle and last items (same as our C) |
| Data payload for windowed lists | observed | Data is inlined in the runtime script. Ours is an inert JSON script that is parsed once and removed |
| iOS/macOS/Android hosts | not tested | Out of scope (web only) |

## Parity gaps (comparisons that are *not* like-for-like)
1. Card markup and CSS differ (grid card with an inner scroller vs flex column with document scroll). The ablation above shows this dominates PSS at these sizes. The two windowed implementations also differ: Exact uses a 600px fixed list height, pedilac uses 70vh (630px).
2. Exact's searchfull removes non-matching nodes, while pedilac hides them. Their element counts after a search are not comparable.
3. Exact apps carry no cart, categories or availability. Comparisons only cover static and search-only.
4. Exact was built with its own pinned toolchain (1.100.1) as a debug CLI. That has no effect on the output, but it is recorded.
5. Our layout came from the brief's design. Exact's came from its defaults. Neither was tuned for memory.

## Overlap and differentiation
- **Overlap (real):** zero-script static output; per-feature pruning (P9 ratchets vs our M1 pruning); author-selected windowing with recycling, focus pinning and ARIA position, which is a much more mature version of our C.
- **Exact lacks:** a *requirements-gated, explained* choice between full / content-visibility / windowed. Its only selection logic is a fixed-threshold advisory. It has no "this strategy breaks native Find / AX completeness" rejection.
- **Not a differentiator:** windowing itself, the runtime size of windowing, or codegen. Exact already has all three.
- **Evidence-based differentiation candidate:** a *planner* that emits a decision record (strategy, what each requirement costs, budgets) on top of Exact or any templating system. Our data says that at ≤1,000 items such a planner should usually say "full, but fix your CSS". The memory left on the table by layout choices is larger than the gain from windowing.
