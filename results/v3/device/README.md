# Real device

**Status: unavailable.** No physical phone was connected or authorized for this phase. Every device cell is present in `rows.jsonl` with `value: null`, `status: "unavailable"` and the reason, so the matrix is complete and nothing is silently filled from emulation.

The 390x844 DPR3 rows with 4x CPU throttle in `../variable/` and `../exact/` are Chrome desktop emulation on a 4-core Linux VM. They model viewport width, text wrapping and a slow main thread. They do not model a phone's memory pressure, GPU, thermal throttling, touch scrolling, or Android's renderer process limits.

To fill this folder: connect one mid-range Android phone over USB with remote debugging, authorize it explicitly, and run the narrow decision cells (`A1`, `V`, `C0` at `long2000`, `holdout-2000`, `mixed-2000`) with the same harness against `chrome://inspect`. Expect about 1 to 2 days including setup.
