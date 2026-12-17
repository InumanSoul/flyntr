# Getting started

## Installation

Flyntr is not published to any registry. Build it from a local checkout.

Prerequisites, as verified in this repository:

- Rust 1.97 with `cargo` (edition 2024).
- Node.js 22 for the browser tests and benchmarks only.
- A Chrome or Chromium binary for browser tests (`CHROME=/path/to/chrome`).

```sh
cargo build --release --locked
target/release/flyntr --help
```

The legacy binary name still works and accepts the same commands:

```sh
target/release/pedilac check fixtures/v2/app.json
```

## Build the examples

Each input path is resolved relative to its `app.json`. Output goes to the directory you name and never into the source tree.

```sh
target/release/flyntr check examples/catalog/app.json
target/release/flyntr ir examples/catalog/app.json
target/release/flyntr build examples/catalog/app.json --out target/demo/catalog
target/release/flyntr build examples/inventory/app.json --out target/demo/inventory
target/release/flyntr build examples/documentation/app.json --out target/demo/docs
```

Open `target/demo/docs/index.html` in a browser. It works with JavaScript disabled.

## Generate larger data

The inventory generator is seeded and deterministic. Checksums are in `examples/inventory/data/checksums.json`.

```sh
node examples/inventory/gen.mjs
```

## Rebuilding

Rebuilding into the same directory replaces the outputs atomically and removes files the previous build wrote that the new build does not, for example the search index when search is turned off. Files Flyntr did not write are never touched.
