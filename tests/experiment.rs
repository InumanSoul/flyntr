//! `pedilac experiment` (Phase 3, benchmark-only): end-to-end CLI checks.
//! The subcommand sits outside the v2 contract; these tests pin that it is
//! deterministic, that the default presentation reproduces `pedilac build`
//! byte for byte, and that invalid specs are rejected.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};

const ROOT: &str = env!("CARGO_MANIFEST_DIR");
const BIN: &str = env!("CARGO_BIN_EXE_pedilac");
static SEQ: AtomicUsize = AtomicUsize::new(0);

fn project(tag: &str, strategy: &str, spec: &Value) -> PathBuf {
    let n = SEQ.fetch_add(1, Ordering::SeqCst);
    let d = Path::new(ROOT)
        .join("target/test-scratch")
        .join(format!("exp-{tag}-{}-{n}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    let app = json!({
        "version": 2, "title": "Pedila · Cocina del barrio", "lang": "es-PY", "currency": "PYG",
        "source": {"kind": "snapshot", "file": "menu.json"},
        "view": {"kind": "catalogue", "features": {"search": true, "categories": true, "cart": true, "availability": true}, "maxPerItem": 9},
        "rendering": {"strategy": strategy, "requirements": {"allItemsInHtml": false, "nativeFind": false, "completeListInAccessibilityTree": false}, "budgets": {}}
    });
    fs::write(d.join("app.json"), app.to_string()).unwrap();
    fs::copy(
        Path::new(ROOT).join("fixtures/scale/200/menu.json"),
        d.join("menu.json"),
    )
    .unwrap();
    fs::write(d.join("spec.json"), spec.to_string()).unwrap();
    d
}

fn run(args: &[&str], cwd: &Path) -> Output {
    Command::new(BIN)
        .args(args)
        .current_dir(cwd)
        .output()
        .unwrap()
}

fn spec(renderer: &str) -> Value {
    json!({"experimentVersion": 1, "app": "app.json", "card": "grid", "scrollRoot": "inner",
           "section": true, "containment": "none", "renderer": renderer})
}

fn files(dir: &Path) -> Vec<(String, Vec<u8>)> {
    let mut v: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap())
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .map(|e| {
            (
                e.file_name().to_string_lossy().into_owned(),
                fs::read(e.path()).unwrap(),
            )
        })
        .collect();
    v.sort();
    v
}

#[test]
fn measured_build_is_deterministic_and_reports_a_record() {
    let d = project("measured", "windowed", &spec("measured"));
    let a = run(&["experiment", "spec.json", "--out", "a"], &d);
    assert!(a.status.success(), "{}", String::from_utf8_lossy(&a.stderr));
    let b = run(&["experiment", "spec.json", "--out", "b"], &d);
    assert!(b.status.success());
    let rec: Value = serde_json::from_slice(&a.stdout).unwrap();
    assert_eq!(rec["experimentRevision"], "v3-exp-1");
    assert_eq!(rec["spec"]["renderer"], "measured");
    assert_eq!(
        files(&d.join("a")),
        files(&d.join("b")),
        "same spec, same bytes"
    );
    let js = fs::read_to_string(d.join("a/app.js")).unwrap();
    assert!(js.contains("ResizeObserver"), "measured runtime embedded");
    // The hook code ships but is gated off unless the spec asks for it.
    assert!(
        js.contains("HOOKS = false"),
        "debug hooks are off unless requested"
    );
}

#[test]
fn default_presentation_matches_pedilac_build() {
    for (strategy, renderer) in [("full", "full"), ("windowed", "fixed")] {
        let d = project("identity", strategy, &spec(renderer));
        assert!(
            run(&["experiment", "spec.json", "--out", "e"], &d)
                .status
                .success()
        );
        assert!(
            run(&["build", "app.json", "--out", "b"], &d)
                .status
                .success()
        );
        assert_eq!(
            files(&d.join("e")),
            files(&d.join("b")),
            "{renderer}: v2 presentation must reproduce pedilac build"
        );
    }
}

#[test]
fn rejects_unknown_keys_and_mismatched_renderers() {
    let mut bad = spec("measured");
    bad["colour"] = json!("red");
    let d = project("unknown", "windowed", &bad);
    let o = run(&["experiment", "spec.json", "--out", "x"], &d);
    assert!(!o.status.success());
    assert!(String::from_utf8_lossy(&o.stderr).contains("E_EXPERIMENT"));
    assert!(!d.join("x").exists(), "nothing written on rejection");

    let d = project("mismatch", "full", &spec("measured"));
    assert!(
        !run(&["experiment", "spec.json", "--out", "x"], &d)
            .status
            .success()
    );
}

#[test]
fn experiment_refuses_a_profile() {
    let d = project("profile", "windowed", &spec("measured"));
    let o = run(
        &[
            "experiment",
            "spec.json",
            "--out",
            "x",
            "--profile",
            "p.json",
        ],
        &d,
    );
    assert!(!o.status.success());
}
