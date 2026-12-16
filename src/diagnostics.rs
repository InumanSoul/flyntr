//! Diagnostics: stable codes, file + JSON-pointer location, exit-code mapping.

use std::fmt;

/// Stable error codes. Input errors exit 2, I/O errors exit 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    /// Syntax or shape error (wrong type, unknown key, wrong constant).
    Parse,
    /// Unsupported `version`.
    Version,
    /// Duplicate ID within an array.
    Dup,
    /// Unresolved reference (e.g. product category).
    Ref,
    /// Value outside its allowed range or pattern.
    Range,
    /// An explicit strategy violates a hard requirement.
    Requirement,
    /// An emitted artifact exceeds a declared budget.
    Budget,
    /// `auto`: no strategy is feasible, or none may be chosen.
    BudgetConflict,
    /// A selection profile is malformed, stale or unsupported.
    Profile,
    /// Filesystem failure, or a refused write.
    Io,
    /// Bad command-line usage.
    Usage,
    /// `pedilac experiment`: malformed or incompatible experiment spec.
    Experiment,
}

impl Code {
    pub fn as_str(self) -> &'static str {
        match self {
            Code::Parse => "E_PARSE",
            Code::Version => "E_VERSION",
            Code::Dup => "E_DUP",
            Code::Ref => "E_REF",
            Code::Range => "E_RANGE",
            Code::Requirement => "E_REQUIREMENT",
            Code::Budget => "E_BUDGET",
            Code::BudgetConflict => "E_BUDGET_CONFLICT",
            Code::Profile => "E_PROFILE",
            Code::Io => "E_IO",
            Code::Usage => "E_USAGE",
            Code::Experiment => "E_EXPERIMENT",
        }
    }

    pub fn exit_code(self) -> u8 {
        match self {
            Code::Io => 1,
            _ => 2,
        }
    }
}

/// One diagnostic. `file` is the bare file name (never an absolute path),
/// `pointer` is an RFC 6901 JSON pointer into that file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub code: Code,
    pub file: String,
    pub pointer: String,
    pub line_col: Option<(usize, usize)>,
    pub message: String,
}

impl Diagnostic {
    pub fn new(
        code: Code,
        file: impl Into<String>,
        pointer: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            code,
            file: file.into(),
            pointer: pointer.into(),
            line_col: None,
            message: message.into(),
        }
    }

    #[must_use]
    pub fn at(mut self, line: usize, column: usize) -> Self {
        self.line_col = Some((line, column));
        self
    }
}

impl fmt::Display for Diagnostic {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {}", self.code.as_str(), self.file)?;
        if let Some((l, c)) = self.line_col {
            write!(f, ":{l}:{c}")?;
        }
        if !self.pointer.is_empty() {
            write!(f, " {}", self.pointer)?;
        }
        // Messages may echo input text (e.g. serde's "unknown variant").
        // Escape control characters so hostile input cannot drive the terminal.
        f.write_str(" ")?;
        for c in self.message.chars() {
            if c.is_control() {
                write!(f, "{}", c.escape_unicode())?;
            } else {
                write!(f, "{c}")?;
            }
        }
        Ok(())
    }
}

impl std::error::Error for Diagnostic {}

/// A non-empty list of diagnostics. Validation collects all semantic errors
/// it can find in one pass so authors fix them together.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure(pub Vec<Diagnostic>);

impl Failure {
    pub fn exit_code(&self) -> u8 {
        // Any input error wins over I/O so a bad spec never looks transient.
        if self.0.iter().any(|d| d.code != Code::Io) {
            2
        } else {
            1
        }
    }

    pub fn codes(&self) -> Vec<Code> {
        self.0.iter().map(|d| d.code).collect()
    }
}

impl From<Diagnostic> for Failure {
    fn from(d: Diagnostic) -> Self {
        Failure(vec![d])
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (i, d) in self.0.iter().enumerate() {
            if i > 0 {
                writeln!(f)?;
            }
            write!(f, "{d}")?;
        }
        Ok(())
    }
}

/// Escape one JSON-pointer reference token (RFC 6901).
pub fn pointer_token(raw: &str) -> String {
    raw.replace('~', "~0").replace('/', "~1")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_escapes_control_characters() {
        let d = Diagnostic::new(
            Code::Parse,
            "app.json",
            "/lang",
            "unknown variant `\u{1b}[31mx\n`",
        );
        assert_eq!(
            d.to_string(),
            "E_PARSE app.json /lang unknown variant `\\u{1b}[31mx\\u{a}`"
        );
    }
}
