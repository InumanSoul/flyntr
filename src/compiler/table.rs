//! Inventory projection (`view.kind = "table"`): semantic table, sortable
//! column headers, exact filters, search, selection, totals over all
//! matching records, and validated cell editing. The compiler bakes the
//! first rows in the initial order (pre-sorted at build time when every
//! sort key is ASCII or numeric) so the first viewport needs no script.

use std::cmp::Ordering;
use std::fmt::Write as _;

use serde::Deserialize;
use serde_json::{Value, json};

use super::runtime::{self, Fragment, inert_json, js_str};
use super::{Built, Collection, DataKind, Direction, Field, FieldType, MAX_SAFE, Renderer};
use crate::diagnostics::{Code, Failure};
use crate::emit::{escape_attr, escape_text};

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TableSpec {
    pub columns: Vec<Column>,
    /// Editable integer or money fields (shown columns, no `atMost`).
    #[serde(default)]
    pub edit: Vec<String>,
    #[serde(default)]
    pub selection: bool,
    #[serde(default)]
    pub totals: Vec<Total>,
    /// Field shown in accessible labels ("Seleccionar <sku>").
    pub label_field: String,
    /// Optional integer revision field, incremented on every commit.
    #[serde(default)]
    pub revision: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Column {
    pub field: String,
    pub label: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Total {
    pub label: String,
    pub sum: String,
}

/// Minimum row height (rem). Also the CSS `tbody tr` height.
pub const ROW_REM: f64 = 3.25;
/// Rows baked for the first viewport: 70% of a 1080 px viewport at the
/// minimum row height (16 px root), plus two.
const COLD_ROWS: usize = 17;

const T_SEARCH: &str = "Buscar";
const T_ALL: &str = "Todas";
const T_EMPTY: &str = "Sin resultados";
const T_SELECT_ALL: &str = "Seleccionar todas las coincidencias";
const T_LOADING: &str = "Cargando…";

type Problem = (String, Code, String);

pub(crate) fn check(v: &TableSpec, app: &super::CollectionApp, fields: &[Field]) -> Vec<Problem> {
    let mut out: Vec<Problem> = Vec::new();
    let get = |n: &str| fields.iter().find(|f| f.name == n);
    let mut shown = std::collections::BTreeSet::new();
    if v.columns.is_empty() {
        out.push((
            "/view/columns".into(),
            Code::Range,
            "at least one column".into(),
        ));
    }
    for (i, c) in v.columns.iter().enumerate() {
        if get(&c.field).is_none() {
            out.push((
                format!("/view/columns/{i}/field"),
                Code::Ref,
                format!("unknown field {:?}", c.field),
            ));
        }
        if !shown.insert(c.field.clone()) {
            out.push((
                format!("/view/columns/{i}/field"),
                Code::Dup,
                format!("{:?} shown twice", c.field),
            ));
        }
        if c.label.trim().is_empty() || crate::v2::text_problem_v2(&c.label).is_some() {
            out.push((
                format!("/view/columns/{i}/label"),
                Code::Range,
                "must be visible text".into(),
            ));
        }
    }
    for (i, e) in v.edit.iter().enumerate() {
        let ptr = format!("/view/edit/{i}");
        match get(e) {
            None => out.push((ptr, Code::Ref, format!("unknown field {e:?}"))),
            Some(f) if f.derived || !f.ty.numeric() => out.push((
                ptr,
                Code::Range,
                format!("{e:?} is not an editable integer or money field"),
            )),
            Some(_) if !shown.contains(e) => out.push((
                ptr,
                Code::Range,
                format!("{e:?} must be a shown column to be editable"),
            )),
            Some(_)
                if app
                    .collection
                    .fields
                    .iter()
                    .any(|x| &x.name == e && x.at_most.is_some()) =>
            {
                out.push((
                    ptr,
                    Code::Range,
                    format!("{e:?} has atMost; bounded fields are read-only"),
                ));
            }
            Some(_) if *e == app.collection.key || v.revision.as_ref() == Some(e) => out.push((
                ptr,
                Code::Range,
                "keys and revisions are not editable".into(),
            )),
            Some(_) => {}
        }
    }
    for (i, t) in v.totals.iter().enumerate() {
        if get(&t.sum).is_none_or(|f| !f.ty.numeric()) {
            out.push((
                format!("/view/totals/{i}/sum"),
                Code::Ref,
                format!("{:?} is not a numeric field", t.sum),
            ));
        }
    }
    if get(&v.label_field).is_none_or(|f| !matches!(f.ty, FieldType::Text | FieldType::Id)) {
        out.push((
            "/view/labelField".into(),
            Code::Ref,
            format!("{:?} is not a text field", v.label_field),
        ));
    }
    if let Some(r) = &v.revision {
        if get(r).is_none_or(|f| f.ty != FieldType::Int || f.derived) {
            out.push((
                "/view/revision".into(),
                Code::Ref,
                format!("{r:?} is not a declared int field"),
            ));
        }
    }
    for (i, s) in app.collection.sortable.iter().enumerate() {
        if !shown.contains(s) {
            out.push((
                format!("/collection/sortable/{i}"),
                Code::Range,
                format!("{s:?} is sortable but not a shown column"),
            ));
        }
    }
    out
}

fn spec(c: &Collection) -> &TableSpec {
    match &c.app.view {
        super::ViewSpec::Table(v) => v,
        super::ViewSpec::Cards(_) => unreachable!("table::build on cards"),
    }
}

fn kind(t: FieldType) -> u8 {
    match t {
        FieldType::Int => 1,
        FieldType::Money => 2,
        FieldType::Enum => 3,
        FieldType::Timestamp => 4,
        _ => 0,
    }
}

pub(crate) fn group3(n: u64) -> String {
    let d = n.to_string();
    let mut o = String::with_capacity(d.len() + d.len() / 3);
    let first = d.len() % 3;
    for (i, ch) in d.chars().enumerate() {
        if i != 0 && (i + 3 - first) % 3 == 0 {
            o.push('.');
        }
        o.push(ch);
    }
    o
}

fn fmt(c: &Collection, f: &Field, v: &Value) -> String {
    match f.ty {
        FieldType::Int => group3(v.as_u64().unwrap_or(0)),
        FieldType::Money => format!("Gs. {}", group3(v.as_u64().unwrap_or(0))),
        FieldType::Enum => {
            let id = v.as_str().unwrap_or("");
            c.enums[&f.name]
                .iter()
                .find(|(i, _)| i == id)
                .map_or(id.to_owned(), |(_, l)| l.clone())
        }
        FieldType::Bool => v.to_string(),
        _ => v.as_str().unwrap_or("").to_owned(),
    }
}

/// Records with derived fields appended (same arithmetic as collection.js).
fn full_rows(c: &Collection) -> Vec<Vec<Value>> {
    c.records
        .iter()
        .map(|r| {
            let mut r = r.clone();
            for d in &c.app.collection.derived {
                let a = r[c.idx(&d.of[0])].as_u64().unwrap_or(0);
                let b = r[c.idx(&d.of[1])].as_u64().unwrap_or(0);
                r.push(json!(match d.op {
                    super::Op::Sub => a.saturating_sub(b),
                    super::Op::Mul => a.saturating_mul(b),
                }));
            }
            r
        })
        .collect()
}

/// Same order as cCompare in collection.js, valid only for numeric keys
/// and ASCII text (JS lowercases and folds accents; for ASCII both agree).
fn presort(c: &Collection, rows: &mut [Vec<Value>]) -> bool {
    let keys: Vec<(usize, bool, i8)> = c
        .app
        .collection
        .sort
        .iter()
        .map(|s| {
            let f = c.field(&s.field).expect("resolved");
            (
                f.index,
                f.ty.numeric(),
                if s.direction == Direction::Asc { 1 } else { -1 },
            )
        })
        .collect();
    let ascii = rows.iter().all(|r| {
        keys.iter()
            .all(|(i, num, _)| *num || r[*i].as_str().is_some_and(str::is_ascii))
    });
    if !ascii {
        return false;
    }
    let k = c.key();
    let norm = |v: &Value| v.as_str().unwrap_or("").trim().to_ascii_lowercase();
    rows.sort_by(|a, b| {
        for (i, num, d) in &keys {
            let o = if *num {
                a[*i].as_u64().cmp(&b[*i].as_u64())
            } else {
                norm(&a[*i]).cmp(&norm(&b[*i]))
            };
            if o != Ordering::Equal {
                return if *d > 0 { o } else { o.reverse() };
            }
        }
        a[k].as_str().cmp(&b[k].as_str())
    });
    true
}

fn row_html(h: &mut String, c: &Collection, v: &TableSpec, r: &[Value], pos: usize) {
    let lf = c.field(&v.label_field).expect("resolved");
    let name = fmt(c, lf, &r[lf.index]);
    let _ = write!(h, "<tr aria-rowindex=\"{}\" data-key=\"", pos + 2);
    escape_attr(r[c.key()].as_str().unwrap_or(""), h);
    h.push_str("\">");
    if v.selection {
        h.push_str("<td class=\"c-sel\"><input type=\"checkbox\" aria-label=\"Seleccionar ");
        escape_attr(&name, h);
        h.push_str("\"></td>");
    }
    for col in &v.columns {
        let f = c.field(&col.field).expect("resolved");
        let text = fmt(c, f, &r[f.index]);
        h.push_str(if f.ty.numeric() {
            "<td class=\"n\">"
        } else {
            "<td>"
        });
        if v.edit.contains(&col.field) {
            let _ = write!(
                h,
                "<button type=\"button\" class=\"ed\" data-f=\"{}\" aria-label=\"",
                f.index
            );
            escape_attr(
                &format!("{} {name}: {text}. Enter para editar", col.label),
                h,
            );
            h.push_str("\">");
            escape_text(&text, h);
            h.push_str("</button>");
        } else {
            escape_text(&text, h);
        }
        h.push_str("</td>");
    }
    h.push_str("</tr>\n");
}

fn width(f: &Field, label_field: &str) -> Option<&'static str> {
    match f.ty {
        FieldType::Text if f.name == label_field => Some("9rem"),
        FieldType::Text => None,
        FieldType::Id | FieldType::Enum => Some("8rem"),
        FieldType::Int => Some("7rem"),
        FieldType::Money => Some("9.5rem"),
        FieldType::Timestamp => Some("11rem"),
        FieldType::Bool => Some("5rem"),
    }
}

pub const CSS: &str = "[hidden]{display:none!important}\n\
body{font:1rem system-ui;color:#291641;background:#faf8ff;margin:3vw}\n\
main{max-width:84rem;margin:auto}\n\
.bar label{display:inline-block;margin:.3rem}\n\
input,select{font:inherit;padding:.5rem;border:1px solid #8568a3;border-radius:.6rem}\n\
#totals{margin:.5rem .3rem}\n\
#list{height:70vh;overflow:auto;border:1px solid #e8def4;border-radius:1rem;background:white;overflow-anchor:none}\n\
table{border-collapse:separate;border-spacing:0;width:100%;min-width:92rem;table-layout:fixed}\n\
th,td{box-sizing:border-box;padding:.25rem .5rem;border-bottom:1px solid #e8def4;text-align:left;vertical-align:middle;overflow-wrap:anywhere}\n\
thead th{position:sticky;top:0;background:white;z-index:1;font-weight:600}\n\
tbody tr{height:3.25rem}\n\
.n{text-align:right;font-variant-numeric:tabular-nums}\n\
th button{font:inherit;font-weight:600;background:none;border:0;padding:.25rem;min-height:44px;color:inherit;text-align:inherit;cursor:pointer}\n\
th[aria-sort=ascending] button::after{content:\" \\2191\"}\n\
th[aria-sort=descending] button::after{content:\" \\2193\"}\n\
td button{font:inherit;min-height:44px;min-width:44px;width:100%;text-align:right;background:none;border:1px solid transparent;border-radius:.4rem;padding:0 .4rem;color:inherit}\n\
td button:hover,td button:focus{border-color:#8568a3}\n\
.ed-in{width:100%;box-sizing:border-box;text-align:right;min-height:44px}\n\
.err{display:block;color:#a1001f;font-size:.8rem;text-align:left}\n\
.err:empty{display:none}\n\
input[type=checkbox]{width:1.25rem;height:1.25rem;margin:.6rem}\n\
.c-sel{width:3.5rem;text-align:center;padding:0}\n\
tbody .sp,tbody .sp td{height:auto;padding:0;border:0}\n\
tr.pending td{opacity:.7}\n\
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}\n";

#[allow(clippy::too_many_lines)]
pub(crate) fn build(c: &Collection) -> Result<Built, Failure> {
    let v = spec(c);
    let a = &c.app;
    let col = &a.collection;
    let api = a.data.kind == DataKind::Api;
    let mut rows = full_rows(c);
    // API data arrives at runtime in server order: only snapshot rows can be presorted.
    let presorted = col.sort.is_empty() || (!api && presort(c, &mut rows));
    let declared = c.fields.iter().filter(|f| !f.derived).count();
    let ncol = v.columns.len() + usize::from(v.selection);
    let lf = c.field(&v.label_field).expect("resolved");
    // ---- HTML
    let mut h = String::with_capacity(4096 + rows.len() * 160);
    h.push_str("<!doctype html>\n<html lang=\"");
    escape_attr(a.lang.as_str(), &mut h);
    h.push_str("\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>");
    escape_text(&a.title, &mut h);
    h.push_str("</title>\n<link rel=\"stylesheet\" href=\"app.css\"><script defer src=\"app.js\"></script>\n<main><h1>");
    escape_text(&a.title, &mut h);
    h.push_str("</h1>\n<div class=\"bar\">");
    if !col.search.is_empty() {
        let _ = write!(
            h,
            "<label>{T_SEARCH} <input type=\"search\" id=\"q\"></label>"
        );
    }
    for (j, f) in col.filters.iter().enumerate() {
        let label = v
            .columns
            .iter()
            .find(|x| &x.field == f)
            .map_or(f.as_str(), |x| x.label.as_str());
        h.push_str("<label>");
        escape_text(label, &mut h);
        let _ = write!(
            h,
            " <select id=\"f{j}\"><option value=\"\">{T_ALL}</option>"
        );
        for (id, l) in &c.enums[f] {
            h.push_str("<option value=\"");
            escape_attr(id, &mut h);
            h.push_str("\">");
            escape_text(l, &mut h);
            h.push_str("</option>");
        }
        h.push_str("</select></label>");
    }
    if api {
        h.push_str(" <button type=\"button\" id=\"refresh\">Actualizar</button>");
    }
    h.push_str("</div>\n<p id=\"totals\" role=\"status\">");
    if api {
        h.push_str(T_LOADING);
    } else {
        let mut t = format!("{} coincidencias", group3(rows.len() as u64));
        for tot in &v.totals {
            let f = c.field(&tot.sum).expect("resolved");
            let sum: u64 = rows.iter().map(|r| r[f.index].as_u64().unwrap_or(0)).sum();
            let _ = write!(t, " · {}: {}", tot.label, fmt(c, f, &json!(sum)));
        }
        if v.selection {
            t.push_str(" · 0 seleccionados");
        }
        escape_text(&t, &mut h);
    }
    h.push_str("</p>\n<p id=\"note\" class=\"sr\" role=\"status\"></p>\n");
    if api {
        h.push_str("<p id=\"state\" role=\"status\"></p>\n");
    }
    h.push_str("<div id=\"list\" role=\"region\" aria-label=\"");
    escape_attr(&a.title, &mut h);
    let _ = write!(
        h,
        "\" tabindex=\"-1\"><table id=\"grid\" aria-rowcount=\"{}\"><colgroup>",
        rows.len() + 1
    );
    if v.selection {
        h.push_str("<col style=\"width:3.5rem\">");
    }
    for x in &v.columns {
        let f = c.field(&x.field).expect("resolved");
        match width(f, &v.label_field) {
            Some(w) => {
                let _ = write!(h, "<col style=\"width:{w}\">");
            }
            None => h.push_str("<col>"),
        }
    }
    h.push_str("</colgroup>\n<thead><tr aria-rowindex=\"1\">");
    if v.selection {
        let _ = write!(
            h,
            "<th scope=\"col\" class=\"c-sel\"><input type=\"checkbox\" id=\"all\" aria-label=\"{T_SELECT_ALL}\"></th>"
        );
    }
    let first_sort = col.sort.first();
    for x in &v.columns {
        let f = c.field(&x.field).expect("resolved");
        let cls = if f.ty.numeric() { " class=\"n\"" } else { "" };
        if col.sortable.contains(&x.field) {
            let state = match first_sort {
                Some(s) if s.field == x.field && s.direction == Direction::Asc => "ascending",
                Some(s) if s.field == x.field => "descending",
                _ => "none",
            };
            let _ = write!(
                h,
                "<th scope=\"col\"{cls} aria-sort=\"{state}\" data-f=\"{}\"><button type=\"button\" data-sort=\"{}\">",
                f.index, f.index
            );
            escape_text(&x.label, &mut h);
            h.push_str("</button></th>");
        } else {
            let _ = write!(h, "<th scope=\"col\"{cls}>");
            escape_text(&x.label, &mut h);
            h.push_str("</th>");
        }
    }
    let measured = col.renderer == Renderer::Measured;
    let baked = if api {
        0
    } else if measured {
        rows.len().min(COLD_ROWS)
    } else {
        rows.len()
    };
    let rest_px = f64::from(u32::try_from(rows.len() - baked).unwrap_or(u32::MAX)) * ROW_REM * 16.0;
    let _ = write!(
        h,
        "</tr></thead>\n<tbody id=\"rows\"><tr class=\"sp\" aria-hidden=\"true\"><td colspan=\"{ncol}\" style=\"height:0px\"></td></tr>\n"
    );
    for (p, r) in rows.iter().take(baked).enumerate() {
        row_html(&mut h, c, v, r, p);
    }
    let _ = writeln!(
        h,
        "<tr class=\"sp\" aria-hidden=\"true\"><td colspan=\"{ncol}\" style=\"height:{rest_px}px\"></td></tr></tbody></table></div>"
    );
    let _ = writeln!(
        h,
        "<p id=\"empty\" role=\"status\"{}>{T_EMPTY}</p>",
        if rows.is_empty() && !api {
            ""
        } else {
            " hidden"
        }
    );
    if !api {
        let data: Vec<Value> = rows
            .iter()
            .map(|r| Value::Array(r[..declared].to_vec()))
            .collect();
        h.push_str("<script type=\"application/json\" id=\"data\">");
        h.push_str(&inert_json(&Value::Array(data)));
        h.push_str("</script>");
    }
    h.push_str("</main></html>\n");

    // ---- constants
    let num: Vec<u8> = c.fields.iter().map(|f| u8::from(f.ty.numeric())).collect();
    let cols: Vec<Value> = v
        .columns
        .iter()
        .map(|x| {
            let f = c.field(&x.field).expect("resolved");
            json!([f.index, kind(f.ty), x.label])
        })
        .collect();
    let mut edit = serde_json::Map::new();
    for e in &v.edit {
        let f = c.field(e).expect("resolved");
        let floor = col
            .fields
            .iter()
            .find(|x| x.at_most.as_deref() == Some(e.as_str()))
            .map_or(-1, |x| i64::try_from(c.idx(&x.name)).unwrap_or(-1));
        edit.insert(
            f.index.to_string(),
            json!([f.min.unwrap_or(0), f.max.unwrap_or(MAX_SAFE), floor]),
        );
    }
    let mut enum_l = serde_json::Map::new();
    for (name, list) in &c.enums {
        let m: serde_json::Map<String, Value> =
            list.iter().map(|(i, l)| (i.clone(), json!(l))).collect();
        enum_l.insert(c.idx(name).to_string(), Value::Object(m));
    }
    let totals: Vec<Value> = v
        .totals
        .iter()
        .map(|t| {
            let f = c.field(&t.sum).expect("resolved");
            json!([f.index, t.label, kind(f.ty)])
        })
        .collect();
    let sort0: Vec<Value> = col
        .sort
        .iter()
        .map(|s| {
            json!([
                c.idx(&s.field),
                if s.direction == Direction::Asc { 1 } else { -1 }
            ])
        })
        .collect();
    let derived: Vec<Value> = col
        .derived
        .iter()
        .map(|d| {
            json!([
                c.idx(&d.name),
                match d.op {
                    super::Op::Sub => "sub",
                    super::Op::Mul => "mul",
                },
                c.idx(&d.of[0]),
                c.idx(&d.of[1])
            ])
        })
        .collect();
    let idx = |l: &[String]| json!(l.iter().map(|x| c.idx(x)).collect::<Vec<_>>());
    let t = json!({
        "select": "Seleccionar ", "editHint": ". Enter para editar", "matches": " coincidencias",
        "selected": " seleccionados", "hidden": " ocultos por el filtro",
        "errInt": "Ingrese un número entero entre {min} y {max}",
        "errFloor": "No puede ser menor que lo reservado ({v})",
        "errTotal": "El total superaría el máximo seguro",
        "editHidden": "La edición de {name} sigue abierta; el filtro ocultó la fila",
        "editGone": "El registro en edición ya no existe",
        "moved": "{name} pasó a la posición {p}",
        "loading": T_LOADING, "empty": T_EMPTY, "ready": "", "refreshing": "Actualizando…",
        "failed": "No se pudo cargar. Se muestran los últimos datos", "failedEmpty": "No se pudo cargar",
        "retry": "Reintentar", "stale": "Datos desactualizados", "conflict": "Otro cambio llegó primero. Valor actual: {v}. Revise y vuelva a guardar.",
        "saveFailed": "No se pudo guardar; se restauró el valor anterior", "invalidData": "Respuesta inválida del servidor",
        "deleted": "El registro fue eliminado", "busy": "Guardando el cambio anterior; espere",
    });
    let mut k = String::new();
    let _ = writeln!(
        k,
        "const DOC = false, FULL = {}, API = {api}, PENDING = {api}, EST0 = {}, PAGE = 50, INVALID_LIMIT = 8, LIST_ID = \"list\", ROW_REM = {ROW_REM};",
        !measured,
        ROW_REM * 16.0
    );
    let _ = writeln!(
        k,
        "const KEY = {}, SEARCH_F = {}, EXACT_F = {}, NUM_F = {}, SORT0 = {}, PRESORTED = {presorted}, DERIVED = {}, DERIVED_AT = {declared};",
        c.key(),
        idx(&col.search),
        idx(&col.filters),
        json!(num),
        json!(sort0),
        json!(derived)
    );
    let _ = writeln!(
        k,
        "const COLS = {}, EDIT = {}, ENUM_L = {}, TOTALS = {}, SEL = {}, REV = {}, NAME_F = {}, MAX_TOTAL = {MAX_SAFE}, PREFIX = \"Gs. \";",
        json!(cols),
        Value::Object(edit),
        Value::Object(enum_l),
        json!(totals),
        v.selection,
        v.revision
            .as_deref()
            .map_or(-1, |r| i64::try_from(c.idx(r)).unwrap_or(-1)),
        lf.index
    );
    let _ = writeln!(k, "const T = {t};");
    k.push_str("const PAGES = \"P\u{e1}ginas\", PREV = \"Anterior\", NEXT = \"Siguiente\";\n");
    if api {
        let _ = writeln!(
            k,
            "const ENDPOINT = {};",
            js_str(a.data.endpoint.as_deref().unwrap_or(""))
        );
        let fields: Vec<Value> = c
            .fields
            .iter()
            .filter(|f| !f.derived)
            .map(|f| {
                json!([
                    f.name,
                    kind_api(f.ty),
                    f.min.unwrap_or(0),
                    f.max.unwrap_or(MAX_SAFE)
                ])
            })
            .collect();
        let at_most: Vec<Value> = col
            .fields
            .iter()
            .filter_map(|f| {
                f.at_most
                    .as_ref()
                    .map(|t| json!([c.idx(&f.name), c.idx(t)]))
            })
            .collect();
        let enums: serde_json::Map<String, Value> = c
            .enums
            .iter()
            .map(|(n, l)| {
                (
                    c.idx(n).to_string(),
                    json!(l.iter().map(|(i, _)| i).collect::<Vec<_>>()),
                )
            })
            .collect();
        let _ = writeln!(
            k,
            "const API_FIELDS = {}, API_AT_MOST = {}, API_ENUMS = {}, MAX_RECORDS = {};",
            json!(fields),
            json!(at_most),
            Value::Object(enums),
            col.max_records
        );
    }
    let mut parts: Vec<(&Fragment, String)> = vec![
        (
            &runtime::COLLECTION,
            format!(
                "collection keyed by {:?}: {} search, {} exact filters, {} sortable",
                col.key,
                col.search.len(),
                col.filters.len(),
                col.sortable.len()
            ),
        ),
        (
            &runtime::MEASURED_CORE,
            "range math (also bounds the full renderer's pin logic)".into(),
        ),
        (
            &runtime::VIEW_TABLE,
            format!(
                "view table: {} columns, {} editable, selection {}",
                v.columns.len(),
                v.edit.len(),
                v.selection
            ),
        ),
        (
            &runtime::MEASURED,
            if measured {
                "renderer measured".into()
            } else {
                "renderer full (FULL = true: mounts every row, no observers)".into()
            },
        ),
    ];
    if api {
        parts.push((
            &runtime::TRANSPORT,
            format!("data api {}", a.data.endpoint.as_deref().unwrap_or("")),
        ));
    }
    if a.debug_hooks {
        let names: Vec<&str> = c.fields.iter().map(|f| f.name.as_str()).collect();
        let idx: serde_json::Map<String, Value> = c
            .fields
            .iter()
            .map(|f| (f.name.clone(), json!(f.index)))
            .collect();
        let _ = writeln!(
            k,
            "const FIELD_NAMES = {}, API_FIELDS_IDX = {};",
            json!(names),
            Value::Object(idx)
        );
        parts.push((&runtime::HOOKS, "debugHooks".into()));
        parts.push((&runtime::HOOKS_TABLE, "debugHooks".into()));
    }
    let boot = if api {
        "vStart();\ntStart();\n"
    } else {
        "vStart();\n"
    };
    let script = runtime::assemble(&k, &parts, boot);
    super::check_budget(&c.app_name, a.budgets, script.js.as_bytes())?;
    let fragments = script.manifest;
    let files = vec![
        ("index.html".to_owned(), h.into_bytes()),
        ("app.css".to_owned(), {
            // Full mounts every row and keeps no anchor of its own: let the
            // browser's native scroll anchoring work (measured turns it off).
            let mut css = CSS.to_owned();
            if c.app.collection.renderer == Renderer::Full {
                css.push_str("#list{overflow-anchor:auto}\n");
            }
            css.into_bytes()
        }),
        ("app.js".to_owned(), script.js.into_bytes()),
        (
            "fragments.json".to_owned(),
            (serde_json::to_string_pretty(&fragments).expect("json") + "\n").into_bytes(),
        ),
    ];
    let ir = super::ir::collection_ir(c, "table", &fragments);
    Ok(Built {
        files,
        ir,
        fragments,
        inputs: c.inputs.clone(),
    })
}

fn kind_api(t: FieldType) -> &'static str {
    match t {
        FieldType::Id => "id",
        FieldType::Text => "text",
        FieldType::Enum => "enum",
        FieldType::Int | FieldType::Money => "int",
        FieldType::Bool => "bool",
        FieldType::Timestamp => "time",
    }
}
