# Architecture

Flyntr has one pipeline: read and validate the application file, resolve every field name and type, lower to an intermediate representation (IR version 3), then emit files. The same CLI builds collections and static sites.

## Ownership

| Owner | Responsibilities |
|---|---|
| Compiler | Validate declarations, choose runtime fragments, emit deterministic assets, explain what was included |
| Collection core | Records by stable ID, ordered visible IDs, deterministic filtering and sorting, keyed row state |
| Measured runtime | Height index, visible range, observers, scroll-anchor correction, focus pin, recycling, disposal |
| View adapter | Card or table-row markup, accessible labels, bindings, view commands |
| Transport adapter | Decode, validate, cancel, reconcile revisions, report errors |

## Runtime fragments

A build concatenates generated constants with a fixed, ordered subset of source fragments. Every build writes `fragments.json`, listing each fragment's path, hash, role and the reason it was included. The catalog and the inventory share the collection core and the measured runtime byte for byte; only the view adapter differs.

## Measured rendering

Rows are mounted only for the viewport plus one viewport of overscan on each side. Heights are measured with `ResizeObserver` and cached by record, so sorting reuses them. A focused row that scrolls away stays mounted. If measurement fails, the list falls back to explicit pages instead of mounting everything.

> Measured rendering mounts a window of rows. Native in-page search, full HTML for every item and a complete accessibility tree require the full renderer. The compiler rejects measured rendering when an application declares any of those requirements.

## Static sites

A site build renders a small Markdown subset to semantic HTML with heading anchors, skip navigation and light and dark themes. No script is emitted unless `search` is enabled, which is a separate build variant.

## What is not here

There is no expression language, no plugin system and no general-purpose language. Derived fields use a closed set of operations (`sub`, `mul`).
