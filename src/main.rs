//! Thin CLI over the `pedilac` library.

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;

use pedilac::diagnostics::{Code, Diagnostic, Failure};

const USAGE: &str = "usage: pedilac check <app.json>\n       pedilac ir <app.json>\n       pedilac explain <app.json>\n       pedilac build <app.json> --out <dir>";

fn usage(msg: &str) -> Failure {
    Diagnostic::new(Code::Usage, "pedilac", "", format!("{msg}\n{USAGE}")).into()
}

fn run(args: &[String]) -> Result<(), Failure> {
    match args {
        [cmd, app] if cmd == "check" => pedilac::check(&PathBuf::from(app)),
        [cmd, app] if cmd == "ir" => {
            let json = pedilac::ir_json(&PathBuf::from(app))?;
            std::io::stdout()
                .lock()
                .write_all(json.as_bytes())
                .map_err(|e| Diagnostic::new(Code::Io, "<stdout>", "", e.to_string()).into())
        }
        [cmd, app] if cmd == "explain" => {
            let json = pedilac::explain_json(&PathBuf::from(app))?;
            std::io::stdout()
                .lock()
                .write_all(json.as_bytes())
                .map_err(|e| Diagnostic::new(Code::Io, "<stdout>", "", e.to_string()).into())
        }
        [cmd, app, flag, out] if cmd == "build" && flag == "--out" => {
            pedilac::build(&PathBuf::from(app), &PathBuf::from(out))
        }
        [cmd, ..] if cmd == "build" => Err(usage("build requires --out <dir>")),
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
