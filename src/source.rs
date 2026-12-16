//! Source layer: typed, closed-world records for app.json and menu.json, and
//! the only code that touches the input filesystem.
//!
//! Every struct uses `deny_unknown_fields`. Constant values are single-variant
//! enums, so a wrong constant is a shape error (`E_PARSE`) reported by serde
//! with line/column. Numeric fields that carry *range* rules (version, price,
//! limit) are read as `serde_json::Number` so that "negative", "fractional"
//! or "too large" become semantic diagnostics instead of opaque type errors,
//! while a string or boolean in those positions is still `E_PARSE`.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::Number;

use crate::diagnostics::{Code, Diagnostic, Failure, pointer_token};

/// Hard cap on each input file. 10,000 products at generous lengths fit
/// comfortably; anything larger is rejected before parsing.
pub const MAX_INPUT_BYTES: u64 = 8 * 1024 * 1024;

/// The only accepted snapshot path, resolved beside app.json.
pub const MENU_FILE: &str = "menu.json";

// ---------------------------------------------------------------- app.json

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppSpec {
    pub version: Number,
    pub title: String,
    pub lang: Lang,
    pub currency: Currency,
    pub source: SourceSpec,
    pub view: ViewSpec,
}

#[derive(Debug, Clone, Copy, Deserialize, serde::Serialize, PartialEq, Eq)]
pub enum Lang {
    #[serde(rename = "es-PY")]
    EsPy,
}

impl Lang {
    pub fn as_str(self) -> &'static str {
        match self {
            Lang::EsPy => "es-PY",
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
pub enum Currency {
    #[serde(rename = "PYG")]
    Pyg,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceSpec {
    pub kind: SourceKind,
    pub file: MenuPath,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Snapshot,
}

/// Only the literal `menu.json` is accepted: no directories, no `..`,
/// no absolute paths, no alternative names.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
pub enum MenuPath {
    #[serde(rename = "menu.json")]
    MenuJson,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ViewSpec {
    pub kind: ViewKind,
    pub search: SearchField,
    pub filter: FilterField,
    pub card: (CardName, CardPrice),
    pub cart: CartSpec,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ViewKind {
    Catalogue,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SearchField {
    Name,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FilterField {
    Category,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CardName {
    Name,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CardPrice {
    Price,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CartSpec {
    #[serde(rename = "maxPerItem")]
    pub max_per_item: Number,
}

// ------------------------------------------------------------ app.json v2

/// v2 spec: same document/source fields as v1, a feature-flag view and a
/// rendering block. Mixed v1/v2 view syntax fails on unknown keys.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppSpecV2 {
    pub version: Number,
    pub title: String,
    pub lang: Lang,
    pub currency: Currency,
    pub source: SourceSpec,
    pub view: ViewSpecV2,
    pub rendering: RenderingSpec,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ViewSpecV2 {
    pub kind: ViewKind,
    pub features: Features,
    /// Required iff `features.cart`.
    #[serde(rename = "maxPerItem", default)]
    pub max_per_item: Option<Number>,
}

/// All four flags are mandatory booleans.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Features {
    pub search: bool,
    pub categories: bool,
    pub cart: bool,
    pub availability: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RenderingSpec {
    pub strategy: StrategySpec,
    pub requirements: Requirements,
    #[serde(default)]
    pub budgets: BudgetSpec,
}

#[derive(Debug, Clone, Copy, Deserialize, serde::Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum StrategySpec {
    Full,
    Deferred,
    Windowed,
    Packed,
    Auto,
}

#[derive(Debug, Clone, Copy, Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Requirements {
    pub all_items_in_html: bool,
    pub native_find: bool,
    pub complete_list_in_accessibility_tree: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BudgetSpec {
    #[serde(default)]
    pub max_js_gzip_bytes: Option<Number>,
    #[serde(default)]
    pub max_mounted_elements: Option<Number>,
}

// --------------------------------------------------------------- menu.json

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MenuSnapshot {
    pub categories: Vec<CategoryRecord>,
    pub products: Vec<ProductRecord>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CategoryRecord {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProductRecord {
    pub id: String,
    pub name: String,
    pub category: String,
    pub price: Number,
    pub available: bool,
}

// ----------------------------------------------------------------- loading

/// Both parsed inputs plus the display names used in diagnostics.
#[derive(Debug)]
pub struct Sources {
    pub app: AppSpec,
    pub menu: MenuSnapshot,
    pub app_name: String,
    pub menu_name: String,
    /// Paths of the input files, used to refuse overwriting them.
    pub input_paths: Vec<PathBuf>,
}

/// Display name for diagnostics: the file name only, never an absolute path.
pub fn display_name(path: &Path) -> String {
    path.file_name().map_or_else(
        || "<input>".to_owned(),
        |n| n.to_string_lossy().into_owned(),
    )
}

fn read_capped(path: &Path, name: &str) -> Result<String, Diagnostic> {
    let io = |e: std::io::Error| Diagnostic::new(Code::Io, name, "", format!("cannot read: {e}"));
    let meta = fs::symlink_metadata(path).map_err(io)?;
    if meta.file_type().is_symlink() {
        return Err(Diagnostic::new(
            Code::Io,
            name,
            "",
            "refusing to follow a symbolic link",
        ));
    }
    if !meta.is_file() {
        return Err(Diagnostic::new(Code::Io, name, "", "not a regular file"));
    }
    if meta.len() > MAX_INPUT_BYTES {
        return Err(Diagnostic::new(
            Code::Range,
            name,
            "",
            format!("file exceeds {MAX_INPUT_BYTES} bytes"),
        ));
    }
    let mut text = String::new();
    fs::File::open(path)
        .map_err(io)?
        .take(MAX_INPUT_BYTES + 1)
        .read_to_string(&mut text)
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::InvalidData {
                Diagnostic::new(Code::Parse, name, "", "file is not valid UTF-8")
            } else {
                io(e)
            }
        })?;
    Ok(text)
}

/// Parse JSON text into a typed record, mapping serde errors to `E_PARSE`
/// with the JSON pointer of the failing value and line/column.
///
/// # Errors
/// `E_PARSE` on any syntax or shape error.
pub fn parse<T: for<'de> Deserialize<'de>>(text: &str, name: &str) -> Result<T, Diagnostic> {
    let de = &mut serde_json::Deserializer::from_str(text);
    let value: T = serde_path_to_error::deserialize(de).map_err(|e| {
        let pointer = to_pointer(e.path());
        let inner = e.inner();
        Diagnostic::new(
            Code::Parse,
            name,
            pointer,
            strip_position(&inner.to_string()),
        )
        .at(inner.line(), inner.column())
    })?;
    Ok(value)
}

/// `serde_json` appends " at line L column C"; we print position ourselves.
fn strip_position(msg: &str) -> String {
    match msg.rfind(" at line ") {
        Some(i) => msg[..i].to_owned(),
        None => msg.to_owned(),
    }
}

fn to_pointer(path: &serde_path_to_error::Path) -> String {
    use serde_path_to_error::Segment;
    let mut out = String::new();
    for seg in path {
        match seg {
            Segment::Seq { index } => {
                out.push('/');
                out.push_str(&index.to_string());
            }
            Segment::Map { key } => {
                out.push('/');
                out.push_str(&pointer_token(key));
            }
            Segment::Enum { .. } | Segment::Unknown => {}
        }
    }
    out
}

/// Parsed v2 inputs.
#[derive(Debug)]
pub struct SourcesV2 {
    pub app: AppSpecV2,
    pub menu: MenuSnapshot,
    pub app_name: String,
    pub menu_name: String,
    pub input_paths: Vec<PathBuf>,
}

/// Either contract version, chosen by the integer `version` field.
#[derive(Debug)]
pub enum Loaded {
    V1(Sources),
    V2(SourcesV2),
}

#[derive(Deserialize)]
struct VersionProbe {
    version: serde_json::Value,
}

fn menu_beside(app_path: &Path) -> PathBuf {
    let dir = app_path.parent().filter(|p| !p.as_os_str().is_empty());
    dir.map_or_else(|| PathBuf::from(MENU_FILE), |d| d.join(MENU_FILE))
}

/// Load app.json of either version, then its sibling `menu.json`.
/// `version` must be the integer 1 or 2; any other number is `E_VERSION`,
/// a non-number is `E_PARSE` (via the typed parse below).
///
/// # Errors
/// `E_IO`, `E_PARSE`, `E_VERSION`.
pub fn load_any(app_path: &Path) -> Result<Loaded, Failure> {
    let app_name = display_name(app_path);
    let app_text = read_capped(app_path, &app_name)?;
    // Untyped probe only to pick the typed schema; never used as data.
    let probe: Option<VersionProbe> = serde_json::from_str(&app_text).ok();
    let version = probe.as_ref().and_then(|p| p.version.as_u64());
    let is_number = probe.as_ref().is_some_and(|p| p.version.is_number());
    match version {
        Some(2) => {
            let app: AppSpecV2 = parse(&app_text, &app_name)?;
            let menu_path = menu_beside(app_path);
            let MenuPath::MenuJson = app.source.file;
            let menu_name = MENU_FILE.to_owned();
            let menu: MenuSnapshot = parse(&read_capped(&menu_path, &menu_name)?, &menu_name)?;
            Ok(Loaded::V2(SourcesV2 {
                app,
                menu,
                app_name,
                menu_name,
                input_paths: vec![app_path.to_path_buf(), menu_path],
            }))
        }
        Some(1) => load(app_path).map(Loaded::V1),
        _ if is_number => Err(Diagnostic::new(
            Code::Version,
            app_name,
            "/version",
            format!(
                "unsupported version {}, expected 1 or 2",
                probe.map(|p| p.version.to_string()).unwrap_or_default()
            ),
        )
        .into()),
        // Syntax errors, missing or non-numeric version: v1 typed parse reports it.
        _ => load(app_path).map(Loaded::V1),
    }
}

/// Load app.json, then `menu.json` from the same directory as app.json
/// (independent of the working directory).
///
/// # Errors
/// `E_IO` for filesystem failures, `E_PARSE` for syntax/shape errors.
pub fn load(app_path: &Path) -> Result<Sources, Failure> {
    let app_name = display_name(app_path);
    let app_text = read_capped(app_path, &app_name)?;
    let app: AppSpec = parse(&app_text, &app_name)?;

    // `app.source.file` can only be MenuPath::MenuJson; resolve it beside app.json.
    let MenuPath::MenuJson = app.source.file;
    let menu_path = menu_beside(app_path);
    let menu_name = MENU_FILE.to_owned();
    let menu_text = read_capped(&menu_path, &menu_name)?;
    let menu: MenuSnapshot = parse(&menu_text, &menu_name)?;

    Ok(Sources {
        app,
        menu,
        app_name,
        menu_name,
        input_paths: vec![app_path.to_path_buf(), menu_path],
    })
}
