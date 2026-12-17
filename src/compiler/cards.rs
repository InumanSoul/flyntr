//! Catalog projection (`view.kind = "cards"`). Markup and CSS come from the
//! v2 emitter (so card geometry is byte-identical to the Phase 3 arms); the
//! script is the shared collection core + measured runtime + the cards view
//! adapter. `renderer: full` is the v2 full build (A1) unchanged.

use serde::Deserialize;
use serde_json::{Value, json};

use super::runtime::{self, Fragment, js_str};
use super::{Built, Collection, DataKind, Field, FieldType, Renderer};
use crate::diagnostics::{Code, Failure};
use crate::source::{AppSpecV2, MenuSnapshot, SourcesV2};
use crate::v2::emit::{Presentation, emit_css_with, emit_html_with};
use crate::v2::plan::{Element, Fragment as V2Fragment, IrV2};
use crate::v2::{self as v2};

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CardsSpec {
    /// Text field shown as the card heading.
    pub title: String,
    /// Money field shown under it.
    pub price: String,
    /// Enum field used for grouping (and the exact filter, if declared).
    #[serde(default)]
    pub group: Option<String>,
    /// Bool field: false shows the unavailable label.
    #[serde(default)]
    pub availability: Option<String>,
    #[serde(default)]
    pub cart: Option<Cart>,
    /// Optional image sidecar keyed by record ID (Phase 4.0 experiment).
    #[serde(default)]
    pub images: Option<Images>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Images {
    /// Sidecar JSON: `{"version": 1, "images": {"<id>": "img/<file>"}}`.
    pub file: std::path::PathBuf,
    pub width: u16,
    pub height: u16,
    /// Reserve the intrinsic box with width/height attributes.
    pub reserve: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sidecar {
    version: u8,
    images: std::collections::BTreeMap<String, String>,
}

const MAX_SIDECAR_BYTES: u64 = 4 << 20;
const MAX_IMAGE_BYTES: u64 = 2 << 20;
const MAX_IMAGES_TOTAL: u64 = 64 << 20;
const IMG_CSS: &str = "#rows img{display:block;max-width:100%;height:auto}\n";

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Cart {
    pub max_per_item: u8,
}

type Problem = (String, Code, String);

pub(crate) fn check(v: &CardsSpec, app: &super::CollectionApp, fields: &[Field]) -> Vec<Problem> {
    let mut out: Vec<Problem> = Vec::new();
    let c = &app.collection;
    let ty = |n: &str| {
        fields
            .iter()
            .find(|f| f.name == n && !f.derived)
            .map(|f| f.ty)
    };
    let mut need = |ptr: &str, n: &str, want: FieldType| match ty(n) {
        Some(t) if t == want => {}
        Some(t) => out.push((
            ptr.into(),
            Code::Range,
            format!("{n:?} is {t:?}, expected {want:?}"),
        )),
        None => out.push((ptr.into(), Code::Ref, format!("unknown field {n:?}"))),
    };
    need("/view/title", &v.title, FieldType::Text);
    need("/view/price", &v.price, FieldType::Money);
    if let Some(g) = &v.group {
        need("/view/group", g, FieldType::Enum);
    }
    if let Some(a) = &v.availability {
        need("/view/availability", a, FieldType::Bool);
    }
    if !(c.search.is_empty() || c.search == [v.title.clone()]) {
        out.push((
            "/collection/search".into(),
            Code::Range,
            "the cards view searches its title field only".into(),
        ));
    }
    if c.filters.iter().any(|f| Some(f) != v.group.as_ref()) {
        out.push((
            "/collection/filters".into(),
            Code::Range,
            "the cards view filters by its group field only".into(),
        ));
    }
    if !c.sortable.is_empty() || !c.sort.is_empty() {
        out.push((
            "/collection/sortable".into(),
            Code::Range,
            "the cards view keeps source order (no sortable fields)".into(),
        ));
    }
    if let Some(cart) = v.cart {
        if !(1..=99).contains(&cart.max_per_item) {
            out.push((
                "/view/cart/maxPerItem".into(),
                Code::Range,
                "must be 1-99".into(),
            ));
        }
    }
    if let Some(im) = &v.images {
        if app.data.kind == DataKind::Api {
            out.push((
                "/view/images".into(),
                Code::Range,
                "images require snapshot data".into(),
            ));
        }
        if app.collection.renderer != Renderer::Measured {
            out.push((
                "/view/images".into(),
                Code::Range,
                "images require renderer measured (the v2 full build is unchanged)".into(),
            ));
        }
        if !(1..=4096).contains(&im.width) || !(1..=4096).contains(&im.height) {
            out.push((
                "/view/images".into(),
                Code::Range,
                "width and height must be 1-4096".into(),
            ));
        }
    }
    if c.fields.len() - usize::from(v.group.is_some()) - usize::from(v.availability.is_some()) != 3
        || !c.derived.is_empty()
    {
        out.push(("/collection/fields".into(), Code::Range, "the cards view takes exactly id, title, price and the optional group and availability fields".into()));
    }
    out
}

fn spec(c: &Collection) -> &CardsSpec {
    match &c.app.view {
        super::ViewSpec::Cards(v) => v,
        super::ViewSpec::Table(_) => unreachable!("cards::build on a table"),
    }
}

/// Translate to the v2 inputs the emitter understands.
fn to_v2(c: &Collection) -> Result<SourcesV2, Failure> {
    let v = spec(c);
    let a = &c.app;
    let grouped = v.group.is_some();
    let categories: Vec<Value> = match &v.group {
        Some(g) => c.enums[g]
            .iter()
            .map(|(id, label)| json!({"id": id, "label": label}))
            .collect(),
        None => vec![json!({"id": "all", "label": a.title})],
    };
    let (k, t, p) = (c.key(), c.idx(&v.title), c.idx(&v.price));
    let g = v.group.as_deref().map(|g| c.idx(g));
    let av = v.availability.as_deref().map(|x| c.idx(x));
    let products: Vec<Value> = c
        .records
        .iter()
        .map(|r| {
            json!({
                "id": r[k], "name": r[t], "price": r[p],
                "category": g.map_or(json!("all"), |g| r[g].clone()),
                "available": av.map_or(json!(true), |x| r[x].clone()),
            })
        })
        .collect();
    let strategy = match a.collection.renderer {
        Renderer::Measured => "windowed",
        Renderer::Full => "full",
    };
    let mut view = json!({"kind": "catalogue", "features": {
        "search": !a.collection.search.is_empty(),
        "categories": grouped && !a.collection.filters.is_empty(),
        "cart": v.cart.is_some(),
        "availability": v.availability.is_some(),
    }});
    if let Some(cart) = v.cart {
        view["maxPerItem"] = json!(cart.max_per_item);
    }
    let app = json!({
        "version": 2, "title": a.title, "lang": a.lang.as_str(), "currency": "PYG",
        "source": {"kind": "snapshot", "file": "menu.json"},
        "view": view,
        "rendering": {"strategy": strategy, "requirements": {
            "allItemsInHtml": a.requirements.all_items_in_html,
            "nativeFind": a.requirements.native_find,
            "completeListInAccessibilityTree": a.requirements.complete_list_in_accessibility_tree,
        }},
    });
    let menu = json!({"categories": categories, "products": products});
    let fail = |e: serde_json::Error| {
        Failure::from(crate::diagnostics::Diagnostic::new(
            Code::Parse,
            &c.app_name,
            "",
            e.to_string(),
        ))
    };
    Ok(SourcesV2 {
        app: serde_json::from_value::<AppSpecV2>(app).map_err(fail)?,
        menu: serde_json::from_value::<MenuSnapshot>(menu).map_err(fail)?,
        app_name: c.app_name.clone(),
        menu_name: crate::source::display_name(&c.inputs[1]),
        input_paths: c.inputs.clone(),
    })
}

/// Generated constants for the cards view (same values Phase 3 V used).
fn constants(c: &Collection, ir: &IrV2, p: Presentation) -> String {
    use std::fmt::Write as _;
    let s = crate::lower::strings(ir.document.lang);
    let k = &ir.kept;
    let has = |f| ir.fragments.contains(&f);
    let mut next = 3usize;
    let mut take = |on: bool| {
        if on {
            next += 1;
            i64::try_from(next - 1).unwrap_or(-1)
        } else {
            -1
        }
    };
    let fg = take(k.element(Element::RowGroup));
    let fu = take(k.element(Element::RowPurchase));
    let fs = take(k.element(Element::SoldOutLabel));
    let api = c.app.data.kind == DataKind::Api;
    let mut js = String::new();
    let _ = writeln!(
        js,
        "const DOC = {}, SEARCH = {}, CATS = {}, CART = {}, SOLD = {}, SHAPE_CLASS = {}, FULL = false, API = {api};",
        p.root == crate::v2::emit::ScrollRoot::Document,
        has(V2Fragment::FilterByName),
        has(V2Fragment::FilterByGroup),
        has(V2Fragment::Adjust),
        fs >= 0,
        p.shape_class(),
    );
    let _ = writeln!(
        js,
        "const LIST_ID = {}, F_GROUP = {fg}, F_UNIT = {fu}, F_SOLD = {fs}, LIMIT = {}, EST0 = {}, PAGE = 50, INVALID_LIMIT = 8;",
        js_str(p.list_id()),
        ir.limit.unwrap_or(0),
        v2::WINDOW_STRIDE_PX,
    );
    let _ = writeln!(
        js,
        "const KEY = 0, SEARCH_F = {}, EXACT_F = {}, NUM_F = [], SORT0 = [], PRESORTED = true, DERIVED = [];",
        if has(V2Fragment::FilterByName) {
            "[1]"
        } else {
            "[]"
        },
        if has(V2Fragment::FilterByGroup) {
            format!("[{fg}]")
        } else {
            "[]".into()
        },
    );
    let _ = writeln!(
        js,
        "const CART_TEXT = {}, PREFIX = {}, REMOVE = {}, ADD = {}, SOLD_TEXT = {}, RESULTS = {};",
        js_str(&format!("{} \u{b7} ", s.cart)),
        js_str(s.currency_prefix),
        js_str(&format!("{} ", s.remove)),
        js_str(&format!("{} ", s.add)),
        js_str(s.sold_out),
        js_str(" resultados"),
    );
    js.push_str("const PAGES = \"P\u{e1}ginas\", PREV = \"Anterior\", NEXT = \"Siguiente\";\n");
    if api {
        let v = spec(c);
        let mut f = vec![
            json!(["id", "id", 0, 0]),
            json!(["name", "text", 0, 0]),
            json!(["category", "enum", 0, 0]),
            json!([
                "price",
                "int",
                0,
                c.field(&v.price)
                    .and_then(|f| f.max)
                    .unwrap_or(super::MAX_SAFE)
            ]),
            json!(["available", "bool", 0, 0]),
        ];
        let mut enums = serde_json::Map::new();
        match &v.group {
            Some(g) => {
                enums.insert(
                    "2".into(),
                    json!(c.enums[g].iter().map(|(i, _)| i).collect::<Vec<_>>()),
                );
            }
            None => f[2] = json!(["category", "text", 0, 0]),
        }
        let _ = writeln!(
            js,
            "const ENDPOINT = {}, API_FIELDS = {}, API_AT_MOST = [], API_ENUMS = {}, MAX_RECORDS = {}, REV = -1, DERIVED_AT = 0;",
            js_str(c.app.data.endpoint.as_deref().unwrap_or("")),
            json!(f),
            Value::Object(enums),
            c.app.collection.max_records
        );
        let _ = writeln!(
            js,
            "const T = {};",
            json!({"loading": "Cargando…", "empty": "Sin resultados", "refreshing": "Actualizando…",
            "failed": "No se pudo cargar. Se muestran los últimos datos", "failedEmpty": "No se pudo cargar", "retry": "Reintentar",
            "stale": "Datos desactualizados", "invalidData": "Respuesta inválida del servidor", "deleted": "El producto fue eliminado",
            "saveFailed": "", "conflict": ""})
        );
    }
    js
}

/// Load the sidecar: every key must be a record ID, every value a relative
/// `img/` path to a PNG, WebP or JPEG file next to the sidecar. Returns the
/// per-record URL list (record order) and the files to emit.
type ImageSet = (Vec<Option<String>>, Vec<(String, Vec<u8>)>);
fn load_images(c: &Collection, im: &Images) -> Result<ImageSet, Failure> {
    use crate::diagnostics::Diagnostic;
    let app_path = &c.inputs[0];
    let path = super::resolve(app_path, &im.file, &c.app_name, "/view/images/file")?;
    let name = crate::source::display_name(&path);
    let text = super::read_input(&path, MAX_SIDECAR_BYTES)?;
    let side: Sidecar = crate::source::parse(&text, &name)?;
    let mut errs = Vec::new();
    if side.version != 1 {
        errs.push(Diagnostic::new(
            Code::Version,
            &name,
            "/version",
            "expected 1",
        ));
    }
    let k = c.key();
    let ids: std::collections::HashMap<&str, usize> = c
        .records
        .iter()
        .enumerate()
        .filter_map(|(i, r)| r[k].as_str().map(|s| (s, i)))
        .collect();
    let mut urls = vec![None; c.records.len()];
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    let mut total = 0u64;
    let dir = path.parent().unwrap_or(std::path::Path::new("."));
    for (id, rel) in &side.images {
        let ptr = format!("/images/{}", id.replace('~', "~0").replace('/', "~1"));
        let Some(&i) = ids.get(id.as_str()) else {
            errs.push(Diagnostic::new(
                Code::Ref,
                &name,
                &ptr,
                format!("unknown record ID {id:?}"),
            ));
            continue;
        };
        let ext_ok = [".png", ".webp", ".jpg", ".jpeg"]
            .iter()
            .any(|e| rel.ends_with(e));
        if !rel.starts_with("img/") || !super::out::valid_rel(rel) || !ext_ok {
            errs.push(Diagnostic::new(
                Code::Range,
                &name,
                &ptr,
                "must be a relative img/ path to a .png, .webp or .jpg file",
            ));
            continue;
        }
        if seen.insert(rel.clone()) {
            let p = dir.join(rel);
            let meta = std::fs::symlink_metadata(&p);
            match meta {
                Ok(m) if m.is_file() && m.len() <= MAX_IMAGE_BYTES => {
                    total += m.len();
                    let b = std::fs::read(&p).map_err(|e| {
                        Failure::from(Diagnostic::new(
                            Code::Io,
                            &name,
                            &ptr,
                            format!("cannot read: {e}"),
                        ))
                    })?;
                    files.push((rel.clone(), b));
                }
                Ok(_) => errs.push(Diagnostic::new(
                    Code::Io,
                    &name,
                    &ptr,
                    format!("not a regular file of at most {MAX_IMAGE_BYTES} bytes"),
                )),
                Err(e) => errs.push(Diagnostic::new(
                    Code::Io,
                    &name,
                    &ptr,
                    format!("cannot read: {e}"),
                )),
            }
        }
        urls[i] = Some(rel.clone());
    }
    if total > MAX_IMAGES_TOTAL {
        errs.push(Diagnostic::new(
            Code::Budget,
            &name,
            "/images",
            format!("images total {total} bytes, limit {MAX_IMAGES_TOTAL}"),
        ));
    }
    if errs.is_empty() {
        Ok((urls, files))
    } else {
        Err(Failure(errs))
    }
}

/// Add the image element to the baked cold rows (same attributes the
/// runtime creates), so preload and layout start from the HTML.
fn bake_images(html: &str, c: &Collection, urls: &[Option<String>], im: &Images) -> String {
    let k = c.key();
    let slot: std::collections::HashMap<&str, usize> = c
        .records
        .iter()
        .enumerate()
        .filter_map(|(i, r)| r[k].as_str().map(|s| (s, i)))
        .collect();
    let mut out = String::with_capacity(html.len() + 4096);
    let mut rest = html;
    while let Some(a) = rest.find(" data-key=\"") {
        let start = a + 11;
        let Some(len) = rest[start..].find('"') else {
            break;
        };
        let id = &rest[start..start + len];
        let Some(end) = rest[start..].find("</li>").map(|e| start + e) else {
            break;
        };
        out.push_str(&rest[..end]);
        let dims = if im.reserve {
            format!(" width=\"{}\" height=\"{}\"", im.width, im.height)
        } else {
            String::new()
        };
        match slot.get(id).and_then(|&s| urls[s].as_ref()) {
            Some(u) => {
                let _ = std::fmt::Write::write_fmt(
                    &mut out,
                    format_args!(
                        "<img alt=\"\" decoding=\"async\" loading=\"eager\"{dims} src=\"{u}\">"
                    ),
                );
            }
            None => {
                let _ = std::fmt::Write::write_fmt(
                    &mut out,
                    format_args!(
                        "<img alt=\"\" decoding=\"async\" loading=\"eager\"{dims} hidden>"
                    ),
                );
            }
        }
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

pub(crate) fn build(c: &Collection) -> Result<Built, Failure> {
    let src = to_v2(c)?;
    let (ir, art, _) = v2::compile_v2(src, None)?;
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let fragments;
    if c.app.collection.renderer == Renderer::Full {
        for (n, b) in &art.files {
            files.push(((*n).to_owned(), b.clone()));
        }
        fragments = json!({"manifestVersion": 1, "fragments": [{
            "name": "v2-full", "path": "src/v2/emit.rs", "role": "legacy",
            "reason": "renderer full reuses the v2 full build (A1) unchanged"}],
            "scriptBytes": art.get("app.js").map_or(0, <[u8]>::len)});
    } else {
        let p = Presentation {
            measured: true,
            ..Presentation::V2
        };
        let mut parts: Vec<(&Fragment, String)> = vec![
            (
                &runtime::COLLECTION,
                format!(
                    "collection of {} records keyed by {:?}",
                    c.records.len(),
                    c.app.collection.key
                ),
            ),
            (
                &runtime::MEASURED_CORE,
                "renderer measured: range math".into(),
            ),
            (&runtime::VIEW_CARDS, "view cards".into()),
            (
                &runtime::MEASURED,
                "renderer measured: observers, anchor, pin".into(),
            ),
        ];
        if c.app.data.kind == DataKind::Api {
            parts.push((
                &runtime::TRANSPORT,
                format!("data api {}", c.app.data.endpoint.as_deref().unwrap_or("")),
            ));
        }
        let images = match &spec(c).images {
            Some(im) => Some((im, load_images(c, im)?)),
            None => None,
        };
        if let Some((im, _)) = &images {
            parts.insert(
                3,
                (
                    &runtime::VIEW_CARDS_IMAGES,
                    format!(
                        "view images sidecar ({}x{}, reserve {})",
                        im.width, im.height, im.reserve
                    ),
                ),
            );
        }
        if c.app.debug_hooks {
            parts.push((&runtime::HOOKS, "debugHooks".into()));
        }
        let mut consts = constants(c, &ir, p);
        if let Some((im, (urls, _))) = &images {
            use std::fmt::Write as _;
            let _ = writeln!(
                consts,
                "const IMG = {}, IMGS = {};",
                json!({"w": im.width, "h": im.height, "reserve": im.reserve}),
                json!(urls)
            );
        }
        let boot = if c.app.data.kind == DataKind::Api {
            "vStart();\ntStart();\n"
        } else {
            "vStart();\n"
        };
        let script = runtime::assemble(&consts, &parts, boot);
        super::check_budget(&c.app_name, c.app.budgets, script.js.as_bytes())?;
        let mut html = emit_html_with(&ir, p);
        let mut css = emit_css_with(&ir, p);
        if let Some((im, (urls, imgs))) = images {
            html = bake_images(&html, c, &urls, im);
            css.push_str(IMG_CSS);
            files.extend(imgs);
        }
        files.push(("index.html".into(), html.into_bytes()));
        files.push(("app.css".into(), css.into_bytes()));
        files.push(("app.js".into(), script.js.into_bytes()));
        fragments = script.manifest;
    }
    files.push((
        "fragments.json".into(),
        (serde_json::to_string_pretty(&fragments).expect("json") + "\n").into_bytes(),
    ));
    let ir_json = super::ir::collection_ir(c, "cards", &fragments);
    Ok(Built {
        files,
        ir: ir_json,
        fragments,
        inputs: c.inputs.clone(),
    })
}
