//! End-to-end CLI tests: parser/negative cases, golden IR, determinism,
//! output safety. Each test works in its own scratch directory.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};

const ROOT: &str = env!("CARGO_MANIFEST_DIR");
const BIN: &str = env!("CARGO_BIN_EXE_pedilac");

static SEQ: AtomicUsize = AtomicUsize::new(0);

/// Fresh, empty scratch directory under target/.
fn scratch(tag: &str) -> PathBuf {
    let n = SEQ.fetch_add(1, Ordering::SeqCst);
    let dir = Path::new(ROOT)
        .join("target")
        .join("test-scratch")
        .join(format!("{tag}-{}-{n}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn fixture(name: &str) -> Value {
    serde_json::from_str(&fs::read_to_string(Path::new(ROOT).join(name)).unwrap()).unwrap()
}

fn write_json(dir: &Path, name: &str, v: &Value) {
    fs::write(dir.join(name), serde_json::to_string_pretty(v).unwrap()).unwrap();
}

/// Scratch project with (possibly mutated) fixtures.
fn project(tag: &str, app: &Value, menu: &Value) -> PathBuf {
    let dir = scratch(tag);
    write_json(&dir, "app.json", app);
    write_json(&dir, "menu.json", menu);
    dir
}

fn run(args: &[&str], cwd: &Path) -> Output {
    Command::new(BIN)
        .args(args)
        .current_dir(cwd)
        .output()
        .unwrap()
}

fn stderr(o: &Output) -> String {
    String::from_utf8_lossy(&o.stderr).into_owned()
}

/// Run `check` on mutated fixtures and assert the first diagnostic line.
fn expect_error(
    tag: &str,
    mutate: impl FnOnce(&mut Value, &mut Value),
    code: &str,
    pointer: &str,
) -> String {
    let (mut app, mut menu) = (fixture("app.json"), fixture("menu.json"));
    mutate(&mut app, &mut menu);
    let dir = project(tag, &app, &menu);
    let o = run(&["check", "app.json"], &dir);
    let err = stderr(&o);
    assert_eq!(
        o.status.code(),
        Some(2),
        "{tag}: expected exit 2, stderr: {err}"
    );
    assert!(
        err.lines()
            .any(|l| l.starts_with(code) && l.contains(pointer)),
        "{tag}: expected {code} at {pointer}, got: {err}"
    );
    assert!(
        !err.contains(dir.to_str().unwrap()),
        "{tag}: diagnostics must not leak absolute paths: {err}"
    );
    err
}

// ------------------------------------------------------------ positive

#[test]
fn check_accepts_fixture_and_writes_nothing() {
    let dir = project("check-ok", &fixture("app.json"), &fixture("menu.json"));
    let o = run(&["check", "app.json"], &dir);
    assert!(o.status.success(), "{}", stderr(&o));
    assert!(o.stdout.is_empty() && o.stderr.is_empty());
    let mut names: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    names.sort();
    assert_eq!(names, ["app.json", "menu.json"]);
}

#[test]
fn ir_matches_golden_fixture() {
    let o = run(&["ir", "app.json"], Path::new(ROOT));
    assert!(o.status.success(), "{}", stderr(&o));
    let got: Value = serde_json::from_slice(&o.stdout).unwrap();
    assert_eq!(got, fixture("expected.ir.json"));
}

#[test]
fn menu_resolves_beside_spec_independent_of_cwd() {
    let dir = project("cwd", &fixture("app.json"), &fixture("menu.json"));
    // A decoy menu.json in the working directory must be ignored.
    let cwd = scratch("cwd-decoy");
    write_json(
        &cwd,
        "menu.json",
        &json!({"categories": [], "products": []}),
    );
    let abs = dir.join("app.json");
    let o = run(&["ir", abs.to_str().unwrap()], &cwd);
    assert!(o.status.success(), "{}", stderr(&o));
    let got: Value = serde_json::from_slice(&o.stdout).unwrap();
    assert_eq!(got, fixture("expected.ir.json"));
}

#[test]
fn build_is_deterministic_across_fresh_directories() {
    let dir = project("det", &fixture("app.json"), &fixture("menu.json"));
    for out in ["a", "b"] {
        let o = run(&["build", "app.json", "--out", out], &dir);
        assert!(o.status.success(), "{}", stderr(&o));
    }
    for f in ["index.html", "app.css", "app.js"] {
        let a = fs::read(dir.join("a").join(f)).unwrap();
        let b = fs::read(dir.join("b").join(f)).unwrap();
        assert_eq!(a, b, "{f} differs between builds");
        assert!(!a.is_empty());
    }
    let html = fs::read_to_string(dir.join("a/index.html")).unwrap();
    assert!(!html.contains(dir.to_str().unwrap()), "no absolute paths");
}

#[test]
fn build_outputs_reflect_input_values_not_fixture() {
    let mut app = fixture("app.json");
    let mut menu = fixture("menu.json");
    app["title"] = json!("Otro título");
    app["view"]["cart"]["maxPerItem"] = json!(1);
    menu["products"].as_array_mut().unwrap().reverse();
    menu["products"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"agua","name":"Agua","category":"drink","price":0,"available":true}));
    let dir = project("values", &app, &menu);
    let o = run(&["build", "app.json", "--out", "dist"], &dir);
    assert!(o.status.success(), "{}", stderr(&o));
    let html = fs::read_to_string(dir.join("dist/index.html")).unwrap();
    let js = fs::read_to_string(dir.join("dist/app.js")).unwrap();
    assert!(html.contains("<title>Otro título</title>"));
    assert!(!html.contains("Cocina del barrio"));
    let pos = |s: &str| html.find(s).unwrap();
    assert!(pos("Jugo de piña") < pos("Sopa paraguaya"));
    assert!(pos("Sopa paraguaya") < pos("Lomito árabe"));
    assert!(html.contains(r#"data-unit="0"><h2>Agua</h2><p>Gs. 0</p>"#));
    assert!(js.contains("LIMIT = 1, N = 4;"));
}

#[test]
fn malicious_names_are_escaped_and_never_reach_js() {
    let mut menu = fixture("menu.json");
    let evil = r#"<img src=x onerror="alert(1)"> & 'q' </li><script>x()</script>"#;
    menu["products"][0]["name"] = json!(evil);
    menu["categories"][0]["label"] = json!(r#""><b>"#);
    let dir = project("evil", &fixture("app.json"), &menu);
    let o = run(&["build", "app.json", "--out", "dist"], &dir);
    assert!(o.status.success(), "{}", stderr(&o));
    let html = fs::read_to_string(dir.join("dist/index.html")).unwrap();
    let js = fs::read_to_string(dir.join("dist/app.js")).unwrap();
    assert!(!html.contains("<img") && !html.contains("<script>x") && !html.contains("<b>"));
    assert!(html.contains("&lt;img src=x onerror=\"alert(1)\"&gt; &amp; 'q' &lt;/li&gt;"));
    assert!(html.contains(
        "aria-label=\"Agregar &lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;q&#39;"
    ));
    assert!(!js.contains("img") && !js.contains("Lomito") && !js.contains("Comidas"));
}

#[test]
fn empty_menu_builds_with_visible_empty_state() {
    let dir = project(
        "empty",
        &fixture("app.json"),
        &json!({"categories": [], "products": []}),
    );
    let o = run(&["build", "app.json", "--out", "dist"], &dir);
    assert!(o.status.success(), "{}", stderr(&o));
    let html = fs::read_to_string(dir.join("dist/index.html")).unwrap();
    assert!(html.contains(r#"<p id="empty" role="status">Sin resultados</p>"#));
    assert!(html.contains(r#"<select id="group"><option value="">Todas</option></select>"#));
}

// ------------------------------------------------------------ negative

#[test]
fn reference_example_diagnostic_format() {
    let err = expect_error(
        "ref",
        |_, m| m["products"][2]["category"] = json!("other"),
        "E_REF",
        "/products/2/category",
    );
    assert!(
        err.lines()
            .any(|l| l == r#"E_REF menu.json /products/2/category unknown category "other""#),
        "{err}"
    );
}

#[test]
fn rejects_duplicate_ids() {
    expect_error(
        "dup-p",
        |_, m| m["products"][2]["id"] = json!("lom"),
        "E_DUP",
        "/products/2/id",
    );
    expect_error(
        "dup-c",
        |_, m| m["categories"][1]["id"] = json!("food"),
        "E_DUP",
        "/categories/1/id",
    );
}

#[test]
fn rejects_incorrect_types() {
    expect_error(
        "t-price",
        |_, m| m["products"][0]["price"] = json!("25000"),
        "E_PARSE",
        "/products/0/price",
    );
    expect_error(
        "t-avail",
        |_, m| m["products"][0]["available"] = json!(1),
        "E_PARSE",
        "/products/0/available",
    );
    expect_error("t-title", |a, _| a["title"] = json!(5), "E_PARSE", "/title");
    expect_error(
        "t-limit",
        |a, _| a["view"]["cart"]["maxPerItem"] = json!("9"),
        "E_PARSE",
        "/view/cart/maxPerItem",
    );
    expect_error(
        "t-version",
        |a, _| a["version"] = json!("1"),
        "E_PARSE",
        "/version",
    );
    expect_error(
        "t-products",
        |_, m| m["products"] = json!({}),
        "E_PARSE",
        "/products",
    );
    expect_error(
        "t-null-name",
        |_, m| m["products"][1]["name"] = json!(null),
        "E_PARSE",
        "/products/1/name",
    );
}

#[test]
fn rejects_unsupported_version() {
    // Version 2 is now a supported contract; v1 view syntax under it is mixed syntax.
    expect_error(
        "v2-mixed",
        |a, _| a["version"] = json!(2),
        "E_PARSE",
        "/view",
    );
    expect_error(
        "v3",
        |a, _| a["version"] = json!(3),
        "E_VERSION",
        "/version",
    );
    expect_error(
        "v0",
        |a, _| a["version"] = json!(0),
        "E_VERSION",
        "/version",
    );
    expect_error(
        "v1.5",
        |a, _| a["version"] = json!(1.5),
        "E_VERSION",
        "/version",
    );
}

#[test]
fn rejects_unknown_keys_everywhere() {
    expect_error("k-root", |a, _| a["extra"] = json!(true), "E_PARSE", "");
    expect_error(
        "k-view",
        |a, _| a["view"]["script"] = json!("x"),
        "E_PARSE",
        "/view",
    );
    expect_error(
        "k-cart",
        |a, _| a["view"]["cart"]["min"] = json!(0),
        "E_PARSE",
        "/view/cart",
    );
    expect_error(
        "k-source",
        |a, _| a["source"]["url"] = json!("http://x"),
        "E_PARSE",
        "/source",
    );
    expect_error("k-menu", |_, m| m["meta"] = json!({}), "E_PARSE", "");
    expect_error(
        "k-prod",
        |_, m| m["products"][1]["html"] = json!("<b>"),
        "E_PARSE",
        "/products/1",
    );
    expect_error(
        "k-cat",
        |_, m| m["categories"][0]["color"] = json!("red"),
        "E_PARSE",
        "/categories/0",
    );
}

#[test]
fn rejects_wrong_constants() {
    expect_error("c-lang", |a, _| a["lang"] = json!("en"), "E_PARSE", "/lang");
    expect_error(
        "c-cur",
        |a, _| a["currency"] = json!("USD"),
        "E_PARSE",
        "/currency",
    );
    expect_error(
        "c-kind",
        |a, _| a["source"]["kind"] = json!("api"),
        "E_PARSE",
        "/source/kind",
    );
    expect_error(
        "c-view",
        |a, _| a["view"]["kind"] = json!("grid"),
        "E_PARSE",
        "/view/kind",
    );
    expect_error(
        "c-search",
        |a, _| a["view"]["search"] = json!("category"),
        "E_PARSE",
        "/view/search",
    );
    expect_error(
        "c-filter",
        |a, _| a["view"]["filter"] = json!("price"),
        "E_PARSE",
        "/view/filter",
    );
    expect_error(
        "c-card",
        |a, _| a["view"]["card"] = json!(["price", "name"]),
        "E_PARSE",
        "/view/card",
    );
    expect_error(
        "c-card3",
        |a, _| a["view"]["card"] = json!(["name", "price", "name"]),
        "E_PARSE",
        "/view/card",
    );
}

#[test]
fn rejects_bad_prices() {
    expect_error(
        "p-neg",
        |_, m| m["products"][0]["price"] = json!(-1),
        "E_RANGE",
        "/products/0/price",
    );
    expect_error(
        "p-frac",
        |_, m| m["products"][0]["price"] = json!(1.5),
        "E_RANGE",
        "/products/0/price",
    );
    expect_error(
        "p-frac0",
        |_, m| m["products"][0]["price"] = json!(25000.0),
        "E_RANGE",
        "/products/0/price",
    );
    expect_error(
        "p-big",
        |_, m| m["products"][0]["price"] = json!(1_000_000_001),
        "E_RANGE",
        "/products/0/price",
    );
    expect_error(
        "p-exp",
        |_, m| m["products"][0]["price"] = json!(1e30),
        "E_RANGE",
        "/products/0/price",
    );
}

#[test]
fn rejects_invalid_limits() {
    for (tag, v) in [
        ("l0", json!(0)),
        ("l100", json!(100)),
        ("lneg", json!(-1)),
        ("lfrac", json!(2.5)),
    ] {
        expect_error(
            tag,
            |a, _| a["view"]["cart"]["maxPerItem"] = v,
            "E_RANGE",
            "/view/cart/maxPerItem",
        );
    }
}

#[test]
fn rejects_alternate_file_paths() {
    for (i, p) in [
        "./menu.json",
        "../menu.json",
        "/etc/passwd",
        "bench/menu.json",
        "MENU.json",
        "menu.json ",
    ]
    .into_iter()
    .enumerate()
    {
        expect_error(
            &format!("path{i}"),
            |a, _| a["source"]["file"] = json!(p),
            "E_PARSE",
            "/source/file",
        );
    }
}

#[test]
fn rejects_bad_ids_and_text() {
    expect_error(
        "id-upper",
        |_, m| m["products"][0]["id"] = json!("Lom"),
        "E_RANGE",
        "/products/0/id",
    );
    expect_error(
        "id-digit",
        |_, m| m["products"][0]["id"] = json!("1a"),
        "E_RANGE",
        "/products/0/id",
    );
    expect_error(
        "id-long",
        |_, m| m["products"][0]["id"] = json!("a".repeat(65)),
        "E_RANGE",
        "/products/0/id",
    );
    expect_error(
        "id-empty",
        |_, m| m["categories"][0]["id"] = json!(""),
        "E_RANGE",
        "/categories/0/id",
    );
    expect_error(
        "title-blank",
        |a, _| a["title"] = json!(" \t "),
        "E_RANGE",
        "/title",
    );
    expect_error(
        "name-ctrl",
        |_, m| m["products"][0]["name"] = json!("a\u{7}b"),
        "E_RANGE",
        "/products/0/name",
    );
    expect_error(
        "name-c1",
        |_, m| m["products"][0]["name"] = json!("a\u{85}b"),
        "E_RANGE",
        "/products/0/name",
    );
    expect_error(
        "label-blank",
        |_, m| m["categories"][1]["label"] = json!(""),
        "E_RANGE",
        "/categories/1/label",
    );
}

#[test]
fn id_of_max_length_is_accepted() {
    let mut menu = fixture("menu.json");
    menu["products"][0]["id"] = json!(format!("a{}", "-".repeat(63)));
    let dir = project("id-max", &fixture("app.json"), &menu);
    assert!(run(&["check", "app.json"], &dir).status.success());
}

#[test]
fn rejects_too_many_records() {
    expect_error(
        "many",
        |_, m| {
            let p: Vec<Value> = (0..10_001)
                .map(|i| json!({"id": format!("p{i}"), "name": "x", "category": "food", "price": 1, "available": true}))
                .collect();
            m["products"] = Value::Array(p);
        },
        "E_RANGE",
        "/products",
    );
}

#[test]
fn reports_syntax_errors_with_line_and_column() {
    let dir = scratch("syntax");
    fs::write(
        dir.join("app.json"),
        "{\n  \"version\": 1,\n  \"title\": oops\n}",
    )
    .unwrap();
    fs::copy(Path::new(ROOT).join("menu.json"), dir.join("menu.json")).unwrap();
    let o = run(&["check", "app.json"], &dir);
    assert_eq!(o.status.code(), Some(2));
    assert!(
        stderr(&o).starts_with("E_PARSE app.json:3:"),
        "{}",
        stderr(&o)
    );
}

#[test]
fn rejects_duplicate_json_keys() {
    let dir = scratch("dupkey");
    let app = fs::read_to_string(Path::new(ROOT).join("app.json"))
        .unwrap()
        .replacen("\"version\": 1,", "\"version\": 1, \"version\": 1,", 1);
    fs::write(dir.join("app.json"), app).unwrap();
    fs::copy(Path::new(ROOT).join("menu.json"), dir.join("menu.json")).unwrap();
    let o = run(&["check", "app.json"], &dir);
    assert_eq!(o.status.code(), Some(2));
    assert!(stderr(&o).starts_with("E_PARSE"), "{}", stderr(&o));
}

#[test]
fn collects_multiple_semantic_errors() {
    let err = expect_error(
        "multi",
        |a, m| {
            a["view"]["cart"]["maxPerItem"] = json!(0);
            m["products"][0]["price"] = json!(-5);
            m["products"][1]["category"] = json!("nope");
        },
        "E_RANGE",
        "/view/cart/maxPerItem",
    );
    assert!(err.contains("E_RANGE menu.json /products/0/price"));
    assert!(err.contains("E_REF menu.json /products/1/category"));
}

#[test]
fn missing_menu_is_io_error() {
    let dir = scratch("nomenu");
    write_json(&dir, "app.json", &fixture("app.json"));
    let o = run(&["check", "app.json"], &dir);
    assert_eq!(o.status.code(), Some(1), "{}", stderr(&o));
    assert!(stderr(&o).starts_with("E_IO menu.json"));
}

#[test]
fn usage_errors_exit_2() {
    for args in [
        &[][..],
        &["build", "app.json"][..],
        &["frobnicate", "app.json"][..],
    ] {
        let o = run(args, Path::new(ROOT));
        assert_eq!(o.status.code(), Some(2), "{args:?}");
    }
}

// --------------------------------------------------------- output safety

#[test]
fn failed_validation_leaves_previous_output_untouched() {
    let mut menu = fixture("menu.json");
    let dir = project("untouched", &fixture("app.json"), &menu);
    assert!(
        run(&["build", "app.json", "--out", "dist"], &dir)
            .status
            .success()
    );
    fs::write(dir.join("dist/unrelated.txt"), "keep me").unwrap();
    let before: Vec<Vec<u8>> = ["index.html", "app.css", "app.js"]
        .iter()
        .map(|f| fs::read(dir.join("dist").join(f)).unwrap())
        .collect();

    menu["products"][0]["price"] = json!(-1);
    write_json(&dir, "menu.json", &menu);
    let o = run(&["build", "app.json", "--out", "dist"], &dir);
    assert_eq!(o.status.code(), Some(2));
    for (f, b) in ["index.html", "app.css", "app.js"].iter().zip(&before) {
        assert_eq!(
            &fs::read(dir.join("dist").join(f)).unwrap(),
            b,
            "{f} changed"
        );
    }
    // A later successful build never clears unrelated files.
    menu["products"][0]["price"] = json!(1);
    write_json(&dir, "menu.json", &menu);
    assert!(
        run(&["build", "app.json", "--out", "dist"], &dir)
            .status
            .success()
    );
    assert_eq!(
        fs::read_to_string(dir.join("dist/unrelated.txt")).unwrap(),
        "keep me"
    );
    let leftovers: Vec<_> = fs::read_dir(dir.join("dist"))
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().contains("pedilac-tmp"))
        .collect();
    assert!(leftovers.is_empty());
}

#[cfg(unix)]
#[test]
fn refuses_to_overwrite_inputs() {
    let dir = project("overwrite", &fixture("app.json"), &fixture("menu.json"));
    // Hard link: dist/index.html *is* app.json.
    fs::create_dir(dir.join("dist")).unwrap();
    fs::hard_link(dir.join("app.json"), dir.join("dist/index.html")).unwrap();
    let before = fs::read(dir.join("app.json")).unwrap();
    let o = run(&["build", "app.json", "--out", "dist"], &dir);
    assert_eq!(o.status.code(), Some(2), "{}", stderr(&o));
    assert!(stderr(&o).contains("refusing to overwrite an input file"));
    assert_eq!(fs::read(dir.join("app.json")).unwrap(), before);

    // Symlink: dist2/app.js -> menu.json.
    fs::create_dir(dir.join("dist2")).unwrap();
    std::os::unix::fs::symlink(dir.join("menu.json"), dir.join("dist2/app.js")).unwrap();
    let o = run(&["build", "app.json", "--out", "dist2"], &dir);
    assert_eq!(o.status.code(), Some(2), "{}", stderr(&o));
    assert!(stderr(&o).contains("symbolic link"));
    // Nothing was written into dist2 because the check happens first.
    assert!(!dir.join("dist2/index.html").exists());
}

#[cfg(unix)]
#[test]
fn refuses_symlinked_menu() {
    let dir = scratch("symmenu");
    write_json(&dir, "app.json", &fixture("app.json"));
    std::os::unix::fs::symlink(Path::new(ROOT).join("menu.json"), dir.join("menu.json")).unwrap();
    let o = run(&["check", "app.json"], &dir);
    assert_eq!(o.status.code(), Some(1), "{}", stderr(&o));
}
