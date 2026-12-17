# Layout parity (P1)

Reference: A0 (grid card, inner 70vh root). Widths 320/390/768/1280, text 100% and 200% (`Page.setFontSizes`), states top/middle/end/cart/filter. A cell passes when common cards exist, card-relative edges drift ≤ 1 px, no name changes line count, the candidate adds no defect the reference lacks, and no new horizontal overflow. Pixel differences per card are reported but are not part of the pass rule; the noise floor (reference vs a second reference load) was 0 px in every cell. Passing candidates still differ in pixels on most cards, with identical card geometry; the likely cause is a different sub-pixel vertical offset between an inner scroller and the document (antialiasing), which was not verified card by card. Treat that as an unexplained visual difference, not as proof of identity.

| Candidate | Fixture | Cells passed | Max edge drift px | Cells with line changes | Candidate-only defects | Cards with pixel diffs (of compared) | Max diff pixels in a card | Keyboard focus same | AX listitems ref/cand |
|---|---|---|---|---|---|---|---|---|---|
| block-doc | 0 | 4/4 | 0 | 0 | 0 | 0 of 0 | 0 | yes | 0,0,0,0 / 0,0,0,0 |
| block-doc | edge-48 | 6/40 | 39 | 1 | 5 | 141 of 143 | 120642 | yes | 48,48,48,48 / 48,48,48,48 |
| block-doc | holdout-2000-long | 19/40 | 17.25 | 0 | 1 | 128 of 132 | 52387 | yes | 2000,2000,2000,2000 / 2000,2000,2000,2000 |
| flex-doc | 0 | 4/4 | 0 | 0 | 0 | 0 of 0 | 0 | yes | 0,0,0,0 / 0,0,0,0 |
| flex-doc | edge-48 | 26/40 | 36.5 | 1 | 5 | 121 of 143 | 120642 | yes | 48,48,48,48 / 48,48,48,48 |
| flex-doc | holdout-2000-long | 29/40 | 15.15625 | 0 | 1 | 117 of 132 | 52387 | yes | 2000,2000,2000,2000 / 2000,2000,2000,2000 |
| flex-doc-ns | edge-48 | 26/40 | 36.5 | 1 | 5 | 121 of 143 | 120642 | yes | 48,48,48,48 / 48,48,48,48 |
| flex-doc-ns | holdout-2000-long | 29/40 | 15.15625 | 0 | 1 | 117 of 132 | 52387 | yes | 2000,2000,2000,2000 / 2000,2000,2000,2000 |
| flex-in | edge-48 | 29/40 | 36.5 | 1 | 2 | 63 of 140 | 120135 | yes | 48,48,48,48 / 48,48,48,48 |
| flex-in | holdout-2000-long | 29/40 | 15.15625 | 0 | 1 | 88 of 133 | 64246 | yes | 2000,2000,2000,2000 / 2000,2000,2000,2000 |
| grid-doc | 0 | 4/4 | 0 | 0 | 0 | 0 of 0 | 0 | yes | 0,0,0,0 / 0,0,0,0 |
| grid-doc-cc | edge-48 | 40/40 | 0 | 0 | 0 | 142 of 145 | 11033 | yes | 48,48,48,48 / 48,48,48,48 |
| grid-doc-cc | holdout-2000-long | 40/40 | 0 | 0 | 0 | 130 of 132 | 12378 | yes | 2000,2000,2000,2000 / 2000,2000,2000,2000 |
| grid-doc | edge-48 | 40/40 | 0 | 0 | 0 | 104 of 145 | 4413 | yes | 48,48,48,48 / 48,48,48,48 |
| grid-doc | holdout-2000-long | 40/40 | 0 | 0 | 0 | 110 of 132 | 3620 | yes | 2000,2000,2000,2000 / 2000,2000,2000,2000 |

Fixture 0 is the empty state (one rule: the empty message and toolbar rects match). Only grid/document (with or without containment) passes every cell; it was carried to P2 and did not meet the memory gate, so A1 = A0 and no layout change is recommended.
