//! Contract v2 (M1): feature pruning across all 16 flag combinations,
//! validation, budgets, requirements, explain, manifests.
#![allow(clippy::many_single_char_names, clippy::fn_params_excessive_bools)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};

const ROOT: &str = env!("CARGO_MANIFEST_DIR");
const BIN: &str = env!("CARGO_BIN_EXE_pedilac");
static SEQ: AtomicUsize = AtomicUsize::new(0);

fn scratch(tag: &str) -> PathBuf {
    let n = SEQ.fetch_add(1, Ordering::SeqCst);
    let dir = Path::new(ROOT)
        .join("target/test-scratch")
        .join(format!("v2-{tag}-{}-{n}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn read(p: &str) -> Value {
    serde_json::from_str(&fs::read_to_string(Path::new(ROOT).join(p)).unwrap()).unwrap()
}

fn app() -> Value {
    read("fixtures/v2/app.json")
}
fn menu() -> Value {
    read("menu.json")
}

fn with_features(s: bool, c: bool, cart: bool, a: bool) -> Value {
    let mut v = app();
    v["view"]["features"] = json!({"search": s, "categories": c, "cart": cart, "availability": a});
    if cart {
        v["view"]["maxPerItem"] = json!(9);
    } else {
        v["view"].as_object_mut().unwrap().remove("maxPerItem");
    }
    v
}

fn project(tag: &str, app: &Value, menu: &Value) -> PathBuf {
    let d = scratch(tag);
    fs::write(
        d.join("app.json"),
        serde_json::to_string_pretty(app).unwrap(),
    )
    .unwrap();
    fs::write(
        d.join("menu.json"),
        serde_json::to_string_pretty(menu).unwrap(),
    )
    .unwrap();
    d
}

fn run(args: &[&str], cwd: &Path) -> Output {
    Command::new(BIN)
        .args(args)
        .current_dir(cwd)
        .output()
        .unwrap()
}

fn err(o: &Output) -> String {
    String::from_utf8_lossy(&o.stderr).into_owned()
}

fn ok_json(args: &[&str], cwd: &Path) -> Value {
    let o = run(args, cwd);
    assert!(o.status.success(), "{args:?}: {}", err(&o));
    serde_json::from_slice(&o.stdout).unwrap()
}

fn expect(tag: &str, app: &Value, menu: &Value, code: &str, ptr: &str) -> String {
    let d = project(tag, app, menu);
    let o = run(&["check", "app.json"], &d);
    let e = err(&o);
    assert_eq!(o.status.code(), Some(2), "{tag}: {e}");
    assert!(
        e.lines().any(|l| l.starts_with(code) && l.contains(ptr)),
        "{tag}: want {code} {ptr}, got {e}"
    );
    e
}

/// Independent expectation table (written from the brief, not the compiler).
struct Expect {
    slots: Vec<&'static str>,
    events: Vec<[&'static str; 3]>,
    fragments: Vec<&'static str>,
    styles: Vec<&'static str>,
    outputs: Vec<&'static str>,
}

fn expected(s: bool, c: bool, cart: bool) -> Expect {
    let mut e = Expect {
        slots: vec![],
        events: vec![],
        fragments: vec![],
        styles: vec!["base"],
        outputs: vec!["index.html", "app.css"],
    };
    if s {
        e.slots.push("query");
        e.events.push(["q", "input", "filter"]);
        e.fragments.extend(["normalize", "filterByName"]);
        e.styles.push("search");
    }
    if c {
        e.slots.push("group");
        e.events.push(["group", "change", "filter"]);
        e.fragments.push("filterByGroup");
        e.styles.push("categories");
    }
    if cart {
        e.slots.extend(["qty", "count", "total"]);
        e.events.push(["rows", "click", "adjust"]);
        e.fragments.extend(["adjust", "formatMoney"]);
        e.styles.push("cart");
    }
    if s || c || cart {
        e.outputs.push("app.js");
    }
    e
}

fn names(v: &Value, idx: usize) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| {
            if x.is_array() {
                x[idx].as_str().unwrap().to_owned()
            } else {
                x.as_str().unwrap().to_owned()
            }
        })
        .collect()
}

#[test]
fn all_sixteen_combinations_prune_exactly() {
    let mut js_sizes = Vec::new();
    for bits in 0u8..16 {
        let (s, c, cart, a) = (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0, bits & 8 != 0);
        let tag = format!("combo{bits}");
        let mut spec = with_features(s, c, cart, a);
        if !(s || c || cart) {
            spec["rendering"]["budgets"]["maxJsGzipBytes"] = json!(0);
        }
        let d = project(&tag, &spec, &menu());
        let ir = ok_json(&["ir", "app.json"], &d);
        let want = expected(s, c, cart);
        assert_eq!(names(&ir["slots"], 0), want.slots, "{tag} slots");
        let events: Vec<[String; 3]> = ir["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| [0, 1, 2].map(|i| e[i].as_str().unwrap().to_owned()))
            .collect();
        assert_eq!(
            events,
            want.events
                .iter()
                .map(|e| e.map(str::to_owned))
                .collect::<Vec<_>>(),
            "{tag} events"
        );
        assert_eq!(
            names(&ir["fragments"], 0),
            want.fragments,
            "{tag} fragments"
        );
        assert_eq!(names(&ir["styles"], 0), want.styles, "{tag} styles");
        assert_eq!(names(&ir["outputs"], 0), want.outputs, "{tag} outputs");
        assert_eq!(ir["options"].is_null(), !c, "{tag} options");
        assert_eq!(ir.get("limit").is_some(), cart, "{tag} limit");
        let sop = &ir["rows"][1];
        assert_eq!(sop.get("group").is_some(), c, "{tag} row group");
        assert_eq!(sop.get("unit").is_some(), cart, "{tag} row unit");
        assert_eq!(sop["soldOut"] == json!(true), a, "{tag} soldOut");

        // Effects: exactly the handlers that exist.
        let eff = ir["effects"].as_object().unwrap();
        let mut handlers: Vec<&str> = eff.keys().map(String::as_str).collect();
        handlers.sort_unstable();
        let mut want_h = vec![];
        if cart {
            want_h.push("adjust");
        }
        if s || c {
            want_h.push("filter");
        }
        assert_eq!(handlers, want_h, "{tag} effects");

        // Build and inspect emitted files.
        let o = run(&["build", "app.json", "--out", "dist"], &d);
        assert!(o.status.success(), "{tag}: {}", err(&o));
        let html = fs::read_to_string(d.join("dist/index.html")).unwrap();
        let has_js = d.join("dist/app.js").exists();
        assert_eq!(has_js, s || c || cart, "{tag} app.js presence");
        assert_eq!(html.contains("<script"), has_js, "{tag} script tag");
        assert!(!html.contains(" on"), "{tag}: no inline handlers");
        assert_eq!(html.contains("id=\"q\""), s, "{tag} search control");
        assert_eq!(html.contains("id=\"group\""), c, "{tag} select");
        assert_eq!(html.contains("data-group="), c, "{tag} data-group");
        assert_eq!(html.contains("data-unit="), cart, "{tag} data-unit");
        assert_eq!(html.contains("id=\"summary\""), cart, "{tag} summary");
        assert_eq!(html.contains("<button"), cart, "{tag} buttons");
        assert_eq!(html.contains("Agotado"), a, "{tag} sold-out label");
        assert_eq!(html.contains("id=\"empty\""), s || c, "{tag} empty status");
        // Unavailable sop never gets purchase controls.
        let sop_line = html.lines().find(|l| l.contains("Sopa paraguaya")).unwrap();
        assert!(!sop_line.contains("button"), "{tag}: sop purchasable");
        let css = fs::read_to_string(d.join("dist/app.css")).unwrap();
        assert_eq!(css.contains("button{"), cart, "{tag} cart css");
        assert_eq!(css.contains("input"), s, "{tag} search css");
        assert_eq!(css.contains("select"), c, "{tag} select css");
        assert_eq!(css.contains("label{"), s || c, "{tag} label css");
        if has_js {
            let js = fs::read_to_string(d.join("dist/app.js")).unwrap();
            assert_eq!(
                js.matches("addEventListener").count(),
                want.events.len(),
                "{tag} listeners"
            );
            assert_eq!(js.contains("const norm"), s, "{tag} normalize");
            assert_eq!(js.contains("function adjust"), cart, "{tag} adjust");
            assert_eq!(js.contains("money"), cart, "{tag} money");
            assert!(
                !js.contains("Lomito") && !js.contains("Comidas"),
                "{tag} no menu text in JS"
            );
            js_sizes.push((bits, js.len()));
        }
        // Explain is consistent with emitted bytes.
        let ex = ok_json(&["explain", "app.json"], &d);
        let js_gz = ex["facts"]["js"]["gzip"].as_u64().unwrap();
        assert_eq!(js_gz == 0, !has_js, "{tag} js gzip fact");
        assert_eq!(ex["selected"], "full");
        // Removed + kept partition the catalogue.
        let k = ex["kept"].as_array().unwrap().len();
        let r = ex["removed"].as_array().unwrap().len();
        assert_eq!(k + r, 38, "{tag} catalogue partition");
    }
    // The all-features script is the largest.
    let max = js_sizes.iter().max_by_key(|x| x.1).unwrap();
    assert_eq!(max.0 & 7, 7, "largest script has search+categories+cart");
}

#[test]
fn search_only_projection_matches_brief_example() {
    let d = project(
        "search-only",
        &with_features(true, false, false, false),
        &menu(),
    );
    let ir = ok_json(&["ir", "app.json"], &d);
    assert_eq!(ir["irVersion"], 2);
    assert_eq!(ir["strategy"], "full");
    assert_eq!(ir["slots"], json!([["query", "string", ""]]));
    assert_eq!(ir["events"], json!([["q", "input", "filter"]]));
    assert_eq!(
        ir["effects"],
        json!({"filter": ["row.hidden", "empty.hidden"]})
    );
    assert_eq!(ir["fragments"], json!(["normalize", "filterByName"]));
    assert_eq!(ir["styles"], json!(["base", "search"]));
    assert_eq!(ir["outputs"], json!(["index.html", "app.css", "app.js"]));
}

#[test]
fn all_features_ir_matches_golden() {
    let d = project("golden", &app(), &menu());
    let ir = ok_json(&["ir", "app.json"], &d);
    let golden = read("tests/golden/v2-all-features.ir.json");
    assert_eq!(ir, golden);
}

#[test]
fn static_build_has_no_script_and_zero_js_budget_passes() {
    let mut spec = with_features(false, false, false, false);
    spec["rendering"]["budgets"] = json!({"maxJsGzipBytes": 0});
    let d = project("static", &spec, &menu());
    let o = run(&["build", "app.json", "--out", "dist"], &d);
    assert!(o.status.success(), "{}", err(&o));
    let html = fs::read_to_string(d.join("dist/index.html")).unwrap();
    assert!(!html.contains("<script") && !d.join("dist/app.js").exists());
    assert!(
        !html.contains("id=\"empty\""),
        "non-empty static source has no empty state"
    );
    // Empty source always renders Sin resultados, visible.
    let d = project(
        "static-empty",
        &spec,
        &json!({"categories": [], "products": []}),
    );
    assert!(
        run(&["build", "app.json", "--out", "dist"], &d)
            .status
            .success()
    );
    let html = fs::read_to_string(d.join("dist/index.html")).unwrap();
    assert!(html.contains("<p id=\"empty\" role=\"status\">Sin resultados</p>"));
}

#[test]
fn zero_js_budget_rejects_scripted_features() {
    let mut spec = with_features(true, false, false, false);
    spec["rendering"]["budgets"] = json!({"maxJsGzipBytes": 0});
    expect("zero-js", &spec, &menu(), "E_BUDGET", "/rendering/budgets");
}

#[test]
fn budgets_exact_limit_passes_and_one_over_fails() {
    let d = project("exact", &app(), &menu());
    let ex = ok_json(&["explain", "app.json"], &d);
    let js = ex["facts"]["js"]["gzip"].as_u64().unwrap();
    let el = ex["facts"]["initialDocumentElements"].as_u64().unwrap();
    for (js_lim, el_lim, ok) in [(js, el, true), (js - 1, el, false), (js, el - 1, false)] {
        let mut spec = app();
        spec["rendering"]["budgets"] =
            json!({"maxJsGzipBytes": js_lim, "maxMountedElements": el_lim});
        let d = project("exact-lim", &spec, &menu());
        let o = run(&["check", "app.json"], &d);
        assert_eq!(o.status.success(), ok, "{js_lim}/{el_lim}: {}", err(&o));
        if !ok {
            assert!(
                err(&o).starts_with("E_BUDGET app.json /rendering/budgets"),
                "{}",
                err(&o)
            );
        }
    }
    // Budgets are optional.
    let mut spec = app();
    spec["rendering"].as_object_mut().unwrap().remove("budgets");
    let d = project("no-budgets", &spec, &menu());
    let ex = ok_json(&["explain", "app.json"], &d);
    assert!(
        ex["budgets"]
            .as_array()
            .unwrap()
            .iter()
            .all(|b| b["status"] == "unchecked")
    );
}

#[test]
fn rebuild_full_to_static_removes_only_stale_compiler_outputs() {
    let d = project("rebuild", &app(), &menu());
    assert!(
        run(&["build", "app.json", "--out", "dist"], &d)
            .status
            .success()
    );
    assert!(d.join("dist/app.js").exists());
    fs::write(d.join("dist/notes.txt"), "mine").unwrap();
    fs::write(d.join("dist/other.js"), "mine").unwrap();
    let mut spec = with_features(false, false, false, false);
    spec["rendering"]["budgets"] = json!({"maxJsGzipBytes": 0});
    fs::write(d.join("app.json"), serde_json::to_string(&spec).unwrap()).unwrap();
    let o = run(&["build", "app.json", "--out", "dist"], &d);
    assert!(o.status.success(), "{}", err(&o));
    assert!(!d.join("dist/app.js").exists(), "stale app.js removed");
    assert_eq!(
        fs::read_to_string(d.join("dist/notes.txt")).unwrap(),
        "mine"
    );
    assert_eq!(fs::read_to_string(d.join("dist/other.js")).unwrap(), "mine");
    let m: Value =
        serde_json::from_str(&fs::read_to_string(d.join("dist/.pedilac-manifest.json")).unwrap())
            .unwrap();
    assert_eq!(m["outputs"], json!(["index.html", "app.css"]));

    // Failed validation leaves the last good output untouched.
    let before = fs::read(d.join("dist/index.html")).unwrap();
    let mut bad = spec.clone();
    bad["view"]["features"]["search"] = json!("yes");
    fs::write(d.join("app.json"), serde_json::to_string(&bad).unwrap()).unwrap();
    assert_eq!(
        run(&["build", "app.json", "--out", "dist"], &d)
            .status
            .code(),
        Some(2)
    );
    assert_eq!(fs::read(d.join("dist/index.html")).unwrap(), before);

    // A tampered manifest cannot delete non-owned files.
    fs::write(
        d.join("dist/.pedilac-manifest.json"),
        r#"{"outputs":["notes.txt","../app.json","app.css"]}"#,
    )
    .unwrap();
    fs::write(d.join("app.json"), serde_json::to_string(&spec).unwrap()).unwrap();
    assert!(
        run(&["build", "app.json", "--out", "dist"], &d)
            .status
            .success()
    );
    assert!(d.join("dist/notes.txt").exists() && d.join("app.json").exists());
}

#[test]
fn v2_builds_are_deterministic_and_explain_is_stable() {
    let d = project("det", &app(), &menu());
    for out in ["a", "b"] {
        assert!(
            run(&["build", "app.json", "--out", out], &d)
                .status
                .success()
        );
    }
    for f in ["index.html", "app.css", "app.js", ".pedilac-manifest.json"] {
        assert_eq!(
            fs::read(d.join("a").join(f)).unwrap(),
            fs::read(d.join("b").join(f)).unwrap(),
            "{f}"
        );
    }
    let a = run(&["explain", "app.json"], &d).stdout;
    let b = run(&["explain", "app.json"], &d).stdout;
    assert_eq!(a, b);
    let s = String::from_utf8(a).unwrap();
    assert!(!s.contains(d.to_str().unwrap()) && !s.contains(ROOT));
}

#[test]
fn v1_still_builds_v1_bytes() {
    let d = scratch("v1");
    let o = run(
        &[
            "build",
            &format!("{ROOT}/app.json"),
            "--out",
            d.to_str().unwrap(),
        ],
        Path::new(ROOT),
    );
    assert!(o.status.success());
    assert_eq!(
        fs::read(d.join("index.html")).unwrap(),
        fs::read(Path::new(ROOT).join("reference/index.html")).unwrap()
    );
}

#[test]
fn v2_shape_errors() {
    let mut a = app();
    a["view"]["features"]
        .as_object_mut()
        .unwrap()
        .remove("availability");
    expect("missing-flag", &a, &menu(), "E_PARSE", "/view/features");
    let mut a = app();
    a["view"]["features"]["prices"] = json!(true);
    expect("unknown-flag", &a, &menu(), "E_PARSE", "/view/features");
    let mut a = app();
    a["view"]["search"] = json!("name");
    expect("mixed-view", &a, &menu(), "E_PARSE", "/view");
    let mut a = app();
    a["rendering"]["requirements"]
        .as_object_mut()
        .unwrap()
        .remove("nativeFind");
    expect(
        "missing-req",
        &a,
        &menu(),
        "E_PARSE",
        "/rendering/requirements",
    );
    let mut a = app();
    a["rendering"]["budgets"]["maxHeap"] = json!(1);
    expect(
        "unknown-budget",
        &a,
        &menu(),
        "E_PARSE",
        "/rendering/budgets",
    );
    let mut a = app();
    a["rendering"]["strategy"] = json!("virtual");
    expect(
        "bad-strategy",
        &a,
        &menu(),
        "E_PARSE",
        "/rendering/strategy",
    );
    let mut a = app();
    a["view"]["features"]["cart"] = json!(1);
    expect("flag-type", &a, &menu(), "E_PARSE", "/view/features/cart");
    let mut a = app();
    a.as_object_mut().unwrap().remove("rendering");
    expect("no-rendering", &a, &menu(), "E_PARSE", "");
}

#[test]
fn v2_semantic_errors() {
    let mut a = app();
    a["view"]["maxPerItem"] = json!(9.0);
    expect("float-limit", &a, &menu(), "E_RANGE", "/view/maxPerItem");
    for l in [0, 100] {
        let mut a = app();
        a["view"]["maxPerItem"] = json!(l);
        expect("limit-range", &a, &menu(), "E_RANGE", "/view/maxPerItem");
    }
    let mut a = app();
    a["view"].as_object_mut().unwrap().remove("maxPerItem");
    expect("limit-missing", &a, &menu(), "E_PARSE", "/view/maxPerItem");
    let mut a = with_features(true, true, false, true);
    a["view"]["maxPerItem"] = json!(9);
    expect(
        "limit-without-cart",
        &a,
        &menu(),
        "E_PARSE",
        "/view/maxPerItem",
    );
    let mut a = app();
    a["rendering"]["budgets"]["maxJsGzipBytes"] = json!(-1);
    expect(
        "neg-budget",
        &a,
        &menu(),
        "E_RANGE",
        "/rendering/budgets/maxJsGzipBytes",
    );
    let mut a = app();
    a["rendering"]["budgets"]["maxMountedElements"] = json!(1.5);
    expect(
        "float-budget",
        &a,
        &menu(),
        "E_RANGE",
        "/rendering/budgets/maxMountedElements",
    );
    // Snapshot validation still runs even when categories are pruned.
    let mut m = menu();
    m["products"][0]["category"] = json!("nope");
    expect(
        "pruned-ref",
        &with_features(true, false, false, false),
        &m,
        "E_REF",
        "/products/0/category",
    );
}

#[test]
fn requirements_reject_incompatible_explicit_strategies() {
    for s in ["windowed", "packed"] {
        let mut a = app();
        a["rendering"]["strategy"] = json!(s);
        let e = expect(s, &a, &menu(), "E_REQUIREMENT", "/rendering/strategy");
        assert!(e.contains("allItemsInHtml required"), "{e}");
    }
    let mut a = app();
    a["rendering"]["strategy"] = json!("auto");
    expect("auto", &a, &menu(), "E_REQUIREMENT", "/rendering/strategy");
}

#[test]
fn v2_text_rules_reject_bidi_and_invisible_names() {
    for (tag, name) in [
        ("rlo", "Lomito \u{202E}obibeb"),
        ("lri", "\u{2066}Lomito\u{2069}"),
        ("rlm", "Lomito\u{200F}"),
        ("zwsp-only", "\u{200B}\u{200B}"),
        ("hangul-filler", "\u{3164}"),
        ("braille-blank", "\u{2800} \u{2800}"),
        ("tags-only", "\u{E0041}\u{E0042}"),
    ] {
        let mut m = menu();
        m["products"][0]["name"] = json!(name);
        expect(tag, &app(), &m, "E_RANGE", "/products/0/name");
    }
    // Legitimate format characters next to visible text remain allowed.
    let mut m = menu();
    m["products"][0]["name"] = json!("Chef \u{1F468}\u{200D}\u{1F373} especial");
    m["products"][1]["name"] = json!("Café\u{FE0F} con leche");
    let d = project("text-ok", &app(), &m);
    assert!(run(&["check", "app.json"], &d).status.success());
}

#[test]
fn malicious_text_stays_inert_in_v2() {
    let mut m = menu();
    m["products"][0]["name"] =
        json!(r#"<img src=x onerror="a()"> & 'q' </li><script>x()</script>"#);
    let d = project("evil", &app(), &m);
    assert!(
        run(&["build", "app.json", "--out", "dist"], &d)
            .status
            .success()
    );
    let html = fs::read_to_string(d.join("dist/index.html")).unwrap();
    assert!(!html.contains("<img") && !html.contains("<script>x"));
}

fn permissive(strategy: &str) -> Value {
    let mut a = app();
    a["rendering"]["strategy"] = json!(strategy);
    a["rendering"]["requirements"] = json!({"allItemsInHtml": false, "nativeFind": false, "completeListInAccessibilityTree": false});
    a["rendering"]["budgets"] = json!({});
    a
}

#[test]
fn windowed_and_packed_plans() {
    for (s, extra) in [("windowed", None), ("packed", Some("columns"))] {
        let d = project(s, &permissive(s), &menu());
        let ir = ok_json(&["ir", "app.json"], &d);
        let frags = names(&ir["fragments"], 0);
        for f in ["records", "viewport", "range", "rebind"] {
            assert!(frags.contains(&f.to_owned()), "{s}: {f}");
        }
        assert_eq!(
            frags.contains(&"columns".to_owned()),
            extra.is_some(),
            "{s} columns"
        );
        assert_eq!(ir["geometry"], json!({"overscan": 4, "stridePx": 80}));
        assert!(names(&ir["styles"], 0).contains(&"window".to_owned()));
        let ex = ok_json(&["explain", "app.json"], &d);
        assert_eq!(ex["mountedBound"]["kind"], "bound");
        assert!(ex["facts"]["dataPayload"]["raw"].as_u64().unwrap() > 0);
    }
    // Deferred keeps the full DOM and adds only CSS.
    let d = project("deferred", &app(), &menu());
    let mut a = app();
    a["rendering"]["strategy"] = json!("deferred");
    fs::write(d.join("app.json"), serde_json::to_string(&a).unwrap()).unwrap();
    let ir = ok_json(&["ir", "app.json"], &d);
    assert!(names(&ir["styles"], 0).contains(&"deferred".to_owned()));
    assert!(!names(&ir["fragments"], 0).contains(&"range".to_owned()));
}

#[test]
fn windowed_payload_is_inert_and_escaped() {
    let mut m = menu();
    m["products"][0]["name"] = json!("</script><script>alert(1)</script><!--");
    let d = project("payload", &permissive("windowed"), &m);
    assert!(
        run(&["build", "app.json", "--out", "dist"], &d)
            .status
            .success()
    );
    let html = fs::read_to_string(d.join("dist/index.html")).unwrap();
    let (_, payload) = html
        .split_once("<script type=\"application/json\" id=\"data\">")
        .unwrap();
    let payload = payload.split_once("</script>").unwrap().0;
    assert!(!payload.contains('<'), "every < escaped in payload");
    let parsed: Value = serde_json::from_str(payload).unwrap();
    assert_eq!(parsed[0][1], "</script><script>alert(1)</script><!--");
    let js = fs::read_to_string(d.join("dist/app.js")).unwrap();
    assert!(
        !js.contains("Lomito") && !js.contains("alert"),
        "no menu text in JS"
    );
}

#[test]
fn windowed_needs_js_so_zero_budget_fails() {
    let mut a = permissive("windowed");
    a["rendering"]["budgets"] = json!({"maxJsGzipBytes": 0});
    expect("win-zero-js", &a, &menu(), "E_BUDGET", "/rendering/budgets");
    // Deferred with no scripted features passes a zero-JS budget.
    let mut a = with_features(false, false, false, true);
    a["rendering"]["strategy"] = json!("deferred");
    a["rendering"]["budgets"] = json!({"maxJsGzipBytes": 0});
    let d = project("deferred-static", &a, &menu());
    assert!(
        run(&["check", "app.json"], &d).status.success(),
        "{}",
        err(&run(&["check", "app.json"], &d))
    );
}
