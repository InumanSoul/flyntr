//! M4 selector: `auto` resolved from an explicit local profile.
#![allow(clippy::needless_pass_by_value)]
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};

const ROOT: &str = env!("CARGO_MANIFEST_DIR");
const BIN: &str = env!("CARGO_BIN_EXE_pedilac");
static SEQ: AtomicUsize = AtomicUsize::new(0);
const LAYOUT: &str = "v2-list-80px-overscan4-ci-calc";

fn scratch(tag: &str) -> PathBuf {
    let n = SEQ.fetch_add(1, Ordering::SeqCst);
    let d = Path::new(ROOT)
        .join("target/test-scratch")
        .join(format!("sel-{tag}-{}-{n}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    d
}

/// Phase 1 formula (same as fixtures/gen-scale.mjs).
fn menu(n: usize) -> Value {
    let names = ["Lomito árabe", "Jugo de piña", "Sopa paraguaya"];
    json!({
        "categories": (0..20).map(|i| json!({"id": format!("c{i}"), "label": format!("Categoría {i}")})).collect::<Vec<_>>(),
        "products": (0..n).map(|i| json!({"id": format!("p{i}"), "name": format!("{} {i}", names[i % 3]),
            "category": format!("c{}", i % 20), "price": 8000 + i * 100, "available": i % 11 != 0})).collect::<Vec<_>>(),
    })
}

fn app(reqs: [bool; 3], budgets: Value) -> Value {
    json!({
        "version": 2, "title": "Pedila", "lang": "es-PY", "currency": "PYG",
        "source": {"kind": "snapshot", "file": "menu.json"},
        "view": {"kind": "catalogue", "features": {"search": true, "categories": true, "cart": true, "availability": true}, "maxPerItem": 9},
        "rendering": {"strategy": "auto",
            "requirements": {"allItemsInHtml": reqs[0], "nativeFind": reqs[1], "completeListInAccessibilityTree": reqs[2]},
            "budgets": budgets}
    })
}

fn profile(layout: &str, bands: &Value) -> Value {
    json!({
        "profileVersion": 1, "name": "test-desktop", "layoutRevision": layout,
        "environment": {"browser": "Chromium 158 headless", "viewport": "1280x900", "device": "test"},
        "features": {"search": true, "categories": true, "cart": true, "availability": true},
        "bands": bands
    })
}

fn band() -> Value {
    json!([{"minProducts": 1000, "maxProducts": 10000, "prefer": ["windowed"], "evidence": "test"}])
}

fn project(tag: &str, app: &Value, n: usize, prof: Option<&Value>) -> PathBuf {
    let d = scratch(tag);
    fs::write(d.join("app.json"), app.to_string()).unwrap();
    fs::write(d.join("menu.json"), menu(n).to_string()).unwrap();
    if let Some(p) = prof {
        fs::write(d.join("profile.json"), p.to_string()).unwrap();
    }
    d
}

fn run(args: &[&str], cwd: &Path) -> Output {
    Command::new(BIN)
        .args(args)
        .current_dir(cwd)
        .output()
        .unwrap()
}

fn explain(d: &Path, with_profile: bool) -> Value {
    let mut args = vec!["explain", "app.json"];
    if with_profile {
        args.extend(["--profile", "profile.json"]);
    }
    let o = run(&args, d);
    assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    serde_json::from_slice(&o.stdout).unwrap()
}

fn failure(d: &Path, with_profile: bool) -> String {
    let mut args = vec!["check", "app.json"];
    if with_profile {
        args.extend(["--profile", "profile.json"]);
    }
    let o = run(&args, d);
    assert_eq!(o.status.code(), Some(2));
    String::from_utf8_lossy(&o.stderr).into_owned()
}

const OPEN: [bool; 3] = [false, false, false];

#[test]
fn no_profile_means_full_when_feasible() {
    let d = project("noprof", &app(OPEN, json!({})), 2000, None);
    let ex = explain(&d, false);
    assert_eq!(ex["selected"], "full");
    assert_eq!(ex["selection"]["profile"], Value::Null);
    assert_eq!(ex["selection"]["reason"], "no profile: default full");
}

#[test]
fn validated_band_selects_windowed_and_pins_profile_hash() {
    let p = profile(LAYOUT, &band());
    let d = project("band", &app(OPEN, json!({})), 2000, Some(&p));
    let ex = explain(&d, true);
    assert_eq!(ex["selected"], "windowed");
    let sel = &ex["selection"];
    assert_eq!(sel["band"]["prefer"], json!(["windowed"]));
    assert_eq!(sel["profile"]["sha256"].as_str().unwrap().len(), 64);
    assert_eq!(sel["profile"]["layoutRevision"], LAYOUT);
    let packed = sel["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["strategy"] == "packed")
        .unwrap();
    assert_eq!(packed["status"], "rejected");
    // the same inputs always give the same hash and output
    assert_eq!(explain(&d, true), ex);
    // build writes the windowed runtime
    let o = run(
        &[
            "build",
            "app.json",
            "--out",
            "dist",
            "--profile",
            "profile.json",
        ],
        &d,
    );
    assert!(o.status.success());
    assert!(
        fs::read_to_string(d.join("dist/index.html"))
            .unwrap()
            .contains("type=\"application/json\"")
    );
}

#[test]
fn outside_band_or_other_features_falls_back_to_full() {
    let p = profile(LAYOUT, &band());
    let small = project("small", &app(OPEN, json!({})), 200, Some(&p));
    let ex = explain(&small, true);
    assert_eq!(ex["selected"], "full");
    assert!(
        ex["selection"]["reason"]
            .as_str()
            .unwrap()
            .contains("outside every validated band")
    );
    let mut a = app(OPEN, json!({}));
    a["view"]["features"]["cart"] = json!(false);
    a["view"].as_object_mut().unwrap().remove("maxPerItem");
    let other = project("features", &a, 2000, Some(&p));
    let ex = explain(&other, true);
    assert_eq!(ex["selected"], "full");
    assert!(
        ex["selection"]["reason"]
            .as_str()
            .unwrap()
            .contains("different feature set")
    );
}

#[test]
fn document_requirements_eliminate_windowed_before_the_band() {
    let p = profile(LAYOUT, &band());
    let d = project(
        "reqs",
        &app([true, false, false], json!({})),
        2000,
        Some(&p),
    );
    let ex = explain(&d, true);
    assert_eq!(ex["selected"], "full");
    let w = ex["selection"]["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["strategy"] == "windowed")
        .unwrap()
        .clone();
    assert_eq!(w["status"], "rejected");
    assert_eq!(w["reasons"], json!(["allItemsInHtml required"]));
}

#[test]
fn brief_conflict_example_fails_with_every_rejection() {
    let p = profile(LAYOUT, &band());
    let d = project(
        "conflict",
        &app([true, false, false], json!({"maxMountedElements": 500})),
        10000,
        Some(&p),
    );
    let e = failure(&d, true);
    assert!(e.starts_with("E_BUDGET_CONFLICT"), "{e}");
    for want in [
        "full: maxMountedElements",
        "deferred: maxMountedElements",
        "windowed: allItemsInHtml required",
        "packed: retired",
        "raise maxMountedElements",
        "review allItemsInHtml with the product owner",
    ] {
        assert!(e.contains(want), "missing {want:?} in {e}");
    }
    // prior output is preserved on failure
    fs::create_dir_all(d.join("dist")).unwrap();
    fs::write(d.join("dist/index.html"), "old").unwrap();
    let o = run(
        &[
            "build",
            "app.json",
            "--out",
            "dist",
            "--profile",
            "profile.json",
        ],
        &d,
    );
    assert_eq!(o.status.code(), Some(2));
    assert_eq!(
        fs::read_to_string(d.join("dist/index.html")).unwrap(),
        "old"
    );
}

#[test]
fn no_profile_and_full_infeasible_is_a_diagnostic_never_a_silent_switch() {
    let d = project(
        "nofull",
        &app(OPEN, json!({"maxMountedElements": 500})),
        2000,
        None,
    );
    let e = failure(&d, false);
    assert!(e.starts_with("E_BUDGET_CONFLICT"), "{e}");
    assert!(e.contains("windowed is feasible but not validated"), "{e}");
}

#[test]
fn zero_byte_js_cap_rejects_every_scripted_candidate() {
    let p = profile(LAYOUT, &band());
    let d = project(
        "zerojs",
        &app(OPEN, json!({"maxJsGzipBytes": 0})),
        2000,
        Some(&p),
    );
    let e = failure(&d, true);
    assert!(
        e.contains("full: maxJsGzipBytes") && e.contains("windowed: maxJsGzipBytes"),
        "{e}"
    );
    assert!(e.contains("raise maxJsGzipBytes"), "{e}");
}

#[test]
fn js_cap_exact_limit_passes_and_one_byte_under_fails() {
    let p = profile(LAYOUT, &band());
    let d = project("exact", &app(OPEN, json!({})), 2000, Some(&p));
    let ex = explain(&d, true);
    let js = ex["facts"]["js"]["gzip"].as_u64().unwrap();
    let d2 = project(
        "exact2",
        &app(OPEN, json!({"maxJsGzipBytes": js})),
        2000,
        Some(&p),
    );
    assert_eq!(explain(&d2, true)["selected"], "windowed");
    let d3 = project(
        "exact3",
        &app(OPEN, json!({"maxJsGzipBytes": js - 1})),
        2000,
        Some(&p),
    );
    let ex3 = explain(&d3, true);
    // windowed no longer fits; full (smaller JS) is the documented fallback
    assert_eq!(ex3["selected"], "full");
    assert!(
        ex3["selection"]["reason"]
            .as_str()
            .unwrap()
            .contains("is feasible here: default full"),
        "{}",
        ex3["selection"]["reason"]
    );
}

#[test]
fn stale_unknown_and_malformed_profiles_are_rejected() {
    let a = app(OPEN, json!({}));
    let stale = project(
        "stale",
        &a,
        2000,
        Some(&profile("v2-list-80px-overscan4", &band())),
    );
    let e = failure(&stale, true);
    assert!(
        e.starts_with("E_PROFILE") && e.contains("stale profile"),
        "{e}"
    );
    let unknown_strategy = project(
        "unk",
        &a,
        2000,
        Some(&profile(
            LAYOUT,
            &json!([{"minProducts": 1000, "maxProducts": 10000, "prefer": ["packed"], "evidence": "x"}]),
        )),
    );
    assert!(failure(&unknown_strategy, true).starts_with("E_PROFILE"));
    let mut p = profile(LAYOUT, &band());
    p["gpu"] = json!(true);
    let unknown_cap = project("cap", &a, 2000, Some(&p));
    assert!(failure(&unknown_cap, true).starts_with("E_PROFILE"));
    let overlap = project(
        "overlap",
        &a,
        2000,
        Some(&profile(
            LAYOUT,
            &json!([
        {"minProducts": 1000, "maxProducts": 5000, "prefer": ["windowed"], "evidence": "x"},
        {"minProducts": 5000, "maxProducts": 10000, "prefer": ["windowed"], "evidence": "x"}]),
        )),
    );
    assert!(failure(&overlap, true).contains("bands overlap"));
    let missing = project("missing", &a, 2000, None);
    let o = run(&["check", "app.json", "--profile", "nope.json"], &missing);
    assert_eq!(o.status.code(), Some(1));
}

#[test]
fn explicit_strategy_ignores_profile_and_still_fails_requirements() {
    let p = profile(LAYOUT, &band());
    let mut a = app([true, true, true], json!({}));
    a["rendering"]["strategy"] = json!("windowed");
    let d = project("explicit", &a, 2000, Some(&p));
    let e = failure(&d, true);
    assert!(e.starts_with("E_REQUIREMENT"), "{e}");
}

#[test]
fn band_preference_falls_through_to_deferred_under_document_requirements() {
    let p = profile(
        LAYOUT,
        &json!([{"minProducts": 1000, "maxProducts": 5000, "prefer": ["windowed", "deferred"], "evidence": "test"}]),
    );
    let d = project(
        "prefer",
        &app([true, true, true], json!({})),
        2000,
        Some(&p),
    );
    let ex = explain(&d, true);
    assert_eq!(ex["selected"], "deferred");
    let open = project("prefer-open", &app(OPEN, json!({})), 2000, Some(&p));
    assert_eq!(explain(&open, true)["selected"], "windowed");
    let empty = project(
        "prefer-empty",
        &app(OPEN, json!({})),
        2000,
        Some(&profile(
            LAYOUT,
            &json!([{"minProducts": 1, "maxProducts": 2, "prefer": [], "evidence": "x"}]),
        )),
    );
    assert!(failure(&empty, true).starts_with("E_PROFILE"));
}
