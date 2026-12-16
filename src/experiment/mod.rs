//! `pedilac experiment`: benchmark-only builds outside the v2 contract.
//!
//! An experiment spec names a v2 app plus presentation and renderer knobs.
//! The v2 schema, `pedilac build`, the explain JSON and the selector are
//! untouched: a spec can only be built here, and every build prints a
//! record (spec, layout revision, file sizes) on stdout for the manifest.
//! Unknown keys and incompatible combinations are rejected.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::diagnostics::{Code, Diagnostic, Failure};
use crate::source::{self, Loaded};
use crate::v2::emit::{
    Card, Containment, Presentation, ScrollRoot, emit_css_with, emit_html_with, gzip_len,
};
use crate::v2::plan::{Element, Fragment, IrV2, Strategy};
use crate::v2::{self as v2, window};

/// Bumped whenever experimental CSS or runtime output changes.
pub const EXPERIMENT_REVISION: &str = "v3-exp-1";

const MEASURED_CORE: &str = include_str!("measured-core.js");
const MEASURED_DOM: &str = include_str!("measured-dom.js");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CardSpec {
    Grid,
    Flex,
    Block,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RootSpec {
    Inner,
    Document,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ContainSpec {
    None,
    Content,
}

/// `full` = A, `fixed` = C (fixed stride), `measured` = V.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RendererSpec {
    Full,
    Fixed,
    Measured,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Spec {
    pub experiment_version: u8,
    /// A v2 app.json, relative to the spec file.
    pub app: PathBuf,
    pub card: CardSpec,
    pub scroll_root: RootSpec,
    /// Keep the `section#list` wrapper (false = L3, the list is the box).
    pub section: bool,
    pub containment: ContainSpec,
    pub renderer: RendererSpec,
    /// Expose `window.__pedilaV` for probes. Never in benchmark builds.
    #[serde(default)]
    pub debug_hooks: bool,
}

impl Spec {
    pub fn presentation(&self) -> Presentation {
        Presentation {
            card: match self.card {
                CardSpec::Grid => Card::Grid,
                CardSpec::Flex => Card::Flex,
                CardSpec::Block => Card::Block,
            },
            root: match self.scroll_root {
                RootSpec::Inner => ScrollRoot::Inner,
                RootSpec::Document => ScrollRoot::Document,
            },
            section: self.section,
            containment: match self.containment {
                ContainSpec::None => Containment::None,
                ContainSpec::Content => Containment::Content,
            },
            measured: self.renderer == RendererSpec::Measured,
        }
    }
}

fn bad(name: &str, pointer: &str, msg: impl Into<String>) -> Failure {
    Diagnostic::new(Code::Experiment, name, pointer, msg).into()
}

/// Parse a spec strictly.
///
/// # Errors
/// `E_EXPERIMENT` for unknown keys, wrong types, unsupported versions and
/// incompatible combinations that need no app (see [`check_combination`]).
pub fn parse_spec(text: &str, name: &str) -> Result<Spec, Failure> {
    let de = &mut serde_json::Deserializer::from_str(text);
    let spec: Spec = serde_path_to_error::deserialize(de).map_err(|e| {
        let ptr = format!("/{}", e.path()).replace('.', "/");
        bad(
            name,
            if ptr == "/." { "" } else { &ptr },
            e.inner().to_string(),
        )
    })?;
    if spec.experiment_version != 1 {
        return Err(bad(
            name,
            "/experimentVersion",
            "only experimentVersion 1 is supported",
        ));
    }
    check_combination(&spec, name)?;
    Ok(spec)
}

/// Combinations rejected before the app is read.
///
/// # Errors
/// `E_EXPERIMENT`.
pub fn check_combination(s: &Spec, name: &str) -> Result<(), Failure> {
    if s.containment != ContainSpec::None && s.renderer != RendererSpec::Full {
        return Err(bad(
            name,
            "/containment",
            "containment is an ablation of the full renderer only",
        ));
    }
    if s.debug_hooks && s.renderer != RendererSpec::Measured {
        return Err(bad(
            name,
            "/debugHooks",
            "debug hooks exist only in the measured renderer",
        ));
    }
    Ok(())
}

/// The record printed by `pedilac experiment`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub experiment_revision: &'static str,
    pub spec: Spec,
    pub strategy: &'static str,
    pub rows: usize,
    pub files: Vec<FileRecord>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRecord {
    pub name: &'static str,
    pub bytes: u64,
    pub gzip_bytes: u64,
    pub sha256: String,
}

fn hex(b: &[u8]) -> String {
    let mut s = String::with_capacity(64);
    for x in Sha256::digest(b) {
        let _ = write!(s, "{x:02x}");
    }
    s
}

/// Files in plan order.
pub type Files = Vec<(&'static str, Vec<u8>)>;

/// Build an experiment in memory (record, files, input paths).
///
/// # Errors
/// Spec, app, requirement and budget failures.
pub fn compile(spec_path: &Path) -> Result<(Record, Files, Vec<PathBuf>), Failure> {
    let name = source::display_name(spec_path);
    let text = std::fs::read_to_string(spec_path)
        .map_err(|e| Failure::from(Diagnostic::new(Code::Io, &name, "", e.to_string())))?;
    let spec = parse_spec(&text, &name)?;
    let app_path = spec_path.parent().unwrap_or(Path::new(".")).join(&spec.app);
    let Loaded::V2(src) = source::load_any(&app_path)? else {
        return Err(bad(&name, "/app", "experiments need a version 2 app"));
    };
    let mut inputs = src.input_paths.clone();
    inputs.push(spec_path.to_path_buf());
    // A true document requirement disqualifies windowed renderers; v2
    // already enforces this for `windowed`, so the error is E_REQUIREMENT.
    let (ir, art, _) = v2::compile_v2(src, None)?;
    let want = match spec.renderer {
        RendererSpec::Full => Strategy::Full,
        RendererSpec::Fixed | RendererSpec::Measured => Strategy::Windowed,
    };
    if ir.strategy != want {
        return Err(bad(
            &name,
            "/renderer",
            format!(
                "renderer {:?} needs app strategy {:?}, found {:?}",
                spec.renderer,
                want.as_str(),
                ir.strategy.as_str()
            ),
        ));
    }
    let p = spec.presentation();
    let mut files: Vec<(&'static str, Vec<u8>)> = Vec::new();
    for (n, bytes) in &art.files {
        let out = match *n {
            "index.html" => emit_html_with(&ir, p).into_bytes(),
            "app.css" => emit_css_with(&ir, p).into_bytes(),
            "app.js" => match spec.renderer {
                RendererSpec::Full => bytes.clone(),
                RendererSpec::Fixed => window::emit_window_js_with(&ir, p)?.into_bytes(),
                RendererSpec::Measured => measured_js(&ir, p, spec.debug_hooks).into_bytes(),
            },
            _ => bytes.clone(),
        };
        files.push((n, out));
    }
    if let Some(max) = ir.budgets.max_js_gzip_bytes {
        let js = files
            .iter()
            .find(|(n, _)| *n == "app.js")
            .map_or(0, |(_, b)| gzip_len(b));
        if js > max {
            return Err(Diagnostic::new(
                Code::Budget,
                &name,
                "/rendering/budgets/maxJsGzipBytes",
                format!("app.js is {js} gzip bytes, budget {max}"),
            )
            .into());
        }
    }
    let record = Record {
        experiment_revision: EXPERIMENT_REVISION,
        strategy: ir.strategy.as_str(),
        rows: ir.rows.len(),
        files: files
            .iter()
            .map(|(n, b)| FileRecord {
                name: n,
                bytes: b.len() as u64,
                gzip_bytes: gzip_len(b),
                sha256: hex(b),
            })
            .collect(),
        spec,
    };
    Ok((record, files, inputs))
}

/// `pedilac experiment <spec.json> --out <dir>`: write the files and return
/// the record as pretty JSON.
///
/// # Errors
/// See [`compile`] and [`emit::write_files`](crate::emit::write_files).
pub fn build(spec_path: &Path, out: &Path) -> Result<String, Failure> {
    let (record, files, inputs) = compile(spec_path)?;
    let refs: Vec<(&str, &[u8])> = files.iter().map(|(n, b)| (*n, b.as_slice())).collect();
    crate::emit::write_files(&refs, out, &inputs)?;
    Ok(serde_json::to_string_pretty(&record).expect("record serializes") + "\n")
}

fn js_str(s: &str) -> String {
    serde_json::to_string(s).expect("string serializes")
}

/// The measured renderer: generated constants, then the pure range core,
/// then the DOM part. Feature flags are constants, so absent features are
/// dead branches (counted in the JS budget).
pub fn measured_js(ir: &IrV2, p: Presentation, hooks: bool) -> String {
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
    let mut js = String::from("\"use strict\";\n");
    let _ = writeln!(
        js,
        "const DOC = {}, SEARCH = {}, CATS = {}, CART = {}, SOLD = {}, SHAPE_CLASS = {}, HOOKS = {hooks};",
        p.root == ScrollRoot::Document,
        has(Fragment::FilterByName),
        has(Fragment::FilterByGroup),
        has(Fragment::Adjust),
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
        "const CART_TEXT = {}, PREFIX = {}, REMOVE = {}, ADD = {}, SOLD_TEXT = {}, RESULTS = {};",
        js_str(&format!("{} \u{b7} ", s.cart)),
        js_str(s.currency_prefix),
        js_str(&format!("{} ", s.remove)),
        js_str(&format!("{} ", s.add)),
        js_str(s.sold_out),
        js_str(" resultados"),
    );
    js.push_str("const PAGES = \"P\u{e1}ginas\", PREV = \"Anterior\", NEXT = \"Siguiente\";\n");
    js.push_str(MEASURED_CORE);
    js.push_str(MEASURED_DOM);
    js
}

#[cfg(test)]
mod tests {
    use super::*;

    const OK: &str = r#"{"experimentVersion":1,"app":"app.json","card":"flex","scrollRoot":"document","section":true,"containment":"none","renderer":"measured"}"#;

    #[test]
    fn parses_a_complete_spec() {
        let s = parse_spec(OK, "s.json").unwrap();
        assert_eq!(s.renderer, RendererSpec::Measured);
        assert!(!s.debug_hooks);
        assert!(s.presentation().measured);
    }

    #[test]
    fn rejects_unknown_and_missing_keys() {
        let extra = OK.replace("\"renderer\"", "\"rendrer\":1,\"renderer\"");
        let e = parse_spec(&extra, "s.json").unwrap_err().to_string();
        assert!(e.contains("E_EXPERIMENT") && e.contains("rendrer"), "{e}");
        let missing = OK.replace(",\"section\":true", "");
        assert!(
            parse_spec(&missing, "s.json")
                .unwrap_err()
                .to_string()
                .contains("section")
        );
        let bad_enum = OK.replace("\"flex\"", "\"table\"");
        assert!(parse_spec(&bad_enum, "s.json").is_err());
        let v2 = OK.replace("\"experimentVersion\":1", "\"experimentVersion\":2");
        assert!(
            parse_spec(&v2, "s.json")
                .unwrap_err()
                .to_string()
                .contains("experimentVersion")
        );
    }

    #[test]
    fn rejects_incompatible_combinations() {
        let c = OK.replace("\"containment\":\"none\"", "\"containment\":\"content\"");
        assert!(
            parse_spec(&c, "s.json")
                .unwrap_err()
                .to_string()
                .contains("/containment")
        );
        let h = OK
            .replace("\"measured\"", "\"fixed\"")
            .replace('}', ",\"debugHooks\":true}");
        assert!(
            parse_spec(&h, "s.json")
                .unwrap_err()
                .to_string()
                .contains("/debugHooks")
        );
    }

    #[test]
    fn v2_presentation_is_the_default_build() {
        let s = parse_spec(
            &OK.replace("\"flex\"", "\"grid\"")
                .replace("\"document\"", "\"inner\"")
                .replace("\"measured\"", "\"full\""),
            "s.json",
        )
        .unwrap();
        assert_eq!(s.presentation(), Presentation::V2);
    }

    #[test]
    fn measured_core_is_embedded_verbatim() {
        assert!(MEASURED_CORE.contains("function range(P, M, vs, ve, over)"));
        assert!(MEASURED_DOM.contains("function absorb(entries, regen)"));
        assert!(crate::v2::emit::SOLD_LABEL_EM.ends_with("em"));
    }
}
