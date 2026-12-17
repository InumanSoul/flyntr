# pedilac

An experimental Rust ahead-of-time compiler for a restricted web catalogue app: `app.json` + `menu.json` → static `index.html`, `app.css` and, only when features need it, `app.js`. It validates inputs, prunes unused features, picks a rendering strategy under hard requirements and budgets, and explains every decision.

- Agent and contributor guide (commands, layout, rules): [`CLAUDE.md`](CLAUDE.md)
- Phase reports: [`docs/reports/phase-1.md`](docs/reports/phase-1.md), [`docs/reports/phase-2.md`](docs/reports/phase-2.md), [`docs/reports/phase-3.md`](docs/reports/phase-3.md)
- Original briefs: [`docs/briefs/`](docs/briefs/)

## Quick start
```sh
cargo build --release --locked
target/release/pedilac check fixtures/v2/app.json
target/release/pedilac explain fixtures/v2/app.json
target/release/pedilac build fixtures/v2/app.json --out dist
cargo test --release --locked
```
Diagnostics go to stderr, one per line: `CODE file[:line:col] /json/pointer message`. Exit code 2 means an input error, 1 means I/O.

## Status
Research prototype. Phase 2 showed that windowing pays off at 1k–10k products on desktop, and that the gain comes from the technique, not the code generator. Phase 3 found no layout win and built a measured list renderer (`pedilac experiment`, benchmark-only) that fixes the narrow-screen failure in emulation. It has not been tested on a real phone and it does not ship. See the Phase 3 report before extending it.
