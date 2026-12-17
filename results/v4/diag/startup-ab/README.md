# Pre-freeze startup A/B (D28)

Why: the pilot showed F-1000 4.1-9.4 ms slower than V-1000 to first correct
viewport in all 3 blocks (results/v4/pilot/catalog-desktop.log).
Suspect: the shared runtime's `rStart` ran one synchronous frame (mounting
overscan rows before first paint); V lets the first ResizeObserver callback
schedule it.

Method: three builds of the catalog 1k arm, identical except that line:
V (frozen Phase 3), Fold (`now()` at the end of rStart), Fnew
(`if (!mounted.size) now()`). Fresh Chrome 158 per sample, 1280x900, the
bench.mjs INIT watcher, alternating order, 25 samples per build. Median of
`window.__ok` (ms), DCL and FCP. Throwaway driver, not part of the frozen
harness; the confirm stage is the real test.

```
1280x800, 15 samples (wrong viewport, kept for honesty: no difference visible there)
V    dcl 43.3 fcp 60.0 ok 40.5
Fold dcl 44.1 fcp 52.0 ok 35.5
Fnew dcl 47.1 fcp 60.0 ok 42.9

1280x900 (the bench viewport), 25 samples
V    dcl 44.3 fcp 60.0 ok 40.9
Fold dcl 47.7 fcp 64.0 ok 44.9
Fnew dcl 45.9 fcp 56.0 ok 39.5
```

Reading (the mechanism is a hypothesis, not traced): at 900 px first
correct viewport seems to wait for the mount that fills the viewport; the synchronous frame made F
about 4 ms slower than V and removing it brings F level with V. At 800 px the
baked cards suffice and the line makes no measurable difference. Medians of
alternating fresh-browser samples carry roughly one frame (16.7 ms) of
quantization noise, so this is direction, not proof.
