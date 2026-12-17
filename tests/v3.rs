//! Phase 4.1: version-3 input contract. Stable errors with JSON pointers,
//! golden IR v3 for the three examples, deterministic builds, the fragment
//! manifest, the shared fragments across catalog and inventory, spec-only
//! mutations, stale-output cleanup and the zero-script documentation build.
#![allow(
    clippy::many_single_char_names,
    clippy::too_many_lines,
    clippy::cast_possible_truncation,
    clippy::semicolon_if_nothing_returned,
    clippy::type_complexity,
    clippy::case_sensitive_file_extension_comparisons
)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use serde_json::Value;

const ROOT: &str = env!("CARGO_MANIFEST_DIR");
const FLYNTR: &str = env!("CARGO_BIN_EXE_flyntr");
const PEDILAC: &str = env!("CARGO_BIN_EXE_pedilac");
const EXAMPLES: [&str; 3] = ["catalog", "inventory", "documentation"];

fn scratch(tag: &str) -> PathBuf {
    let dir = Path::new(ROOT)
        .join("target/test-scratch")
        .join(format!("v3-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}
fn run(bin: &str, args: &[&str]) -> Output {
    Command::new(bin)
        .args(args)
        .current_dir(ROOT)
        .output()
        .unwrap()
}
fn example(name: &str) -> String {
    format!("examples/{name}/app.json")
}
/// Every file under `dir` (relative path -> bytes), sorted.
fn tree(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(base: &Path, d: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
        for e in fs::read_dir(d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                walk(base, &p, out);
            } else {
                out.insert(
                    p.strip_prefix(base).unwrap().to_string_lossy().into_owned(),
                    fs::read(&p).unwrap(),
                );
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}
fn build(bin: &str, app: &str, out: &Path) {
    let o = run(bin, &["build", app, "--out", out.to_str().unwrap()]);
    assert!(
        o.status.success(),
        "{app}: {}",
        String::from_utf8_lossy(&o.stderr)
    );
}
fn json(p: &Path) -> Value {
    serde_json::from_slice(&fs::read(p).unwrap()).unwrap()
}

#[test]
fn golden_ir_v3_for_every_example() {
    for e in EXAMPLES {
        let o = run(FLYNTR, &["ir", &example(e)]);
        assert!(
            o.status.success(),
            "{e}: {}",
            String::from_utf8_lossy(&o.stderr)
        );
        let want = fs::read_to_string(Path::new(ROOT).join(format!("tests/golden/v3-{e}.ir.json")))
            .unwrap();
        assert_eq!(
            String::from_utf8(o.stdout).unwrap(),
            want,
            "{e}: IR v3 differs from tests/golden/v3-{e}.ir.json"
        );
        assert!(
            !want.contains(ROOT),
            "{e}: golden must not contain machine paths"
        );
    }
}

#[test]
fn builds_are_deterministic_and_identical_across_binaries() {
    let d = scratch("det");
    for e in EXAMPLES {
        let (a, b, c) = (
            d.join(format!("{e}-1")),
            d.join(format!("{e}-2")),
            d.join(format!("{e}-p")),
        );
        build(FLYNTR, &example(e), &a);
        build(FLYNTR, &example(e), &b);
        build(PEDILAC, &example(e), &c);
        assert_eq!(tree(&a), tree(&b), "{e}: two builds differ");
        assert_eq!(tree(&a), tree(&c), "{e}: flyntr and pedilac differ");
        assert!(
            a.join(".flyntr-manifest.json").exists(),
            "{e}: output manifest"
        );
    }
}

#[test]
fn fragment_manifest_describes_the_script_and_shared_fragments_are_identical() {
    let d = scratch("frag");
    let mut shared: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for e in ["catalog", "inventory"] {
        let out = d.join(e);
        build(FLYNTR, &example(e), &out);
        let m = json(&out.join("fragments.json"));
        let js = fs::read(out.join("app.js")).unwrap();
        assert_eq!(
            m["scriptBytes"].as_u64().unwrap() as usize,
            js.len(),
            "{e}: scriptBytes"
        );
        let mut sum =
            m["generatedConstantsBytes"].as_u64().unwrap() + m["bootBytes"].as_u64().unwrap();
        for f in m["fragments"].as_array().unwrap() {
            let src =
                fs::read_to_string(Path::new(ROOT).join(f["path"].as_str().unwrap())).unwrap();
            assert_eq!(
                f["bytes"].as_u64().unwrap() as usize,
                src.len(),
                "{e}: {} bytes",
                f["name"]
            );
            assert!(
                String::from_utf8_lossy(&js).contains(&src),
                "{e}: {} source appears verbatim",
                f["name"]
            );
            assert!(!f["reason"].as_str().unwrap().is_empty());
            sum += f["bytes"].as_u64().unwrap();
            if f["role"] == "shared" {
                shared
                    .entry(f["name"].as_str().unwrap().to_owned())
                    .or_default()
                    .push(f["sha256"].as_str().unwrap().to_owned());
            }
        }
        assert!(sum <= js.len() as u64, "{e}: parts fit in the script");
    }
    for name in ["collection-core", "measured-core", "measured-runtime"] {
        let v = &shared[name];
        assert_eq!(v.len(), 2, "{name} used by both catalog and inventory");
        assert_eq!(v[0], v[1], "{name}: same bytes in both workloads");
    }
}

fn mutated(tag: &str, edit: impl FnOnce(&mut Value)) -> (PathBuf, PathBuf) {
    let d = scratch(tag);
    let mut app = json(&Path::new(ROOT).join("examples/inventory/app.json"));
    edit(&mut app);
    fs::create_dir_all(d.join("data")).unwrap();
    fs::copy(
        Path::new(ROOT).join("examples/inventory/data/items-200.json"),
        d.join("data/items-200.json"),
    )
    .unwrap();
    fs::write(d.join("app.json"), serde_json::to_vec_pretty(&app).unwrap()).unwrap();
    (d.join("app.json"), d.join("out"))
}

#[test]
fn spec_only_changes_reuse_every_fragment() {
    let base = scratch("base").join("out");
    build(FLYNTR, &example("inventory"), &base);
    let frag = |out: &Path| {
        json(&out.join("fragments.json"))["fragments"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| {
                (
                    f["name"].as_str().unwrap().to_owned(),
                    f["sha256"].as_str().unwrap().to_owned(),
                )
            })
            .collect::<Vec<_>>()
    };
    // 1. A sortable field becomes unsortable.
    let (app, out) = mutated("unsortable", |a| {
        let s = a["collection"]["sortable"].as_array_mut().unwrap();
        s.retain(|x| x != "name");
    });
    build(FLYNTR, app.to_str().unwrap(), &out);
    assert_eq!(frag(&out), frag(&base), "same fragments, constants only");
    let html = fs::read_to_string(out.join("index.html")).unwrap();
    assert!(
        !html.contains(">Nombre</button>"),
        "name header is no longer a sort button"
    );
    assert!(html.contains(">Nombre</th>"));
    // 2. A filter is removed.
    let (app, out) = mutated("nofilter", |a| {
        let s = a["collection"]["filters"].as_array_mut().unwrap();
        s.retain(|x| x != "warehouse");
    });
    build(FLYNTR, app.to_str().unwrap(), &out);
    assert_eq!(frag(&out), frag(&base));
    let html = fs::read_to_string(out.join("index.html")).unwrap();
    assert!(
        !html.contains("id=\"f1\""),
        "warehouse filter control removed"
    );
    assert!(html.contains("id=\"f0\""));
}

/// (mutation of the inventory example, expected code, expected pointer prefix).
#[test]
fn stable_errors_with_field_paths() {
    type Edit = fn(&mut Value);
    let cases: Vec<(&str, Edit, &str, &str)> = vec![
        (
            "unknown-key",
            |a| a["extra"] = Value::from(1),
            "E_PARSE",
            "/extra",
        ),
        (
            "bad-type",
            |a| a["collection"]["fields"][1]["type"] = Value::from("string"),
            "E_PARSE",
            "/collection/fields/1/type",
        ),
        (
            "sort-unknown",
            |a| {
                a["collection"]["sortable"]
                    .as_array_mut()
                    .unwrap()
                    .push(Value::from("nope"))
            },
            "E_REF",
            "/collection/sortable/6",
        ),
        (
            "sub-no-atmost",
            |a| {
                for f in a["collection"]["fields"].as_array_mut().unwrap() {
                    f.as_object_mut().unwrap().remove("atMost");
                }
            },
            "E_RANGE",
            "/collection/derived/0/of/1",
        ),
        (
            "aggregate-overflow",
            |a| a["collection"]["maxRecords"] = Value::from(1_000_000_000u64),
            "E_RANGE",
            "/collection/derived/1",
        ),
        (
            "measured-requirement",
            |a| a["requirements"] = serde_json::json!({"allItemsInHtml": true, "nativeFind": false, "completeListInAccessibilityTree": false}),
            "E_REQUIREMENT",
            "/collection/renderer",
        ),
        (
            "absolute-data",
            |a| a["data"]["file"] = Value::from("/etc/passwd"),
            "E_RANGE",
            "/data/file",
        ),
        (
            "absolute-endpoint",
            |a| {
                a["data"]["kind"] = Value::from("api");
                a["data"]["endpoint"] = Value::from("https://example.com/v1");
            },
            "E_RANGE",
            "/data/endpoint",
        ),
        (
            "filter-not-enum",
            |a| {
                a["collection"]["filters"]
                    .as_array_mut()
                    .unwrap()
                    .push(Value::from("sku"))
            },
            "E_RANGE",
            "/collection/filters/2",
        ),
        (
            "edit-derived",
            |a| a["view"]["edit"] = serde_json::json!(["available"]),
            "E_RANGE",
            "/view/edit/0",
        ),
        (
            "bad-kind",
            |a| a["kind"] = Value::from("game"),
            "E_RANGE",
            "/kind",
        ),
    ];
    for (tag, edit, code, ptr) in cases {
        let (app, _) = mutated(tag, edit);
        let o = run(FLYNTR, &["check", app.to_str().unwrap()]);
        let err = String::from_utf8_lossy(&o.stderr);
        assert_eq!(o.status.code(), Some(2), "{tag}: {err}");
        assert!(
            err.lines().any(|l| l.starts_with(code) && l.contains(ptr)),
            "{tag}: want {code} at {ptr}, got {err}"
        );
        assert!(
            !err.contains(ROOT),
            "{tag}: no absolute paths in diagnostics: {err}"
        );
    }
    // Record-level errors point into the data file.
    let data_cases: Vec<(&str, fn(&mut Value), &str, &str)> = vec![
        (
            "dup-key",
            |d| d["items"][3]["id"] = d["items"][2]["id"].clone(),
            "E_DUP",
            "/items/3/id",
        ),
        (
            "out-of-bounds",
            |d| d["items"][3]["onHand"] = Value::from(100_001),
            "E_RANGE",
            "/items/3/onHand",
        ),
        (
            "reserved-over",
            |d| {
                d["items"][4]["reserved"] =
                    Value::from(d["items"][4]["onHand"].as_u64().unwrap() + 1)
            },
            "E_RANGE",
            "/items/4/reserved",
        ),
        (
            "unknown-enum",
            |d| d["items"][5]["category"] = Value::from("catZZ"),
            "E_RANGE",
            "/items/5/category",
        ),
        (
            "missing-field",
            |d| {
                d["items"][6].as_object_mut().unwrap().remove("sku");
            },
            "E_PARSE",
            "/items/6/sku",
        ),
    ];
    for (tag, edit, code, ptr) in data_cases {
        let (app, _) = mutated(tag, |_| {});
        let p = app.parent().unwrap().join("data/items-200.json");
        let mut d = json(&p);
        edit(&mut d);
        fs::write(&p, serde_json::to_vec(&d).unwrap()).unwrap();
        let o = run(FLYNTR, &["check", app.to_str().unwrap()]);
        let err = String::from_utf8_lossy(&o.stderr);
        assert_eq!(o.status.code(), Some(2), "{tag}: {err}");
        assert!(
            err.lines()
                .any(|l| l.starts_with(code) && l.contains("items-200.json") && l.contains(ptr)),
            "{tag}: want {code} at {ptr}, got {err}"
        );
    }
    // A flood of record errors is capped.
    let (app, _) = mutated("flood", |_| {});
    let p = app.parent().unwrap().join("data/items-200.json");
    let mut d = json(&p);
    for it in d["items"].as_array_mut().unwrap() {
        it["extra"] = Value::from(1);
    }
    fs::write(&p, serde_json::to_vec(&d).unwrap()).unwrap();
    let o = run(FLYNTR, &["check", app.to_str().unwrap()]);
    let err = String::from_utf8_lossy(&o.stderr);
    assert_eq!(
        err.lines().count(),
        51,
        "50 diagnostics plus a summary: {err}"
    );
    assert!(
        err.lines()
            .last()
            .unwrap()
            .contains("stopped after 50 problems at record 50 of 200"),
        "{err}"
    );
    // --profile is a v2 concept.
    let o = run(
        FLYNTR,
        &[
            "check",
            &example("inventory"),
            "--profile",
            "tests/profiles/desktop.json",
        ],
    );
    assert_eq!(o.status.code(), Some(2));
}

#[test]
fn stale_outputs_are_removed_and_foreign_files_kept() {
    let d = scratch("stale");
    let out = d.join("site");
    build(FLYNTR, "examples/documentation/app-search.json", &out);
    assert!(out.join("search.js").exists() && out.join("search-index.json").exists());
    fs::write(out.join("notes.txt"), "mine").unwrap();
    build(FLYNTR, &example("documentation"), &out);
    assert!(
        !out.join("search.js").exists(),
        "search.js was ours and is now stale"
    );
    assert!(!out.join("search-index.json").exists());
    assert_eq!(
        fs::read_to_string(out.join("notes.txt")).unwrap(),
        "mine",
        "files we never wrote are kept"
    );
    // Zero-script default build.
    let t = tree(&out);
    assert!(
        t.keys().all(|k| !k.ends_with(".js")),
        "no script files: {:?}",
        t.keys().collect::<Vec<_>>()
    );
    for (k, v) in &t {
        if k.ends_with(".html") {
            assert!(
                !String::from_utf8_lossy(v).contains("<script"),
                "{k} has a script tag"
            );
        }
    }
    // An output that would overwrite an input is refused, and nothing is written.
    let (app, _) = mutated("overwrite", |a| {
        a["data"]["file"] = Value::from("index.html")
    });
    let dir = app.parent().unwrap();
    fs::copy(dir.join("data/items-200.json"), dir.join("index.html")).unwrap();
    let before = tree(dir);
    let o = run(
        FLYNTR,
        &[
            "build",
            app.to_str().unwrap(),
            "--out",
            dir.to_str().unwrap(),
        ],
    );
    assert_eq!(
        o.status.code(),
        Some(2),
        "{}",
        String::from_utf8_lossy(&o.stderr)
    );
    assert_eq!(tree(dir), before, "refused build wrote nothing");
}

#[test]
fn legacy_inputs_still_take_the_old_path() {
    // A v2 app is untouched by the v3 reader: same IR as the committed golden.
    let o = run(FLYNTR, &["ir", "fixtures/v2/app.json"]);
    assert!(o.status.success());
    // v2 goldens are asserted byte-for-byte by tests/v2.rs; this checks only the routing.
    let v: Value = serde_json::from_slice(&o.stdout).unwrap();
    assert_ne!(v.get("irVersion").and_then(Value::as_u64), Some(3));
}
