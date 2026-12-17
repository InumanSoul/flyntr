# Flyntr

Flyntr (formerly pedilac) is an experimental Rust ahead-of-time compiler and rendering runtime for restricted web applications. Version-3 input describes either a keyed **collection** (catalog cards, inventory table) or a static **site** (documentation). The compiler validates it, lowers it to a deterministic IR and emits static HTML and CSS plus, only when needed, one script assembled from shared runtime fragments. The Phase 1–3 catalogue compiler (v1/v2 input) is kept byte for byte.

- `flyntr` is the CLI. The legacy `pedilac` binary is the same program and keeps working; the Cargo package id stays `pedilac`.
- Agent and contributor guide (commands, layout, rules): [`CLAUDE.md`](CLAUDE.md)
- Phase reports: [`docs/reports/phase-1.md`](docs/reports/phase-1.md), [`docs/reports/phase-2.md`](docs/reports/phase-2.md), [`docs/reports/phase-3.md`](docs/reports/phase-3.md), [`results/v4/report.md`](results/v4/report.md) (Phase 4)
- Examples: [`examples/catalog`](examples/catalog), [`examples/inventory`](examples/inventory), [`examples/documentation`](examples/documentation)
- Original briefs: [`docs/briefs/`](docs/briefs/)

## Quick start
```sh
cargo build --release --locked
target/release/flyntr build examples/inventory/app.json --out dist/inventory   # v3
target/release/pedilac check fixtures/v2/app.json
target/release/pedilac explain fixtures/v2/app.json
target/release/pedilac build fixtures/v2/app.json --out dist
cargo test --release --locked
```
Diagnostics go to stderr, one per line: `CODE file[:line:col] /json/pointer message`. Exit code 2 means an input error, 1 means I/O.

## Status
Research prototype. Phase 2 showed that windowing pays off at 1k–10k products on desktop, and that the gain comes from the technique, not the code generator. Phase 3 found no layout win and built a measured list renderer (`pedilac experiment`, benchmark-only) that fixes the narrow-screen failure in emulation. It has not been tested on a real phone and it does not ship. See the Phase 3 report before extending it.
