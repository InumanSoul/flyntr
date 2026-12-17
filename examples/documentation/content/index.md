# Flyntr

Flyntr is an experimental ahead-of-time compiler for small web applications. It reads a declarative application file and its data, validates both, and emits static HTML, CSS and, only when a feature needs it, a small script.

> Flyntr is a research project. It is not published as a package, has no stable API, and every performance claim on this site comes from one headless Linux VM with emulated mobile profiles. No phone has been tested.

## What it builds today

- **catalog**: a product list with search, a category filter and a cart, rendered either as full HTML or with a measured window of rows.
- **inventory**: an editable table with search, exact filters, sorting, selection, totals and validated edits, from a snapshot or a local API.
- **documentation**: this site. The default build ships no JavaScript at all.

## Where to go next

- [Getting started](/getting-started/) builds the three examples from a clean checkout.
- [Architecture](/architecture/) explains which parts are shared and which are per view.
- [Benchmarks](/benchmarks/) lists what was measured, how, and what was not.
- [CLI reference](/cli/) documents every command.
