# confirm / inventory-desktop-cycles

Raw: samples.jsonl (2880 rows, sha256 1ae50e236f1c1ff994cee7fa82b924ddbcdd23d7619b695f603b5b0c3b73d5c8). Medians over blocks (sessions for cycles), 95% bootstrap interval in brackets. inc = arm PSS minus its own zero shell in the same block. n/a = not measured, never zero.

## desktop

| arm | blocks | pssAfterGcKiB | heapPostGcBytes | inc_pssLateKiB |
|---|---|---|---|---|
| inv-vanilla-items-1000 | 1 | 96703 [96703, 96703] | 2161212 [2161212, 2161212] | n/a |
| inv-vanilla-items-10000 | 1 | 103142 [103142, 103142] | 5835500 [5835500, 5835500] | n/a |
| inv-react-holdout-7500 | 1 | 108656 [108656, 108656] | 7735380 [7735380, 7735380] | n/a |
| inv-vanilla-holdout-7500 | 1 | 101531 [101531, 101531] | 5578120 [5578120, 5578120] | n/a |
| inv-F-items-1000 | 1 | 96626 [96626, 96626] | 2306644 [2306644, 2306644] | n/a |
| inv-F-items-10000 | 1 | 102813 [102813, 102813] | 5536096 [5536096, 5536096] | n/a |
| inv-F-holdout-7500 | 1 | 101129 [101129, 101129] | 5569892 [5569892, 5569892] | n/a |
| inv-react-items-1000 | 1 | 99944 [99944, 99944] | 4214096 [4214096, 4214096] | n/a |
| inv-react-items-10000 | 1 | 107238 [107238, 107238] | 8312240 [8312240, 8312240] | n/a |
