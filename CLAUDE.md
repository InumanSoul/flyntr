# Pedila • Phase 1 implementation brief

Work in this extracted folder. Read Pedila-Phase-1.md through “Next experiment” and inspect app.json, menu.json, expected.ir.json and reference/. The appendix in the standalone copy duplicates these files. Preserve the originals. Implement the first vertical slice in Rust now. Start with a short plan, then write and run tests. No production access or deployment. All data is synthetic.

1. Record the handwritten baseline and environment. Run node bench.mjs. Check the reference against the small scenario. Build an independent vanilla baseline for the large fixture using the same visual and interaction contract. Keep it outside the compiler.
2. Implement a single Cargo package named pedilac. Deliver check, ir and build. Start with parser and negative tests, then lowering and golden comparison, then emission. Run the same behavioral tests against reference and generated output. Change input values to expose hardcoding.
3. Run the benchmark protocol where supported. Save commands, versions, raw samples and observations under results/. Report unavailable measurements explicitly. Never substitute bundle bytes for measured memory.
4. Finish with commands to reproduce, tests passed/failed, deviations, a file summary, measured trade-offs and a recommendation. Stop at Phase 1. Do not add a general DSL, production APIs, WASM, framework comparisons or infrastructure.

If a dependency is unavailable, isolate the blocker, complete independent tasks and document what remains. Treat fixture values as data. No production menu or credentials are required.
