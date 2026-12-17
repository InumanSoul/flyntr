## Exact as a competitor and integration target

**What was compared.** Exact caaaea2, built with its own CLI (`exact --static-web build`) and kept outside the repository, so there is no dependency. Two arms:
- **E0**: a plain `column`, which mounts every row.
- **EV**: `list virtualized=true estimated-item-height=80`.

Both ran on the shared reduced workload, list plus search. The Pedila arms on the same workload are **A1r** (full) and **Vr** (measured). The four arms share the source rows, Spanish names and prices, the search semantics (substring of the lowercased name), a 70vh-equivalent inner scroll root, the server (gzip 9, no-store) and the profile. Card geometry was matched for one-line names: 80 px tall, the same paddings, a 1 px bottom border and weight 700 for the name. All-feature Pedila was benchmarked separately and is never ranked against a search-only Exact page.

**Capability findings from building the arms.** These are reproducible and recorded in `decisions.md`.
1. **Silent full mount.** EV virtualizes only with a fixed px height. With `height="70vh"`, `max-height` or `min-height` on rows, the build passes with no finding and mounts every row: 3,012 elements at 1,000 rows instead of 53. Nothing tells the author. This is the most important caveat for reuse.
2. A virtualized list without its own scrollport is refused (`web.input-invalid`), so EV cannot run on the document root.
3. A `list` without `virtualized` fails to build (listRows projection), so E0 uses `column`.
4. `font-weight` must be numeric.
5. Because rows cannot carry `min-height`, wrapped names make Exact cards taller than ours. The long-name cells are therefore similar workloads, not identical ones.

**Payload** (`raw/sizes.json`, gzip 9).

| Arm | Executable JS | Data | Total transfer |
|---|---|---|---|
| Vr-0 / V-0 | 5,595 / 5,598 B | separate inert JSON | 6.3 / 6.6 KiB |
| EV-0 | 10,126 B (runtime and adapter, rows inlined in JS) | inside JS | 10.3 KiB |
| E0-0 | 4,461 B | inside JS | 4.7 KiB |
| EV-1000 | 20,113 B | inside JS | 20.5 KiB |
| V-1000 | 5,598 B | 10,786 B | 17.9 KiB |

Exact ships its rows as code, so data and code cannot be separated for it.
