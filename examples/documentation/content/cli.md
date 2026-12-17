# CLI reference

Both binaries, `flyntr` and the legacy `pedilac`, share one entry point and accept the same commands.

## check

```sh
flyntr check <app.json>
```

Validates the application and its data and writes nothing. Exit code 0 on success, 2 for input errors, 1 for I/O errors.

## ir

```sh
flyntr ir <app.json>
```

Prints the intermediate representation as JSON: resolved fields, collection operations, projection and runtime fragments.

## explain

```sh
flyntr explain <app.json>
```

For version-3 applications, prints the fragment manifest. For version-2 applications, prints the strategy explanation.

## build

```sh
flyntr build <app.json> --out <dir>
```

Writes the outputs to `<dir>`. Outputs are replaced atomically; stale outputs from a previous build in the same directory are removed.

## experiment

```sh
flyntr experiment <spec.json> --out <dir>
```

Benchmark-only builds of the Phase 3 presentation and renderer variants. Outside the version-2 contract.

## Errors

| Code | Meaning |
|---|---|
| E_PARSE | Malformed JSON, wrong type or unknown key |
| E_REF | Unknown field or unresolved reference |
| E_RANGE | Value or combination outside the allowed set |
| E_DUP | Duplicate key or name |
| E_REQUIREMENT | Renderer incompatible with a declared requirement |
| E_BUDGET | An emitted file exceeds its budget |
| E_IO | Filesystem failure or refused write |
