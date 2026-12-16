# Profiles: memory attribution, layout ablation, emulated phone

## Memory attribution across drivers (`memory-drivers/`, `input-growth.json`)
- Setup: A and C at 200 products, all features, desktop 1280×900, 2 sessions per arm, one fresh browser per session.
- A cycle is "+" then "−" on the first card, search "Sopa", clear. It is stationary.
- Checkpoints are forced-GC snapshots (3× `HeapProfiler.collectGarbage`) at 0/10/100/1,000 cycles, then 30 s quiescent.
- Renderer PSS is recorded only when exactly one renderer process existed. It was always one.

Renderer PSS in KiB (session 0 / session 1):

| Variant · driver | c0 | c10 | c100 | c1000 | +30 s quiet | DOM nodes c0→end | JS heap c0→end |
|---|---|---|---|---|---|---|---|
| blank · idle | 55,613 / 52,304 | +52 / +48 | +121 / +164 | +93 / +130 | +134 / +123 | 9→9 | flat |
| A · idle | 73,334 / 71,270 | +5,537 / +5,356 | +5,637 / +5,491 | +283 / +97 | +525 / +313 | 2,861→2,861 | flat |
| A · in-page synthetic | 72,686 / 71,614 | +10,163 / +10,383 | +12,360 / +13,143 | +17,422 / +14,214 | **+9,858 / +9,495** | 2,861→2,861 | +49 KB |
| A · raw CDP input | 73,170 / 71,969 | +14,226 / +13,722 | +23,512 / +22,038 | +33,994 / +33,269 | **+31,678 / +30,115** | 2,861→**3,361** | +45 KB |
| A · Playwright | 72,100 / 70,252 | +23,099 / +22,890 | +28,344 / +27,878 | +33,068 / +34,659 | **+27,935 / +28,487** | 2,861→**3,367** | **+1.1 MB** |
| C · idle | 68,930 / 68,096 | +5,089 / +5,042 | +5,167 / +5,152 | −153 / −187 | −157 / −79 | 364→364 | flat |
| C · in-page synthetic | 69,110 / 68,307 | +11,736 / +8,883 | +12,555 / +9,955 | +11,276 / +11,430 | **+7,320 / +7,135** | 364→365 | +102 KB |
| C · raw CDP input | 68,414 / 68,329 | +13,006 / +12,293 | +24,236 / +23,777 | +27,030 / +26,703 | **+23,483 / +23,282** | 364→**565** | +102 KB |
| C · Playwright | 69,482 / 66,356 | +15,372 / +15,782 | +22,878 / +23,554 | +29,003 / +30,281 | **+24,137 / +25,256** | 364→**871** | **+1.1 MB** |

Isolation test on a page with only one listener-free `<input>` (`input-growth.json`, 2 sessions):

| Arm | DOM nodes 0→100→1000 cycles | PSS KiB 0→1000 |
|---|---|---|
| raw CDP `insertText` + Backspace | 20→120→520 | +8,980 / +9,685 |
| `document.execCommand` insert + delete | 20→120→1,020 | +9,093 / +9,328 |
| `input.value = …` (no editing commands) | 20→20→20 | −244 / −123 |
| idle | 20→20→20 | −173 / −157 |

**Findings**
1. Renderer growth **is reproducible without Playwright**. Raw CDP input gives the same magnitude as Playwright. It is not a harness artifact.
2. The sustained part follows *editing commands*, not our code. Typing into a bare input with no listeners leaves one retained DOM node per editing command after GC, and about 9 MB of PSS after 1,000 cycles. Setting `.value` programmatically leaves nothing. This matches the browser's undo history for text fields. It is our inference from node counts, and I did not confirm it in Chromium's source. Playwright adds its injected script on top: about 1.1 MB of JS heap and 13 listeners.
3. In-page synthetic cycles, which run our handlers without editing commands, show a **one-time step** of about 10 MB within the first 10 cycles. Most of it is released after 30 s quiet (+7 to +10 MB remains). It plateaus rather than growing. That is consistent with allocator high-water marks and caches, not a leak.
4. "Idle" populated pages rise by about 5 MB at 0.25–2.5 s after load and fall back by 25 s. **PSS depends on when you sample it.** Any comparison must sample at matched times, which every harness here does.
5. **Unexplained:** under raw CDP input, A grows about 10.5 MB from c100 to c1000. C grows about 3 MB, and a bare input about 4 MB. A has about 6 MB of growth over 900 cycles that this analysis does not attribute. Allocation and layout traces were not run, so it stays unexplained. It is A, the default, that carries it, and C does not show it. It does not block C, but it means **A's long-session memory is not characterised**.
6. A flat JS heap (±0.1 MB) coexisted with +7 to +34 MB of renderer PSS. That confirms the brief's warning.

## Layout ablation (`layer/`, `shell/`)
See `../exact/README.md`. At 200 cards, our grid card plus the inner scroller cost about 7 MB of PSS more than Exact's plain markup. That is larger than the 3.4 MB that windowing saves at 200.
