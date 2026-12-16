//! Pedila Phase 1 compiler: `source -> validate -> lower -> ir -> emit`.
//!
//! The library is pure apart from [`source::load`] (reads inputs) and
//! [`emit::write_out`] (writes outputs). Everything in between is
//! deterministic and order-preserving.

pub mod diagnostics;
pub mod emit;
pub mod ir;
pub mod lower;
pub mod source;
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

/// `check`: validate both inputs, write nothing.
///
/// # Errors
/// See [`compile_ir`].
pub fn check(app_path: &Path) -> Result<(), Failure> {
    compile_ir(app_path).map(|_| ())
}

/// `ir`: pretty JSON of the lowered plan.
///
/// # Errors
/// See [`compile_ir`].
pub fn ir_json(app_path: &Path) -> Result<String, Failure> {
    compile_ir(app_path).map(|(ir, _)| ir.to_pretty_json())
}

/// `build`: validate, lower, emit in memory, then write. Nothing is written
/// unless every earlier stage succeeds.
///
/// # Errors
/// See [`compile_ir`] and [`emit::write_out`].
pub fn build(app_path: &Path, out: &Path) -> Result<(), Failure> {
    let (ir, inputs) = compile_ir(app_path)?;
    let art = emit::emit(&ir)?;
    emit::write_out(&art, out, &inputs)
}
