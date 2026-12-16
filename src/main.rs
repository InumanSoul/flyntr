//! Thin CLI over the `pedilac` library.

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;

use pedilac::diagnostics::{Code, Diagnostic, Failure};

const USAGE: &str = "usage: pedilac check <app.json> [--profile <profile.json>]\n       pedilac ir <app.json> [--profile <profile.json>]\n       pedilac explain <app.json> [--profile <profile.json>]\n       pedilac build <app.json> --out <dir> [--profile <profile.json>]\n       pedilac experiment <spec.json> --out <dir>   (benchmark-only, outside the v2 contract)";

fn usage(msg: &str) -> Failure {
    Diagnostic::new(Code::Usage, "pedilac", "", format!("{msg}\n{USAGE}")).into()
}

fn run(all: &[String]) -> Result<(), Failure> {
    // `--profile <file>` may only appear once, as the last two arguments.
    let (args, profile) = match all {
        [rest @ .., flag, p] if flag == "--profile" => (rest, Some(PathBuf::from(p))),
        _ => (all, None),
    };
    if args.iter().any(|a| a == "--profile") {
        return Err(usage("--profile <file> must come last, once"));
    }
    let profile = profile.as_deref();
    match args {
        [cmd, app] if cmd == "check" => pedilac::check(&PathBuf::from(app), profile),
        [cmd, app] if cmd == "ir" => {
            let json = pedilac::ir_json(&PathBuf::from(app), profile)?;
            std::io::stdout()
                .lock()
                .write_all(json.as_bytes())
                .map_err(|e| Diagnostic::new(Code::Io, "<stdout>", "", e.to_string()).into())
        }
        [cmd, app] if cmd == "explain" => {
            let json = pedilac::explain_json(&PathBuf::from(app), profile)?;
            std::io::stdout()
                .lock()
                .write_all(json.as_bytes())
                .map_err(|e| Diagnostic::new(Code::Io, "<stdout>", "", e.to_string()).into())
        }
        [cmd, app, flag, out] if cmd == "build" && flag == "--out" => {
            pedilac::build(&PathBuf::from(app), &PathBuf::from(out), profile)
        }
        [cmd, ..] if cmd == "build" => Err(usage("build requires --out <dir>")),
        [cmd, spec, flag, out] if cmd == "experiment" && flag == "--out" && profile.is_none() => {
            let record = pedilac::experiment::build(&PathBuf::from(spec), &PathBuf::from(out))?;
            std::io::stdout()
                .lock()
                .write_all(record.as_bytes())
                .map_err(|e| Diagnostic::new(Code::Io, "<stdout>", "", e.to_string()).into())
        }
        [cmd, ..] if cmd == "experiment" => Err(usage(
            "experiment takes <spec.json> --out <dir> and no --profile",
        )),
        [cmd, ..] => Err(usage(&format!("unknown or malformed command {cmd:?}"))),
        [] => Err(usage("missing command")),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(f) => {
            eprintln!("{f}");
            ExitCode::from(f.exit_code())
        }
    }
}
