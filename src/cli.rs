//! The one CLI entry point shared by the `flyntr` and legacy `pedilac`
//! binaries. Both accept the same commands; only the program name in help
//! and usage text differs, so historical command lines keep working.

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;

use crate::diagnostics::{Code, Diagnostic, Failure};

/// Which binary is running. Selects the name shown in usage text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Prog {
    /// `flyntr`, the current name.
    Flyntr,
    /// `pedilac`, the legacy name kept for historical commands.
    Pedilac,
}

impl Prog {
    pub fn name(self) -> &'static str {
        match self {
            Prog::Flyntr => "flyntr",
            Prog::Pedilac => "pedilac",
        }
    }
}

const COMMANDS: &str = "check <app.json> [--profile <profile.json>]\n  ir <app.json> [--profile <profile.json>]\n  explain <app.json> [--profile <profile.json>]   (v2 apps)\n  build <app.json> --out <dir> [--profile <profile.json>]\n  experiment <spec.json> --out <dir>   (benchmark-only, outside the v2 contract)";

/// The legacy usage text, byte for byte as before the Flyntr migration.
const LEGACY_USAGE: &str = "usage: pedilac check <app.json> [--profile <profile.json>]\n       pedilac ir <app.json> [--profile <profile.json>]\n       pedilac explain <app.json> [--profile <profile.json>]\n       pedilac build <app.json> --out <dir> [--profile <profile.json>]\n       pedilac experiment <spec.json> --out <dir>   (benchmark-only, outside the v2 contract)";

/// Usage text for `prog`. The legacy binary keeps its historical text.
pub fn usage_text(prog: Prog) -> String {
    match prog {
        Prog::Pedilac => LEGACY_USAGE.to_owned(),
        Prog::Flyntr => {
            let cmds = COMMANDS.replace("\n  ", "\n  flyntr ");
            format!(
                "Flyntr: experimental ahead-of-time application compiler (legacy binary: pedilac)\nusage:\n  flyntr {cmds}"
            )
        }
    }
}

fn usage(prog: Prog, msg: &str) -> Failure {
    Diagnostic::new(
        Code::Usage,
        prog.name(),
        "",
        format!("{msg}\n{}", usage_text(prog)),
    )
    .into()
}

fn stdout(text: &str) -> Result<(), Failure> {
    std::io::stdout()
        .lock()
        .write_all(text.as_bytes())
        .map_err(|e| Diagnostic::new(Code::Io, "<stdout>", "", e.to_string()).into())
}

/// Run one command line (without the program name).
///
/// # Errors
/// Usage, input, semantic, budget and I/O failures.
pub fn run(prog: Prog, all: &[String]) -> Result<(), Failure> {
    if matches!(all, [h] if h == "--help" || h == "-h" || h == "help") {
        return stdout(&(usage_text(prog) + "\n"));
    }
    // `--profile <file>` may only appear once, as the last two arguments.
    let (args, profile) = match all {
        [rest @ .., flag, p] if flag == "--profile" => (rest, Some(PathBuf::from(p))),
        _ => (all, None),
    };
    if args.iter().any(|a| a == "--profile") {
        return Err(usage(prog, "--profile <file> must come last, once"));
    }
    let profile = profile.as_deref();
    match args {
        [cmd, app] if cmd == "check" => crate::check(&PathBuf::from(app), profile),
        [cmd, app] if cmd == "ir" => stdout(&crate::ir_json(&PathBuf::from(app), profile)?),
        [cmd, app] if cmd == "explain" => {
            stdout(&crate::explain_json(&PathBuf::from(app), profile)?)
        }
        [cmd, app, flag, out] if cmd == "build" && flag == "--out" => {
            crate::build(&PathBuf::from(app), &PathBuf::from(out), profile)
        }
        [cmd, ..] if cmd == "build" => Err(usage(prog, "build requires --out <dir>")),
        [cmd, spec, flag, out] if cmd == "experiment" && flag == "--out" && profile.is_none() => {
            stdout(&crate::experiment::build(
                &PathBuf::from(spec),
                &PathBuf::from(out),
            )?)
        }
        [cmd, ..] if cmd == "experiment" => Err(usage(
            prog,
            "experiment takes <spec.json> --out <dir> and no --profile",
        )),
        [cmd, ..] => Err(usage(
            prog,
            &format!("unknown or malformed command {cmd:?}"),
        )),
        [] => Err(usage(prog, "missing command")),
    }
}

/// Process entry point for either binary.
pub fn main(prog: Prog) -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(prog, &args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(f) => {
            eprintln!("{f}");
            ExitCode::from(f.exit_code())
        }
    }
}
