//! Phase 4.0: the `flyntr` binary and the legacy `pedilac` binary share
//! one CLI entry point and produce byte-identical outputs.
#![allow(clippy::many_single_char_names)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const ROOT: &str = env!("CARGO_MANIFEST_DIR");
const FLYNTR: &str = env!("CARGO_BIN_EXE_flyntr");
const PEDILAC: &str = env!("CARGO_BIN_EXE_pedilac");

fn scratch(tag: &str) -> PathBuf {
    let dir = Path::new(ROOT)
        .join("target/test-scratch")
        .join(format!("flyntr-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn files(dir: &Path) -> Vec<(String, Vec<u8>)> {
    let mut v: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|e| {
            let e = e.unwrap();
            (
                e.file_name().to_string_lossy().into_owned(),
                fs::read(e.path()).unwrap(),
            )
        })
        .collect();
    v.sort();
    v
}

#[test]
fn both_binaries_build_identical_outputs() {
    let d = scratch("same");
    for app in ["fixtures/v2/app.json", "app.json"] {
        let a = d.join(format!("{}-f", app.replace('/', "_")));
        let b = d.join(format!("{}-p", app.replace('/', "_")));
        for (bin, out) in [(FLYNTR, &a), (PEDILAC, &b)] {
            let o = Command::new(bin)
                .current_dir(ROOT)
                .args(["build", app, "--out"])
                .arg(out)
                .output()
                .unwrap();
            assert!(
                o.status.success(),
                "{bin} {app}: {}",
                String::from_utf8_lossy(&o.stderr)
            );
        }
        assert_eq!(files(&a), files(&b), "{app}");
        for cmd in ["ir", "check"] {
            let f = Command::new(FLYNTR)
                .current_dir(ROOT)
                .args([cmd, app])
                .output()
                .unwrap();
            let p = Command::new(PEDILAC)
                .current_dir(ROOT)
                .args([cmd, app])
                .output()
                .unwrap();
            assert_eq!(f.stdout, p.stdout, "{cmd} {app}");
            assert_eq!(f.status.code(), p.status.code());
        }
    }
}

#[test]
fn legacy_usage_text_is_unchanged_and_flyntr_has_help() {
    let p = Command::new(PEDILAC).output().unwrap();
    let err = String::from_utf8_lossy(&p.stderr);
    assert_eq!(
        p.status.code(),
        Command::new(FLYNTR).output().unwrap().status.code()
    );
    assert!(err.starts_with("E_USAGE pedilac missing command"), "{err}");
    assert!(err.contains("usage: pedilac check <app.json>"), "{err}");
    let h = Command::new(FLYNTR).arg("--help").output().unwrap();
    assert!(h.status.success());
    let text = String::from_utf8_lossy(&h.stdout);
    assert!(text.starts_with("Flyntr: experimental"), "{text}");
    assert!(
        text.contains("flyntr build <app.json> --out <dir>"),
        "{text}"
    );
}
