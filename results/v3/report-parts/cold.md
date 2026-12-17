## Layout (P1, P2): a simpler layout does not cut rendering cost enough

**Screening.** 55 desktop arms and 20 narrow arms, 3 blocks each. Card shapes: grid, flex and block. Scroll roots: inner and document. Each with or without section wrappers and with or without `contain:content`. At 1,000 rows on desktop, no candidate saved more than about 5% incremental PSS. On the narrow profile, every candidate was 29–40% *worse* at 200 rows and within ±5% at 1,000 (`layout/screen-*.md`).

**Parity.** `parity/README.md` has the full table. Only grid/document, with or without containment, passed every cell (40/40 on edge-48 and long names). Flex and block cards fail at 200% text and at narrow widths, because the absolutely positioned controls depend on a font metric. Even the passing candidates differ in pixels on most cards while keeping identical geometry. The likely cause is a sub-pixel offset between an inner scroller and the document (antialiasing); this was not verified card by card.

**Confirmation** (desktop, 11 blocks; stopped early for futility, see `decisions.md`):

| Candidate vs A0 | 200 | holdout-500 | 1,000 | Verdict |
|---|---|---|---|---|
| grid/document (Lgd), incremental saving | 10% [−0%, 33%] | 4% [1%, 7%] | 2% [−0%, 6%] | **fail** at 1,000 |
| flex/document (Lfd), incremental saving | 12% [3%, 30%] | 4% [2%, 9%] | 4% [1%, 7%] | **fail** at 1,000 |
| Shell (n = 0) difference | −1.3 / −1.2 MiB | | | fixed, not per row |
| Total populated PSS difference | −2.4 / −3.7 MiB | −2.3 / −2.6 MiB | −2.1 / −2.7 MiB | |

The Phase 2 claim that the layout was the problem at small sizes does not survive a 25 s sample with its own shell subtracted. The document root does save a fixed 1.2–1.3 MiB of shell, but that saving does not grow with rows. **A1 = A0, and C1 = C0.**

## Measured renderer V vs A1 (cold, confirmation)

**Desktop**, 20 paired blocks. Values are medians, incremental PSS at 25 s, with 95% intervals.

| Rows | A1 inc. MiB | V inc. MiB | V saving | C1 inc. MiB | Elements A1 → V | First viewport A1 → V ms |
|---|---|---|---|---|---|---|
| 200 | 11.7 | 5.4 | 53% [47%, 62%] | – | 1,201 → 133 | 41.1 → 33.2 |
| 1,000 | 37.9 | 8.5 | **78% [69%, 80%]** | 7.6 (80%) | 5,857 → 133 | 95.1 → 31.0 |
| mixed 1,000 | 38.5 | 9.2 | 76% [70%, 79%] | – | 5,857 → 133 | 109 → 29.0 |
| 5,000 | 137.3 | 15.0 | **89% [89%, 89%]** | 10.2 (93%) | 29,129 → 133 | 182.7 → 39.9 |

**Narrow 390×844 emulated**, 20 blocks. This is the Phase 2 failure.

| Fixture | A1 inc. MiB | C0 inc. MiB / first viewport | V inc. MiB | V saving | First viewport A1 / C0 / V ms | C0 fallback |
|---|---|---|---|---|---|---|
| long2000 | 67.7 | 66.9 / 828 ms | 10.5 | 85% [84%, 86%] | 245 / 828 / 124 | every sample (card-height) |
| holdout-2000 (new seed) | 65.0 | 63.9 / 797 ms | 10.3 | 84% [83%, 85%] | 229 / 797 / 118 | every sample |
| mixed-2000 | 65.1 | 65.2 / 855 ms | 10.3 | 84% [83%, 85%] | 218 / 855 / 129 | every sample |

V never fell back in any narrow or desktop sample. It showed no blank pixels after search, mid jump or end jump, and kept at most 105–121 elements on narrow screens.
