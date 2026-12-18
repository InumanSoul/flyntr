# stress / stress-50k-cycles

Raw: samples.jsonl (288 rows, sha256 69577c95f30e04701655b20e67776dc6dce37787cf9f4760fb289fbbd8fcbb75). Medians over blocks (sessions for cycles), 95% bootstrap interval in brackets. inc = arm PSS minus its own zero shell in the same block. n/a = not measured, never zero.

## desktop

| arm | blocks | pssAfterGcKiB | heapPostGcBytes | inc_pssLateKiB |
|---|---|---|---|---|
| inv-vanilla-items-50000 | 1 | 122078 [122078, 122078] | 21135796 [21135796, 21135796] | n/a |
| inv-F-items-50000 | 1 | 117723 [117723, 117723] | 19473484 [19473484, 19473484] | n/a |
| inv-react-items-50000 | 1 | 131648 [131648, 131648] | 24014028 [24014028, 24014028] | n/a |
