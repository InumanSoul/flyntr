//! Flyntr Phase 4 experimental input (`"version": 3`). The v1 and v2
//! readers and output contracts are untouched; a version-3 file is the only
//! way in. Two kinds:
//!
//! - `collection`: one keyed collection (typed fields, search, exact
//!   filters, sortable fields) projected as `cards` (catalog) or `table`
//!   (inventory), rendered `measured` or `full`, fed by a snapshot file or
//!   a local API.
//! - `site`: static pages from content files (documentation).
//!
//! Field names and types are resolved before emission. Unknown keys,
//! unknown fields, duplicate or missing keys, non-sortable sort keys and
//! incompatible renderer requirements fail with stable codes and JSON
//! pointers. There is no expression language: derived fields use a closed
//! set of operations.

// Emitters index records by field position (r, k, t, p, g, ...) and build
// documents in long linear functions; splitting them would hide the output
// order. Same allowances as src/v2.
#![allow(clippy::many_single_char_names, clippy::too_many_lines)]

pub mod cards;
pub mod ir;
pub mod out;
pub mod runtime;
pub mod site;
pub mod table;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::diagnostics::{Code, Diagnostic, Failure};
use crate::source::{self, Currency, Lang};
use crate::v2::text_problem_v2;

/// Largest record file accepted (50,000 inventory records, compact JSON).
pub const MAX_DATA_BYTES: u64 = 32 * 1024 * 1024;
/// `Number.MAX_SAFE_INTEGER`: every integer, product and total must fit.
pub const MAX_SAFE: u64 = (1 << 53) - 1;

// ------------------------------------------------------------------ spec

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum CollectionKind {
    Collection,
}

#[derive(Debug, Clone)]
#[allow(clippy::large_enum_variant)] // parsed once per build, never stored in bulk
pub enum AppV3 {
    Collection(CollectionApp),
    Site(site::SiteApp),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CollectionApp {
    /// Always "collection" (dispatch happens before parsing; kept so the
    /// struct parses the file directly and serde reports line:column).
    #[allow(dead_code)]
    kind: CollectionKind,
    pub version: u8,
    pub title: String,
    pub lang: Lang,
    pub currency: Currency,
    pub data: DataSpec,
    pub collection: CollectionSpec,
    pub view: ViewSpec,
    pub requirements: crate::source::Requirements,
    #[serde(default)]
    pub budgets: Budgets,
    /// Expose probe hooks (`window.__flyntr`). Never in benchmark builds.
    #[serde(default)]
    pub debug_hooks: bool,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Budgets {
    #[serde(default)]
    pub max_js_gzip_bytes: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DataKind {
    /// Records are compiled into the page.
    Snapshot,
    /// Records come from `GET <endpoint>` at runtime (local mock only).
    Api,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DataSpec {
    pub kind: DataKind,
    /// JSON object file, relative to app.json. For `api` it supplies only
    /// enum labels (records are fetched).
    pub file: PathBuf,
    /// Key of the records array in `file`.
    pub records: String,
    /// Enum field -> key of its `[{id, label}]` array in `file`.
    #[serde(default)]
    pub enums: BTreeMap<String, String>,
    /// Same-origin route for `api`, relative to the page (e.g. `v1/products`).
    #[serde(default)]
    pub endpoint: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FieldType {
    Id,
    Text,
    Enum,
    Int,
    Money,
    Bool,
    Timestamp,
}

impl FieldType {
    pub fn numeric(self) -> bool {
        matches!(self, FieldType::Int | FieldType::Money)
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FieldSpec {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: FieldType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<u64>,
    /// Integer bounded by another integer field of the same record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at_most: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Op {
    Sub,
    Mul,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DerivedSpec {
    pub name: String,
    pub op: Op,
    pub of: [String; 2],
    #[serde(rename = "type")]
    pub ty: FieldType,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Asc,
    Desc,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SortSpec {
    pub field: String,
    pub direction: Direction,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Renderer {
    Measured,
    Full,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CollectionSpec {
    pub key: String,
    /// Declared upper bound on records (also for API refreshes); used for
    /// the aggregate bound check.
    pub max_records: u64,
    pub fields: Vec<FieldSpec>,
    #[serde(default)]
    pub derived: Vec<DerivedSpec>,
    #[serde(default)]
    pub search: Vec<String>,
    /// Exact-match filters (enum fields).
    #[serde(default)]
    pub filters: Vec<String>,
    #[serde(default)]
    pub sortable: Vec<String>,
    /// Initial order; ID is always the final tie-break.
    #[serde(default)]
    pub sort: Vec<SortSpec>,
    pub renderer: Renderer,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum ViewSpec {
    Cards(cards::CardsSpec),
    Table(table::TableSpec),
}

// ----------------------------------------------------------- validated

/// One resolved field: declared or derived, with its record index.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: FieldType,
    pub index: usize,
    pub derived: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<u64>,
}

/// Resolved, validated collection.
#[derive(Debug, Clone)]
pub struct Collection {
    pub app: CollectionApp,
    pub app_name: String,
    pub fields: Vec<Field>,
    /// Records as arrays in declared field order (no derived values).
    pub records: Vec<Vec<Value>>,
    pub enums: BTreeMap<String, Vec<(String, String)>>,
    pub inputs: Vec<PathBuf>,
}

impl Collection {
    pub fn field(&self, name: &str) -> Option<&Field> {
        self.fields.iter().find(|f| f.name == name)
    }
    pub fn idx(&self, name: &str) -> usize {
        self.field(name).map_or(usize::MAX, |f| f.index)
    }
    pub fn key(&self) -> usize {
        self.idx(&self.app.collection.key)
    }
}

/// At most this many diagnostics are reported; the rest are counted.
pub const MAX_DIAGNOSTICS: usize = 50;

fn cap(mut list: Vec<Diagnostic>) -> Vec<Diagnostic> {
    if list.len() > MAX_DIAGNOSTICS {
        let more = list.len() - MAX_DIAGNOSTICS;
        let file = list[0].file.clone();
        list.truncate(MAX_DIAGNOSTICS);
        let code = list[0].code;
        list.push(Diagnostic::new(
            code,
            &file,
            "",
            format!("{more} more problems not shown"),
        ));
    }
    list
}

struct Errs<'a> {
    name: &'a str,
    list: Vec<Diagnostic>,
}

impl Errs<'_> {
    fn push(&mut self, code: Code, ptr: impl Into<String>, msg: impl Into<String>) {
        self.list.push(Diagnostic::new(code, self.name, ptr, msg));
    }
    fn done(self) -> Result<(), Failure> {
        if self.list.is_empty() {
            Ok(())
        } else {
            Err(Failure(cap(self.list)))
        }
    }
}

/// Probe `version` and `kind`; true if this is a Flyntr version-3 file.
/// Both are required: a file with `"version": 3` but no `kind` keeps the
/// historical v1/v2 answer (`E_VERSION` at `/version`), which the frozen
/// CLI tests assert.
pub fn is_v3(text: &str) -> bool {
    serde_json::from_str::<Value>(text).ok().is_some_and(|v| {
        v.get("version").and_then(Value::as_u64) == Some(3)
            && v.get("kind").is_some_and(Value::is_string)
    })
}

/// Parse a version-3 app strictly.
///
/// # Errors
/// `E_PARSE` (shape, unknown keys) and `E_VERSION`.
pub fn parse_app(text: &str, name: &str) -> Result<AppV3, Failure> {
    // Dispatch on `kind`, then parse the concrete struct from the text so
    // shape errors keep their line:column (internally tagged enums lose it).
    let kind = serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|v| v.get("kind").and_then(Value::as_str).map(str::to_owned));
    let app = match kind.as_deref() {
        Some("collection") => AppV3::Collection(source::parse(text, name)?),
        Some("site") => AppV3::Site(source::parse(text, name)?),
        _ => {
            return Err(Diagnostic::new(
                Code::Range,
                name,
                "/kind",
                "expected \"collection\" or \"site\"",
            )
            .into());
        }
    };
    let v = match &app {
        AppV3::Collection(c) => c.version,
        AppV3::Site(s) => s.version,
    };
    if v != 3 {
        return Err(Diagnostic::new(Code::Version, name, "/version", "expected 3").into());
    }
    Ok(app)
}

pub(crate) fn read_input(path: &Path, cap: u64) -> Result<String, Failure> {
    let name = source::display_name(path);
    let io = |m: String| Failure::from(Diagnostic::new(Code::Io, &name, "", m));
    let meta = fs::symlink_metadata(path).map_err(|e| io(format!("cannot read: {e}")))?;
    if meta.file_type().is_symlink() {
        return Err(io("refusing to follow a symbolic link".into()));
    }
    if !meta.is_file() {
        return Err(io("not a regular file".into()));
    }
    if meta.len() > cap {
        return Err(io(format!("larger than {cap} bytes")));
    }
    fs::read_to_string(path).map_err(|e| io(format!("cannot read: {e}")))
}

/// Resolve `rel` against the spec's directory. Absolute paths are refused.
pub(crate) fn resolve(
    app_path: &Path,
    rel: &Path,
    name: &str,
    ptr: &str,
) -> Result<PathBuf, Failure> {
    if rel.is_absolute() || rel.as_os_str().is_empty() {
        return Err(
            Diagnostic::new(Code::Range, name, ptr, "must be a non-empty relative path").into(),
        );
    }
    Ok(app_path.parent().unwrap_or(Path::new(".")).join(rel))
}

/// Load and validate a collection app and its records.
///
/// # Errors
/// Every semantic problem is collected; I/O stops early.
pub fn load_collection(app_path: &Path, app: CollectionApp) -> Result<Collection, Failure> {
    let name = source::display_name(app_path);
    let fields = resolve_fields(&app, &name)?;
    let data_path = resolve(app_path, &app.data.file, &name, "/data/file")?;
    let data_name = source::display_name(&data_path);
    let text = read_input(&data_path, MAX_DATA_BYTES)?;
    let doc: Value = serde_json::from_str(&text)
        .map_err(|e| Failure::from(Diagnostic::new(Code::Parse, &data_name, "", e.to_string())))?;
    let Value::Object(doc) = doc else {
        return Err(Diagnostic::new(Code::Parse, &data_name, "", "expected an object").into());
    };
    let enums = load_enums(&app, &fields, &doc, &name, &data_name)?;
    let records = if app.data.kind == DataKind::Snapshot {
        load_records(&app, &fields, &enums, &doc, &data_name)?
    } else {
        Vec::new()
    };
    Ok(Collection {
        app,
        app_name: name,
        fields,
        records,
        enums,
        inputs: vec![app_path.to_path_buf(), data_path],
    })
}

#[allow(clippy::too_many_lines)]
fn resolve_fields(app: &CollectionApp, name: &str) -> Result<Vec<Field>, Failure> {
    let c = &app.collection;
    let mut e = Errs {
        name,
        list: Vec::new(),
    };
    let mut fields: Vec<Field> = Vec::new();
    let mut seen = BTreeSet::new();
    for (i, f) in c.fields.iter().enumerate() {
        let ptr = format!("/collection/fields/{i}");
        if !is_ident(&f.name) {
            e.push(
                Code::Range,
                format!("{ptr}/name"),
                "must be an identifier [A-Za-z][A-Za-z0-9]*",
            );
        }
        if !seen.insert(f.name.clone()) {
            e.push(
                Code::Dup,
                format!("{ptr}/name"),
                format!("duplicate field {:?}", f.name),
            );
        }
        let bounded = f.ty.numeric();
        if !bounded && (f.min.is_some() || f.max.is_some() || f.at_most.is_some()) {
            e.push(
                Code::Range,
                &ptr,
                "min, max and atMost apply to int and money fields only",
            );
        }
        if bounded && f.max.is_none() {
            e.push(
                Code::Range,
                format!("{ptr}/max"),
                "numeric fields need an explicit max",
            );
        }
        if let (Some(lo), Some(hi)) = (f.min, f.max) {
            if lo > hi {
                e.push(Code::Range, format!("{ptr}/min"), "min exceeds max");
            }
        }
        if f.max.is_some_and(|m| m > MAX_SAFE) {
            e.push(
                Code::Range,
                format!("{ptr}/max"),
                "exceeds Number.MAX_SAFE_INTEGER",
            );
        }
        fields.push(Field {
            name: f.name.clone(),
            ty: f.ty,
            index: i,
            derived: false,
            min: f.min,
            max: f.max,
        });
    }
    for (i, f) in c.fields.iter().enumerate() {
        if let Some(t) = &f.at_most {
            match fields.iter().find(|x| &x.name == t) {
                Some(x) if x.ty.numeric() && x.name != f.name => {}
                _ => e.push(
                    Code::Ref,
                    format!("/collection/fields/{i}/atMost"),
                    format!("{t:?} is not another numeric field"),
                ),
            }
        }
    }
    let base = fields.len();
    for (i, d) in c.derived.iter().enumerate() {
        let ptr = format!("/collection/derived/{i}");
        if !is_ident(&d.name) || !seen.insert(d.name.clone()) {
            e.push(
                Code::Dup,
                format!("{ptr}/name"),
                format!("{:?} is not a new identifier", d.name),
            );
        }
        if !d.ty.numeric() {
            e.push(
                Code::Range,
                format!("{ptr}/type"),
                "derived fields are int or money",
            );
        }
        let mut bound: Option<u64> = None;
        let mut ok = true;
        for (j, src) in d.of.iter().enumerate() {
            match fields.iter().find(|x| &x.name == src) {
                Some(x) if x.ty.numeric() => {
                    let m = x.max.unwrap_or(MAX_SAFE);
                    bound = Some(match (bound, d.op) {
                        (None, _) => m,
                        (Some(b), Op::Mul) => b.saturating_mul(m),
                        (Some(b), Op::Sub) => b,
                    });
                }
                _ => {
                    ok = false;
                    e.push(
                        Code::Ref,
                        format!("{ptr}/of/{j}"),
                        format!("{src:?} is not a numeric field"),
                    );
                }
            }
        }
        if ok && d.op == Op::Sub {
            // a - b must not go negative: b must be bounded by a.
            let b = c.fields.iter().find(|x| x.name == d.of[1]);
            if b.and_then(|b| b.at_most.as_deref()) != Some(d.of[0].as_str()) {
                e.push(
                    Code::Range,
                    format!("{ptr}/of/1"),
                    format!(
                        "{:?} must declare atMost {:?} so the difference is never negative",
                        d.of[1], d.of[0]
                    ),
                );
            }
        }
        if bound.is_some_and(|b| b > MAX_SAFE) {
            e.push(
                Code::Range,
                &ptr,
                "maximum value exceeds Number.MAX_SAFE_INTEGER",
            );
        }
        if let Some(b) = bound {
            if b.saturating_mul(c.max_records) > MAX_SAFE {
                e.push(
                    Code::Range,
                    &ptr,
                    format!(
                        "a total over maxRecords ({}) could exceed Number.MAX_SAFE_INTEGER",
                        c.max_records
                    ),
                );
            }
        }
        fields.push(Field {
            name: d.name.clone(),
            ty: d.ty,
            index: base + i,
            derived: true,
            min: Some(0),
            max: bound,
        });
    }
    let find = |n: &str| fields.iter().find(|f| f.name == n);
    match find(&c.key) {
        Some(f) if f.ty == FieldType::Id && !f.derived => {}
        _ => e.push(
            Code::Ref,
            "/collection/key",
            format!("{:?} is not an id field", c.key),
        ),
    }
    if fields.iter().filter(|f| f.ty == FieldType::Id).count() > 1 {
        e.push(Code::Range, "/collection/fields", "exactly one id field");
    }
    for (i, s) in c.search.iter().enumerate() {
        match find(s) {
            Some(f) if matches!(f.ty, FieldType::Text | FieldType::Id) => {}
            Some(_) => e.push(
                Code::Range,
                format!("/collection/search/{i}"),
                format!("{s:?} is not searchable text"),
            ),
            None => e.push(
                Code::Ref,
                format!("/collection/search/{i}"),
                format!("unknown field {s:?}"),
            ),
        }
    }
    for (i, s) in c.filters.iter().enumerate() {
        match find(s) {
            Some(f) if f.ty == FieldType::Enum => {}
            Some(_) => e.push(
                Code::Range,
                format!("/collection/filters/{i}"),
                format!("{s:?} is not an enum field"),
            ),
            None => e.push(
                Code::Ref,
                format!("/collection/filters/{i}"),
                format!("unknown field {s:?}"),
            ),
        }
    }
    for (i, s) in c.sortable.iter().enumerate() {
        match find(s) {
            Some(f) if matches!(f.ty, FieldType::Bool | FieldType::Enum) => {
                e.push(
                    Code::Range,
                    format!("/collection/sortable/{i}"),
                    format!("{s:?} ({:?}) is not sortable", f.ty),
                );
            }
            Some(_) => {}
            None => e.push(
                Code::Ref,
                format!("/collection/sortable/{i}"),
                format!("unknown field {s:?}"),
            ),
        }
    }
    for (i, s) in c.sort.iter().enumerate() {
        if !c.sortable.contains(&s.field) {
            e.push(
                Code::Range,
                format!("/collection/sort/{i}/field"),
                format!("{:?} is not declared sortable", s.field),
            );
        }
    }
    for list in [&c.search, &c.filters, &c.sortable] {
        let mut s = BTreeSet::new();
        for x in list {
            if !s.insert(x) {
                e.push(Code::Dup, "/collection", format!("{x:?} listed twice"));
            }
        }
    }
    let wants_partial = app.requirements.all_items_in_html
        || app.requirements.native_find
        || app.requirements.complete_list_in_accessibility_tree;
    if wants_partial && c.renderer == Renderer::Measured {
        e.push(
            Code::Requirement,
            "/collection/renderer",
            "measured mounts a window of rows; allItemsInHtml, nativeFind and completeListInAccessibilityTree need renderer full",
        );
    }
    if app.data.kind == DataKind::Api {
        match app.data.endpoint.as_deref() {
            Some(p)
                if p.starts_with(|c: char| c.is_ascii_alphabetic())
                    && !p.contains("//")
                    && p.chars()
                        .all(|c| c.is_ascii_alphanumeric() || "/-_".contains(c)) => {}
            _ => e.push(
                Code::Range,
                "/data/endpoint",
                "api needs a relative same-origin path like v1/products",
            ),
        }
        if app.requirements.all_items_in_html {
            e.push(
                Code::Requirement,
                "/data/kind",
                "allItemsInHtml needs a snapshot",
            );
        }
    } else if app.data.endpoint.is_some() {
        e.push(
            Code::Range,
            "/data/endpoint",
            "endpoint applies to kind api only",
        );
    }
    for f in app.data.enums.keys() {
        if find(f).is_none_or(|x| x.ty != FieldType::Enum) {
            e.push(
                Code::Ref,
                format!("/data/enums/{f}"),
                format!("{f:?} is not an enum field"),
            );
        }
    }
    for f in fields.iter().filter(|f| f.ty == FieldType::Enum) {
        if !app.data.enums.contains_key(&f.name) {
            e.push(
                Code::Ref,
                "/data/enums",
                format!("enum field {:?} needs a label list", f.name),
            );
        }
    }
    let view_errs = match &app.view {
        ViewSpec::Cards(v) => cards::check(v, app, &fields),
        ViewSpec::Table(v) => table::check(v, app, &fields),
    };
    for (ptr, code, msg) in view_errs {
        e.push(code, ptr, msg);
    }
    if !app.title.chars().any(|c| !c.is_whitespace()) {
        e.push(Code::Range, "/title", "must not be blank");
    } else if let Some(p) = text_problem_v2(&app.title) {
        e.push(Code::Range, "/title", p);
    }
    if app.debug_hooks && c.renderer != Renderer::Measured && matches!(app.view, ViewSpec::Cards(_))
    {
        e.push(
            Code::Range,
            "/debugHooks",
            "cards: probe hooks exist only in the measured renderer (full is the unchanged v2 build)",
        );
    }
    e.done()?;
    Ok(fields)
}

fn is_ident(s: &str) -> bool {
    let mut c = s.chars();
    c.next().is_some_and(|x| x.is_ascii_alphabetic()) && c.all(|x| x.is_ascii_alphanumeric())
}

fn load_enums(
    app: &CollectionApp,
    fields: &[Field],
    doc: &Map<String, Value>,
    name: &str,
    data_name: &str,
) -> Result<BTreeMap<String, Vec<(String, String)>>, Failure> {
    let mut e = Errs {
        name: data_name,
        list: Vec::new(),
    };
    let mut out = BTreeMap::new();
    for f in fields.iter().filter(|f| f.ty == FieldType::Enum) {
        let Some(key) = app.data.enums.get(&f.name) else {
            continue;
        };
        let ptr = format!("/{key}");
        let Some(Value::Array(items)) = doc.get(key) else {
            e.push(
                Code::Parse,
                &ptr,
                format!("expected the {:?} label array (from {name})", f.name),
            );
            continue;
        };
        let mut list = Vec::new();
        let mut seen = BTreeSet::new();
        for (i, it) in items.iter().enumerate() {
            let (Some(id), Some(label)) = (
                it.get("id").and_then(Value::as_str),
                it.get("label").and_then(Value::as_str),
            ) else {
                e.push(
                    Code::Parse,
                    format!("{ptr}/{i}"),
                    "expected {\"id\": string, \"label\": string}",
                );
                continue;
            };
            if it.as_object().is_some_and(|o| o.len() != 2) {
                e.push(
                    Code::Parse,
                    format!("{ptr}/{i}"),
                    "only id and label are allowed",
                );
            }
            if !seen.insert(id.to_owned()) {
                e.push(
                    Code::Dup,
                    format!("{ptr}/{i}/id"),
                    format!("duplicate {id:?}"),
                );
            }
            for (k, s) in [("id", id), ("label", label)] {
                if let Some(p) = text_problem_v2(s) {
                    e.push(Code::Range, format!("{ptr}/{i}/{k}"), p);
                }
            }
            list.push((id.to_owned(), label.to_owned()));
        }
        out.insert(f.name.clone(), list);
    }
    e.done()?;
    Ok(out)
}

fn load_records(
    app: &CollectionApp,
    fields: &[Field],
    enums: &BTreeMap<String, Vec<(String, String)>>,
    doc: &Map<String, Value>,
    data_name: &str,
) -> Result<Vec<Vec<Value>>, Failure> {
    let mut e = Errs {
        name: data_name,
        list: Vec::new(),
    };
    let key = &app.data.records;
    let Some(Value::Array(items)) = doc.get(key) else {
        e.push(Code::Parse, format!("/{key}"), "expected the records array");
        return Err(Failure(e.list));
    };
    if items.len() as u64 > app.collection.max_records {
        e.push(
            Code::Range,
            format!("/{key}"),
            format!(
                "{} records exceed maxRecords {}",
                items.len(),
                app.collection.max_records
            ),
        );
    }
    let declared: Vec<&Field> = fields.iter().filter(|f| !f.derived).collect();
    let mut ids = BTreeSet::new();
    let mut out = Vec::with_capacity(items.len());
    for (i, it) in items.iter().enumerate() {
        let ptr = format!("/{key}/{i}");
        let Value::Object(o) = it else {
            e.push(Code::Parse, &ptr, "expected an object");
            continue;
        };
        for k in o.keys() {
            if !declared.iter().any(|f| &f.name == k) {
                e.push(
                    Code::Parse,
                    format!("{ptr}/{k}"),
                    format!("unknown field {k:?}"),
                );
            }
        }
        let mut row = Vec::with_capacity(declared.len());
        for f in &declared {
            let p = format!("{ptr}/{}", f.name);
            let Some(v) = o.get(&f.name) else {
                e.push(Code::Parse, &p, "missing field");
                row.push(Value::Null);
                continue;
            };
            if let Err(m) = check_value(f, v, enums) {
                e.push(Code::Range, &p, m);
            }
            if f.ty == FieldType::Id {
                if let Some(s) = v.as_str() {
                    if !ids.insert(s.to_owned()) {
                        e.push(Code::Dup, &p, format!("duplicate key {s:?}"));
                    }
                }
            }
            row.push(v.clone());
        }
        for f in &app.collection.fields {
            if let Some(t) = &f.at_most {
                let (a, b) = (
                    o.get(&f.name).and_then(Value::as_u64),
                    o.get(t).and_then(Value::as_u64),
                );
                if let (Some(a), Some(b)) = (a, b) {
                    if a > b {
                        e.push(
                            Code::Range,
                            format!("{ptr}/{}", f.name),
                            format!("exceeds {t} ({b})"),
                        );
                    }
                }
            }
        }
        out.push(row);
        if e.list.len() >= MAX_DIAGNOSTICS && i + 1 < items.len() {
            // Stop early: report what was seen and where checking stopped.
            let note = format!(
                "stopped after {} problems at record {} of {}",
                e.list.len(),
                i + 1,
                items.len()
            );
            e.list.truncate(MAX_DIAGNOSTICS);
            e.list.push(Diagnostic::new(
                Code::Range,
                data_name,
                format!("/{key}/{}", i + 1),
                note,
            ));
            return Err(Failure(e.list));
        }
    }
    e.done()?;
    Ok(out)
}

/// Value check shared by snapshot records and (in JS) API records.
pub(crate) fn check_value(
    f: &Field,
    v: &Value,
    enums: &BTreeMap<String, Vec<(String, String)>>,
) -> Result<(), String> {
    match f.ty {
        FieldType::Id => match v.as_str() {
            Some(s)
                if !s.is_empty()
                    && s.len() <= 64
                    && s.chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') =>
            {
                Ok(())
            }
            _ => Err("expected an id: 1-64 of [A-Za-z0-9_-]".into()),
        },
        FieldType::Text | FieldType::Timestamp => match v.as_str() {
            Some(s) if s.chars().any(|c| !c.is_whitespace()) => {
                text_problem_v2(s).map_or(Ok(()), |p| Err(p.into()))
            }
            _ => Err("expected a non-blank string".into()),
        },
        FieldType::Enum => match v.as_str() {
            Some(s)
                if enums
                    .get(&f.name)
                    .is_some_and(|l| l.iter().any(|(id, _)| id == s)) =>
            {
                Ok(())
            }
            _ => Err(format!("expected one of the {:?} ids", f.name)),
        },
        FieldType::Bool => v
            .as_bool()
            .map(|_| ())
            .ok_or_else(|| "expected a boolean".into()),
        FieldType::Int | FieldType::Money => match v.as_u64() {
            Some(n) if f.min.is_none_or(|m| n >= m) && f.max.is_none_or(|m| n <= m) => Ok(()),
            Some(n) => Err(format!(
                "{n} is outside [{}, {}]",
                f.min.unwrap_or(0),
                f.max.unwrap_or(MAX_SAFE)
            )),
            None => Err("expected a non-negative whole number".into()),
        },
    }
}

// --------------------------------------------------------------- driver

/// Outputs of a version-3 build: (relative path, bytes) in a stable order,
/// plus the fragment manifest and the IR.
pub struct Built {
    pub files: Vec<(String, Vec<u8>)>,
    pub ir: Value,
    pub fragments: Value,
    pub inputs: Vec<PathBuf>,
}

/// Compile a version-3 app in memory.
///
/// # Errors
/// Parse, semantic, requirement, budget and I/O failures.
pub fn compile(app_path: &Path, text: &str) -> Result<Built, Failure> {
    let name = source::display_name(app_path);
    match parse_app(text, &name)? {
        AppV3::Collection(app) => {
            let c = load_collection(app_path, app)?;
            match &c.app.view {
                ViewSpec::Cards(_) => cards::build(&c),
                ViewSpec::Table(_) => table::build(&c),
            }
        }
        AppV3::Site(s) => site::build(app_path, &s, &name),
    }
}

/// Apply the JS budget to an emitted `app.js`.
pub(crate) fn check_budget(name: &str, budgets: Budgets, js: &[u8]) -> Result<(), Failure> {
    if let Some(max) = budgets.max_js_gzip_bytes {
        let g = crate::v2::emit::gzip_len(js);
        if g > max {
            return Err(Diagnostic::new(
                Code::Budget,
                name,
                "/budgets/maxJsGzipBytes",
                format!("app.js is {g} gzip bytes, budget {max}"),
            )
            .into());
        }
    }
    Ok(())
}
