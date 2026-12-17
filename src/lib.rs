//! Flyntr (legacy crate name `pedilac`): an experimental ahead-of-time
//! application compiler. Phase 1 pipeline: `source -> validate -> lower -> ir -> emit`.
//!
//! The library is pure apart from [`source::load`] (reads inputs) and
//! [`emit::write_out`] (writes outputs). Everything in between is
//! deterministic and order-preserving.

pub mod cli;
pub mod compiler;
pub mod diagnostics;
pub mod emit;
pub mod experiment;
pub mod ir;
pub mod lower;
pub mod source;
pub mod v2;
pub mod validate;

use std::path::Path;

use diagnostics::Failure;

/// Load, validate and lower `app.json` (and its sibling `menu.json`).
///
/// # Errors
/// Any parse, semantic or I/O failure, with all semantic errors collected.
pub fn compile_ir(app_path: &Path) -> Result<(ir::Ir, Vec<std::path::PathBuf>), Failure> {
    let sources = source::load(app_path)?;
    let inputs = sources.input_paths.clone();
    let valid = validate::validate(sources)?;
    Ok((lower::lower(valid), inputs))
}

use source::Loaded;

/// The app text if `app_path` is a Flyntr version-3 file (read once, capped).
fn v3_text(app_path: &Path) -> Result<Option<String>, Failure> {
    let Ok(meta) = std::fs::symlink_metadata(app_path) else {
        return Ok(None);
    };
    if !meta.is_file() || meta.len() > source::MAX_INPUT_BYTES {
        return Ok(None);
    }
    let text = compiler::read_input(app_path, source::MAX_INPUT_BYTES)?;
    Ok(compiler::is_v3(&text).then_some(text))
}

/// Version-3 files have no strategy selection: `--profile` is refused.
fn v3_compile(
    app_path: &Path,
    text: &str,
    profile: Option<&Path>,
) -> Result<compiler::Built, Failure> {
    if profile.is_some() {
        return Err(diagnostics::Diagnostic::new(
            diagnostics::Code::Range,
            source::display_name(app_path),
            "",
            "--profile applies to v2 auto only; version-3 apps declare their renderer",
        )
        .into());
    }
    compiler::compile(app_path, text)
}

fn load_profile(p: Option<&Path>) -> Result<Option<v2::select::LoadedProfile>, Failure> {
    p.map(v2::select::load_profile).transpose()
}

/// `check`: validate both inputs (v1 or v2), write nothing. For v2 this
/// also runs emission in memory so budgets and requirements are checked.
/// `profile` is only used by v2 `auto`.
///
/// # Errors
/// See [`compile_ir`] and [`v2::compile_v2`].
pub fn check(app_path: &Path, profile: Option<&Path>) -> Result<(), Failure> {
    if let Some(text) = v3_text(app_path)? {
        return v3_compile(app_path, &text, profile).map(|_| ());
    }
    match source::load_any(app_path)? {
        Loaded::V1(s) => validate::validate(s).map(|_| ()),
        Loaded::V2(s) => v2::compile_v2(s, load_profile(profile)?.as_ref()).map(|_| ()),
    }
}

/// `ir`: pretty JSON of the lowered (v1) or optimized (v2) plan.
///
/// # Errors
/// See [`check`].
pub fn ir_json(app_path: &Path, profile: Option<&Path>) -> Result<String, Failure> {
    if let Some(text) = v3_text(app_path)? {
        let b = v3_compile(app_path, &text, profile)?;
        return Ok(serde_json::to_string_pretty(&b.ir).expect("ir serializes") + "\n");
    }
    match source::load_any(app_path)? {
        Loaded::V1(s) => Ok(lower::lower(validate::validate(s)?).to_pretty_json()),
        Loaded::V2(s) => {
            v2::compile_v2(s, load_profile(profile)?.as_ref()).map(|(ir, _, _)| ir.to_pretty_json())
        }
    }
}

/// `explain` (v2 only): roots, kept/removed items, requirements, budgets.
///
/// # Errors
/// See [`check`]; v1 specs are rejected with `E_VERSION`.
pub fn explain_json(app_path: &Path, profile: Option<&Path>) -> Result<String, Failure> {
    if let Some(text) = v3_text(app_path)? {
        let b = v3_compile(app_path, &text, profile)?;
        return Ok(serde_json::to_string_pretty(&b.fragments).expect("manifest serializes") + "\n");
    }
    match source::load_any(app_path)? {
        Loaded::V1(s) => Err(diagnostics::Diagnostic::new(
            diagnostics::Code::Version,
            s.app_name,
            "/version",
            "explain requires version 2",
        )
        .into()),
        Loaded::V2(s) => {
            v2::compile_v2(s, load_profile(profile)?.as_ref()).map(|(_, _, ex)| ex.to_pretty_json())
        }
    }
}

/// `build`: validate, lower, emit in memory, then write. Nothing is written
/// unless every earlier stage succeeds.
///
/// # Errors
/// See [`check`] and [`emit::write_files`].
pub fn build(app_path: &Path, out: &Path, profile: Option<&Path>) -> Result<(), Failure> {
    if let Some(text) = v3_text(app_path)? {
        let b = v3_compile(app_path, &text, profile)?;
        return compiler::out::write_tree(&b.files, out, &b.inputs);
    }
    match source::load_any(app_path)? {
        Loaded::V1(s) => {
            let inputs = s.input_paths.clone();
            let art = emit::emit(&lower::lower(validate::validate(s)?))?;
            emit::write_out(&art, out, &inputs)
        }
        Loaded::V2(s) => {
            let inputs = s.input_paths.clone();
            let (_, art, _) = v2::compile_v2(s, load_profile(profile)?.as_ref())?;
            let files: Vec<(&str, &[u8])> =
                art.files.iter().map(|(n, b)| (*n, b.as_slice())).collect();
            emit::write_files(&files, out, &inputs)
        }
    }
}
