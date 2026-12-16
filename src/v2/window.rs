//! C/D windowed runtime emission (M2).

use super::plan::IrV2;
use crate::diagnostics::{Code, Diagnostic};

/// # Errors
/// Not implemented until M2.
pub fn emit_window_js(_ir: &IrV2) -> Result<String, Diagnostic> {
    Err(Diagnostic::new(
        Code::Requirement,
        "<ir>",
        "/strategy",
        "windowed emission not implemented",
    ))
}
